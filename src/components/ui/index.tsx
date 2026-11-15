import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "trust" }) {
  return <button className={`ui-button ui-button-${variant} ${className}`} {...props} />;
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) { return <input className="ui-input" {...props} />; }
export function Card({ children, className = "", ...props }: { children: ReactNode; className?: string } & HTMLAttributes<HTMLElement>) { return <section className={`ui-card ${className}`} {...props}>{children}</section>; }
export function BottomSheet({ children, className = "" }: { children: ReactNode; className?: string }) { return <section className={`ui-sheet ${className}`}>{children}</section>; }
export function StatusCard({ type, title, description, action }: { type: "loading" | "empty" | "error" | "success"; title: string; description?: string; action?: ReactNode }) { return <div className={`status-card status-${type}`} role={type === "error" ? "alert" : undefined}><strong>{title}</strong>{description && <p>{description}</p>}{action}</div>; }
export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) { return <StatusCard type="empty" title={title} description={description} action={action} />; }
export function LoadingState({ title = "正在加载" }: { title?: string }) { return <StatusCard type="loading" title={title} description="请稍等一下。" />; }
export function ErrorState({ title = "暂时没打开" }: { title?: string }) { return <StatusCard type="error" title={title} description="可以稍后再试一次。" />; }
