"use client";

import { useState } from "react";

export function LoginForm({ next }: { next: string }) {
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setWorking(true);
    setMessage(null);
    try {
      const response = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not sign in");
      // A full load, so the header and every cached page are read again with the session.
      window.location.assign(next);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not sign in");
      setWorking(false);
    }
  }

  return (
    // method="post" keeps the password out of the address bar if the form is sent before the script loads.
    <form method="post" onSubmit={onSubmit} className="mt-6 flex max-w-xl flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input
          type="password"
          name="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          autoComplete="current-password"
          className="rounded-xl border border-line bg-card px-3 py-2 text-base"
        />
      </label>
      <button type="submit" disabled={working} className="w-fit rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60">
        {working ? "Signing in…" : "Sign in"}
      </button>
      {message ? <p role="alert" className="text-sm text-loss">{message}</p> : null}
    </form>
  );
}
