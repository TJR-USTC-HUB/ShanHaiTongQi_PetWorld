import { describe, expect, it } from "vitest";
import { personalizedCareContractSchema } from "@/lib/contracts";
import { buildCareContractTemplate, generateCareContract, hashCareContract, reviseCareQuestions } from "@/server/ai/care-contract";
import { createLlmAdapter } from "@/server/ai/llm";
import { careInput, careModel, orderedModelResponse } from "./fixtures/b3";

describe("B3 personalized contract acceptance", () => {
  it("P0-04: changes feeding and observation tasks for a shy cat with confirmed brand and grams", () => {
    const ordinary = careInput();
    const special = careInput({ pet: { ...ordinary.pet, personality: "怕生", feeding: { foodBrand: "测试A猫粮", amountG: 40 }, taboos: "不能吃牛肉" } });
    const first = buildCareContractTemplate(ordinary), second = buildCareContractTemplate(special);
    expect(first.tasks.map((task) => task.code)).toEqual(["CHECKIN", "FEED", "WATER", "LITTER", "OBSERVE", "CHECKOUT"]);
    expect(second.tasks.find((task) => task.code === "FEED")?.instruction).toContain("测试A猫粮");
    expect(second.tasks.find((task) => task.code === "FEED")?.instruction).toContain("40g");
    expect(second.tasks.find((task) => task.code === "OBSERVE")?.instruction).toContain("不强行抱起");
    expect(first.tasks).not.toEqual(second.tasks); expect(first.specialInstructions).not.toEqual(second.specialInstructions);
    expect(second.specialInstructions.find((item) => item.id === "shy")?.sources).toEqual([{ kind: "pet_profile", recordId: ordinary.pet.petId, field: "personality", text: "怕生" }]);
    expect(second.specialInstructions.every((item) => item.sources.length > 0)).toBe(true);
    expect(second.approval).toEqual({ state: "PENDING_OWNER", approvedBy: null, approvedAt: null });
    expect(second.pricing).toMatchObject({ state: "SIMULATED", budgetCents: 8000, offeredPriceCents: 8000 });
    expect(second.conflicts).toEqual([]);
  });
  it("matches each task with location/image/quantity/text/checkout evidence, preserving image roles", () => {
    const draft = buildCareContractTemplate(careInput());
    expect(Object.fromEntries(draft.tasks.map((task) => [task.code, task.evidenceRequirements]))).toEqual({ CHECKIN: ["LOCATION_EVENT"], FEED: ["IN_APP_IMAGE", "FEED_AMOUNT_TEXT"], WATER: ["BEFORE_IMAGE", "AFTER_IMAGE"], LITTER: ["BEFORE_IMAGE", "AFTER_IMAGE"], OBSERVE: ["OBSERVATION_TEXT"], CHECKOUT: ["CHECKOUT_EVENT", "FINAL_CHECKLIST"] });
    expect(draft.tasks.find((task) => task.code === "WATER")?.requiredEvidence).toEqual(["BEFORE", "AFTER"]);
    expect(draft.tasks[0].requiredEvidence).toEqual([]);
  });
  it("limits verification questions to two with expected answers from the exact authorized profile field", () => {
    const input = careInput(); const draft = buildCareContractTemplate(input);
    const questions = draft.tasks.flatMap((task) => task.verificationQuestions ?? []);
    expect(questions).toHaveLength(2);
    for (const question of questions) {
      expect(question.expectedSource.kind).toBe("pet_profile"); expect(question.expectedSource.recordId).toBe(input.pet.petId);
      expect(question.expectedAnswer).toBe(input.pet[question.expectedSource.field as "color" | "name"]);
      expect(question.options).toContain(question.expectedAnswer);
    }
    const noColor = careInput({ pet: { petId: input.pet.petId, name: input.pet.name, species: "猫" } });
    expect(buildCareContractTemplate(noColor).tasks.flatMap((task) => task.verificationQuestions ?? [])).toHaveLength(1);
    const invalid = structuredClone(draft); invalid.tasks[0].verificationQuestions = questions;
    expect(personalizedCareContractSchema.safeParse(invalid).success).toBe(false);
  });
  it("allows owner removal and wording edits only as a fresh draft version with the answer source intact", () => {
    const original = buildCareContractTemplate(careInput());
    const revised = reviseCareQuestions(original, [{ id: "verify-color", prompt: "请确认你看到的毛色", options: ["橘色", "无法确认"] }, { id: "verify-name", remove: true }], 2);
    const questions = revised.tasks.flatMap((task) => task.verificationQuestions ?? []);
    expect(questions).toHaveLength(1); expect(questions[0]).toMatchObject({ prompt: "请确认你看到的毛色", expectedAnswer: "橘色", expectedSource: { field: "color" } });
    expect(original.version).toBe(1); expect(original.tasks.flatMap((task) => task.verificationQuestions ?? [])).toHaveLength(2);
    expect(revised.version).toBe(2); expect(revised.contentHash).not.toBe(original.contentHash); expect(revised.contentHash).toBe(hashCareContract(revised));
    expect(() => reviseCareQuestions(original, [{ id: "verify-color", options: ["黑色", "白色"] }], 2)).toThrow();
    expect(() => reviseCareQuestions(original, [], 1)).toThrow("CARE_QUESTION_EDIT_INVALID");
    expect(() => reviseCareQuestions(original, [{ id: "foreign", remove: true }], 2)).toThrow("CARE_QUESTION_EDIT_UNKNOWN");
  });
  it("retries malformed JSON once and falls back to the pure template without marking real success", async () => {
    const input = careInput(); const model = careModel(() => "{broken");
    const result = await generateCareContract(input, model);
    expect(model.complete).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ mode: "fake", modelAttempts: 2, fallbackReason: "MODEL_INVALID_AFTER_RETRY" });
    expect(result.draft).toEqual(buildCareContractTemplate(input));
    expect(personalizedCareContractSchema.safeParse(result.draft).success).toBe(true);
  });
  it("accepts a valid second attempt, with server facts and confirmation preserved", async () => {
    const model = careModel((request, attempt) => attempt === 1 ? "{}" : orderedModelResponse(request));
    const result = await generateCareContract(careInput(), model);
    expect(result).toMatchObject({ mode: "real", modelAttempts: 2 });
    expect(result.draft.contentHash).toBe(hashCareContract(result.draft));
    expect(result.draft.approval.state).toBe("PENDING_OWNER");
  });
  it.each(["empty", "timeout", "unknown-fragment", "invented-facts"])("returns explicit rule fallback on %s", async (kind) => {
    const model = careModel(() => { if (kind === "timeout") throw new Error("synthetic-private-upstream-error"); return kind === "empty" ? null : kind === "unknown-fragment" ? '{"instructionIds":["invented-medical-task"],"questionIds":[]}' : '{"instructionIds":[],"questionIds":[],"priceCents":1,"approval":"APPROVED"}'; });
    const result = await generateCareContract(careInput(), model);
    expect(result.mode).toBe("fake"); expect(result.modelAttempts).toBe(2); expect(result.fallbackReason).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain("synthetic-private-upstream-error");
    expect(result.draft.tasks).toHaveLength(6);
  });
  it("uses the deterministic template without any call when a provider key is absent", async () => {
    const result = await generateCareContract(careInput(), createLlmAdapter({ env: {} }));
    expect(result).toMatchObject({ mode: "fake", modelAttempts: 0, fallbackReason: "MISSING_API_KEY" });
  });
  it("returns unresolved time, quote, feeding and service-range conflicts instead of deciding", () => {
    const input = careInput();
    input.pet.feeding = { foodBrand: "测试A猫粮", amountG: 40 };
    input.request.known.feedingAmountG = 60;
    input.request.sourceSpans.push({ field: "feedingAmountG", text: "本次喂60克", source: "owner_message" });
    input.request.known.durationMinutes = 90;
    input.request.sourceSpans.push({ field: "durationMinutes", text: "服务90分钟", source: "owner_message" });
    input.provider!.quoteCents = 9900;
    input.provider!.availableWindow = { start: "2030-01-03T09:30:00+08:00", end: "2030-01-03T11:00:00+08:00" };
    input.provider!.taskCodes = ["CHECKIN", "FEED", "WATER", "OBSERVE", "CHECKOUT"];
    const draft = buildCareContractTemplate(input);
    expect(draft.conflicts.map((issue) => issue.code)).toEqual(expect.arrayContaining(["FEED_AMOUNT_CONFLICT", "TIME_WINDOW_CONFLICT", "PRICE_CONFLICT", "PROVIDER_TIME_CONFLICT", "PROVIDER_TASK_SCOPE"]));
    expect(draft.tasks.find((task) => task.code === "FEED")?.instruction).not.toMatch(/投喂(?:40|60)g/);
    expect(draft.pricing).toEqual({ budgetCents: 8000, offeredPriceCents: 9900, state: "SIMULATED" });
    expect(draft.approval.state).toBe("PENDING_OWNER");
  });
  it("keeps missing time, price and brand absent and asks for confirmation", () => {
    const input = careInput(); input.request.known = { serviceType: "CAT_HOME_VISIT" }; delete input.provider;
    input.pet.feeding = { amountG: 40 };
    const draft = buildCareContractTemplate(input);
    expect(draft.visitWindow.start).toBeUndefined(); expect(draft.visitWindow.end).toBeUndefined();
    expect(draft.pricing.budgetCents).toBeUndefined(); expect(draft.pricing.offeredPriceCents).toBeUndefined();
    expect(draft.conflicts.map((issue) => issue.code)).toEqual(expect.arrayContaining(["MISSING_VISIT_WINDOW", "MISSING_PRICE", "MISSING_FOOD_BRAND"]));
  });
  it("omits a task only on explicit owner preference and refuses contradictory boundary/feeding omissions", () => {
    const input = careInput();
    input.request.known.specialRequirements = ["本次不用换水", "不要签到", "不需要喂食"];
    input.request.sourceSpans.push({ field: "specialRequirements", text: input.request.known.specialRequirements.join("；"), source: "owner_message" });
    input.pet.feeding = { foodBrand: "测试A猫粮", amountG: 40 };
    const draft = buildCareContractTemplate(input);
    expect(draft.tasks.map((task) => task.code)).not.toContain("WATER");
    expect(draft.omittedTasks[0]).toMatchObject({ code: "WATER", sources: [{ kind: "request", text: "本次不用换水" }] });
    expect(draft.tasks.map((task) => task.code)).toContain("CHECKIN");
    expect(draft.conflicts.map((issue) => issue.code)).toEqual(expect.arrayContaining(["REQUIRED_TASK_CONFLICT", "FEED_TASK_CONFLICT"]));
  });
  it("records health statements only as owner quotations, with medical execution referred to humans", () => {
    const input = careInput(); input.pet.healthNotes = "主人说每天需要用药，具体由专业人员确认";
    const draft = buildCareContractTemplate(input);
    expect(draft.specialInstructions.find((item) => item.id === "healthNotes")?.sources[0].text).toBe(input.pet.healthNotes);
    expect(draft.conflicts.some((issue) => issue.code === "MEDICAL_REVIEW")).toBe(true);
    expect(draft.tasks.some((task) => /用药|剂量|处方|治疗/.test(task.instruction.replace("不作疾病诊断或用药建议", "")))).toBe(false);
  });
  it("keeps model requests and returned drafts free of full addresses, phone numbers and credentials", async () => {
    const input = careInput(); input.pet.careNotes = "怕生；服务地点是测试大厦A座1201室；联系我139 1234 5678；门禁123456；sk-synthetic-private-value";
    input.request.known.serviceAddressRef = "opaque-owner-location-private";
    input.request.sourceSpans.push({ field: "serviceAddressRef", text: "opaque-owner-location-private", source: "owner_message" });
    const model = careModel(orderedModelResponse);
    const result = await generateCareContract(input, model);
    const all = JSON.stringify(result) + JSON.stringify(model.complete.mock.calls);
    for (const secret of ["测试大厦A座1201室", "139 1234 5678", "123456", "sk-synthetic-private-value", "opaque-owner-location-private"]) expect(all).not.toContain(secret);
  });
  it("does not infer fear from an explicit not-shy profile and adds only sourced history reminders", () => {
    const input = careInput(); input.pet.personality = "不怕生";
    input.historyOmissions = [{ code: "WATER", reportId: "report-old-1", quote: "换水后图缺失" }];
    const draft = buildCareContractTemplate(input);
    expect(draft.specialInstructions.some((item) => item.id === "shy")).toBe(false);
    expect(draft.specialInstructions.find((item) => item.id === "history-0")?.sources[0]).toMatchObject({ kind: "service_history", recordId: "report-old-1", text: "换水后图缺失" });
  });
  it("does not promote a daily total or ambiguous per-feed amounts into one visit's feeding quantity", () => {
    const input = careInput(); input.pet.diet = "每天80g，分多次喂食";
    let draft = buildCareContractTemplate(input);
    expect(draft.specialInstructions.some((item) => item.id === "feed-amount")).toBe(false);
    expect(draft.tasks.find((task) => task.code === "FEED")?.instruction).not.toContain("80g");
    input.pet.diet = "每次20g；每次40g";
    draft = buildCareContractTemplate(input);
    expect(draft.conflicts.some((issue) => issue.code === "AMBIGUOUS_FEED_AMOUNT")).toBe(true);
    expect(draft.specialInstructions.some((item) => item.id === "feed-amount")).toBe(false);
  });
  it("flags explicit dietary taboo conflicts without replacing the owner's food choice", () => {
    const input = careInput(); input.pet.feeding = { foodBrand: "测试鸡肉粮", amountG: 40 }; input.pet.taboos = "不能吃鸡肉";
    const draft = buildCareContractTemplate(input);
    expect(draft.conflicts.find((issue) => issue.code === "DIET_TABOO_CONFLICT")?.sources).toEqual(expect.arrayContaining([expect.objectContaining({ field: "feeding.foodBrand", text: "测试鸡肉粮" }), expect.objectContaining({ field: "taboos", text: "不能吃鸡肉" })]));
    expect(draft.specialInstructions.find((item) => item.id === "food-brand")?.text).toContain("测试鸡肉粮");
    expect(draft.approval.state).toBe("PENDING_OWNER");
  });
  it("adds requested observation photos and flags requests that contradict mandatory evidence", () => {
    const input = careInput(); input.request.known.specialRequirements = ["观察时拍一张照片", "不要拍照"];
    input.request.sourceSpans.push({ field: "specialRequirements", text: "观察时拍一张照片；不要拍照", source: "owner_message" });
    const draft = buildCareContractTemplate(input);
    const observe = draft.tasks.find((task) => task.code === "OBSERVE")!;
    expect(observe.evidenceRequirements).toEqual(["OBSERVATION_TEXT", "IN_APP_IMAGE"]); expect(observe.requiredEvidence).toEqual(["SINGLE"]);
    expect(observe.sources).toContainEqual(expect.objectContaining({ kind: "request", text: "观察时拍一张照片" }));
    expect(draft.conflicts.some((issue) => issue.code === "EVIDENCE_PREFERENCE_CONFLICT")).toBe(true);
    const bad = structuredClone(draft); bad.tasks.find((task) => task.code === "WATER")!.evidenceRequirements = [];
    expect(personalizedCareContractSchema.safeParse(bad).success).toBe(false);
  });
  it("does not use unsourced prices or turn medicine quantities into feeding instructions", () => {
    const input = careInput(); input.request.sourceSpans = input.request.sourceSpans.filter((span) => span.field !== "budgetCents");
    input.request.known.feedingAmountG = 0.5; input.request.sourceSpans.push({ field: "feedingAmountG", text: "主人说喂药0.5g", source: "owner_message" });
    const draft = buildCareContractTemplate(input);
    expect(draft.pricing.budgetCents).toBeUndefined();
    expect(draft.conflicts.map((issue) => issue.code)).toEqual(expect.arrayContaining(["UNSOURCED_REQUEST_FIELD", "MEDICAL_REVIEW"]));
    expect(draft.tasks.find((task) => task.code === "FEED")?.instruction).not.toContain("0.5g");
  });
  it("keeps a 30-minute service inside a 60-minute availability window without choosing its actual start", () => {
    const input = careInput(); input.request.known.durationMinutes = 30;
    input.request.sourceSpans.push({ field: "durationMinutes", text: "预计服务30分钟", source: "owner_message" });
    const draft = buildCareContractTemplate(input);
    expect(draft.durationMinutes).toBe(30); expect(draft.visitWindow).toEqual({ start: input.request.known.preferredStart, end: input.request.known.preferredEnd });
    expect(draft.conflicts.some((issue) => issue.code === "TIME_WINDOW_CONFLICT")).toBe(false);
  });
  it("uses only explicitly supplied profile count and breed for numeric/choice verification", () => {
    const input = careInput(); input.pet.catCount = 2; input.pet.breed = "测试短毛猫"; delete input.pet.color;
    const draft = buildCareContractTemplate(input);
    const questions = draft.tasks.flatMap((task) => task.verificationQuestions ?? []);
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({ kind: "number", expectedAnswer: 2, expectedSource: { field: "catCount", text: "2" } });
    expect(questions[1]).toMatchObject({ kind: "choice", expectedAnswer: "测试短毛猫", expectedSource: { field: "breed" } });
  });
  it("retains both parties' different terms and missing details without calculating a tier price", () => {
    const input = careInput(); input.request.known.budgetCents = 6000;
    input.request.sourceSpans.find((span) => span.field === "budgetCents")!.text = "客户出价60元";
    delete input.provider!.quoteCents; input.provider!.pricingTerms = "商户按距离阶梯报价，后端待核价";
    input.provider!.cancellationTerms = "不足24小时退还预付款的一半";
    input.commercialReview = { priceDisagreement: true }; delete input.careDetails;
    const draft = buildCareContractTemplate(input);
    expect(draft.pricing).toEqual({ budgetCents: 6000, state: "SIMULATED" });
    expect(draft.cancellationTerms).toBeUndefined();
    expect(draft.commercialTerms).toMatchObject({ ownerCancellationTerms: input.ownerCancellationTerms!.value, providerCancellationTerms: input.provider!.cancellationTerms, providerPricingTerms: input.provider!.pricingTerms });
    expect(draft.conflicts.map((issue) => issue.code)).toEqual(expect.arrayContaining(["PRICE_CONFLICT", "CANCELLATION_CONFLICT", "MISSING_SUPPLIES_LOCATION", "MISSING_EMERGENCY_PLAN"]));
    expect(draft.conflicts.every((issue) => issue.question.startsWith("待双方确认："))).toBe(true);
    // 疫苗情况、饮水类型选填：缺了不挡确认，协议里如实写“未知”
    expect(draft.conflicts.map((issue) => issue.code)).not.toEqual(expect.arrayContaining(["MISSING_VACCINATION_STATUS"]));
    expect(JSON.stringify(draft.specialInstructions)).toMatch(/疫苗情况：未知/);
    expect(JSON.stringify(draft.specialInstructions)).toMatch(/饮水类型：未知/);
  });
});
