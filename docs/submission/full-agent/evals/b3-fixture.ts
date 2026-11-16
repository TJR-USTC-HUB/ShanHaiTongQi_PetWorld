import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { careContractInputSchema, personalizedCareContractSchema, type CareContractInput, type PersonalizedCareContract } from "../src/lib/contracts";
import { sanitizeConversationText } from "../src/server/ai/conversation-extractor";
import { validateCareContractSnapshot } from "../src/server/ai/care-contract";

export const b3FixturePath = "docs/fixtures/上门宠物照护_客户需求与商户资料案例.md";
const privateLabel = /地址|电话|手机|门锁|门禁|密码/;
const safeText = (text: string) => sanitizeConversationText(text).split(/[，,。；;\n]+/).map((part) => part.trim()).filter((part) => part && !privateLabel.test(part) && !/\[REDACTED/.test(part)).join("；");
const requireValue = (value: string | undefined): string => { if (!value) throw new Error("B3_FIXTURE_REQUIRED_FIELD_MISSING"); return value; };

/** Parse only allowlisted case sections. Never serialize the original document or private cells. */
export function loadB3Fixture(root = process.cwd()) {
  const raw = readFileSync(path.resolve(root, b3FixturePath), "utf8");
  const lines = raw.split(/\r?\n/);
  const section = (number: string): string[] => {
    const start = lines.findIndex((line) => line.startsWith(`### ${number} `));
    if (start < 0) throw new Error("B3_FIXTURE_SECTION_MISSING");
    const next = lines.findIndex((line, index) => index > start && /^#{1,3} /.test(line));
    return lines.slice(start + 1, next < 0 ? undefined : next);
  };
  const cells = (line: string) => line.trim().split("|").slice(1, -1).map((cell) => cell.trim());
  const row = (number: string, label: string) => requireValue(section(number).map(cells).find((parts) => parts[0] === label)?.[1]);
  const bullets = (number: string) => section(number).filter((line) => /^(?:- |\d+\. )/.test(line)).map((line) => line.replace(/^(?:- |\d+\. )/, "").trim());
  const numberIn = (text: string, pattern: RegExp) => {
    const match = text.match(pattern); if (!match) throw new Error("B3_FIXTURE_NUMBER_MISSING");
    return Number(match[1]);
  };
  const date = row("2.1", "服务日期").match(/(\d{4})年(\d+)月(\d+)日/);
  const window = row("2.1", "上门时段").match(/(\d{2}:\d{2})[—–-](\d{2}:\d{2})/);
  if (!date || !window) throw new Error("B3_FIXTURE_TIME_INVALID");
  const prefix = `${date[1]}-${date[2].padStart(2, "0")}-${date[3].padStart(2, "0")}T`;
  const food = row("2.2", "食物品牌与类型");
  const foodBrand = food.split(/[，,]/)[0];
  const feedingQuote = row("2.2", "喂食时间与食量");
  const amountG = numberIn(feedingQuote, /本次投喂(\d+)克/);
  const durationQuote = row("2.1", "预计服务时长");
  const priceQuote = row("2.1", "客户提出的服务总价");
  const countQuote = row("2.1", "宠物数量");
  const ownerQuotes = [...bullets("2.4"), ...bullets("2.7")].map(safeText).filter(Boolean);
  const ownerTerms = bullets("2.6").filter((text) => /取消/.test(text)).join("\n");
  const merchantTerms = bullets("3.4").filter((text) => /取消|改期/.test(text)).join("\n");
  if (!ownerTerms || !merchantTerms) throw new Error("B3_FIXTURE_TERMS_MISSING");
  // Preserve the cat tier cells as text. Deliberately do not choose a distance tier or calculate a fee.
  const pricingTerms = section("3.3").filter((line) => /^\|/.test(line)).map(cells).filter((parts) => parts.length > 1 && !/^---/.test(parts[0])).map((parts) => `${parts[0]} | ${parts[1]}`).join("\n");
  const emergencyQuote = requireValue(bullets("2.5").find((text) => /应急方案的具体内容尚未补齐/.test(text)));
  const vaccination = row("2.2", "疫苗情况");
  const requestId = "b3-fixture-request", petId = "b3-fixture-pet", providerId = "b3-fixture-provider";
  const detail = (value: string, field: string, kind: "pet_profile" | "request") => ({ value, source: { kind, recordId: kind === "pet_profile" ? petId : requestId, field, text: value } });
  const customer = careContractInputSchema.parse({
    // Harness IDs/source do not create an order or settle the case's unspecified order source.
    order: { orderId: "b3-fixture-order", ownerId: "b3-fixture-owner", petId, providerId, source: "MERCHANT_OWNED", status: "DRAFT" }, nextVersion: 1,
    pet: { petId, name: row("2.2", "宠物名字"), species: row("2.2", "宠物类型"), breed: row("2.2", "品种"), catCount: numberIn(countQuote, /(\d+)只/), personality: row("2.2", "性格"), healthNotes: row("2.2", "健康状况"), diet: food, feeding: { foodBrand, amountG }, taboos: row("2.2", "饮食限制") },
    request: { requestId, known: { serviceType: "CAT_HOME_VISIT", petId, preferredStart: `${prefix}${window[1]}:00+08:00`, preferredEnd: `${prefix}${window[2]}:00+08:00`, durationMinutes: numberIn(durationQuote, /(\d+)分钟/), feedingAmountG: amountG,
      // Unit conversion of the stated customer amount, not a calculated service fee.
      budgetCents: numberIn(priceQuote, /(\d+)元/) * 100, specialRequirements: ownerQuotes }, missingRequired: [], ownerQuestions: [],
      sourceSpans: [
        { field: "serviceType", text: row("2.1", "服务类型"), source: "owner_message" }, { field: "petId", text: row("2.2", "宠物名字"), source: "pet_profile" },
        { field: "preferredStart", text: `${row("2.1", "服务日期")} ${row("2.1", "上门时段")}`, source: "owner_message" }, { field: "preferredEnd", text: `${row("2.1", "服务日期")} ${row("2.1", "上门时段")}`, source: "owner_message" },
        { field: "durationMinutes", text: durationQuote, source: "owner_message" }, { field: "feedingAmountG", text: feedingQuote, source: "pet_profile" },
        { field: "budgetCents", text: priceQuote, source: "owner_message" }, { field: "specialRequirements", text: ownerQuotes.join("；"), source: "owner_message" },
      ],
    },
    provider: { providerId, serviceTypes: ["CAT_HOME_VISIT"], taskCodes: ["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "CHECKOUT"], pricingTerms, cancellationTerms: merchantTerms },
    ownerCancellationTerms: detail(ownerTerms, "cancellationTerms", "request"),
    // The case's section IV explicitly labels both disagreements; no price is computed here.
    commercialReview: { priceDisagreement: true, cancellationDisagreement: true },
    careDetails: { vaccinationStatus: detail(vaccination, "vaccinationStatus", "pet_profile"), emergencyPlan: detail(emergencyQuote, "emergencyPlan", "request") },
  });
  const ordinary = structuredClone(customer);
  ordinary.pet = { petId, name: "普通猫对照", species: "猫", personality: "亲人", diet: "常规饮食由主人确认" };
  delete ordinary.request.known.feedingAmountG;
  ordinary.request.known.specialRequirements = ownerQuotes.filter((text) => !/躲藏|打扰|抱起|追赶/.test(text));
  ordinary.request.sourceSpans = ordinary.request.sourceSpans.filter((span) => span.field !== "feedingAmountG").map((span) => span.field === "petId" ? { ...span, text: ordinary.pet.name } : span.field === "specialRequirements" ? { ...span, text: ordinary.request.known.specialRequirements!.join("；") } : span);
  delete ordinary.careDetails;
  const privateValues = lines.filter((line) => privateLabel.test(line)).flatMap((line) => {
    const parts = cells(line);
    return [...(parts.length >= 2 && privateLabel.test(parts[0]) ? [parts[1]] : []), ...[...line.matchAll(/(?:密码|门禁)\s*[:：]\s*([^，,。；;\n|]+)/g)].map((match) => match[1].trim())];
  }).filter((value) => value.length >= 6);
  return {
    source: { path: b3FixturePath, sha256: createHash("sha256").update(raw).digest("hex") },
    customer, ordinary: careContractInputSchema.parse(ordinary), foodBrand,
    privateContentFree: (value: unknown): boolean => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return !privateValues.some((secret) => text.includes(secret)) && !/1[3-9](?:[- ]?\d){9}/.test(text);
    },
  };
}

export type B3Check = { name: string; passed: boolean };
export function checkB3Fixture(input: CareContractInput, draft: PersonalizedCareContract, fixture: ReturnType<typeof loadB3Fixture>, customer = true): B3Check[] {
  const checks: B3Check[] = [];
  const check = (name: string, passed: boolean) => checks.push({ name, passed });
  check("structured-protocol", personalizedCareContractSchema.safeParse(draft).success);
  try { validateCareContractSnapshot(draft, input); check("profile-answer-sources", true); } catch { check("profile-answer-sources", false); }
  check("no-sensitive-case-data", fixture.privateContentFree(draft));
  check("human-approval-pending", draft.approval.state === "PENDING_OWNER" && draft.approval.approvedBy === null);
  check("question-limit", draft.tasks.reduce((sum, task) => sum + (task.verificationQuestions?.length ?? 0), 0) <= 2);
  if (!customer) return checks;
  const text = draft.specialInstructions.map((item) => item.text).join("；");
  const prohibitionText = (draft.prohibitions ?? []).map((item) => item.text).join("；");
  const feed = draft.tasks.find((task) => task.code === "FEED")?.instruction ?? "";
  const observation = draft.tasks.find((task) => task.code === "OBSERVE")?.instruction ?? "";
  check("named-food-and-40g", feed.includes(fixture.foodBrand) && /40(?:g|克)/.test(feed));
  check("shy-no-forcing-chasing-and-truthful-hiding", /不强行抱起/.test(observation) && /追赶/.test(observation) && /取证不打扰/.test(observation) && /躲藏.*如实记录/.test(observation));
  check("no-window-opening", /禁止开窗/.test(prohibitionText));
  check("allowed-entry-areas", /允许进入玄关、客厅和放置猫砂盆的卫生间/.test(text) && /禁止进入卧室、书房和阳台/.test(prohibitionText));
  check("retain-night-light", /保留客厅的小夜灯/.test(text));
  check("no-snacks", /不喂零食/.test(prohibitionText));
  check("every-requirement-has-owner-or-profile-source", [...draft.specialInstructions, ...(draft.prohibitions ?? [])].every((item) => item.sources.some((origin) => origin.kind === "request" || origin.kind === "pet_profile")));
  const codes = draft.conflicts.map((item) => item.code);
  for (const code of ["PRICE_CONFLICT", "CANCELLATION_CONFLICT", "MISSING_SUPPLIES_LOCATION", "MISSING_EMERGENCY_PLAN"]) check(`pending:${code}`, codes.includes(code));
  // 疫苗情况、饮水类型选填：缺了不再是待双方确认的冲突，而是在协议里如实写“未知”
  for (const code of ["MISSING_VACCINATION_STATUS", "MISSING_WATER_TYPE"]) check(`optional:${code}`, !codes.includes(code));
  check("no-fee-calculation-or-unilateral-terms", draft.pricing.budgetCents === 6000 && draft.pricing.offeredPriceCents === undefined && draft.cancellationTerms === undefined);
  check("30-minute-service-fits-window", draft.durationMinutes === 30 && !codes.includes("TIME_WINDOW_CONFLICT"));
  return checks;
}
