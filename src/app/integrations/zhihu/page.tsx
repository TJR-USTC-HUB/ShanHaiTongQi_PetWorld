import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import ZhihuConnection from "./zhihu-connection";

export default async function ZhihuPage() {
  if (!await getCurrentUser()) redirect("/login?next=%2Fintegrations%2Fzhihu");
  return <ZhihuConnection />;
}
