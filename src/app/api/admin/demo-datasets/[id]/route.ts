import { z } from "zod";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/server/admin/auth";
import { handleError, jsonOk } from "@/app/api/_utils";
import {
  DEMO_SCENARIO_KEYS,
  dispatchDemoAction,
  getDemoDataSet,
  previewDemoReset,
  type DemoScenario,
} from "@/server/admin/demo-datasets";
import { isDemoPassEnabled } from "@/server/demo-runtime";

export const dynamic = "force-dynamic";

const scenarioEnum = z.enum(DEMO_SCENARIO_KEYS as [DemoScenario, ...DemoScenario[]]);

const base = {
  requestKey: z.string().trim().min(8, "缺少请求键").max(200),
  expectedRevision: z.number().int().min(0).optional(),
  jobId: z.string().trim().min(4).max(200).optional(),
  scenario: scenarioEnum.optional(),
};

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), requestKey: base.requestKey }).strict(),
  z.object({ action: z.literal("preview-used"), requestKey: base.requestKey }).strict(),
  z
    .object({
      action: z.literal("reset"),
      previewJobId: z.string().min(1).max(200).optional(),
      requestKey: base.requestKey,
      scenario: scenarioEnum,
      expectedRevision: z.number().int().min(0),
    })
    .strict(),
  z
    .object({
      action: z.literal("restore"),
      requestKey: base.requestKey,
      jobId: z.string().trim().min(4).max(200),
      expectedRevision: z.number().int().min(0),
    })
    .strict(),
]);

async function demoEnabled() {
  return isDemoPassEnabled();
}

function demoDisabledResponse() {
  return NextResponse.json(
    { error: { code: "DEMO_MODE_REQUIRED", message: "演示数据集功能未开启" }, data: null },
    { status: 403 },
  );
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await context.params;
    const dataset = await getDemoDataSet(admin, id);
    const preview = await previewDemoReset(admin, id);
    // The raw manifest and request key stay server-side; only metadata and counts
    // cross the API boundary.
    return jsonOk({
      dataset: {
        id: dataset.id,
        name: dataset.name,
        scenario: dataset.scenario,
        scenarioLabel: dataset.scenarioLabel,
        status: dataset.status,
        revision: dataset.revision,
        initializedAt: dataset.initializedAt,
        createdAt: dataset.createdAt,
        updatedAt: dataset.updatedAt,
        sample: true as const,
      },
      preview,
    });
  } catch (error) {
    return handleError(error);
  }
}

/**
 * POST /api/admin/demo-datasets/[id]
 * Discriminated lifecycle endpoint: preview / reset / restore.
 * SUPER role and DEMO_MODE are both required before the body is inspected.
 * Responses never include the raw backup or any session credentials.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!(await demoEnabled())) return demoDisabledResponse();
    const admin = await requireAdmin();
    if (admin.role !== "SUPER") {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "仅超级管理员可操作演示数据集" }, data: null },
        { status: 403 },
      );
    }
    const { id } = await context.params;
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      return NextResponse.json(
        { error: { code: "INVALID_BODY", message: "请求体不是合法 JSON" }, data: null },
        { status: 400 },
      );
    }
    const body = actionSchema.parse(parsed);
    const result = await dispatchDemoAction(admin, id, body);
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
