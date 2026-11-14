import { redirect } from "next/navigation";

/** Community surfaces were removed from the V1.3 product baseline. */
export default function CommunityPage() {
  redirect("/");
}
