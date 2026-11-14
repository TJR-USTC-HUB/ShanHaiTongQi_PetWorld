import { redirect } from "next/navigation";

/** V1.3 removed the standalone养护入口; send old bookmarks to the order assistant. */
export default function CarePage() {
  redirect("/assistant");
}
