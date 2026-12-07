import { redirect } from "next/navigation";
import { AppCover } from "@/components/cover/AppCover";
import { getCurrentUser } from "@/server/auth/session";

/** 未登录访客先看封面，上滑进入登录；已登录用户直接进入手机端（/mobile → 线稿手账）。 */
export default async function HomePage() {
  const user = await getCurrentUser();
  if (user) redirect("/mobile/home");
  return <AppCover signedIn={false} displayName={null} />;
}
