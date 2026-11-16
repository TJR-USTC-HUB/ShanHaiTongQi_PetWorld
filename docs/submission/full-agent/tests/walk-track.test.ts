import { describe, expect, it } from "vitest";
import { demoRoute, evaluateWalk, haversineM, summarizeTrack, type TrackPoint } from "@/server/orders/walk-track";

const t0 = new Date("2026-11-15T12:00:00Z");
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
/** 沿正东走：每秒 metersPerSecond 米 */
function walk(seconds: number, metersPerSecond: number, step = 10): TrackPoint[] {
  const out: TrackPoint[] = [];
  for (let s = 0; s <= seconds; s += step) out.push({ latitude: 39.98, longitude: 116.3 + (s * metersPerSecond) / (111_320 * Math.cos(39.98 * Math.PI / 180)), accuracyM: 6, recordedAt: at(s) });
  return out;
}

describe("遛狗轨迹核对", () => {
  it("haversine：经度 0.001 度在北京约 85 米", () => expect(haversineM({ latitude: 39.98, longitude: 116.3 }, { latitude: 39.98, longitude: 116.301 })).toBeGreaterThan(80));
  it("正常步行 30 分钟、约 1.8 公里：满足约定", () => {
    const summary = summarizeTrack(walk(30 * 60, 1.0));
    expect(summary.durationMs).toBe(30 * 60_000);
    expect(summary.distanceM).toBeGreaterThan(1700); expect(summary.distanceM).toBeLessThan(1900);
    expect(evaluateWalk(summary, { minMinutes: 24, minMeters: 720 }).state).toBe("EVIDENCE_SUPPORTED");
  });
  it("站着不动（只有抖动）：时长够但距离不够 → 不一致", () => {
    const jitter = walk(30 * 60, 0).map((point, index) => ({ ...point, longitude: point.longitude + (index % 2) * 0.00001 }));
    const summary = summarizeTrack(jitter);
    expect(summary.distanceM).toBe(0);
    expect(evaluateWalk(summary, { minMinutes: 24, minMeters: 720 })).toMatchObject({ state: "INCONSISTENT", findings: expect.arrayContaining(["WALK_TOO_NEAR"]) });
  });
  it("只遛了 8 分钟：时长不够", () => {
    expect(evaluateWalk(summarizeTrack(walk(8 * 60, 1.2)), { minMinutes: 24, minMeters: 720 })).toMatchObject({ state: "INCONSISTENT", findings: expect.arrayContaining(["WALK_TOO_SHORT"]) });
  });
  it("没有轨迹 / 只有一个点：证据不足，要求重新开始并保持定位", () => {
    expect(evaluateWalk(summarizeTrack([]), { minMinutes: 10, minMeters: 300 }).state).toBe("INSUFFICIENT");
    expect(evaluateWalk(summarizeTrack(walk(0, 1)), { minMinutes: 10, minMeters: 300 }).state).toBe("INSUFFICIENT");
  });
  it("中途出现 40 km/h 的片段（乘车）：这段不累计距离，转人工确认", () => {
    const points = [...walk(10 * 60, 1.0), ...walk(60, 11, 10).map((point) => ({ ...point, recordedAt: at(10 * 60 + (point.recordedAt.getTime() - t0.getTime()) / 1000 + 10) }))];
    const summary = summarizeTrack(points);
    expect(summary.fastSegments).toBeGreaterThan(0);
    expect(evaluateWalk(summary, { minMinutes: 5, minMeters: 100 })).toMatchObject({ state: "HUMAN_REVIEW", findings: expect.arrayContaining(["TRACK_FAST_SEGMENT"]) });
  });
  it("精度太差的点（>50 米）不参与计算；中断超过 3 分钟记为轨迹中断", () => {
    const bad = walk(120, 1).map((point) => ({ ...point, accuracyM: 200 }));
    expect(summarizeTrack(bad).usedPointCount).toBe(0);
    const gappy = [...walk(60, 1), ...walk(60, 1).map((point) => ({ ...point, recordedAt: at(60 + 5 * 60 + (point.recordedAt.getTime() - t0.getTime()) / 1000) }))];
    expect(summarizeTrack(gappy).gaps).toBe(1);
  });
  it("演示路线：按约定时长和距离生成，核对通过", () => {
    const route = demoRoute({ latitude: 39.983, longitude: 116.307 }, 30, 1500, t0);
    const summary = summarizeTrack(route);
    expect(Math.round(summary.durationMs / 60_000)).toBe(30);
    expect(summary.distanceM).toBeGreaterThan(1400); expect(summary.distanceM).toBeLessThan(1600);
    expect(summary.fastSegments).toBe(0);
    expect(evaluateWalk(summary, { minMinutes: 24, minMeters: 720 }).state).toBe("EVIDENCE_SUPPORTED");
  });
});
