/**
 * 遛狗轨迹核对（确定性规则，不依赖模型）。
 * 输入是宠托师手机上报的定位点；只回答：遛了多久、累计走了多远、有没有不合理的快速移动。
 * 不能证明“狗一直在身边”，也不还原完整路线；定位点的时间来自手机，所以只做一致性检查。
 */
export type TrackPoint = { latitude: number; longitude: number; accuracyM?: number | null; recordedAt: Date };

/** 精度比这个差的点不参与计算 */
export const MAX_ACCURACY_M = 50;
/** 两点之间的移动小于这个距离视为定位抖动，不累计 */
export const JITTER_M = 3;
/** 步行/慢跑的合理上限：超过这个速度的片段不累计距离，并提示人工确认（可能乘车） */
export const MAX_WALK_SPEED_KMH = 25;
/** 两个点之间超过这个间隔，算轨迹中断 */
export const GAP_MS = 3 * 60_000;

export type TrackSummary = {
  pointCount: number;
  usedPointCount: number;
  durationMs: number;
  distanceM: number;
  maxSpeedKmh: number;
  firstAt: Date | null;
  lastAt: Date | null;
  fastSegments: number;
  gaps: number;
};

const R = 6_371_000;
export function haversineM(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = (value: number) => value * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude); const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function summarizeTrack(points: TrackPoint[]): TrackSummary {
  const usable = points.filter((point) => point.accuracyM == null || point.accuracyM <= MAX_ACCURACY_M)
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime())
    .filter((point, index, list) => index === 0 || point.recordedAt.getTime() !== list[index - 1].recordedAt.getTime());
  const summary: TrackSummary = { pointCount: points.length, usedPointCount: usable.length, durationMs: 0, distanceM: 0, maxSpeedKmh: 0, firstAt: null, lastAt: null, fastSegments: 0, gaps: 0 };
  if (!usable.length) return summary;
  summary.firstAt = usable[0].recordedAt; summary.lastAt = usable.at(-1)!.recordedAt;
  summary.durationMs = summary.lastAt.getTime() - summary.firstAt.getTime();
  for (let index = 1; index < usable.length; index++) {
    const from = usable[index - 1]; const to = usable[index];
    const dt = to.recordedAt.getTime() - from.recordedAt.getTime();
    const step = haversineM(from, to);
    if (dt > GAP_MS) summary.gaps++;
    const speed = step / (dt / 1000) * 3.6;
    summary.maxSpeedKmh = Math.max(summary.maxSpeedKmh, Math.round(speed * 10) / 10);
    if (speed > MAX_WALK_SPEED_KMH) { summary.fastSegments++; continue; }   // 疑似乘车：这一段不算
    if (step >= JITTER_M) summary.distanceM += step;
  }
  summary.distanceM = Math.round(summary.distanceM);
  return summary;
}

export type WalkVerdict = { state: "EVIDENCE_SUPPORTED" | "INSUFFICIENT" | "INCONSISTENT" | "HUMAN_REVIEW"; reason: string; findings: string[] };

/** 按协议里的最低时长和距离核对轨迹。 */
export function evaluateWalk(summary: TrackSummary, expect: { minMinutes: number; minMeters: number }): WalkVerdict {
  const minutes = Math.round(summary.durationMs / 60_000);
  const findings = [`WALK_TRACK:${minutes}分钟/${summary.distanceM}米/${summary.usedPointCount}个定位点`];
  if (summary.gaps) findings.push(`TRACK_GAPS:${summary.gaps}`);
  if (summary.usedPointCount < 2) return { state: "INSUFFICIENT", reason: "没有收到足够的遛狗定位点，请点“开始遛狗”并保持定位开启后再提交", findings: [...findings, "TRACK_MISSING"] };
  if (summary.fastSegments) return { state: "HUMAN_REVIEW", reason: `轨迹中有 ${summary.fastSegments} 段移动速度超过 ${MAX_WALK_SPEED_KMH} km/h（最高 ${summary.maxSpeedKmh} km/h），可能乘车，需要人工确认`, findings: [...findings, "TRACK_FAST_SEGMENT"] };
  if (minutes < expect.minMinutes) return { state: "INCONSISTENT", reason: `遛狗约 ${minutes} 分钟，少于约定的至少 ${expect.minMinutes} 分钟`, findings: [...findings, "WALK_TOO_SHORT"] };
  if (summary.distanceM < expect.minMeters) return { state: "INCONSISTENT", reason: `累计移动约 ${summary.distanceM} 米，少于约定的至少 ${expect.minMeters} 米`, findings: [...findings, "WALK_TOO_NEAR"] };
  return { state: "EVIDENCE_SUPPORTED", reason: `遛狗约 ${minutes} 分钟、累计移动约 ${summary.distanceM} 米，满足约定（至少 ${expect.minMinutes} 分钟、${expect.minMeters} 米）`, findings };
}

/** 演示用的模拟路线：在服务地点附近绕圈，结束于 end，按 intervalS 秒一个点。 */
export function demoRoute(center: { latitude: number; longitude: number }, minutes: number, meters: number, end: Date, intervalS = 30): TrackPoint[] {
  const count = Math.max(2, Math.floor(minutes * 60 / intervalS));
  const radiusM = Math.max(50, meters / (2 * Math.PI));
  const points: TrackPoint[] = [];
  for (let index = 0; index <= count; index++) {
    const angle = index / count * 2 * Math.PI;
    const north = Math.sin(angle) * radiusM; const east = (1 - Math.cos(angle)) * radiusM;
    points.push({
      latitude: center.latitude + north / 111_320,
      longitude: center.longitude + east / (111_320 * Math.cos(center.latitude * Math.PI / 180)),
      accuracyM: 8, recordedAt: new Date(end.getTime() - (count - index) * intervalS * 1000),
    });
  }
  return points;
}
