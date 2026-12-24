"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

function usePlaceName(address: string) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function send(method: "POST" | "DELETE", name?: string) {
    setWorking(true);
    setError(null);
    try {
      const response = await fetch("/api/places", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, name }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not save the name");
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the name");
    } finally {
      setWorking(false);
    }
  }
  return { send, error, working };
}

export function PlaceNameForm({ address }: { address: string }) {
  const { send, error, working } = usePlaceName(address);
  const [name, setName] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send("POST", name);
      }}
      className="mt-2 flex flex-wrap items-center gap-2"
    >
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
        maxLength={60}
        autoComplete="off"
        aria-label={`Name for ${address}`}
        placeholder="Backpack, my other wallet…"
        className="w-56 rounded-full border border-line bg-card px-3 py-1"
      />
      <button type="submit" disabled={working} className="rounded-full bg-chip px-3 py-1 disabled:opacity-60">
        {working ? "Saving…" : "Save name"}
      </button>
      {error ? <span role="alert" className="text-loss">{error}</span> : null}
    </form>
  );
}

export function RemovePlaceName({ address, name }: { address: string; name: string }) {
  const { send, error, working } = usePlaceName(address);
  return (
    <>
      <button type="button" disabled={working} aria-label={`Remove the name ${name}`} onClick={() => void send("DELETE")} className="cursor-pointer underline disabled:opacity-60">
        {working ? "Removing…" : "Remove name"}
      </button>
      {error ? <span role="alert" className="ml-2 text-loss">{error}</span> : null}
    </>
  );
}
