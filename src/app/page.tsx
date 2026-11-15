import { redirect } from "next/navigation";
import { requirePageUser } from "@/server/auth/page-user";

export default async function HomePage() {
  await requirePageUser("/mobile");
  redirect("/mobile");
}
