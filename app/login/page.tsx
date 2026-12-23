import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoginForm } from "@/components/login-form";
import { MIN_PASSWORD_LENGTH, safeNext, sitePassword } from "@/lib/auth";
import { isSignedIn } from "@/lib/session";

export const instant = false;

type Search = Promise<{ next?: string | string[] }>;

export default function LoginPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<p className="text-muted">Loading sign in…</p>}>
      <LoginBody searchParams={searchParams} />
    </Suspense>
  );
}

async function LoginBody({ searchParams }: { searchParams: Search }) {
  await connection();
  const next = safeNext((await searchParams).next);
  if (await isSignedIn()) redirect(next);
  return (
    <section>
      <h1 className="text-3xl tracking-tight">Sign in</h1>
      {sitePassword() ? (
        <LoginForm next={next} />
      ) : (
        <p className="mt-2 max-w-xl text-muted">
          The site is closed until it has a password. Set SITE_PASSWORD on the server, at least {MIN_PASSWORD_LENGTH} characters, then deploy again.
        </p>
      )}
    </section>
  );
}
