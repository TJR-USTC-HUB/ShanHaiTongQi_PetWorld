import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Load the REAL public CommonJS module so we test the shipped display logic,
// not a reimplementation. No DB, no model, no network.
const require = createRequire(import.meta.url);
const modulePath = path.resolve(process.cwd(), "public/pet-world-verification.js");

type FindingView = { kind: string; tone: string; icon: string; title: string; detail: string };
type Api = {
  findingView: (raw: unknown) => FindingView;
  findings: (v: unknown) => FindingView[];
  html: (v: unknown, esc: (s: string) => string) => string;
};

const api = require(modulePath) as Api;

// Minimal HTML escaper mirroring what the pages pass to `html`.
const esc = (s: string): string =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const UNCLEAR = "VISION_UNCLEAR:食物碗（deepseek-flash；图片过暗，无法辨认是否有食物）";

describe("VISION_UNCLEAR (food vision uncertain -> human review)", () => {
  it("parses into kind vision / tone unknown with an EMPTY icon (no emoji)", () => {
    const view = api.findingView(UNCLEAR);
    expect(view.kind).toBe("vision");
    expect(view.tone).toBe("unknown");
    expect(view.icon).toBe("");
  });

  it("title states we cannot judge the subject and manual review is pending", () => {
    const view = api.findingView(UNCLEAR);
    expect(view.title).toContain("无法判断");
    expect(view.title).toContain("食物碗");
    // Must not assert the pet was physically unfed.
    expect(view.title).not.toContain("尚未喂食");
    expect(view.detail).not.toContain("尚未喂食");
  });

  it("detail surfaces the model name and the reason verbatim", () => {
    const view = api.findingView(UNCLEAR);
    expect(view.detail).toContain("deepseek-flash");
    expect(view.detail).toContain("图片过暗，无法辨认是否有食物");
    expect(view.detail).toContain("人工复核");
  });
});

describe("generic VISION_UNKNOWN", () => {
  it("does NOT claim the result is unaffected; redirects to human review / clearer photo", () => {
    const view = api.findingView("VISION_UNKNOWN:食物碗（deepseek-flash；置信度过低）");
    expect(view.tone).toBe("unknown");
    expect(view.detail).not.toContain("不影响本次结论");
    expect(view.detail).toContain("无法据此判定已完成");
    expect(view.detail).toContain("人工复核");
    expect(view.detail).toContain("deepseek-flash");
    expect(view.detail).toContain("置信度过低");
  });
});

describe("legacy VISION_NOT_FED marker compatibility", () => {
  const legacy = "VISION_NOT_FED:食物碗（rules；未匹配到食物类别）";

  it("no longer infers the physical pet is unfed", () => {
    const view = api.findingView(legacy);
    expect(view.title).toBe("照片中未明显看到食物，请补充符合要求的照片");
    expect(`${view.title}${view.detail}`).not.toContain("尚未喂食");
  });

  it("retains marker parsing but drops the emoji icon", () => {
    const view = api.findingView(legacy);
    expect(view.kind).toBe("vision");
    expect(view.icon).toBe("");
    // Still surfaces diagnostics for the legacy marker.
    expect(view.detail).toContain("rules");
    expect(view.detail).toContain("未匹配到食物类别");
  });
});

describe("html rendering", () => {
  it("renders UNKNOWN findings without the false '不影响' reassurance", () => {
    const out = api.html({ fulfillmentState: "HUMAN_REVIEW", ruleFindings: [UNCLEAR] }, esc);
    expect(out).toContain("无法判断");
    expect(out).not.toContain("不影响本次结论");
    expect(out).toContain("deepseek-flash");
  });

  it("escapes malicious model/reason strings instead of injecting HTML", () => {
    const evil = 'VISION_UNCLEAR:食物碗（<img src=x onerror=alert(1)>；<script>alert("xss")</script>）';
    const view = api.findingView(evil);
    // Raw parser keeps raw strings; escaping happens at render time.
    expect(view.detail).toContain("<img src=x onerror=alert(1)>");

    const out = api.html({ fulfillmentState: "HUMAN_REVIEW", ruleFindings: [evil] }, esc);
    expect(out).not.toContain("<img src=x onerror=alert(1)>");
    expect(out).not.toContain("<script>alert(");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("&lt;script&gt;");
  });

  it("escapes malicious subject in the title", () => {
    const out = api.html({ fulfillmentState: "HUMAN_REVIEW", ruleFindings: ["VISION_UNCLEAR:<b>碗</b>（model；图片过暗）"] }, esc);
    expect(out).toContain("&lt;b&gt;碗&lt;/b&gt;"); expect(out).not.toContain("<b>碗</b>");
  });
});
