import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ACCEPTANCE_BLOCKING_ISSUE_TYPES,
  collectAcceptanceBlockers,
  isAcceptanceBlockingIssue,
} from "@/lib/contracts";

describe("acceptance gates", () => {
  it("blocks only the server issue types, including resolved and non-blocking cases", () => {
    expect([...ACCEPTANCE_BLOCKING_ISSUE_TYPES].sort()).toEqual([
      "EVIDENCE_CAPTURE_UNAVAILABLE",
      "MISSING_EVIDENCE",
      "OWNER_REJECTED",
      "PET_SAFETY_CONCERN",
    ]);
    expect(isAcceptanceBlockingIssue({ type: "LOCATION_CONFLICT", status: "OPEN" })).toBe(false);
    expect(isAcceptanceBlockingIssue({ type: "MISSING_EVIDENCE", status: "RESOLVED" })).toBe(false);
    expect(isAcceptanceBlockingIssue({ type: "OWNER_REJECTED", status: "HUMAN_REVIEW" })).toBe(true);

    const blockers = collectAcceptanceBlockers({
      orderIssues: [
        { id: "o1", type: "PET_SAFETY_CONCERN", status: "OPEN", reason: "安全" },
        { id: "o2", type: "LOCATION_CONFLICT", status: "OPEN", reason: "定位" },
      ],
      tasks: [{
        id: "t1",
        title: "喂食",
        issues: [
          { id: "t-miss", type: "MISSING_EVIDENCE", status: "WAITING_RESUBMISSION", reason: "缺图" },
          { id: "t-loc", type: "LOCATION_CONFLICT", status: "OPEN", reason: "任务定位" },
          { id: "t-done", type: "MISSING_EVIDENCE", status: "RESOLVED", reason: "已解决" },
        ],
      }],
    });
    expect(blockers.map((item) => item.issueId).sort()).toEqual(["o1", "t-miss"]);
    expect(blockers.every((item) => item.scope === "order" || item.taskTitle === "喂食")).toBe(true);
  });

  it("keeps aftersales ANSWERED and CLOSED labels distinct in the owner dialog script", () => {
    const source = readFileSync("public/mobile-v2/order-aftersales.js", "utf8");
    expect(source).toContain('ANSWERED: "客服已回复，待你确认"');
    expect(source).toContain('CLOSED: "已关闭结案"');
    expect(source).toContain('ANSWERED: { label: "客服已回复，待你确认"');
    expect(source).toContain('CLOSED: { label: "已关闭结案"');
    expect(source).toContain('title: "客服已回复，待你确认"');
    expect(source).toContain('title: "已关闭结案"');
    expect(source).not.toContain('finished ? "已处理"');
  });

  it("links order postcards back with pet and card context", () => {
    const source = readFileSync("public/mobile-v2/pocket-app.js", "utf8");
    expect(source).toContain("from=postcard&petId=");
    expect(source).toContain("cardId=");
    const owner = readFileSync("public/pet-world-owner.js", "utf8");
    expect(owner).toContain("window.ownerReportBack");
    expect(owner).toContain('pathname.startsWith("/mobile/pocket")');
    expect(owner).toContain('searchParams.get("from") !== "postcard"');
  });
});
