"use client";

import { useEffect, useState } from "react";
import { adminRequest } from "./client";
import { fulfillmentLabels, label, taskStatusLabels } from "./labels";

type Fulfillment = {
  serviceType: string;
  tasks: Array<{
    id: string; code: string; title: string; subjectName: string | null; status: string; fulfillmentState: string | null;
    evidences: Array<{ id: string }>;
    verifications: Array<{ fulfillmentState: string; ruleFindings: string[]; reason: string | null }>;
  }>;
  walk: null | {
    demo: boolean; expect: { minMinutes: number; minMeters: number };
    summary: { durationMinutes: number; distanceM: number; maxSpeedKmh: number; fastSegments: number; gaps: number };
    verdict: { state: string; reason: string }; last: { ageSeconds: number } | null;
    points: Array<{ latitude: number; longitude: number }>;
  };
};

const serviceLabels: Record<string, string> = {
  CAT_HOME_VISIT: "上门喂养照护", PET_HOME_VISIT: "上门喂养照护",
  PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗",
};
const taskLabels: Record<string, string> = {
  CHECKIN: "到场签到", FEED: "喂食", WATER: "换水", LITTER: "清理",
  OBSERVE: "观察记录", VENTILATE: "通风", PICKUP: "收取物品",
  BATH: "洗澡", GROOM: "美容造型", TRIM: "剪毛", WALK: "遛狗（全程定位）", CHECKOUT: "终检签退",
};
function findingText(finding: string) {
  const [code, ...rest] = finding.split(":");
  const tail = rest.join(":");
  switch (code) {
    case "WALK_TRACK": return `遛狗轨迹：${tail}`;
    case "WALK_TOO_SHORT": return "遛狗时长不足约定";
    case "WALK_TOO_NEAR": return "累计移动距离不足约定";
    case "TRACK_FAST_SEGMENT": return "轨迹中有超过 25 公里/小时的片段，需人工核对";
    case "TRACK_MISSING": return "没有收到足够的定位点";
    case "TRACK_GAPS": return `轨迹中断 ${tail} 次`;
    case "PHOTO_COMPARE": {
      const [verdict] = tail.split(":");
      return `前后对比：${verdict === "AS_EXPECTED" ? "有符合预期的可见变化" : verdict === "NO_VISIBLE_CHANGE" ? "看不出前后差别" : "无法判断"}`;
    }
    case "PHOTO_COMPARE_UNAVAILABLE": return "前后对比未能完成模型核验";
    case "PHOTO_TIMES_NOT_DISTINCT": return "前后图拍摄时间太接近";
    case "PHOTO_TIME_UNVERIFIED": return "拍摄时间未核验";
    case "MISSING_EVIDENCE": return "缺少必需证据";
    case "VISION_RELEVANT": return "图片内容与任务相关";
    case "VISION_IRRELEVANT": return "图片内容与任务不符，需人工核对";
    case "VISION_UNKNOWN": return "图片内容无法判断";
    default: return "其他核验记录，需人工核对";
  }
}
function WalkMap({ points }: { points: Array<{ latitude: number; longitude: number }> }) {
  if (points.length < 2) return null;
  const lats = points.map((point) => point.latitude);
  const lons = points.map((point) => point.longitude);
  const minLat = Math.min(...lats), minLon = Math.min(...lons);
  const span = Math.max(Math.max(...lats) - minLat, Math.max(...lons) - minLon, 1e-5);
  const path = points.map((point, index) => {
    const x = 8 + (point.longitude - minLon) / span * 84;
    const y = 92 - (point.latitude - minLat) / span * 84;
    return `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  return <svg viewBox="0 0 100 100" role="img" aria-label="遛狗路线示意图" className="admin-walk-map">
    <path d={path} fill="none" stroke="var(--brand)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

export function AdminFulfillmentSummary({ id }: { id: string }) {
  const [data, setData] = useState<Fulfillment | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void adminRequest<Fulfillment>(`/api/admin/orders/${encodeURIComponent(id)}/fulfillment`)
      .then(setData).catch((cause) => setError(cause instanceof Error ? cause.message : "任务与核验加载失败"));
  }, [id]);
  if (error) return <p role="alert" className="admin-alert error">{error}</p>;
  if (!data?.tasks.length) return null;
  return <section className="admin-panel" data-testid="admin-fulfillment">
    <div className="admin-panel-heading"><div><p className="admin-eyebrow">履约核验</p><h2>任务与核验 · {label(serviceLabels, data.serviceType, "其他服务")}</h2></div></div>
    <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>任务</th><th>对象</th><th>证据</th><th>核验结论</th><th>核验记录</th></tr></thead><tbody>
      {data.tasks.map((task) => {
        const latest = task.verifications[0];
        return <tr key={task.id}><td>{label(taskLabels, task.code, task.title)}</td><td>{task.subjectName ?? "—"}</td>
          <td>{task.evidences.length ? `${task.evidences.length} 张` : "—"}</td>
          <td>{label(fulfillmentLabels, latest?.fulfillmentState ?? task.fulfillmentState, label(taskStatusLabels, task.status))}{latest?.reason && <small className="admin-muted"> · {latest.reason}</small>}</td>
          <td>{latest?.ruleFindings?.length ? <ul className="admin-finding-list">{latest.ruleFindings.slice(0, 6).map((finding, index) => <li key={`${index}-${finding}`}>{findingText(finding)}</li>)}</ul> : "—"}</td>
        </tr>;
      })}
    </tbody></table></div>
    {data.walk && <div data-testid="admin-walk" className="admin-walk-summary"><WalkMap points={data.walk.points} />
      <div><strong>遛狗轨迹{data.walk.demo ? "（演示路线）" : ""}</strong>
        <p className="admin-muted">已遛 {data.walk.summary.durationMinutes} 分钟 · 累计 {data.walk.summary.distanceM} 米 · 最高 {data.walk.summary.maxSpeedKmh} 公里/小时{data.walk.last ? ` · 最近定位 ${data.walk.last.ageSeconds} 秒前` : ""}</p>
        <p className="admin-muted">约定至少 {data.walk.expect.minMinutes} 分钟、{data.walk.expect.minMeters} 米；轨迹中断 {data.walk.summary.gaps} 次，需核对的高速片段 {data.walk.summary.fastSegments} 段</p>
        <p>{data.walk.verdict.reason}</p>
      </div>
    </div>}
  </section>;
}
