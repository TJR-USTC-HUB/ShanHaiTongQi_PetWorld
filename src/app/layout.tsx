import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "山海同栖", description: "让每只宠物成为自己世界的主角" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
