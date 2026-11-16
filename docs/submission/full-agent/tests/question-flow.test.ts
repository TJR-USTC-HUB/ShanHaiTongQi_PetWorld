import { describe, expect, it } from "vitest";
import type { ConversationState } from "@/lib/contracts";
import { nextQuestionTarget, quickRepliesFor, quickRepliesForState } from "@/server/agent/question-flow";

const base = (extra: Partial<ConversationState> = {}) => ({ conversationId: "c1", ownerId: "o1", revision: 1, context: { referenceTime: "2026-11-18T04:00:00Z", pets: [], known: {}, sourceSpans: [] }, petDrafts: [], ...extra }) as unknown as ConversationState;
const draft = (fields: Record<string, string>, confirmedPetId?: string) => ({ draftId: "d1", revision: 1, fields, sourceSpans: [], missingFields: [], ...(confirmedPetId ? { confirmedPetId } : {}) });

describe("追问的快捷选项", () => {
  it("宠物草稿缺饮食禁忌/注意事项：给选项 + “其他”输入框", () => {
    const state = base({ petDrafts: [draft({ species: "猫" })] as never });
    expect(nextQuestionTarget(state)).toBe("taboos");
    const quick = quickRepliesForState(state)!;
    expect(quick.items.map((item) => item.label)).toEqual(["没有禁忌", "不能喂零食", "不能吃鸡肉", "对海鲜过敏"]);
    expect(quick.items[0].value).toBe("没有饮食禁忌");
    expect(quick.other).toMatchObject({ input: "text" });
    const next = base({ petDrafts: [draft({ species: "猫", taboos: "没有" })] as never });
    expect(quickRepliesForState(next)).toMatchObject({ target: "careNotes" });
  });
  it("缺种类：给常见动物选项，其他可输入", () => {
    const quick = quickRepliesForState(base({ petDrafts: [draft({})] as never }))!;
    expect(quick.target).toBe("species");
    expect(quick.items.map((item) => item.label)).toContain("狗");
    expect(quick.other?.label).toBe("其他动物");
  });
  it("缺开始时间：推测三个时间 + 其他（日期时间输入）；已说过日期就沿用日期", () => {
    const request = { draftId: "r1", known: { serviceType: "PET_HOME_VISIT" }, missingRequired: ["preferredStart"], ownerQuestions: [], sourceSpans: [] };
    const state = base({ requestDraft: request as never, context: { referenceTime: "2026-11-18T04:00:00Z", pets: [{ petId: "p1", name: "奶糖", species: "猫" }], known: {}, sourceSpans: [] } as never });
    expect(quickRepliesForState(state)!.items.map((item) => item.label)).toEqual(["明天上午9点", "明天下午2点", "明天晚上7点"]);
    expect(quickRepliesForState(state)!.other).toMatchObject({ input: "datetime" });
    const withDate = base({ ...state, requestDraft: { ...request, sourceSpans: [{ field: "preferredDateText", text: "下周二", source: "owner_message" }] } as never });
    expect(quickRepliesForState(withDate)!.items.map((item) => item.label)).toEqual(["下周二上午9点", "下周二下午2点", "下周二晚上7点"]);
    expect(quickRepliesFor("preferredStart", { ...state, requestDraft: { ...request, known: { serviceType: "DOG_WALKING" } } as never })!.items[0].label).toBe("明天早上8点");
  });
  it("预算、时长、服务类型、宠物、地点", () => {
    const state = base({ context: { referenceTime: "2026-11-18T04:00:00Z", pets: [{ petId: "p1", name: "奶糖", species: "猫" }, { petId: "p2", name: "豆豆", species: "狗" }], known: {}, sourceSpans: [] } as never });
    expect(quickRepliesFor("budgetCents", state)!.items.map((item) => item.value)).toEqual(["预算50元", "预算80元", "预算100元", "预算150元"]);
    expect(quickRepliesFor("budgetCents", state)!.other).toMatchObject({ input: "number", prefix: "预算", suffix: "元" });
    expect(quickRepliesFor("durationMinutes", state)!.items[1]).toEqual({ label: "1小时", value: "服务1小时" });
    expect(quickRepliesFor("petId", state)!.items).toEqual([{ label: "全部都照护", value: "都要照顾" }, { label: "奶糖", value: "给奶糖" }, { label: "豆豆", value: "给豆豆" }]);
    expect(quickRepliesFor("serviceType", state)!.items.map((item) => item.label)).toEqual(["上门喂养照护", "洗护美容", "遛狗"]);
    expect(quickRepliesFor("serviceAddressRef", state)).toMatchObject({ kind: "address", items: [] });
    expect(quickRepliesFor("foodLocationRef", state)).toBeUndefined();
    expect(quickRepliesFor(undefined, state)).toBeUndefined();
  });
  it("没有要问的了：不给选项", () => {
    expect(quickRepliesForState(base({ petDrafts: [draft({ species: "猫", taboos: "没有", careNotes: "没有" })] as never }))).toBeUndefined();
  });
});

describe("多只宠物：说清楚现在问的是哪一只", () => {
  const two = base({ petDrafts: [{ ...draft({ species: "狗", color: "黑白斑点" }), draftId: "a" }, { ...draft({ species: "狗", color: "黑色" }), draftId: "b" }] as never });
  it("没名字用“毛色+种类”，选项带 subject", () => {
    expect(quickRepliesForState(two)).toMatchObject({ target: "taboos", subject: "黑白斑点狗" });
    const second = base({ petDrafts: [{ ...draft({ species: "狗", color: "黑白斑点", taboos: "没有", careNotes: "没有" }), draftId: "a" }, { ...draft({ species: "狗", color: "黑色" }), draftId: "b" }] as never });
    expect(quickRepliesForState(second)).toMatchObject({ target: "taboos", subject: "黑色狗" });
  });
  it("特征相同或没特征：用“第 n 只狗”；有名字用名字；只有一只不加前缀", () => {
    const same = base({ petDrafts: [{ ...draft({ species: "狗" }), draftId: "a" }, { ...draft({ species: "狗" }), draftId: "b" }] as never });
    expect(quickRepliesForState(same)?.subject).toBe("第1只狗");
    const named = base({ petDrafts: [{ ...draft({ species: "狗", name: "斑点" }), draftId: "a" }, { ...draft({ species: "狗" }), draftId: "b" }] as never });
    expect(quickRepliesForState(named)?.subject).toBe("斑点");
    expect(quickRepliesForState(base({ petDrafts: [draft({ species: "狗" })] as never }))?.subject).toBeUndefined();
  });
});
