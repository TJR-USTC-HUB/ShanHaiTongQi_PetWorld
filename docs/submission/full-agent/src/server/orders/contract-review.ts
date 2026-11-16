import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { isHomeVisitService } from "@/lib/contracts/service-type";
import { careContractInputSchema, parsedRequestSchema, personalizedCareContractSchema, carePetSnapshotSchema } from "@/lib/contracts";
import { contractReviewDetailsSchema, type ContractConsent } from "@/lib/contracts/contract-review";
import { hashCareContract } from "@/server/ai/care-contract";
import { prisma } from "@/server/db";
import { OrderError } from "./state-machine";

export type ReviewDb = typeof prisma | Prisma.TransactionClient;
export type ReviewOrder = Prisma.OrderGetPayload<{ include: { pet: true; provider: true; contracts: true; eventsV13: true } }> & {
  /** 同一订单里的其他宠物（请求里的 petIds 去掉主宠物），按主人发布时的顺序 */
  extraPets?: Array<Prisma.PetGetPayload<Record<string, never>>>;
};
const codes = ["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "BATH", "GROOM", "TRIM", "WALK", "CHECKOUT"] as const;
const careFields = ["vaccinationStatus", "waterType", "suppliesLocation", "emergencyPlan"] as const;
export function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
export function fingerprint(value: unknown): string {
  const canonical = (item: unknown): string => Array.isArray(item) ? `[${item.map(canonical).join(",")}]` : item && typeof item === "object" ? `{${Object.entries(item).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${JSON.stringify(key)}:${canonical(value)}`).join(",")}}` : JSON.stringify(item) ?? "null";
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export async function readReviewOrder(orderId: string, actorId: string, db: ReviewDb = prisma): Promise<ReviewOrder> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { pet: true, provider: true, contracts: { orderBy: { version: "desc" } }, eventsV13: { orderBy: { createdAt: "asc" } } } });
  if (!order) throw new OrderError("NOT_FOUND", "订单不存在");
  if (order.ownerId !== actorId && !(order.provider?.userId === actorId && order.provider.status === "approved")) throw new OrderError("FORBIDDEN", "无权查看该订单");
  // 一次发布多只宠物：请求里的 petIds 去掉主宠物，其余宠物必须是这位主人的
  const known = record(record(order.requestParsed).known);
  const extraIds = Array.isArray(known.petIds) ? known.petIds.filter((id): id is string => typeof id === "string" && id !== order.petId) : [];
  if (!extraIds.length) return order;
  const pets = await db.pet.findMany({ where: { id: { in: extraIds }, ownerId: order.ownerId } });
  return { ...order, extraPets: extraIds.flatMap((id) => pets.find((pet) => pet.id === id) ?? []) };
}

export function reviewDetails(order: ReviewOrder) {
  const parsed = contractReviewDetailsSchema.safeParse(record(record(order.pricingSnapshot).contractReview).details);
  return parsed.success ? parsed.data : {};
}

export function quoteCents(order: ReviewOrder): number | null {
  const quote = record(order.pricingSnapshot).quoteCents;
  return order.providerId && typeof quote === "number" && Number.isInteger(quote) && quote >= 0 && quote === order.priceCents ? quote : null;
}

export function reviewInputFingerprint(order: ReviewOrder) {
  return fingerprint({ petId: order.petId, petProfile: order.pet.profile, extraPets: order.extraPets?.map((pet) => ({ id: pet.id, profile: pet.profile })), requestParsed: order.requestParsed, providerId: order.providerId, providerServiceTypes: order.provider?.serviceTypes, quoteCents: quoteCents(order), details: reviewDetails(order) });
}

export function buildProductContractInput(order: ReviewOrder) {
  const profile = record(order.pet.profile);
  const details = reviewDetails(order);
  const requestId = order.requestId ?? `order:${order.id}`;
  const raw = record(order.requestParsed);
  const known = { ...record(raw.known), petId: order.petId };
  const sourceSpans = Array.isArray(raw.sourceSpans) ? [...raw.sourceSpans] : [];
  if (!sourceSpans.some((span) => record(span).field === "petId")) sourceSpans.push({ field: "petId", text: "本订单引用主人已授权的宠物档案", source: "pet_profile" });
  const request = parsedRequestSchema.parse({ ...raw, requestId, known, missingRequired: [], ownerQuestions: [], sourceSpans });
  const petSnapshot = (row: { id: string; name: string; species: string; profile: unknown }) => {
    const data = record(row.profile);
    return carePetSnapshotSchema.parse({ petId: row.id, name: row.name, species: row.species,
      ...Object.fromEntries(["color", "personality", "diet", "taboos", "healthNotes", "careNotes", "breed"].filter((field) => typeof data[field] === "string").map((field) => [field, data[field]])),
      ...(typeof data.catCount === "number" ? { catCount: data.catCount } : {}),
      ...(data.feeding && typeof data.feeding === "object" ? { feeding: data.feeding } : {}),
    });
  };
  const pet = petSnapshot(order.pet);
  const extraPets = (order.extraPets ?? []).map(petSnapshot);
  const sourced = (field: string, value: string, kind: "request" | "pet_profile" = "request") => ({ value, source: { kind, field, text: value, recordId: kind === "request" ? requestId : pet.petId } });
  const careDetails = Object.fromEntries(careFields.flatMap((field) => typeof details[field] === "string" ? [[field, sourced(field, details[field])]] : typeof profile[field] === "string" ? [[field, sourced(field, profile[field], "pet_profile")]] : []));
  const offeredPriceCents = quoteCents(order);
  return careContractInputSchema.parse({
    order: { orderId: order.id, source: order.source, ownerId: order.ownerId, petId: order.petId, status: order.status, serviceType: isHomeVisitService(order.serviceType) ? order.serviceType : "PET_HOME_VISIT", ...(order.providerId ? { providerId: order.providerId } : {}), ...(order.district ? { district: order.district } : {}), ...(order.contracts[0] ? { contractVersion: order.contracts[0].version } : {}) },
    nextVersion: (order.contracts[0]?.version ?? 0) + 1, pet, ...(extraPets.length ? { extraPets } : {}), request, careDetails,
    ...(details.cancellationTerms ? { ownerCancellationTerms: sourced("cancellationTerms", details.cancellationTerms) } : {}),
    ...(details.foodBrand || details.feedingAmountG !== undefined ? { feedingOverride: {
      ...(details.foodBrand ? { foodBrand: sourced("foodBrand", details.foodBrand) } : {}),
      ...(details.feedingAmountG !== undefined ? { amountG: { value: details.feedingAmountG, source: { kind: "request", field: "feedingAmountG", text: String(details.feedingAmountG), recordId: requestId } } } : {}),
    } } : {}),
    ...(order.provider ? { provider: { providerId: order.provider.id, serviceTypes: order.provider.serviceTypes.filter((value) => isHomeVisitService(value)), taskCodes: codes, ...(offeredPriceCents !== null ? { quoteCents: offeredPriceCents, pricingTerms: `后端距离阶梯报价 ${offeredPriceCents} 分，须双方明确确认。` } : {}) } } : {}),
    taskPreferences: [], historyOmissions: [],
  });
}

export function consentPayloadMatches(payload: unknown, contract: ReviewOrder["contracts"][number], quote: number | null, terms: string | undefined) {
  const data = record(payload);
  return data.contractId === contract.id && data.contractHash === contract.contractHash && data.contractVersion === contract.version && data.quoteCents === quote && data.cancellationTerms === terms && data.acceptQuote === true && data.acceptCancellationTerms === true;
}

export function contractReview(order: ReviewOrder) {
  const latest = order.contracts[0];
  const details = reviewDetails(order);
  const offered = quoteCents(order);
  const known = record(record(order.requestParsed).known);
  const budget = typeof known.budgetCents === "number" ? known.budgetCents : null;
  const proposal = details.cancellationTerms;
  const parsed = latest ? personalizedCareContractSchema.safeParse(latest.content) : undefined;
  const draft = parsed?.success ? parsed.data : undefined;
  const blockingReasons: string[] = [];
  if (!latest || !draft) blockingReasons.push("请先补齐资料并生成有效的照护方案。");
  if (!order.provider || order.provider.status !== "approved" || !order.provider.isListed) blockingReasons.push("请选择可接单的已审核服务方。");
  if (offered === null) blockingReasons.push("请先由后端计算当前服务方报价。");
  if (budget === null) blockingReasons.push("请填写主人预算，预算不会自动改为服务方报价。");
  if (!proposal) blockingReasons.push("请填写主人提出的取消条款，稍后由服务方明确接受。");
  if (draft && latest) {
    if (draft.contentHash !== latest.contractHash || draft.contentHash !== hashCareContract(draft) || draft.version !== latest.version || draft.orderId !== order.id) blockingReasons.push("方案版本或内容校验不一致，请重新生成。");
    if (offered !== null && draft.pricing.offeredPriceCents !== offered) blockingReasons.push("服务方报价已变化，请重新生成并确认当前版本。");
    if (proposal && draft.commercialTerms?.ownerCancellationTerms !== proposal) blockingReasons.push("取消条款提案已变化，请重新生成并确认当前版本。");
    if (latest.approvalStatus !== "ACTIVE" && !order.eventsV13.some((event) => event.eventType === "CONTRACT_DRAFTED" && record(event.payload).contractId === latest.id && record(event.payload).inputHash === reviewInputFingerprint(order))) blockingReasons.push("照护资料已变化，请重新生成当前方案。");
    for (const conflict of draft.conflicts) {
      // These two disagreements are resolved only by the two real consent
      // records below. They are never erased from the original proposal.
      const priceCanBeConfirmed = conflict.code === "PRICE_CONFLICT" && offered !== null && budget !== null && draft.pricing.offeredPriceCents === offered;
      const termsCanBeConfirmed = conflict.code === "MISSING_CANCELLATION_TERMS" && proposal && draft.commercialTerms?.ownerCancellationTerms === proposal && !draft.commercialTerms?.providerCancellationTerms;
      if (!priceCanBeConfirmed && !termsCanBeConfirmed) blockingReasons.push(conflict.question);
    }
  }
  const ownerEvent = latest ? order.eventsV13.find((event) => event.eventType === "CONTRACT_OWNER_CONFIRMED" && event.actorId === order.ownerId && consentPayloadMatches(event.payload, latest, offered, proposal)) : undefined;
  const providerEvent = latest ? order.eventsV13.find((event) => event.eventType === "CONTRACT_PROVIDER_CONFIRMED" && event.actorId === order.provider?.userId && consentPayloadMatches(event.payload, latest, offered, proposal)) : undefined;
  const hard = [...new Set(blockingReasons)];
  const ownerConfirmed = Boolean(ownerEvent);
  const providerConfirmed = Boolean(providerEvent);
  const plan = draft ? {
    tasks: draft.tasks.map((task) => ({ code: task.code, title: task.title, instruction: task.instruction, requiredEvidence: task.requiredEvidence, evidenceRequirements: task.evidenceRequirements, sources: task.sources, ...(task.subject ? { subject: task.subject } : {}), ...(task.checks ? { checks: task.checks.map(({ id, capability, params, explanation }) => ({ id, capability, params, explanation })) } : {}), verificationQuestions: (task.verificationQuestions ?? []).map(({ id, prompt, kind, options }) => ({ id, prompt, kind, ...(options ? { options } : {}) })) })),
    specialRequirements: draft.specialInstructions.map(({ id, text, sources }) => ({ id, text, sources })),
    prohibitions: (draft.prohibitions ?? []).map(({ id, text, sources }) => ({ id, text, sources })),
    ...(draft.pets?.length ? { pets: draft.pets } : {}),
    serviceWindow: draft.visitWindow, ...(draft.durationMinutes ? { durationMinutes: draft.durationMinutes } : {}),
  } : undefined;
  return {
    details: { ...details, ...Object.fromEntries(["serviceType", "preferredStart", "preferredEnd", "durationMinutes", "district", "budgetCents"].filter((field) => known[field] !== undefined).map((field) => [field, known[field]])) },
    budgetCents: budget, quoteCents: offered, providerId: order.providerId,
    current: latest ? { contractId: latest.id, contractHash: latest.contractHash, version: latest.version, status: latest.approvalStatus, plan } : null,
    ownerConfirmed, providerConfirmed,
    canOwnerConfirm: ["PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status) && !ownerConfirmed && hard.length === 0,
    canProviderConfirm: order.status === "PROVIDER_PENDING" && ownerConfirmed && !providerConfirmed && hard.length === 0,
    blockingReasons: hard, cancellationProposal: proposal ?? null,
    conflicts: (draft?.conflicts ?? []).map(({ code, question, fields }) => ({ code, question, fields, resolved: (code === "PRICE_CONFLICT" || code === "MISSING_CANCELLATION_TERMS") && ownerConfirmed && providerConfirmed })),
    resolutionEventIds: [ownerEvent?.id, providerEvent?.id].filter((value): value is string => Boolean(value)),
  };
}

export function assertCurrentConsent(order: ReviewOrder, consent: ContractConsent) {
  const latest = order.contracts[0];
  if (!latest || latest.id !== consent.contractId || latest.contractHash !== consent.contractHash || quoteCents(order) !== consent.quoteCents) throw new OrderError("CONFLICT", "方案或报价已变化，请刷新后确认当前版本");
  const review = contractReview(order);
  if (review.blockingReasons.length) throw new OrderError("CONFLICT", review.blockingReasons.join("；"));
  return { contract: latest, review };
}

export function makeConsentPayload(order: ReviewOrder, consent: ContractConsent) {
  return { ...consent, contractVersion: order.contracts[0]!.version, cancellationTerms: reviewDetails(order).cancellationTerms! } as Prisma.InputJsonValue;
}
