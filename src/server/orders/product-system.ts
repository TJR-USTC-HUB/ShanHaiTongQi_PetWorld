import { Prisma, OrderSource, OrderStatusV13 } from "@prisma/client";
import { z } from "zod";
import { providerCoversService, providerCoversSpecies } from "@/lib/contracts/service-type";
import { areaCentre } from "@/lib/regions";
import { providerServesArea } from "./area";
import { getOrderPayment } from "./wallet";
import { conversationStateSchema, parsedRequestSchema, type ConversationState } from "@/lib/contracts";
import { contractConsentSchema, contractReviewDetailsSchema, type ContractConsent, type ContractReviewDetails } from "@/lib/contracts/contract-review";
import { generateCareContract } from "@/server/ai/care-contract";
import { sanitizeConversationText } from "@/server/ai/conversation-extractor";
import { prisma as defaultPrisma } from "@/server/db";
import { assertRuntimeAvailable, filterActiveIds, ManagedStateError, type RuntimeResource } from "@/server/admin/managed-state";
import { addressIdFromReference, addressReference, markServiceAddressUsed, readOwnedServiceAddress } from "@/server/addresses";
import { assertCurrentConsent, buildProductContractInput, contractReview, fingerprint, makeConsentPayload, readReviewOrder, reviewDetails, reviewInputFingerprint } from "./contract-review";
import {
  acceptOrderByProvider, calculateDistanceTierQuote, providerPriceTiers, createCareContractVersion,
  createOrder, listCandidateProviders, transitionOrder, appendOrderEvent, OrderError,
} from "@/server/orders/state-machine";

type Db = typeof defaultPrisma;
const parsedKnownSchema = z.record(z.unknown());
const publicVerificationQuestionSchema = z.object({ id: z.string(), prompt: z.string(), kind: z.string(), options: z.array(z.string()).optional() });

function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }

async function assertManagedActive(resource: RuntimeResource, recordId: string, message: string, db: Prisma.TransactionClient | Db = defaultPrisma) {
  try {
    await assertRuntimeAvailable(resource, recordId, {}, db as unknown as Parameters<typeof assertRuntimeAvailable>[3]);
  } catch (error) {
    if (error instanceof ManagedStateError) throw new OrderError("CONFLICT", message);
    throw error;
  }
}

function providerContractReview(review: ReturnType<typeof contractReview>) {
  const safeText = (value: string) => sanitizeConversationText(value);
  const current = review.current;
  return {
    ...review,
    details: {},
    blockingReasons: review.blockingReasons.map(safeText),
    cancellationProposal: review.cancellationProposal ? safeText(review.cancellationProposal) : null,
    conflicts: review.conflicts.map((conflict) => ({ ...conflict, question: safeText(conflict.question) })),
    current: current ? {
      ...current,
      plan: current.plan ? {
        ...current.plan,
        tasks: current.plan.tasks.map((task) => ({
          ...task,
          title: safeText(task.title),
          instruction: safeText(task.instruction),
          verificationQuestions: task.verificationQuestions.map((question) => ({
            ...question,
            prompt: safeText(question.prompt),
            ...(question.options ? { options: question.options.map(safeText) } : {}),
          })),
        })),
        specialRequirements: current.plan.specialRequirements.map((item) => ({ ...item, text: safeText(item.text) })),
        prohibitions: current.plan.prohibitions.map((item) => ({ ...item, text: safeText(item.text) })),
      } : undefined,
    } : null,
  };
}

function requestFromState(state: ConversationState) {
  if (!state.requestDraft) throw new OrderError("CONFLICT", "请先在对话中确认服务需求");
  const known = parsedKnownSchema.parse(state.requestDraft.known);
  const sourceSpans = state.requestDraft.sourceSpans.map((span) => ({ field: span.field, text: span.text, source: "USER_MESSAGE" as const }));
  return parsedRequestSchema.parse({ requestId: `conversation:${state.conversationId}`, known, missingRequired: state.requestDraft.missingRequired, ownerQuestions: state.requestDraft.ownerQuestions, sourceSpans });
}

/** hasLocation：已经从所选地址拿到坐标时，区名不要求在已收录列表里（支持全国、全球各地）。 */
function missingForOrder(request: ReturnType<typeof requestFromState>, hasLocation = false) {
  const known = request.known as Record<string, unknown>;
  const missing = ["serviceType", "petId", "preferredStart", "budgetCents"].filter((field) => known[field] === undefined);
  if (typeof known.district !== "string" || (!hasLocation && !areaCentre(known.district))) missing.push("district");
  return missing;
}

const requestCoreFields = ["serviceType", "preferredStart", "preferredEnd", "durationMinutes", "district", "budgetCents"] as const;

/** Only the safe request core is shared with the dialogue. Care details,
 * contact routes and supplies positions remain in the order review store. */
async function syncBoundConversationCore(tx: Prisma.TransactionClient, orderId: string, ownerId: string, details: ContractReviewDetails) {
  const updates: Record<string, unknown> = Object.fromEntries(requestCoreFields.filter((field) => details[field] !== undefined).map((field) => [field, details[field]]));
  if (details.district && areaCentre(details.district)) {
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { addressRef: true, district: true } });
    if (!addressIdFromReference(order?.addressRef)) updates.serviceAddressRef = `preset:${details.district}`;
    else if (order?.district !== details.district) throw new OrderError("CONFLICT", "服务区域与已选地址不一致，请先确认地址");
  }
  if (Object.keys(updates).length === 0) return;
  const changedFields = new Set(Object.keys(updates));
  const sources = Object.entries(updates).map(([field, value]) => ({ field, text: String(value), source: "owner_message" as const }));
  const mergeSources = (current: ConversationState["context"]["sourceSpans"]) => [...current.filter((span) => !changedFields.has(span.field)), ...sources];
  const sessions = await tx.agentSession.findMany({ where: { orderId, ownerId }, orderBy: { id: "asc" } });
  for (const row of sessions) {
    const state = conversationStateSchema.parse({ conversationId: row.id, ownerId: row.ownerId, revision: row.revision, context: row.context, petDrafts: row.petDrafts, ...(row.requestDraft ? { requestDraft: row.requestDraft } : {}), orderId });
    const requestKnown: Record<string, unknown> = { ...state.requestDraft?.known, ...updates };
    const missing = state.requestDraft?.missingRequired.filter((field) => requestKnown[field] === undefined) ?? [];
    const next = conversationStateSchema.parse({
      ...state, revision: state.revision + 1,
      context: { ...state.context, known: { ...state.context.known, ...updates }, sourceSpans: mergeSources(state.context.sourceSpans), ...(updates.serviceAddressRef ? { serviceAddressRef: updates.serviceAddressRef } : {}) },
      ...(state.requestDraft ? { requestDraft: { ...state.requestDraft, known: requestKnown, sourceSpans: mergeSources(state.requestDraft.sourceSpans), missingRequired: missing, ownerQuestions: [] } } : {}),
    });
    if (fingerprint({ context: state.context, requestDraft: state.requestDraft }) === fingerprint({ context: next.context, requestDraft: next.requestDraft })) continue;
    await tx.agentSession.update({ where: { id: row.id }, data: { revision: next.revision, context: next.context as Prisma.InputJsonValue, requestDraft: next.requestDraft ? next.requestDraft as Prisma.InputJsonValue : Prisma.JsonNull } });
    await appendOrderEvent({ orderId, actorId: ownerId, eventType: "CONVERSATION_REQUEST_SYNCED", payload: { conversationId: row.id, revision: next.revision, fields: [...changedFields] }, idempotencyKey: `conversation-form:${row.id}:${next.revision}` }, tx);
  }
}

type ProviderProfileForMatching = {
  id: string;
  userId: string | null;
  serviceTypes: string[];
  species: string[];
  districts: string[];
  latitude: number | null;
  longitude: number | null;
  serviceRadiusM: number | null;
  tierPricing: Prisma.JsonValue | null;
};

function serviceLocation(value: unknown): { latitude: number; longitude: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const recordValue = value as Record<string, unknown>;
  const nested = recordValue.serviceLocation;
  const location = nested && typeof nested === "object" && !Array.isArray(nested) ? nested as Record<string, unknown> : recordValue;
  const latitude = typeof location.latitude === "number" ? location.latitude : null;
  const longitude = typeof location.longitude === "number" ? location.longitude : null;
  return latitude !== null && longitude !== null && Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
}

function distanceM(first: { latitude: number; longitude: number }, second: { latitude: number; longitude: number }) {
  const radians = (value: number) => value * Math.PI / 180;
  const latitudeDelta = radians(second.latitude - first.latitude);
  const longitudeDelta = radians(second.longitude - first.longitude);
  const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(first.latitude)) * Math.cos(radians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** 地址自带的坐标（手机定位或按地区估算）；没有就返回 undefined，由调用方按区名估算。 */
function addressLocation(address: { latitude: number | null; longitude: number | null } | null | undefined): { latitude: number; longitude: number } | undefined {
  return address && typeof address.latitude === "number" && typeof address.longitude === "number" ? { latitude: address.latitude, longitude: address.longitude } : undefined;
}
function locationModeOf(address: { latitude: number | null; locationSource?: string | null } | null | undefined): string {
  return address && typeof address.latitude === "number" ? (address.locationSource === "DEVICE" ? "ADDRESS_DEVICE" : "ADDRESS_ESTIMATE") : "DISTRICT_CENTER_ESTIMATE";
}

function providerOffer(order: { ownerId: string; serviceType: string; district: string | null; serviceAddressSnapshot?: Prisma.JsonValue | null; pet: { species: string }; pricingSnapshot: Prisma.JsonValue | null; requestParsed: Prisma.JsonValue | null }, provider: ProviderProfileForMatching) {
  if (!provider.userId || provider.serviceTypes.length && !providerCoversService(provider.serviceTypes, order.serviceType)) return null;
  if (provider.species.length && !providerCoversSpecies(provider.species, order.pet.species)) return null;
  if (!providerServesArea(provider.districts, order)) return null;
  const location = serviceLocation(order.pricingSnapshot) ?? serviceLocation(order.requestParsed);
  if (!location || provider.latitude === null || provider.longitude === null || provider.serviceRadiusM === null) {
    // Older demo orders can lack coordinates. Keep them discoverable after
    // the district/species checks; the exact quote is resolved on acceptance.
    return { distanceM: null, quoteCents: null };
  }
  const distance = Math.round(distanceM(location, { latitude: provider.latitude, longitude: provider.longitude }));
  if (distance > provider.serviceRadiusM) return null;
  try { return { distanceM: distance, quoteCents: calculateDistanceTierQuote(distance, providerPriceTiers(provider.tierPricing)).priceCents }; }
  catch { return null; }
}

/**
 * Returns the task inbox for one approved sitter. Unassigned PROVIDER_PENDING
 * orders are offers; orders already bound to this profile are the sitter's
 * active/history records. The page consumes this domain result instead of
 * reading another module's tables directly.
 */
export async function listProviderTaskOffers(providerUserId: string, db: Db = defaultPrisma) {
  const profile = await db.providerProfile.findFirst({
    where: { userId: providerUserId },
    select: { id: true, userId: true, status: true, isListed: true, serviceTypes: true, species: true, districts: true, latitude: true, longitude: true, serviceRadiusM: true, tierPricing: true },
  });
  if (!profile || profile.status !== "approved" || !profile.isListed) return { profile, recommended: [], accepted: [], history: [] };
  const { activeIds: activeProfileIds } = await filterActiveIds("providers", [profile.id], db as unknown as Parameters<typeof filterActiveIds>[2]);
  if (!activeProfileIds.includes(profile.id)) return { profile, recommended: [], accepted: [], history: [] };
  const rawOrders = await db.order.findMany({
    where: {
      ownerId: { not: providerUserId },
      OR: [
        { providerId: null, status: "PROVIDER_PENDING" },
        { providerId: profile.id, status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"] } },
        { providerId: profile.id, status: { in: ["COMPLETED", "ARCHIVED"] } },
      ],
    },
    orderBy: { updatedAt: "asc" },
    select: { id: true, ownerId: true, status: true, updatedAt: true, providerId: true, priceCents: true, district: true, serviceAddressSnapshot: true, serviceType: true, pricingSnapshot: true, requestParsed: true, pet: { select: { name: true, species: true } } },
  });
  const { activeIds: activeOrderIds } = await filterActiveIds("orders", rawOrders.map((o) => o.id), db as unknown as Parameters<typeof filterActiveIds>[2]);
  const activeOrderSet = new Set(activeOrderIds);
  const orders = rawOrders.filter((o) => activeOrderSet.has(o.id));
  const withOffer = orders.flatMap((order) => {
    const offer = providerOffer(order, profile);
    if (!offer) return [];
    return [{ id: order.id, status: order.status, updatedAt: order.updatedAt, providerId: order.providerId,
      priceCents: order.providerId ? order.priceCents ?? offer.quoteCents : offer.quoteCents,
      distanceM: offer.distanceM, district: order.district, serviceType: order.serviceType,
      pet: order.providerId ? order.pet : { name: "待主人选择", species: order.pet.species } }];
  });
  return {
    profile,
    recommended: withOffer.filter((order) => order.status === "PROVIDER_PENDING"),
    accepted: withOffer.filter((order) => ["CONFIRMED", "IN_PROGRESS"].includes(order.status)),
    history: withOffer.filter((order) => ["COMPLETED", "ARCHIVED"].includes(order.status)).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 50),
  };
}

export async function createPlatformOrderFromConversation(sessionId: string, ownerId: string, db: Db = defaultPrisma, requestedPetId?: string) {
  return db.$transaction(async (tx) => {
    // Confirmation and retries from several tabs must observe one binding.
    // The lock also keeps request completion and its status events atomic.
    await tx.$queryRaw`SELECT "id" FROM "AgentSession" WHERE "id" = ${sessionId} FOR UPDATE`;
    const row = await tx.agentSession.findUnique({ where: { id: sessionId } });
    if (!row) throw new OrderError("NOT_FOUND", "会话不存在");
    if (row.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "无权确认该会话的需求");
    const state = conversationStateSchema.parse({ conversationId: row.id, ownerId: row.ownerId, revision: row.revision, context: row.context, petDrafts: row.petDrafts, ...(row.requestDraft ? { requestDraft: row.requestDraft } : {}), ...(row.orderId ? { orderId: row.orderId } : {}) });
    const request = requestFromState(state);
    if (row.orderId) await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${row.orderId} FOR UPDATE`;
    const existing = row.orderId ? await tx.order.findUnique({ where: { id: row.orderId } }) : null;
    if (row.orderId && (!existing || existing.ownerId !== ownerId)) throw new OrderError("FORBIDDEN", "会话绑定的订单不可访问");
    if (existing && existing.source !== OrderSource.PLATFORM_MATCHED) throw new OrderError("CONFLICT", "不能把商家自有订单改为平台撮合单");
    const confirmedPetIds = state.context.pets.filter((pet) => state.petDrafts.some((draft) => draft.confirmedPetId === pet.petId)).map((pet) => pet.petId);
    const petId = requestedPetId ?? request.known.petId ?? existing?.petId ?? (confirmedPetIds.length === 1 ? confirmedPetIds[0] : state.context.pets.length === 1 ? state.context.pets[0]?.petId : undefined);
    if (!petId) throw new OrderError("CONFLICT", "请先确认本次服务对应的宠物");
    const pet = await tx.pet.findUnique({ where: { id: petId }, select: { id: true, ownerId: true } });
    if (!pet || pet.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只能为自己的宠物建单");
    await assertManagedActive("pets", petId, "该宠物档案已归档，不能用于新订单", tx);
    if (existing) await assertManagedActive("orders", existing.id, "该订单草稿已归档，请新建对话发起新需求", tx);
    if (existing && existing.petId !== petId) throw new OrderError("CONFLICT", "本次需求已绑定另一只宠物，请重新确认服务对象");
    // 一次发布多只宠物：全部必须是这位主人的；主宠物排第一
    const requestedPetIds = Array.isArray((request.known as Record<string, unknown>).petIds) ? ((request.known as Record<string, unknown>).petIds as string[]) : [];
    const allPetIds = requestedPetIds.length ? [...new Set([petId, ...requestedPetIds])] : [];
    if (allPetIds.length) {
      const owned = await tx.pet.count({ where: { id: { in: allPetIds }, ownerId } });
      if (owned !== allPetIds.length) throw new OrderError("FORBIDDEN", "只能为自己的宠物建单");
      for (const extraPetId of allPetIds) await assertManagedActive("pets", extraPetId, "所选宠物档案已归档，不能用于新订单", tx);
    }
    // A retry after plan review returns the saved order. It must not replace
    // a protocol's input or create another order from the same session.
    if (existing && !["DRAFT", "NEEDS_INFO"].includes(existing.status)) return { order: existing, missingRequired: [] };
    const selectedAddressId = addressIdFromReference(request.known.serviceAddressRef);
    const selectedAddress = selectedAddressId ? await readOwnedServiceAddress(ownerId, selectedAddressId, tx) : null;
    const district = selectedAddress?.district ?? request.known.district;
    const serviceLocation = addressLocation(selectedAddress) ?? (district ? areaCentre(district) : undefined);
    const locationMode = locationModeOf(selectedAddress);
    const known = { ...request.known, petId, ...(allPetIds.length >= 2 ? { petIds: allPetIds } : {}) };
    if (allPetIds.length < 2) delete (known as Record<string, unknown>).petIds;
    if (selectedAddress) known.district = selectedAddress.district;
    const missing = missingForOrder({ ...request, known }, Boolean(serviceLocation));
    // 区县取自主人选中的地址，需带来源，否则协议会因 UNSOURCED_REQUEST_FIELD 无法确认
    const sourceSpans = selectedAddress ? [...request.sourceSpans.filter((span) => span.field !== "district"), { field: "district", text: selectedAddress.district, source: "owner_message" as const }] : request.sourceSpans;
    const snapshot = parsedRequestSchema.parse({ ...request, known, sourceSpans, missingRequired: missing });
    const pricingSnapshot: Record<string, unknown> = { ...record(existing?.pricingSnapshot), ...(serviceLocation ? { serviceLocation, locationMode } : {}) };
    // Completing a request invalidates its old derived quote, not the care
    // details and provenance the owner has already saved through the form.
    delete pricingSnapshot.quoteCents;
    delete pricingSnapshot.distanceM;
    delete pricingSnapshot.tierMaxDistanceM;
    if (!serviceLocation) delete pricingSnapshot.serviceLocation;
    const addressSnapshot = selectedAddress ? { label: selectedAddress.label, country: selectedAddress.country, province: selectedAddress.province, city: selectedAddress.city, district: selectedAddress.district, detail: selectedAddress.detail } : null;
    const orderInput = { serviceType: typeof request.known.serviceType === "string" && request.known.serviceType !== "CAT_HOME_VISIT" ? request.known.serviceType : "PET_HOME_VISIT", district: district ?? null, addressRef: request.known.serviceAddressRef ?? null, serviceAddressSnapshot: addressSnapshot ? addressSnapshot as Prisma.InputJsonValue : Prisma.JsonNull, requestRaw: JSON.stringify(snapshot), requestParsed: snapshot as Prisma.InputJsonValue, pricingSnapshot: Object.keys(pricingSnapshot).length ? pricingSnapshot as Prisma.InputJsonValue : Prisma.JsonNull, priceCents: null };
    let order;
    if (existing) {
      const savedRequest = parsedRequestSchema.safeParse(existing.requestParsed);
      if (!savedRequest.success || JSON.stringify(savedRequest.data) !== JSON.stringify(snapshot)) {
        order = await tx.order.update({ where: { id: existing.id }, data: orderInput });
        await appendOrderEvent({ orderId: order.id, actorId: ownerId, eventType: "REQUEST_UPDATED", payload: { conversationId: sessionId, revision: state.revision, missingRequired: missing }, idempotencyKey: `conversation-request:${sessionId}:${state.revision}` }, tx);
      } else order = existing;
    } else {
      order = await createOrder({ ownerId, petId, source: OrderSource.PLATFORM_MATCHED, ...orderInput, district, priceCents: undefined, pricingSnapshot: serviceLocation ? { serviceLocation, locationMode } : undefined,
        serviceAddressSnapshot: addressSnapshot ?? undefined }, tx);
      await tx.agentSession.update({ where: { id: sessionId }, data: { orderId: order.id, revision: { increment: 1 } } });
      await appendOrderEvent({ orderId: order.id, actorId: ownerId, eventType: "REQUEST_CONFIRMED", payload: { conversationId: sessionId, revision: state.revision, missingRequired: missing }, idempotencyKey: `conversation-order:${sessionId}:created` }, tx);
    }
    if (order.status === "DRAFT") order = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `conversation-order:${sessionId}:needs-info` }, tx);
    if (missing.length === 0 && order.status === "NEEDS_INFO") order = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `conversation-order:${sessionId}:plan-review` }, tx);
    return { order, missingRequired: missing };
  });
}

/** Owner-selected private address for a not-yet-confirmed platform order.
 * The address book can later change; this order keeps the selection snapshot. */
export async function selectProductOrderAddress(orderId: string, ownerId: string, addressId: string, db: typeof defaultPrisma = defaultPrisma) {
  const selected = await readOwnedServiceAddress(ownerId, addressId, db);
  const reference = addressReference(selected.id);
  const addressSnapshot = { label: selected.label, city: selected.city, district: selected.district, detail: selected.detail };
  const changed = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AgentSession" WHERE "orderId" = ${orderId} AND "ownerId" = ${ownerId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只能选择自己的订单地址");
    await assertManagedActive("orders", orderId, "该订单已归档，不能更换服务地址", tx);
    if (order.source !== OrderSource.PLATFORM_MATCHED || !["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(order.status) || order.ownerConfirmedAt) throw new OrderError("CONFLICT", "当前方案已确认，服务地址不能直接替换");
    const same = order.addressRef === reference && fingerprint(order.serviceAddressSnapshot) === fingerprint(addressSnapshot);
    if (same) return { changed: false, needsDraft: false };
    const raw = record(order.requestParsed);
    const known = { ...record(raw.known), petId: order.petId, serviceAddressRef: reference, district: selected.district };
    const fields = new Set(["serviceAddressRef", "district"]);
    const sourceSpans = [...(Array.isArray(raw.sourceSpans) ? raw.sourceSpans.filter((span) => !fields.has(String(record(span).field))) : []),
      { field: "serviceAddressRef", text: reference, source: "owner_message" },
      { field: "district", text: selected.district, source: "owner_message" }];
    const parsed = parsedRequestSchema.parse({ ...raw, requestId: order.requestId ?? `order:${orderId}`, known,
      sourceSpans, missingRequired: [], ownerQuestions: [] });
    const selectedLocation = addressLocation(selected) ?? areaCentre(selected.district) ?? areaCentre(selected.city);
    const missing = missingForOrder(parsed, Boolean(selectedLocation));
    const request = parsedRequestSchema.parse({ ...parsed, missingRequired: missing });
    const pricing: Record<string, unknown> = { ...record(order.pricingSnapshot), ...(selectedLocation ? { serviceLocation: selectedLocation } : {}), locationMode: locationModeOf(selected) };
    delete pricing.quoteCents; delete pricing.distanceM; delete pricing.tierMaxDistanceM;
    await tx.order.update({ where: { id: orderId }, data: { addressRef: reference, serviceAddressSnapshot: addressSnapshot,
      district: selected.district, requestRaw: JSON.stringify(request), requestParsed: request as Prisma.InputJsonValue,
      pricingSnapshot: pricing as Prisma.InputJsonValue, priceCents: null, ownerConfirmedAt: null } });
    if (order.providerId) {
      const candidate = (await listCandidateProviders(orderId, ownerId, tx)).find((item) => item.providerId === order.providerId);
      if (candidate) await tx.order.update({ where: { id: orderId }, data: { priceCents: candidate.quoteCents,
        pricingSnapshot: { ...pricing, quoteCents: candidate.quoteCents, distanceM: candidate.distanceM, tierMaxDistanceM: candidate.tierMaxDistanceM } } });
      else await tx.order.update({ where: { id: orderId }, data: { providerId: null, sitterId: null } });
    }
    const rows = await tx.agentSession.findMany({ where: { orderId, ownerId }, orderBy: { id: "asc" } });
    for (const row of rows) {
      const state = conversationStateSchema.parse({ conversationId: row.id, ownerId: row.ownerId, revision: row.revision,
        context: row.context, petDrafts: row.petDrafts, ...(row.requestDraft ? { requestDraft: row.requestDraft } : {}), orderId });
      const source = { field: "serviceAddressRef", text: reference, source: "owner_message" as const };
      const districtSource = { field: "district", text: selected.district, source: "owner_message" as const };
      const sources = (spans: ConversationState["context"]["sourceSpans"]) => [...spans.filter((span) => !fields.has(span.field)), source, districtSource];
      const next = conversationStateSchema.parse({ ...state, revision: state.revision + 1,
        context: { ...state.context, known: { ...state.context.known, district: selected.district, serviceAddressRef: reference },
          serviceAddressRef: reference, sourceSpans: sources(state.context.sourceSpans) },
        ...(state.requestDraft ? { requestDraft: { ...state.requestDraft,
          known: { ...state.requestDraft.known, district: selected.district, serviceAddressRef: reference },
          sourceSpans: sources(state.requestDraft.sourceSpans), missingRequired: missing, ownerQuestions: [] } } : {}),
      });
      await tx.agentSession.update({ where: { id: row.id }, data: { revision: next.revision,
        context: next.context as Prisma.InputJsonValue, requestDraft: next.requestDraft ? next.requestDraft as Prisma.InputJsonValue : Prisma.JsonNull } });
    }
    await appendOrderEvent({ orderId, actorId: ownerId, eventType: "SERVICE_ADDRESS_SELECTED",
      payload: { addressId, district: selected.district, matchingMode: "DISTRICT_CENTER_ESTIMATE" },
      idempotencyKey: `service-address:${orderId}:${addressId}:${order.updatedAt.getTime()}` }, tx);
    if (order.status === "DRAFT") await transitionOrder({ orderId, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `address:${orderId}:needs-info` }, tx);
    if (["DRAFT", "NEEDS_INFO"].includes(order.status) && missing.length === 0) await transitionOrder({ orderId, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `address:${orderId}:plan-review` }, tx);
    return { changed: true, needsDraft: missing.length === 0 };
  });
  await markServiceAddressUsed(ownerId, addressId, db);
  if (changed.changed && changed.needsDraft) await draftProductContract(orderId, ownerId, db);
  return { changed: changed.changed };
}

export async function getProductOrder(orderId: string, actorId: string, db: Db = defaultPrisma) {
  const publicOrder = await db.order.findUnique({ where: { id: orderId }, select: { id: true, ownerId: true, providerId: true, status: true, district: true, serviceType: true, pet: { select: { species: true } } } });
  if (!publicOrder) throw new OrderError("NOT_FOUND", "订单不存在");
  if (publicOrder.ownerId !== actorId && !publicOrder.providerId && publicOrder.status === "PROVIDER_PENDING") {
    const offered = (await listProviderTaskOffers(actorId, db)).recommended.some((item) => item.id === orderId);
    if (!offered) throw new OrderError("FORBIDDEN", "无权查看该订单");
    // An open task can be discovered by matching, approved sitters. The
    // owner's identity, address, budget, protocol and care details remain
    // private until the owner selects this particular provider.
    return {
      id: publicOrder.id, status: publicOrder.status, district: publicOrder.district, serviceType: publicOrder.serviceType,
      providerId: null, priceCents: null, viewerRole: "provider" as const,
      pet: { name: "待主人选择", species: publicOrder.pet.species },
      requestRaw: null, requestParsed: null, addressRef: null, serviceAddressSnapshot: null, serviceAddress: null, pricingSnapshot: null,
      contracts: [], visitsV13: [], eventsV13: [], reportsV13: [], agentSessions: [],
      contractReview: { details: {}, budgetCents: null, quoteCents: null, providerId: null, current: null,
        ownerConfirmed: false, providerConfirmed: false, canOwnerConfirm: false, canProviderConfirm: false,
        blockingReasons: ["等待主人选择服务方后查看并确认照护方案。"], cancellationProposal: null, conflicts: [], resolutionEventIds: [] },
    };
  }
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: { select: { id: true, name: true, species: true, profile: true } }, contracts: { orderBy: { version: "desc" } }, visitsV13: { include: { tasks: { orderBy: { sequenceNo: "asc" }, include: { evidences: true, issues: true, verifications: { orderBy: { version: "desc" } } } } }, orderBy: { createdAt: "asc" } }, eventsV13: { orderBy: { createdAt: "asc" }, select: { id: true, actorId: true, eventType: true, payload: true, createdAt: true } }, complaints: { select: { id: true, complaintNo: true, status: true, createdAt: true, closedAt: true, refundState: true, refundCents: true }, orderBy: { createdAt: "asc" } }, owner: { select: { displayName: true } }, provider: { select: { businessName: true, type: true, userId: true } }, reportsV13: { orderBy: { version: "desc" }, take: 1 }, agentSessions: { where: { ownerId: actorId }, select: { id: true } } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  const isOwner = order.ownerId === actorId;
  const isProvider = Boolean(order.providerId && await db.providerProfile.findFirst({ where: { id: order.providerId, userId: actorId, status: "approved" }, select: { id: true } }));
  if (!isOwner && !isProvider) throw new OrderError("FORBIDDEN", "无权查看该订单");
  const review = contractReview(await readReviewOrder(orderId, actorId, db));
  const providerHasAccepted = ["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(order.status);
  if (isProvider && providerHasAccepted) await db.auditLog.create({ data: { actorId, action: "read_order_address", resourceType: "Order", resourceId: order.id, metadata: { orderId: order.id } } });
  const activeVisits = order.visitsV13.map(visit => ({ ...visit, tasks: visit.tasks.map(task => ({ ...task, withdrawnEvidences: task.evidences.filter(item => item.withdrawnAt), evidences: task.evidences.filter(item => !item.withdrawnAt) })) }));
  const visits = isOwner ? activeVisits : order.status === "DRAFT" ? [] : activeVisits.map((visit) => ({
    ...visit,
    tasks: visit.tasks.map((task) => ({
      ...task,
      verificationQuestions: Array.isArray(task.verificationQuestions)
        ? task.verificationQuestions.flatMap((question) => {
          const parsed = publicVerificationQuestionSchema.safeParse(question);
          return parsed.success ? [parsed.data] : [];
        })
        : [],
      withdrawnEvidences: task.withdrawnEvidences.map(evidence => ({ id: evidence.id, evidenceRole: evidence.evidenceRole, sourceState: evidence.sourceState, receivedAt: evidence.receivedAt, withdrawnAt: evidence.withdrawnAt, withdrawalReason: evidence.withdrawalReason })),
      evidences: task.evidences.map((evidence) => ({ id: evidence.id, evidenceRole: evidence.evidenceRole, sourceState: evidence.sourceState, duplicateFlag: evidence.duplicateFlag, receivedAt: evidence.receivedAt, capturedAt: evidence.capturedAt, capturedAtSource: evidence.capturedAtSource })),
      verifications: task.verifications.map((verification) => ({ id: verification.id, version: verification.version, fulfillmentState: verification.fulfillmentState, reason: verification.reason, ruleFindings: verification.ruleFindings, createdAt: verification.createdAt })),
      issues: task.issues.map((issue) => ({ id: issue.id, type: issue.type, status: issue.status, reason: issue.reason, resubmissionCount: issue.resubmissionCount, createdAt: issue.createdAt, taskId: task.id })),
    })),
  }));
  const addressData = record(order.serviceAddressSnapshot);
  const serviceAddress = typeof addressData.detail === "string" && typeof addressData.district === "string"
    ? { label: String(addressData.label ?? "服务地址"), city: String(addressData.city ?? "北京市"), district: addressData.district, detail: addressData.detail }
    : null;
  const walletPayment = await getOrderPayment(order.id, db);
  const payment = isOwner ? walletPayment : { paid: walletPayment.paid, simulated: walletPayment.simulated, amountCents: walletPayment.amountCents, paidAt: walletPayment.paidAt };
  return { ...order, eventsV13: order.eventsV13.map(event => ({ ...event, actorType: record(event.payload).actorType === "ADMIN" ? "ADMIN" : event.actorId === order.ownerId ? "OWNER" : event.actorId === order.provider?.userId ? "PROVIDER" : /ADMIN|COMPLAINT_(ANSWERED|REFUND_EXECUTED|ACCEPTED)/.test(event.eventType) ? "ADMIN" : "SYSTEM" })), ...(payment ? { payment } : {}), viewerRole: isOwner ? "owner" as const : "provider" as const,
    pet: isOwner ? order.pet : { id: order.pet.id, name: order.pet.name, species: order.pet.species },
    requestRaw: isOwner ? order.requestRaw : null, requestParsed: isOwner ? order.requestParsed : null,
    addressRef: isOwner || providerHasAccepted ? order.addressRef : null,
    serviceAddressSnapshot: null,
    serviceAddress: isOwner || providerHasAccepted ? serviceAddress : null,
    pricingSnapshot: isOwner ? order.pricingSnapshot : { quoteCents: review.quoteCents },
    contracts: isOwner ? order.contracts : [], visitsV13: visits,
    contractReview: isOwner ? review : providerContractReview(review) };
}

const OWNER_ORDER_GROUPS: Record<"ACTIVE" | "ACCEPTANCE_PENDING" | "COMPLETED" | "CANCELLED", readonly OrderStatusV13[]> = {
  ACTIVE: ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED"],
  ACCEPTANCE_PENDING: ["ACCEPTANCE_PENDING"],
  COMPLETED: ["COMPLETED", "ARCHIVED"],
  CANCELLED: ["CANCELLED"],
};

export type OwnerOrderFilter = keyof typeof OWNER_ORDER_GROUPS | OrderStatusV13;

function ownerOrderStatuses(filter?: OwnerOrderFilter): readonly OrderStatusV13[] | undefined {
  if (!filter) return undefined;
  if (filter in OWNER_ORDER_GROUPS) return OWNER_ORDER_GROUPS[filter as keyof typeof OWNER_ORDER_GROUPS];
  return [filter as OrderStatusV13];
}

/** List only orders owned by the current主人, with a stable page boundary. */
export async function listOwnerOrders(input: { ownerId: string; filter?: OwnerOrderFilter; page: number; pageSize: number; hidden?: boolean; search?: string }, db: Db = defaultPrisma) {
  const statuses = ownerOrderStatuses(input.filter);
  const archivedRows = !input.hidden
    ? await db.managedRecordState.findMany({
      where: { resource: "orders", OR: [{ archivedAt: { not: null } }, { disabledAt: { not: null } }] },
      select: { recordId: true },
    })
    : [];
  const archivedIds = archivedRows.map((row) => row.recordId);
  const where: Prisma.OrderWhereInput = { ownerId: input.ownerId, ...(archivedIds.length ? { id: { notIn: archivedIds } } : {}), ...(statuses ? { status: { in: [...statuses] } } : {}), viewPreferences: input.hidden ? { some: { userId: input.ownerId, hiddenAt: { not: null } } } : { none: { userId: input.ownerId, hiddenAt: { not: null } } }, ...(input.search?.trim() ? { OR: [{ id: { contains: input.search.trim(), mode: "insensitive" } }, { pet: { name: { contains: input.search.trim(), mode: "insensitive" } } }] } : {}) };
  const [total, orders] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        source: true,
        status: true,
        serviceType: true,
        district: true,
        priceCents: true,
        createdAt: true,
        updatedAt: true,
        providerId: true,
        provider: { select: { businessName: true, type: true } },
        pet: { select: { id: true, name: true, species: true } },
        visitsV13: { select: { plannedStart: true, plannedEnd: true }, orderBy: { createdAt: "asc" }, take: 1 },
        walletEntries: { where: { kind: "ORDER_PAYMENT" }, select: { kind: true, amountCents: true, createdAt: true } },
        reportsV13: { select: { id: true, status: true }, orderBy: { version: "desc" }, take: 1 },
      },
    }),
  ]);
  return { orders, pagination: { page: input.page, pageSize: input.pageSize, total, pageCount: Math.max(1, Math.ceil(total / input.pageSize)) } };
}


export async function rateProductOrder(input: { orderId: string; actorId: string; kind: "plan" | "service"; score: number; sessionId?: string }, db: Db = defaultPrisma) {
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) throw new OrderError("CONFLICT", "评分必须是 1 到 5 分");
  const order = await db.order.findUnique({ where: { id: input.orderId }, include: { contracts: { orderBy: { version: "desc" }, take: 1 } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== input.actorId) throw new OrderError("FORBIDDEN", "只有宠主可以评分");
  if (input.kind === "service" && order.status !== "COMPLETED") throw new OrderError("CONFLICT", "服务完成后才能评分");
  const contract = order.contracts[0];
  if (input.kind === "plan") {
    if (!contract?.approvedByOwnerAt || !input.sessionId) throw new OrderError("CONFLICT", "需要已确认协议和对应会话才能评分");
    const session = await db.agentSession.findFirst({ where: { id: input.sessionId, ownerId: input.actorId, orderId: input.orderId }, select: { id: true } });
    if (!session) throw new OrderError("FORBIDDEN", "会话不属于本订单");
  }
  const event = await appendOrderEvent({ orderId: input.orderId, actorId: input.actorId, eventType: input.kind === "plan" ? "PLAN_RATED" : "SERVICE_RATED", payload: { score: input.score, sessionId: input.sessionId ?? null, contractVersion: contract?.version ?? null }, idempotencyKey: `rating:${input.kind}:${input.actorId}` }, db);
  return { id: event.id, kind: input.kind, score: input.score };
}

export async function draftProductContract(orderId: string, ownerId: string, db: Db = defaultPrisma, ownerEdits?: string) {
  const order = await readReviewOrder(orderId, ownerId, db);
  if (order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有宠主可以生成协议草案");
  if (!["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) throw new OrderError("CONFLICT", "当前订单阶段不能生成协议草案");
  const baseInput = buildProductContractInput(order);
  const edits = ownerEdits?.trim();
  const existingKnown = record(baseInput.request.known);
  const existingRequirements = Array.isArray(existingKnown.specialRequirements) ? existingKnown.specialRequirements.filter((item): item is string => typeof item === "string") : [];
  const input = edits ? { ...baseInput, request: parsedRequestSchema.parse({ ...baseInput.request, known: { ...existingKnown, specialRequirements: [...existingRequirements, edits] }, sourceSpans: [...baseInput.request.sourceSpans, { field: "specialRequirements", text: edits, source: "owner_message" as const }] }) } : baseInput;
  const inputHash = reviewInputFingerprint(order);
  const result = await generateCareContract(input, undefined, { previousDraft: order.contracts[0]?.content, ownerEdits: edits });
  const saved = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const current = await readReviewOrder(orderId, ownerId, tx);
    if (!["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(current.status) || reviewInputFingerprint(current) !== inputHash || (current.contracts[0]?.version ?? 0) + 1 !== result.draft.version) throw new OrderError("CONFLICT", "订单资料或方案版本已变化，请刷新后重新生成");
    const contract = await createCareContractVersion({ orderId, actorId: ownerId, content: result.draft as unknown as Prisma.InputJsonValue, requiredEvidence: result.draft.tasks.map((task) => task.requiredEvidence), verificationQuestions: result.draft.tasks.flatMap((task) => task.verificationQuestions ?? []), contractHash: result.draft.contentHash }, tx);
    await tx.order.update({ where: { id: orderId }, data: { ownerConfirmedAt: null } });
    await appendOrderEvent({ orderId, actorId: ownerId, eventType: "CONTRACT_DRAFTED", payload: { contractId: contract.id, contractHash: contract.contractHash, contractVersion: contract.version, inputHash, mode: result.mode, ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}) }, idempotencyKey: `contract-draft:${contract.id}` }, tx);
    return contract;
  });
  return { contract: saved, draft: result.draft, mode: result.mode, fallbackReason: result.fallbackReason };
}

export async function updateProductContractDetails(orderId: string, ownerId: string, rawDetails: ContractReviewDetails, db: Db = defaultPrisma) {
  const details = contractReviewDetailsSchema.parse(rawDetails);
  for (const value of Object.values(details)) if (typeof value === "string" && sanitizeConversationText(value) !== value) throw new OrderError("CONFLICT", "照护资料中请勿填写电话、详细地址或门锁密码；应急方案只填写联系路径和处理安排");
  const changed = await db.$transaction(async (tx) => {
    // Match createPlatformOrderFromConversation's Session -> Order lock order.
    // Sorting also keeps several bound sessions from locking each other out.
    await tx.$queryRaw`SELECT "id" FROM "AgentSession" WHERE "orderId" = ${orderId} AND "ownerId" = ${ownerId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await readReviewOrder(orderId, ownerId, tx);
    if (order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有宠主可以补充本次照护资料");
    await assertManagedActive("orders", orderId, "该订单已归档，不能修改照护资料", tx);
    const currentDetails = reviewDetails(order);
    const merged = contractReviewDetailsSchema.parse({ ...currentDetails, ...details });
    const unchanged = fingerprint(currentDetails) === fingerprint(merged) && order.contracts.length > 0;
    if (!["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) {
      if (unchanged) return false;
      throw new OrderError("CONFLICT", "生效后不能修改本次照护资料，请保留原协议版本");
    }
    await syncBoundConversationCore(tx, orderId, ownerId, details);
    if (unchanged) return false;
    const existingRequest = record(order.requestParsed);
    const known: Record<string, unknown> = { ...record(existingRequest.known), petId: order.petId };
    const sourceSpans = Array.isArray(existingRequest.sourceSpans) ? [...existingRequest.sourceSpans] : [];
    for (const field of requestCoreFields) {
      if (details[field] === undefined) continue;
      known[field] = details[field];
      for (let index = sourceSpans.length - 1; index >= 0; index--) if (record(sourceSpans[index]).field === field) sourceSpans.splice(index, 1);
      sourceSpans.push({ field, text: String(details[field]), source: "owner_message" });
    }
    const parsed = parsedRequestSchema.parse({ ...existingRequest, requestId: order.requestId ?? `order:${order.id}`, known, sourceSpans, missingRequired: [], ownerQuestions: [] });
    const missing = missingForOrder(parsed);
    const district = typeof known.district === "string" ? known.district : undefined;
    // 已选了地址的订单：保留地址的坐标（比“区中心”精确，也不依赖区名能不能查到中心点——外地的区、新区、县常常查不到，
    // 以前保存资料会把坐标丢掉，候选服务方变成 0 位）。没选地址才按区名取区中心。
    const keptLocation = record(order.pricingSnapshot).serviceLocation;
    const addressBound = Boolean(addressIdFromReference(order.addressRef)) && keptLocation && typeof keptLocation === "object";
    const location = addressBound ? keptLocation as { latitude: number; longitude: number } : district ? areaCentre(district) : undefined;
    const snapshot: Record<string, unknown> = { ...record(order.pricingSnapshot), contractReview: { details: merged }, ...(location ? { serviceLocation: location } : {}) };
    delete snapshot.quoteCents;
    delete snapshot.distanceM;
    delete snapshot.tierMaxDistanceM;
    if (!location) delete snapshot.serviceLocation;
    await tx.order.update({ where: { id: orderId }, data: { requestParsed: { ...parsed, missingRequired: missing } as Prisma.InputJsonValue, district: district ?? null, pricingSnapshot: snapshot as Prisma.InputJsonValue, priceCents: null, ownerConfirmedAt: null } });
    if (order.providerId) {
      const candidate = (await listCandidateProviders(orderId, ownerId, tx)).find((item) => item.providerId === order.providerId);
      if (candidate) await tx.order.update({ where: { id: orderId }, data: { priceCents: candidate.quoteCents, pricingSnapshot: { ...snapshot, quoteCents: candidate.quoteCents, distanceM: candidate.distanceM, tierMaxDistanceM: candidate.tierMaxDistanceM } } });
    }
    await appendOrderEvent({ orderId, actorId: ownerId, eventType: "CONTRACT_DETAILS_UPDATED", payload: { details, requestId: parsed.requestId }, idempotencyKey: `contract-details:${fingerprint(merged)}:${order.updatedAt.getTime()}` }, tx);
    let stage = order.status;
    if (stage === "DRAFT") { await transitionOrder({ orderId, actorId: ownerId, nextStatus: "NEEDS_INFO", idempotencyKey: `details:${orderId}:needs-info` }, tx); stage = "NEEDS_INFO"; }
    if (stage === "NEEDS_INFO" && missing.length === 0) await transitionOrder({ orderId, actorId: ownerId, nextStatus: "PLAN_REVIEW", idempotencyKey: `details:${orderId}:plan-review` }, tx);
    return true;
  });
  if (!changed) {
    const current = await readReviewOrder(orderId, ownerId, db);
    const last = current.contracts[0]!;
    const recorded = current.eventsV13.find((event) => event.eventType === "CONTRACT_DRAFTED" && record(event.payload).contractId === last.id && record(event.payload).inputHash === reviewInputFingerprint(current));
    if (recorded) return { contract: last, draft: last.content };
  }
  return draftProductContract(orderId, ownerId, db);
}

export async function approveProductContract(contractId: string, ownerId: string, db: Db = defaultPrisma, rawConsent?: ContractConsent, expectedOrderId?: string) {
  if (!rawConsent) throw new OrderError("CONFLICT", "请明确确认当前方案版本、后端报价和取消条款");
  const consent = contractConsentSchema.parse(rawConsent);
  return db.$transaction(async (tx) => {
    const selected = await tx.careContractV13.findUnique({ where: { id: contractId }, select: { orderId: true } });
    if (!selected) throw new OrderError("NOT_FOUND", "协议版本不存在");
    if (consent.contractId !== contractId || expectedOrderId && expectedOrderId !== selected.orderId) throw new OrderError("CONFLICT", "协议不属于当前订单");
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${selected.orderId} FOR UPDATE`;
    const full = await readReviewOrder(selected.orderId, ownerId, tx);
    let order = await tx.order.findUniqueOrThrow({ where: { id: selected.orderId } });
    if (order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有宠主可以确认协议");
    await assertManagedActive("orders", order.id, "该订单已归档，不能确认协议", tx);
    await assertManagedActive("contracts", contractId, "该照护协议草稿已归档，不能确认", tx);
    const { contract: current, review } = assertCurrentConsent(full, consent);
    if (review.ownerConfirmed) return { contract: current, order };
    if (!["PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) throw new OrderError("CONFLICT", "当前订单阶段不能确认新的协议");
    const confirmedAt = new Date();
    const contract = await tx.careContractV13.update({ where: { id: contractId }, data: { approvalStatus: "OWNER_CONFIRMED", approvedByOwnerAt: confirmedAt } });
    order = await tx.order.update({ where: { id: order.id }, data: { ownerConfirmedAt: confirmedAt } });
    await appendOrderEvent({ orderId: order.id, actorId: ownerId, eventType: "CONTRACT_OWNER_CONFIRMED", payload: makeConsentPayload(full, consent), idempotencyKey: `contract-owner:${contract.id}` }, tx);
    if (order.status === "PLAN_REVIEW") order = await transitionOrder({ orderId: order.id, actorId: ownerId, nextStatus: "PROVIDER_PENDING", idempotencyKey: `contract-approved:${contract.id}:provider-pending` }, tx);
    return { contract, order };
  });
}

export async function selectProductProvider(orderId: string, ownerId: string, providerId: string, db: Db = defaultPrisma) {
  const changed = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
    if (order.ownerId !== ownerId) throw new OrderError("FORBIDDEN", "只有宠主可以选择服务方");
    await assertManagedActive("orders", orderId, "该订单已归档，不能选择服务方", tx);
    await assertManagedActive("providers", providerId, "该服务方已归档或停用，不能选择", tx);
    if (!["PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) throw new OrderError("CONFLICT", "请先补齐需求，再选择服务方");
    if (order.source === "MERCHANT_OWNED" && order.providerId !== providerId) throw new OrderError("CONFLICT", "商家自有单不能未经授权更换绑定商家");
    const candidate = (await listCandidateProviders(orderId, ownerId, tx)).find((item) => item.providerId === providerId);
    if (!candidate) throw new OrderError("CONFLICT", "该服务方不在本次可接单范围内");
    const quote = { priceCents: candidate.quoteCents, tierMaxDistanceM: candidate.tierMaxDistanceM };
    const provider = await tx.providerProfile.findUnique({ where: { id: providerId }, select: { userId: true } });
    if (!provider?.userId) throw new OrderError("FORBIDDEN", "该服务方没有在线接单账号");
    if (order.providerId === providerId && record(order.pricingSnapshot).quoteCents === quote.priceCents && order.priceCents === quote.priceCents) return false;
    await tx.order.update({ where: { id: orderId }, data: { providerId, sitterId: provider.userId, priceCents: quote.priceCents, ownerConfirmedAt: null, pricingSnapshot: { ...record(order.pricingSnapshot), distanceM: candidate.distanceM, serviceRadiusM: candidate.serviceRadiusM, quoteCents: quote.priceCents, tierMaxDistanceM: quote.tierMaxDistanceM } } });
    await appendOrderEvent({ orderId, actorId: ownerId, eventType: "PROVIDER_SELECTED", payload: { providerId, quoteCents: quote.priceCents, distanceM: candidate.distanceM }, idempotencyKey: `provider-selection:${providerId}:${quote.priceCents}:${order.updatedAt.getTime()}` }, tx);
    return true;
  });
  const current = await readReviewOrder(orderId, ownerId, db);
  const latest = current.contracts[0];
  const matches = latest && current.eventsV13.some((event) => event.eventType === "CONTRACT_DRAFTED" && record(event.payload).contractId === latest.id && record(event.payload).inputHash === reviewInputFingerprint(current));
  if (changed || !matches) await draftProductContract(orderId, ownerId, db);
  return db.order.findUniqueOrThrow({ where: { id: orderId } });
}

export async function providerAcceptProductOrder(orderId: string, providerUserId: string, db: Db = defaultPrisma, rawConsent?: ContractConsent) {
  if (!rawConsent) throw new OrderError("CONFLICT", "请明确确认主人已确认的同一方案、后端报价和取消条款");
  const consent = contractConsentSchema.parse(rawConsent);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await readReviewOrder(orderId, providerUserId, tx);
    if (!(order.provider?.userId === providerUserId && order.provider.status === "approved" && order.provider.isListed)) throw new OrderError("FORBIDDEN", "只有被指定的服务方可以接单");
    await assertManagedActive("orders", orderId, "该订单已归档，不能接单", tx);
    if (order.providerId) await assertManagedActive("providers", order.providerId, "当前服务方档案已归档或停用，暂不可接单", tx);
    const { contract, review } = assertCurrentConsent(order, consent);
    await assertManagedActive("contracts", contract.id, "该照护协议草稿已归档，不能接单生效", tx);
    if (!review.ownerConfirmed) throw new OrderError("CONFLICT", "主人尚未确认当前版本及当前报价");
    if (review.providerConfirmed) return acceptOrderByProvider({ orderId, providerUserId, quoteCents: consent.quoteCents, idempotencyKey: `provider-accept:${orderId}` }, tx);
    if (order.status !== "PROVIDER_PENDING" || contract.approvalStatus !== "OWNER_CONFIRMED") throw new OrderError("CONFLICT", "当前订单阶段不能接单");
    await tx.careContractV13.update({ where: { id: contract.id }, data: { approvalStatus: "ACTIVE" } });
    await appendOrderEvent({ orderId, actorId: providerUserId, eventType: "CONTRACT_PROVIDER_CONFIRMED", payload: makeConsentPayload(order, consent), idempotencyKey: `contract-provider:${contract.id}` }, tx);
    return acceptOrderByProvider({ orderId, providerUserId, quoteCents: consent.quoteCents, idempotencyKey: `provider-accept:${orderId}` }, tx);
  });
}

export async function createMerchantOrder(input: { merchantUserId: string; ownerId: string; petId: string; providerId: string; district?: string; requestRaw?: string; requestParsed?: Prisma.InputJsonValue }, db: Db = defaultPrisma) {
  if (input.merchantUserId === input.ownerId) throw new OrderError("FORBIDDEN", "商家不能代替宠主成为自有单的责任主体");
  const provider = await db.providerProfile.findFirst({ where: { id: input.providerId, userId: input.merchantUserId, type: "business", status: "approved", isListed: true }, select: { id: true } });
  if (!provider) throw new OrderError("FORBIDDEN", "只有绑定商家账号可以创建自有单");
  const districtCentre = input.district ? areaCentre(input.district) : undefined;
  return createOrder({ ownerId: input.ownerId, petId: input.petId, providerId: input.providerId, district: input.district, requestRaw: input.requestRaw, requestParsed: input.requestParsed, pricingSnapshot: districtCentre ? { serviceLocation: districtCentre } : undefined, source: OrderSource.MERCHANT_OWNED }, db);
}
