"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function CostForm({ nftMint, cost, note }: { nftMint: string; cost: string | null; note: string }) {
  const router = useRouter();
  const [amount, setAmount] = useState(cost ?? "");
  const [reason, setReason] = useState(note);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState<"save" | "remove" | null>(null);

  async function send(action: "save" | "remove") {
    setWorking(action);
    setFailed(false);
    setMessage(null);
    try {
      const response = await fetch("/api/costs", {
        method: action === "save" ? "POST" : "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "save" ? { nftMint, cost: amount, note: reason } : { nftMint }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not save the cost");
      if (action === "remove") {
        setAmount("");
        setReason("");
      }
      setMessage(action === "save" ? "Saved. Profits are recalculated." : "Removed. The cost is calculated from the history again.");
      router.refresh();
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Could not save the cost");
    } finally {
      setWorking(null);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send("save");
      }}
      className="mt-4 flex max-w-xl flex-col gap-4"
    >
      <label className="flex flex-col gap-1 text-sm">
        Total cost in USDC
        <input
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          required
          inputMode="decimal"
          autoComplete="off"
          placeholder="2031.52"
          className="num rounded-xl border border-line bg-card px-3 py-2 text-base"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Why (optional)
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={200}
          autoComplete="off"
          className="rounded-xl border border-line bg-card px-3 py-2 text-base"
        />
      </label>
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={working != null} className="w-fit rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60">
          {working === "save" ? "Recalculating…" : "Save cost"}
        </button>
        {cost != null ? (
          <button type="button" disabled={working != null} onClick={() => void send("remove")} className="cursor-pointer text-sm underline disabled:opacity-60">
            {working === "remove" ? "Recalculating…" : "Use the calculated cost"}
          </button>
        ) : null}
      </div>
      {message ? <p role="status" className={failed ? "text-sm text-loss" : "text-sm text-gain"}>{message}</p> : null}
    </form>
  );
}
