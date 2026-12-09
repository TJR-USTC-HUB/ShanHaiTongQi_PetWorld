import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "山海同栖", description: "让每只宠物成为自己世界的主角" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Ma+Shan+Zheng&family=Noto+Sans+SC:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <link rel="stylesheet" href="/fonts/project-fonts.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}
