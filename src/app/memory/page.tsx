import { redirect } from "next/navigation";

/** V1.3 removed the old memory/story surface. */
export default function MemoryPage() {
  redirect("/");
}
