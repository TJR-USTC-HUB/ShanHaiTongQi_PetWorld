import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getPetCareContext } from "@/server/pets/world";
import { confirmCarePlan, confirmServiceReport, createBooking, createReview, createServiceReport, createServiceRequest, generateCarePlan, checkInVisit, submitVisit, transitionBooking, getBookingForUser, getServiceReportForUser, getServiceRequestForUser } from "@/server/service";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = ""; let providerId = ""; let outsiderId = ""; let petId = ""; let providerProfileId = "";
const createdRequestIds: string[] = []; const createdBookingIds: string[] = [];

beforeAll(async () => {
  const [owner, provider, outsider] = await Promise.all([
    prisma.user.create({ data: { displayName: `F4 owner ${suffix}`, phone: `f4-owner-${suffix}` } }),
    prisma.user.create({ data: { displayName: `F4 provider ${suffix}`, phone: `f4-provider-${suffix}` } }),
    prisma.user.create({ data: { displayName: `F4 outsider ${suffix}`, phone: `f4-outsider-${suffix}` } }),
  ]);
  ownerId = owner.id; providerId = provider.id; outsiderId = outsider.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug: `f4-pet-${suffix}`, name: "F4 奶糖", species: "猫", profile: { diet: "早晚各一次", address: "海淀区某小区", door: "门禁 1234", phone: "13800000000" }, publicPrefs: {} } });
  petId = pet.id;
  const profile = await prisma.providerProfile.create({ data: { userId: providerId, type: "individual", serviceTypes: ["home_feeding"], species: ["猫"], districts: ["海淀区"], priceText: "80 元/次", bio: "F4 provider", status: "approved", linkedPublicPetIds: [], isListed: true } });
  providerProfileId = profile.id;
});

describe("F4 service domain", () => {
  it("only grants caregiver context after acceptance and audits authorized sensitive reads", async () => {
    const request = await createServiceRequest({ ownerUserId: ownerId, petId, type: "home_feeding", district: "海淀区", startAt: new Date(Date.now() + 86400000), note: "按档案照护" });
    createdRequestIds.push(request.id);
    const booking = await prisma.booking.create({ data: { requestId: request.id, providerId: providerProfileId, ownerId, petId, authorizedScopes: ["pet_profile"] } });
    createdBookingIds.push(booking.id);
    expect((await getBookingForUser(booking.id, providerId)).request.note).toBeNull();
    await expect(getServiceRequestForUser(request.id, providerId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await getPetCareContext(petId, providerId, booking.id)).toBeNull();
    await prisma.booking.update({ where: { id: booking.id }, data: { status: "confirmed" } });
    const context = await getPetCareContext(petId, providerId, booking.id);
    expect(context?.profile).toEqual({ personality: null, diet: "早晚各一次", careNotes: null });
    expect(context?.profile).not.toHaveProperty("address");
    expect(await getPetCareContext(petId, outsiderId, booking.id)).toBeNull();
    await prisma.booking.update({ where: { id: booking.id }, data: { authorizedScopes: ["address"] } });
    const addressOnly = await getPetCareContext(petId, providerId, booking.id);
    expect(addressOnly?.birthApprox).toBeNull();
    expect(addressOnly?.profile.diet).toBeNull();
    expect(addressOnly?.profile.address).toBe("海淀区某小区");
    await prisma.booking.update({ where: { id: booking.id }, data: { authorizedScopes: ["pet_profile", "address", "door", "phone"] } });
    const sensitive = await getPetCareContext(petId, providerId, booking.id);
    expect(sensitive?.profile).toMatchObject({ address: "海淀区某小区", door: "门禁 1234", phone: "13800000000" });
    expect(await prisma.auditLog.count({ where: { actorId: providerId, resourceId: booking.id, action: "read_authorized_pet_context" } })).toBeGreaterThanOrEqual(1);
  });

  it("normalizes invalid source references and freezes the confirmed plan version into a booking", async () => {
    const request = await createServiceRequest({ ownerUserId: ownerId, petId, type: "home_feeding", district: "海淀区", startAt: new Date(Date.now() + 172800000) });
    createdRequestIds.push(request.id);
    const draft = await generateCarePlan(request.id, ownerId);
    await expect(confirmCarePlan(draft.id, providerId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const confirmed = await confirmCarePlan(draft.id, ownerId, [{ id: "bad-source", title: "错误出处", instruction: "不要写入错误出处", sourceRef: { kind: "care_entry", path: "note", recordId: "missing", displayLabel: "不存在" } }]);
    expect(confirmed.version).toBe(draft.version);
    expect((confirmed.tasks as Array<{ sourceRef: { kind: string } }>)[0].sourceRef.kind).toBe("general_guidance");
    const booking = await createBooking({ requestId: request.id, providerId: providerProfileId, ownerUserId: ownerId, authorizationScopes: ["pet_profile"] });
    createdBookingIds.push(booking.id);
    const repeatedBooking = await createBooking({ requestId: request.id, providerId: providerProfileId, ownerUserId: ownerId, authorizationScopes: ["pet_profile"] });
    expect(repeatedBooking.id).toBe(booking.id);
    expect(booking.carePlanId).toBe(confirmed.id);
    expect(booking.carePlanVersion).toBe(confirmed.version);
    const frozenTasks = await prisma.carePlan.findUniqueOrThrow({ where: { id: confirmed.id }, select: { tasks: true } });
    await prisma.pet.update({ where: { id: petId }, data: { profile: { diet: "改过的饮食安排", address: "海淀区某小区", door: "门禁 1234", phone: "13800000000" } } });
    expect((await prisma.carePlan.findUniqueOrThrow({ where: { id: booking.carePlanId! }, select: { tasks: true } })).tasks).toEqual(frozenTasks.tasks);
    await expect(confirmCarePlan(confirmed.id, ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("enforces booking roles, idempotent visit/report, completion event, and one owner review", async () => {
    const request = await createServiceRequest({ ownerUserId: ownerId, petId, type: "home_feeding", district: "海淀区", startAt: new Date(Date.now() + 259200000) });
    createdRequestIds.push(request.id);
    const draft = await generateCarePlan(request.id, ownerId);
    await confirmCarePlan(draft.id, ownerId);
    const booking = await createBooking({ requestId: request.id, providerId: providerProfileId, ownerUserId: ownerId });
    createdBookingIds.push(booking.id);
    await expect(transitionBooking(booking.id, ownerId, "confirmed")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await transitionBooking(booking.id, providerId, "confirmed");
    await expect(transitionBooking(booking.id, providerId, "declined")).rejects.toMatchObject({ code: "BOOKING_STATE_CONFLICT" });
    await checkInVisit(booking.id, providerId, "visit-1");
    await expect(transitionBooking(booking.id, providerId, "completed")).rejects.toMatchObject({ code: "CONFLICT" });
    const firstVisit = await submitVisit({ bookingId: booking.id, providerUserId: providerId, clientRequestId: "visit-1", taskResults: { "task-feed": true, forgedTask: true }, note: "已完成", mediaIds: [] });
    expect(firstVisit.taskResults).toEqual({ "task-feed": true });
    const secondVisit = await submitVisit({ bookingId: booking.id, providerUserId: providerId, clientRequestId: "visit-1", taskResults: { feed: false }, note: "重复", mediaIds: [] });
    expect(secondVisit.id).toBe(firstVisit.id);
    const firstReport = await createServiceReport(booking.id, providerId);
    const secondReport = await createServiceReport(booking.id, providerId);
    expect(secondReport.id).toBe(firstReport.id);
    await confirmServiceReport(booking.id, providerId, "照护已完成");
    await expect(confirmServiceReport(booking.id, providerId)).resolves.toMatchObject({ status: "confirmed" });
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe("completed");
    expect(await prisma.petEvent.count({ where: { petId, type: "service_completed", refId: booking.id } })).toBe(1);
    await expect(getServiceReportForUser(booking.id, outsiderId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getServiceReportForUser(booking.id, providerId)).resolves.toMatchObject({ status: "confirmed" });
    await expect(createReview(booking.id, outsiderId, 5, "无权评价")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await createReview(booking.id, ownerId, 5, "照护记录清楚");
    await expect(createReview(booking.id, ownerId, 4)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

afterAll(async () => {
  await prisma.review.deleteMany({ where: { bookingId: { in: createdBookingIds } } });
  await prisma.serviceReport.deleteMany({ where: { bookingId: { in: createdBookingIds } } });
  await prisma.visit.deleteMany({ where: { bookingId: { in: createdBookingIds } } });
  await prisma.petEvent.deleteMany({ where: { petId } });
  await prisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } });
  await prisma.carePlan.deleteMany({ where: { requestId: { in: createdRequestIds } } });
  await prisma.serviceRequest.deleteMany({ where: { id: { in: createdRequestIds } } });
  await prisma.auditLog.deleteMany({ where: { actorId: providerId } });
  await prisma.providerProfile.deleteMany({ where: { id: providerProfileId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, providerId, outsiderId] } } });
  await prisma.$disconnect();
});
