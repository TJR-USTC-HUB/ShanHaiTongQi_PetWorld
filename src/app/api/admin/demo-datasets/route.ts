import { z } from "zod";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/server/admin/auth";
import { handleError, jsonOk } from "@/app/api/_utils";
import {
  createDemoDataSet,
  DEMO_SCENARIO_KEYS,
  listDemoDataSets,
  type DemoScenario,
} from "@/server/admin/demo-datasets";
import { isDemoPassEnabled } from "@/server/demo-runtime";

export const dynamic = "force-dynamic";

const scenarioEnum = z.enum(DEMO_SCENARIO_KEYS as [DemoScenario, ...DemoScenario[]]);

const createSchema = z
  .object({
    name: z.string().trim().min(1, "请填写数据集名称").max(80),
    scenario: scenarioEnum,
    requestKey: z.string().trim().min(8, "缺少请求键").max(200),
  })
  .strict();

async function demoEnabled() {
  return isDemoPassEnabled();
}

export async function GET() {
  try {
    const admin = await requireAdmin();
    const rows = await listDemoDataSets(admin);
    return jsonOk({ datasets: rows });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!(await demoEnabled())) {
      return NextResponse.json(
        { error: { code: "DEMO_MODE_REQUIRED", message: "演示数据集功能未开启" }, data: null },
        { status: 403 },
      );
    }
    const admin = await requireAdmin();
    const body = createSchema.parse(await request.json());
    const dataset = await createDemoDataSet(admin, {
      name: body.name,
      scenario: body.scenario,
      requestKey: `create:${body.requestKey}`,
    });
    return jsonOk({ dataset: sanitizeDataSet(dataset) }, { status: 201 });
  } catch (error) {
    return handleError(error);
  }
}

/** Public shape never exposes raw request keys or the internal manifest. */
function sanitizeDataSet(dataset: {
  id: string;
  name: string;
  scenario: string;
  status: string;
  ownerId: string;
  providerUserId: string;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: dataset.id,
    name: dataset.name,
    scenario: dataset.scenario,
    status: dataset.status,
    revision: dataset.revision,
    createdAt: dataset.createdAt,
    updatedAt: dataset.updatedAt,
    sample: true as const,
  };
}
