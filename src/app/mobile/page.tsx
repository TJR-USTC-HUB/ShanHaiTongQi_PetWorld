import { redirect } from "next/navigation";
import { requirePageUser } from "@/server/auth/page-user";

export default async function MobilePage() {
  await requirePageUser("/mobile");
  redirect("/pet-world.html");
}
