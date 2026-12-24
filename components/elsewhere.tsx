"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

function useElsewhere() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function send(method: "POST" | "DELETE", payload: { mint: string; place?: string }) {
    setWorking(true);
    setError(null);
    try {
      const response = await fetch("/api/elsewhere", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not save the note");
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the note");
    } finally {
      setWorking(false);
    }
  }
  return { send, error, working };
}

export function ElsewhereForm({ mint, name }: { mint: string; name: string }) {
  const { send, error, working } = useElsewhere();
  const [place, setPlace] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send("POST", { mint, place });
      }}
      className="mt-2 flex flex-wrap items-center gap-2"
    >
      <input
        value={place}
        onChange={(event) => setPlace(event.target.value)}
        required
        maxLength={60}
        autoComplete="off"
        aria-label={`Where you hold the missing ${name}`}
        placeholder="Still yours? Where is it?"
        className="w-56 rounded-full border border-line bg-card px-3 py-1"
      />
      <button type="submit" disabled={working} className="rounded-full bg-chip px-3 py-1 disabled:opacity-60">
        {working ? "Saving…" : "Held elsewhere"}
      </button>
      {error ? <span role="alert" className="text-loss">{error}</span> : null}
    </form>
  );
}

export function RemoveElsewhere({ mint, name }: { mint: string; name: string }) {
  const { send, error, working } = useElsewhere();
  return (
    <>
      <button type="button" disabled={working} aria-label={`Remove the ${name} note`} onClick={() => void send("DELETE", { mint })} className="cursor-pointer underline disabled:opacity-60">
        {working ? "Removing…" : "Remove"}
      </button>
      {error ? <span role="alert" className="ml-2 text-loss">{error}</span> : null}
    </>
  );
}
