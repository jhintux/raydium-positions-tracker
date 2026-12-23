import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionIsValid } from "@/lib/auth";

/** Reachable without a session. The ledger endpoint checks the bot's key itself. */
const open = new Set(["/login", "/api/login", "/api/ledger"]);

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (open.has(pathname) || sessionIsValid(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Your session ended. Sign in again." }, { status: 401 });
  }
  const login = new URL("/login", request.url);
  if (pathname !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image|favicon\\.ico$).*)"],
};
