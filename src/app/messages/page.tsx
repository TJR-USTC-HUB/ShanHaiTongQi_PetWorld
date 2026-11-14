import { redirect } from "next/navigation";

/** Messaging is outside V1.3; preserve old links without exposing a dead page. */
export default function MessagesPage() {
  redirect("/");
}
