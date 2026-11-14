import { PageShell } from "@/components/layout/PageShell";
import { NotificationsPanel } from "@/components/notifications/NotificationsPanel";

export default function NotificationsPage() {
  return <PageShell title="通知" eyebrow="只显示当前身份可见的站内通知"><NotificationsPanel /></PageShell>;
}
