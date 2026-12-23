import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_SECONDS, createSession, passwordMatches, sitePassword } from "@/lib/auth";

export async function POST(request: Request) {
  if (!sitePassword()) return Response.json({ error: "SITE_PASSWORD is not set on the server." }, { status: 503 });
  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  if (!passwordMatches(body?.password)) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return Response.json({ error: "Wrong password." }, { status: 401 });
  }
  (await cookies()).set(SESSION_COOKIE, createSession(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
  return Response.json({ ok: true });
}
