import { z } from "zod";

/**
 * The small, auditable set of things the service can ask a sitter to collect.
 * This is deliberately a data registry: prompts, UI and server validators all
 * consume the same entries instead of inventing capabilities ad hoc.
 */
export const capabilityIdSchema = z.enum([
  "LOCATION_CHECK",
  "PHOTO_CAPTURE",
  "NUMERIC_INPUT",
  "CHOICE_QUESTION",
  "NUMBER_QUESTION",
  "TEXT_NOTE",
  "CHECKLIST_CONFIRM",
  "DURATION",
  "DEPART_MARK",
  "IMAGE_RELEVANCE",
  "ROUTE_SEGMENT",
  "VIDEO_CLIP",
  "PHOTO_COMPARE",
  "WALK_TRACK",
]);
export type CapabilityId = z.infer<typeof capabilityIdSchema>;

export const capabilityCheckSchema = z.object({
  id: z.string().min(1).max(120),
  capability: capabilityIdSchema,
  params: z.record(z.unknown()).default({}),
  objective: z.boolean(),
  /** A short sentence shown to the owner; it is not a success conclusion. */
  explanation: z.string().min(1).max(240),
  expect: z.object({
    op: z.enum(["eq", "gte", "lte", "between"]),
    value: z.union([z.number().finite(), z.string().min(1), z.array(z.number().finite()).min(2).max(2)]),
    source: z.string().min(1).max(200),
  }).strict().optional(),
}).strict();
export type CapabilityCheck = z.infer<typeof capabilityCheckSchema>;

export type Capability = {
  id: CapabilityId;
  title: string;
  collects: string;
  canVerify: string[];
  cannotConclude: string[];
  paramsSchema: z.ZodTypeAny;
  objective: boolean;
  burden: { photos?: number; questions?: number; inputs?: number; taps?: number };
  enabled: boolean;
};

const phase = z.enum(["ARRIVAL", "DEPARTURE"]);

export const CAPABILITY_REGISTRY: Record<CapabilityId, Capability> = {
  LOCATION_CHECK: {
    id: "LOCATION_CHECK", title: "定位核验", collects: "一次定位：坐标、精度和服务端时间",
    canVerify: ["是否在约定服务地点附近（三种定位状态）"],
    cannotConclude: ["已进入住宅", "已见到宠物"],
    paramsSchema: z.object({ phase, label: z.string().max(80).optional() }).strict(), objective: true,
    burden: { taps: 1 }, enabled: true,
  },
  PHOTO_CAPTURE: {
    id: "PHOTO_CAPTURE", title: "站内相机拍照", collects: "站内相机照片，角色为前、后或单张",
    canVerify: ["是否提交、数量和角色是否齐全、是否使用采集凭据、哈希是否重复、时间顺序"],
    cannotConclude: ["画面内容一定真实", "操作一定完成"],
    paramsSchema: z.object({ role: z.enum(["BEFORE", "AFTER", "SINGLE"]), subject: z.string().min(1).max(160) }).strict(), objective: true,
    burden: { photos: 1 }, enabled: true,
  },
  NUMERIC_INPUT: {
    id: "NUMERIC_INPUT", title: "数值填写", collects: "一个带单位的数值",
    canVerify: ["与协议约定值比较"], cannotConclude: ["实际一定如此"],
    paramsSchema: z.object({ label: z.string().min(1).max(100), unit: z.string().min(1).max(20) }).strict(), objective: true,
    burden: { inputs: 1 }, enabled: true,
  },
  CHOICE_QUESTION: {
    id: "CHOICE_QUESTION", title: "选择题", collects: "宠托师选择一个档案相关答案",
    canVerify: ["答案是否与期望值一致"], cannotConclude: ["答对即证明到场"],
    paramsSchema: z.object({ prompt: z.string().min(1).max(160), options: z.array(z.string().min(1).max(80)).min(2).max(10) }).strict(), objective: true,
    burden: { questions: 1 }, enabled: true,
  },
  NUMBER_QUESTION: {
    id: "NUMBER_QUESTION", title: "数字题", collects: "宠托师填写一个档案相关数字",
    canVerify: ["答案是否与期望值一致"], cannotConclude: ["答对即证明到场"],
    paramsSchema: z.object({ prompt: z.string().min(1).max(160), unit: z.string().max(20).optional() }).strict(), objective: true,
    burden: { questions: 1 }, enabled: true,
  },
  TEXT_NOTE: {
    id: "TEXT_NOTE", title: "观察文字", collects: "一段观察文字",
    canVerify: ["是否填写、是否含高风险关键词"], cannotConclude: ["宠物健康状况", "疾病诊断"],
    paramsSchema: z.object({ label: z.string().min(1).max(100), maxLength: z.number().int().positive().max(2000).optional() }).strict(), objective: true,
    burden: { taps: 1 }, enabled: true,
  },
  CHECKLIST_CONFIRM: {
    id: "CHECKLIST_CONFIRM", title: "勾选确认", collects: "服务者勾选一项完成确认",
    canVerify: ["是否勾选（仅自报）"], cannotConclude: ["任何客观事实"],
    paramsSchema: z.object({ label: z.string().min(1).max(100) }).strict(), objective: false,
    burden: { taps: 1 }, enabled: true,
  },
  DURATION: {
    id: "DURATION", title: "服务时长", collects: "两个事件的服务端时间差",
    canVerify: ["时长是否在协议范围"], cannotConclude: ["期间一直在服务"],
    paramsSchema: z.object({ minMinutes: z.number().nonnegative().optional(), maxMinutes: z.number().positive().optional() }).strict(), objective: true,
    burden: {}, enabled: true,
  },
  DEPART_MARK: {
    id: "DEPART_MARK", title: "出发标记", collects: "出发时间和一次定位",
    canVerify: ["出发时间和出发点附近状态"], cannotConclude: ["路线"],
    paramsSchema: z.object({ phase: z.literal("DEPARTURE"), label: z.string().max(80).optional() }).strict(), objective: true,
    burden: { taps: 1 }, enabled: true,
  },
  IMAGE_RELEVANCE: {
    id: "IMAGE_RELEVANCE", title: "图片相关性", collects: "已提交照片",
    canVerify: ["画面是否与任务对象相关"], cannotConclude: ["操作质量"],
    paramsSchema: z.object({ subject: z.string().min(1).max(160) }).strict(), objective: true,
    burden: {}, enabled: false,
  },
  ROUTE_SEGMENT: {
    id: "ROUTE_SEGMENT", title: "路线片段", collects: "起点、终点定位和时长",
    canVerify: ["是否有位移、时长是否达标"], cannotConclude: ["完整路线"],
    paramsSchema: z.object({ minMinutes: z.number().nonnegative().optional(), minMeters: z.number().nonnegative().optional() }).strict(), objective: true,
    burden: { taps: 2 }, enabled: false,
  },
  PHOTO_COMPARE: {
    id: "PHOTO_COMPARE", title: "服务前后对比", collects: "同一任务的服务前、服务后两张照片",
    canVerify: ["前后是否是同一只宠物、画面是否有可见变化（由视觉模型辅助，规则先核对前后图是否齐全、时间是否不同）"],
    cannotConclude: ["服务质量一定合格", "宠物健康状况", "任何医疗结论"],
    paramsSchema: z.object({ expectation: z.enum(["CLEANER", "STYLED", "SHORTER"]), subject: z.string().min(1).max(160) }).strict(), objective: false,
    burden: {}, enabled: true,
  },
  WALK_TRACK: {
    id: "WALK_TRACK", title: "遛狗轨迹", collects: "宠托师遛狗期间的实时定位点（坐标、精度、时间）",
    canVerify: ["遛狗时长是否达到约定", "累计移动距离是否达到约定", "移动速度是否异常（可能乘车）"],
    cannotConclude: ["宠物一直在身边", "完整路线", "宠物是否尽兴"],
    paramsSchema: z.object({ minMinutes: z.number().positive().max(600), minMeters: z.number().nonnegative().max(50000) }).strict(), objective: true,
    burden: { taps: 2 }, enabled: true,
  },
  VIDEO_CLIP: {
    id: "VIDEO_CLIP", title: "短视频", collects: "一段短视频",
    canVerify: ["是否提交"], cannotConclude: [],
    paramsSchema: z.object({ maxSeconds: z.number().int().positive().max(60) }).strict(), objective: true,
    burden: { taps: 1 }, enabled: false,
  },
};
/** Lowercase aliases make the registry convenient for callers without hiding
 * the canonical constant used in contracts and documentation. */
export const capabilityRegistry = CAPABILITY_REGISTRY;
export const capabilities = CAPABILITY_REGISTRY;

export const DEFAULT_CAPABILITY_LIMITS = { photos: 8, questions: 2, inputs: 3 } as const;

export function getCapability(id: CapabilityId): Capability { return CAPABILITY_REGISTRY[id]; }

export function getEnabledCapabilities(overrides?: Partial<Record<CapabilityId, boolean>>): Capability[] {
  return (Object.values(CAPABILITY_REGISTRY) as Capability[]).filter((item) => overrides?.[item.id] ?? item.enabled);
}

/** JSON-safe description sent to a model. Zod schemas are intentionally omitted. */
export function capabilityPromptPayload(capabilities: Capability[] = getEnabledCapabilities()) {
  return capabilities.map(({ id, title, collects, canVerify, cannotConclude, objective, burden, enabled }) => ({ id, title, collects, canVerify, cannotConclude, objective, burden, enabled }));
}

export function validateCapabilityParams(check: CapabilityCheck): boolean {
  const capability = getCapability(check.capability);
  return capability.paramsSchema.safeParse(check.params).success;
}
