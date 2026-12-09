import { z } from "zod";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/server/admin/auth";
import { handleError, jsonOk } from "@/app/api/_utils";
import {
  previewStorageCleanup,
  executeStorageCleanup,
  restoreStorageCleanup,
  listStorageCleanupJobs,
} from "@/server/admin/storage-cleanup";

export const dynamic = "force-dynamic";

const reasonField = z.string().trim().min(3).max(500);
const requestKeyField = z.string().trim().min(8).max(200);
const jobIdField = z.string().trim().min(1).max(200);

const previewSchema = z
  .object({
    action: z.literal("preview"),
    reason: reasonField,
    requestKey: requestKeyField,
  })
  .strict();

const executeSchema = z
  .object({
    action: z.literal("execute"),
    jobId: jobIdField,
    reason: reasonField,
    requestKey: requestKeyField,
  })
  .strict();

const restoreSchema = z
  .object({
    action: z.literal("restore"),
    jobId: jobIdField,
    reason: reasonField,
    requestKey: requestKeyField,
  })
  .strict();

const bodySchema = z.discriminatedUnion("action", [previewSchema, executeSchema, restoreSchema]);

async function actorFromSession(): Promise<{ id: string; role: string }> {
  const admin = await requireAdmin();
  return { id: admin.id, role: admin.role };
}

/** GET /api/admin/storage-cleanup -> list the caller's own cleanup jobs. */
export async function GET() {
  try {
    const actor = await actorFromSession();
    const data = await listStorageCleanupJobs(actor);
    const response = jsonOk(data);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    const response = handleError(error);
    if (response instanceof NextResponse) response.headers.set("Cache-Control", "no-store");
    return response;
  }
}

/** POST /api/admin/storage-cleanup -> strict preview|execute|restore dispatch. */
export async function POST(request: Request) {
  try {
    const actor = await actorFromSession();
    const raw = await request.json().catch(() => null);
    const body = bodySchema.parse(raw);

    if (body.action === "preview") {
      const data = await previewStorageCleanup(actor, { reason: body.reason, requestKey: body.requestKey });
      const response = jsonOk(data);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    if (body.action === "execute") {
      const data = await executeStorageCleanup(actor, {
        jobId: body.jobId,
        reason: body.reason,
        requestKey: body.requestKey,
      });
      const response = jsonOk(data);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    const data = await restoreStorageCleanup(actor, {
      jobId: body.jobId,
      reason: body.reason,
      requestKey: body.requestKey,
    });
    const response = jsonOk(data);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    const response = handleError(error);
    if (response instanceof NextResponse) response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
