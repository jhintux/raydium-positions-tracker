import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, sessionIsValid } from "./auth";

export async function isSignedIn() {
  return sessionIsValid((await cookies()).get(SESSION_COOKIE)?.value);
}

/** proxy.ts already turns strangers away; pages check again so one matcher mistake cannot open them. */
export async function requireSession() {
  if (!(await isSignedIn())) redirect("/login");
}

/** For route handlers: the response to send back, or null when signed in. */
export async function refuseStranger() {
  return (await isSignedIn()) ? null : Response.json({ error: "Your session ended. Sign in again." }, { status: 401 });
}
