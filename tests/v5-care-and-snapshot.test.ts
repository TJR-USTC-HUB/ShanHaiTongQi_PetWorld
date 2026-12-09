import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() });
  return { user: vi.fn(), db: { pet: model(), order: model(), careEntry: model(), reminder: model(), conflictInbox: model(), shareSnapshot: model(), idempotencyRecord: model(), managedRecordState: model(), $transaction: vi.fn(), $executeRaw: vi.fn() } };
});
vi.mock("@/server/db", () => ({ prisma: mocks.db }));
vi.mock("@/server/auth/session", () => ({ requireCurrentUser: mocks.user, AuthError: class AuthError extends Error { code = "UNAUTHORIZED"; } }));
import { careTypeSchema, careEntrySchema, assertActiveOrder } from "@/lib/auth/guard";
import { buildShareSnapshotPayload, canonicalJson, redactSensitivePayload } from "@/server/privacy/redaction";
import { runIdempotent } from "@/server/idempotency";
import * as entries from "@/app/api/pets/[id]/care-entries/route";
import * as review from "@/app/api/pets/[id]/care-entries/[entryId]/review/route";
import * as reminders from "@/app/api/pets/[id]/reminders/route";
import * as reminder from "@/app/api/pets/[id]/reminders/[reminderId]/route";
import * as careReview from "@/app/api/pets/[id]/care-review/route";
import * as conflicts from "@/app/api/pets/[id]/conflicts/route";
import * as resolve from "@/app/api/pets/[id]/conflicts/[conflictId]/resolve/route";
import * as snapshots from "@/app/api/orders/[id]/share-snapshots/route";
import * as active from "@/app/api/orders/[id]/share-snapshots/active/route";

const context = { params: Promise.resolve({ id: "pet1", entryId: "entry1", reminderId: "reminder1", conflictId: "conflict1" }) };
const orderContext = { params: Promise.resolve({ id: "order1" }) };
const req = (body?: unknown, method = "POST", key?: string) => new Request("http://localhost/api?days=7", { method, headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const pet = { id: "pet1", ownerId: "owner1", name: "正常", species: "cat", profile: { breed: "已更正", phone: "13800138000", gateCode: "9876", allergies: ["门禁码:9876", "联系13800138000"] } };
const entry = { id: "entry1", petId: "pet1", type: "EXCRETION", value: "正常", unit: null, note: null, occurredAt: new Date(), shareable: true, reviewStatus: "CONFIRMED" as const, source: "MANUAL" as const };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ id: "owner1" });
  mocks.db.pet.findUnique.mockResolvedValue(pet);
  mocks.db.pet.findUniqueOrThrow.mockResolvedValue(pet);
  mocks.db.order.findUnique.mockResolvedValue({ id: "order1", petId: "pet1", ownerId: "owner1", status: "CONFIRMED" });
  mocks.db.order.findUniqueOrThrow.mockResolvedValue({ id: "order1", status: "CONFIRMED" });
  mocks.db.$transaction.mockImplementation(async (handler) => handler(mocks.db));
  mocks.db.careEntry.findMany.mockResolvedValue([entry]);
  mocks.db.careEntry.findFirst.mockResolvedValue(entry);
  mocks.db.careEntry.create.mockImplementation(async ({ data }) => ({ id: "new-entry", ...data }));
  mocks.db.careEntry.updateMany.mockResolvedValue({ count: 1 });
  mocks.db.shareSnapshot.updateMany.mockResolvedValue({ count: 1 });
  mocks.db.shareSnapshot.create.mockImplementation(async ({ data }) => ({ id: "snapshot1", ...data }));
});

describe("V5 care and snapshots", () => {
  it("exports all required HTTP handlers", () => {
    for (const fn of [entries.GET, entries.POST, review.POST, reminders.GET, reminders.POST, reminder.PATCH, careReview.GET, conflicts.GET, resolve.POST, snapshots.POST, snapshots.DELETE, active.GET]) expect(fn).toBeTypeOf("function");
  });
  it("validates the complete CareType set and string value", () => {
    for (const type of ["FEED", "WATER", "EXCRETION", "WALK", "MED", "VET", "GROOM", "WEIGHT", "BEHAVIOR", "OTHER"]) expect(careTypeSchema.parse(type)).toBe(type);
    expect(careEntrySchema.safeParse({ type: "EXCRETION", value: 3 }).success).toBe(false);
    expect(careEntrySchema.safeParse({ type: "UNKNOWN" }).success).toBe(false);
  });
  it("keeps Prisma persistence fields compatible", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    for (const name of ["CareEntry", "Reminder", "ConflictInbox", "ShareSnapshot"]) expect(schema).toContain(`model ${name} {`);
    expect(schema).toMatch(/value\s+String\?/);
    expect(schema).toMatch(/profileVersion\s+Int\s+@default\(1\)/);
    expect(schema).toContain("supersedesId");
    expect(schema).toContain("contentHash");
  });
  it("creates confirmed manual EXCRETION records", async () => {
    const response = await entries.POST(req({ type: "EXCRETION", value: "正常" }), context);
    expect(response.status).toBe(201);
    expect(mocks.db.careEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ petId: "pet1", createdBy: "owner1", reviewStatus: "CONFIRMED", source: "MANUAL" }) });
    expect((await response.json()).trace_id).toBeTruthy();
  });
  it("filters records by pet, type, status and bounded limit", async () => {
    await entries.GET(new Request("http://localhost/?type=EXCRETION&status=CONFIRMED&limit=5"), context);
    expect(mocks.db.careEntry.findMany).toHaveBeenCalledWith({ where: { petId: "pet1", type: "EXCRETION", reviewStatus: "CONFIRMED" }, orderBy: { occurredAt: "desc" }, take: 5 });
    expect((await entries.GET(new Request("http://localhost/?limit=999"), context)).status).toBe(400);
  });
  it("denies missing pets and other owners uniformly before record access", async () => {
    for (const result of [null, { ...pet, ownerId: "other" }]) {
      mocks.db.pet.findUnique.mockResolvedValue(result);
      expect((await entries.GET(req(undefined, "GET"), context)).status).toBe(403);
    }
    expect(mocks.db.careEntry.findMany).not.toHaveBeenCalled();
  });
  it("rejects nested identity overrides and invalid input", async () => {
    for (const body of [{ type: "FEED", extra: { actor_id: "other" } }, { type: "BAD" }]) expect((await entries.POST(req(body), context)).status).toBe(400);
    expect(mocks.db.careEntry.create).not.toHaveBeenCalled();
  });
  it("corrects a record atomically and retains its predecessor", async () => {
    const response = await review.POST(req({ action: "CORRECT", correction: { value: "已更正" } }), context);
    expect(response.status).toBe(200);
    expect(mocks.db.$transaction).toHaveBeenCalled();
    expect(mocks.db.careEntry.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { reviewStatus: "SUPERSEDED" } }));
    expect(mocks.db.careEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ supersedesId: "entry1", reviewStatus: "CONFIRMED", value: "已更正" }) });
  });
  it("rejects terminal care transitions and cross-pet record ids", async () => {
    expect((await review.POST(req({ action: "REJECT" }), context)).status).toBe(409);
    mocks.db.careEntry.findFirst.mockResolvedValue(null);
    expect((await review.POST(req({ action: "CONFIRM" }), context)).status).toBe(404);
    expect(mocks.db.careEntry.findFirst).toHaveBeenLastCalledWith({ where: { id: "entry1", petId: "pet1" } });
  });
  it("SKIP records a neutral reminder status without creating care entries", async () => {
    mocks.db.reminder.findFirst.mockResolvedValue({ status: "pending" });
    mocks.db.reminder.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.reminder.findUniqueOrThrow.mockResolvedValue({ status: "skipped" });
    expect((await reminder.PATCH(req({ action: "SKIP" }, "PATCH"), context)).status).toBe(200);
    expect(mocks.db.reminder.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "skipped", completedAt: null } }));
    expect(mocks.db.careEntry.create).not.toHaveBeenCalled();
  });
  it("returns accumulating for records spanning fewer than seven days", async () => {
    mocks.db.careEntry.findMany.mockResolvedValue([entry, entry, entry]);
    const response = await careReview.GET(req(undefined, "GET"), context);
    expect((await response.json()).data).toMatchObject({ status: "accumulating", total: 3, counts: { EXCRETION: 3 } });
    expect(mocks.db.careEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ reviewStatus: "CONFIRMED" }) }));
  });
  it("returns ready with enough confirmed history", async () => {
    mocks.db.careEntry.findFirst.mockResolvedValue({ ...entry, occurredAt: new Date(Date.now() - 8 * 86400000) });
    mocks.db.careEntry.findMany.mockResolvedValue([entry, entry, entry]);
    expect((await (await careReview.GET(req(undefined, "GET"), context)).json()).data.status).toBe("ready");
  });
  it("adopts conflicts with an atomic profile version increment and audit identity", async () => {
    mocks.db.conflictInbox.findFirst.mockResolvedValue({ status: "OPEN", fieldKey: "breed", proposedValue: "已更正" });
    mocks.db.conflictInbox.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.pet.update.mockResolvedValue(pet);
    mocks.db.conflictInbox.findUniqueOrThrow.mockResolvedValue({ status: "ADOPTED" });
    expect((await resolve.POST(req({ action: "ADOPT" }), context)).status).toBe(200);
    expect(mocks.db.pet.update).toHaveBeenCalledWith({ where: { id: "pet1" }, data: { profileVersion: { increment: 1 } } });
    expect(mocks.db.conflictInbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ resolvedBy: "owner1", resolvedAt: expect.any(Date) }) }));
  });
  it("only builds shareable confirmed payloads and removes sensitive nested values", () => {
    const built = buildShareSnapshotPayload(pet, [entry, { ...entry, shareable: false }, { ...entry, reviewStatus: "DRAFT" }]);
    expect(built.payload.careEntries).toHaveLength(1);
    expect(built.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const safe = redactSensitivePayload({ ...built.payload, phone: "13800138000", nested: { gateCode: "9876" } });
    expect(JSON.stringify(safe)).not.toContain("13800138000");
    expect(JSON.stringify(safe)).not.toContain("9876");
  });
  it("persists redacted snapshots with a hash of the persisted payload", async () => {
    const response = await snapshots.POST(req({}), orderContext);
    expect(response.status).toBe(201);
    const { data } = await response.json();
    expect(data.contentHash).toBe(createHash("sha256").update(canonicalJson(data.payload)).digest("hex"));
    const reorderedPayload = Object.fromEntries(Object.entries(data.payload).reverse());
    expect(createHash("sha256").update(canonicalJson(reorderedPayload)).digest("hex")).toBe(data.contentHash);
    expect(JSON.stringify(data.payload)).not.toContain("13800138000");
    expect(JSON.stringify(data.payload)).not.toContain("9876");
  });
  it("recognizes the specified active statuses case insensitively", () => {
    for (const status of ["confirmed", "CONFIRMED", "in_service", "IN_SERVICE", "paid", "PAID"]) expect(() => assertActiveOrder(status)).not.toThrow();
    expect(() => assertActiveOrder("COMPLETED")).toThrow();
  });
  it("blocks inactive orders and missing or revoked snapshots", async () => {
    mocks.db.order.findUnique.mockResolvedValue({ ownerId: "owner1", status: "COMPLETED" });
    expect((await snapshots.POST(req({}), orderContext)).status).toBe(409);
    expect((await active.GET(req(undefined, "GET"), orderContext)).status).toBe(409);
    mocks.db.order.findUnique.mockResolvedValue({ ownerId: "owner1", status: "CONFIRMED" });
    mocks.db.shareSnapshot.findFirst.mockResolvedValue(null);
    expect((await active.GET(req(undefined, "GET"), orderContext)).status).toBe(404);
    expect(mocks.db.shareSnapshot.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ revokedAt: null }) }));
  });
  it("requires the owner to create or revoke authorization", async () => {
    mocks.db.order.findUnique.mockResolvedValue({ ownerId: "other", sitterId: "owner1", status: "CONFIRMED" });
    expect((await snapshots.POST(req({}), orderContext)).status).toBe(403);
    expect((await snapshots.DELETE(req(undefined, "DELETE"), orderContext)).status).toBe(403);
  });
  it("replays cached writes and rejects reuse with a different body", async () => {
    const handler = vi.fn().mockResolvedValue({ statusCode: 201, responseBody: { id: "one" } });
    const options = { userId: "owner1", key: "test-key", route: "/test", body: { value: 1 }, handler };
    mocks.db.idempotencyRecord.findUnique.mockResolvedValue(null);
    await runIdempotent(options);
    const stored = mocks.db.idempotencyRecord.create.mock.calls[0][0].data;
    mocks.db.idempotencyRecord.findUnique.mockResolvedValue(stored);
    expect(await runIdempotent(options)).toEqual({ statusCode: 201, responseBody: { id: "one" } });
    expect(handler).toHaveBeenCalledTimes(1);
    await expect(runIdempotent({ ...options, body: { value: 2 } })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
  });
});
