import { redirect } from "next/navigation";
import { loginHref } from "@/lib/auth-navigation";
import { getCurrentUser } from "@/server/auth/session";

/** Personal pages must not disguise an expired session as an empty account. */
export async function requirePageUser(returnTo: string) {
  const user = await getCurrentUser();
  if (!user) redirect(loginHref(returnTo));
  return user;
}
