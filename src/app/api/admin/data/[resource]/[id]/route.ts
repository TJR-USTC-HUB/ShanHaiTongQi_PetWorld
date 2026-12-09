import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { applyState, executeDelete, getDetail, previewDelete, restoreDelete, updateRecord, type StateAction } from "@/server/admin/data-manager";

export const dynamic = "force-dynamic";

const updateSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  reason: z.string().min(3).max(1000),
  idempotencyKey: z.string().min(4).max(200),
  expectedRevision: z.number().int().min(0),
}).strict();

const stateSchema = z.object({
  action: z.enum(["archive", "restore", "disable", "enable"]),
  reason: z.string().min(3).max(1000),
  idempotencyKey: z.string().min(4).max(200),
  expectedRevision: z.number().int().min(0),
}).strict();

const previewDeleteSchema = z.object({
  action: z.literal("PREVIEW_DELETE"),
  reason: z.string().min(3).max(1000),
  idempotencyKey: z.string().min(4).max(200),
}).strict();

const executeDeleteSchema = z.object({
  action: z.literal("EXECUTE_DELETE"),
  previewId: z.string().min(8).max(400),
  expectedRevision: z.number().int().min(0),
  reason: z.string().min(3).max(1000),
  idempotencyKey: z.string().min(4).max(200),
}).strict();

const restoreDeleteSchema = z.object({
  action: z.literal("RESTORE_DELETE"),
  jobId: z.string().min(4).max(200),
  reason: z.string().min(3).max(1000),
  idempotencyKey: z.string().min(4).max(200),
}).strict();

const mutationSchema = z.discriminatedUnion("action", [stateSchema, previewDeleteSchema, executeDeleteSchema, restoreDeleteSchema]);

export async function GET(_request: Request, context: { params: Promise<{ resource: string; id: string }> }) {
  try {
    await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    const data = await getDetail(resource, id);
    return jsonOk(data, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return handleError(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ resource: string; id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    const body = updateSchema.parse(await request.json());
    const result = await updateRecord({ id: admin.id, role: "SUPER" }, resource, id, body);
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ resource: string; id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource, id } = await context.params;
    const body = mutationSchema.parse(await request.json());
    const actor = { id: admin.id, role: "SUPER" as const };
    if (body.action === "PREVIEW_DELETE") {
      const preview = await previewDelete(actor, resource, id, { reason: body.reason, idempotencyKey: body.idempotencyKey });
      return jsonOk(preview);
    }
    if (body.action === "EXECUTE_DELETE") {
      const result = await executeDelete(actor, resource, id, body);
      return jsonOk(result);
    }
    if (body.action === "RESTORE_DELETE") {
      const result = await restoreDelete(actor, resource, id, body);
      return jsonOk(result);
    }
    const result = await applyState(actor, resource, id, body.action as StateAction, body);
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
