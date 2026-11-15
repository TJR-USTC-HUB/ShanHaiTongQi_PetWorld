"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Card, StatusCard } from "@/components/ui";

export function DemoDirector({ database, model, https, vision }: { database: string; model: { mode: string; configured: boolean; model: string | null }; https: boolean; vision?: { enabled: boolean; keyConfigured: boolean; mode: string } }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function reset() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/demo/reset", { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "演示数据重置失败");
      setMessage(`已重置 ${body.data.removedOrders} 笔旧订单，请继续生成阶段数据。`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "演示数据重置失败"); }
    finally { setBusy(false); }
  }
  return <div className="stack" data-testid="demo-director">
    <Card><div className="section-heading"><h2>演示导演页</h2><span className="tag tag-soft">DEMO_MODE</span></div><p className="muted">这里只准备演示数据，不代替主人、宠托师或管理员执行订单动作。</p><div className="stack"><p className="muted">数据库：{database}</p><p className="muted">文本模型：{model.configured ? `${model.model ?? "已配置"} · ${model.mode}` : "未配置，使用规则路径"}</p><p className="muted" data-testid="demo-vision-status">图片内容核验：{!vision ? "未知" : !vision.enabled ? "未开启（.env 加 VISION_VERIFY=on 后重启）" : vision.mode === "fake" ? "已开启，但当前为规则模式（AI_MODE=fake）" : vision.keyConfigured ? "已开启 · gpt-6-astra（OpenDev）" : "已开启，但没有配置 OPENDEV_API_KEY，将如实标注未核验"}</p><p className="muted">当前访问：{https ? "HTTPS" : "HTTP（真机相机/定位需 HTTPS）"}</p></div>{message && <StatusCard type={message.startsWith("已重置") ? "success" : "error"} title={message} />}</Card>
    <Card><h2>场景入口</h2><div className="quick-actions"><Link className="ui-button ui-button-primary" href="/mobile">手机端（正式演示入口）</Link><Link className="ui-button ui-button-secondary" href="/assistant">P8 主人：建档与协议（旧页）</Link><Link className="ui-button ui-button-secondary" href="/sitter/tasks">P9 宠托师：任务列表</Link><Link className="ui-button ui-button-secondary" href="/admin">P10 管理员：运营记录</Link></div></Card>
    <Card><h2>数据准备</h2><div className="quick-actions"><Button onClick={() => void reset()} disabled={busy}>{busy ? "正在重置" : "重置演示数据"}</Button></div><p className="muted">阶段数据脚本：<code>pnpm demo:seed-stages</code>（运行后刷新本页入口）。</p></Card>
  </div>;
}
