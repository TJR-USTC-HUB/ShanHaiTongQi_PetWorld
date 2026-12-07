import { AppCover } from "@/components/cover/AppCover";
import { getCurrentUser } from "@/server/auth/session";

/** 进入网站展示全屏暖纸开屏动画并自动跳转（已登录进首页，未登录进登录页）。 */
export default async function HomePage() {
  const user = await getCurrentUser();
  return <AppCover signedIn={Boolean(user)} displayName={user?.displayName ?? null} />;
}
