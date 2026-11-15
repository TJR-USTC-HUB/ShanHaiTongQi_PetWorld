import { describe, expect, it } from "vitest";
import { summarizeSession, taskWordsFromContract } from "@/server/identity/session-title";

describe("历史会话标题：用一句话概括任务内容", () => {
  it("有协议任务时：宠物名 + 上门 + 任务（不含签到签退）", () => {
    const words = taskWordsFromContract({ tasks: [{ code: "CHECKIN" }, { code: "FEED" }, { code: "WATER" }, { code: "OBSERVE" }, { code: "CHECKOUT" }] });
    expect(words).toEqual(["喂食", "换水", "观察"]);
    expect(summarizeSession({ petName: "豆包", taskWords: words, hasOrder: true })).toBe("豆包 · 上门喂食、换水、观察");
  });
  it("猫的协议带清洁；任务重复只写一次；未知任务码忽略", () => {
    expect(taskWordsFromContract({ tasks: [{ code: "feed" }, { code: "FEED" }, { code: "LITTER" }, { code: "XYZ" }] })).toEqual(["喂食", "清洁"]);
    expect(taskWordsFromContract(null)).toEqual([]);
    expect(taskWordsFromContract({ tasks: "x" })).toEqual([]);
  });
  it("没有协议时按已有信息概括，信息越少越朴素", () => {
    expect(summarizeSession({ petName: "旺财", hasOrder: true })).toBe("旺财 · 上门照护");
    expect(summarizeSession({ petName: "旺财", hasRequest: true })).toBe("旺财 · 上门照护");
    expect(summarizeSession({ petSpecies: "狗", hasRequest: true })).toBe("狗 · 上门照护");
    expect(summarizeSession({ petDraftNames: ["豆包", "旺财"] })).toBe("豆包、旺财 · 建立宠物档案");
    expect(summarizeSession({ firstUserMessage: "  我想请人帮忙照看\n一下我家的金鱼，出差三天  " })).toBe("我想请人帮忙照看 一下我家的金鱼，…");
    expect(summarizeSession({})).toBe("新对话");
  });
  it("标题不会太长", () => {
    expect(summarizeSession({ petName: "一只名字特别特别特别特别长的宠物", taskWords: ["喂食", "换水", "清洁", "观察"], hasOrder: true }).length).toBeLessThanOrEqual(24);
  });
});
