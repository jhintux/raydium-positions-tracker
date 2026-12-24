"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { shortAddress } from "@/lib/format";
import type { Wallet } from "@/lib/wallets";

function useWallets() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function send(method: "POST" | "DELETE", payload: { address: string; name?: string }) {
    setWorking(true);
    setError(null);
    try {
      const response = await fetch("/api/wallets", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not save the wallet");
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the wallet");
      return false;
    } finally {
      setWorking(false);
      router.refresh();
    }
  }
  return { send, error, working };
}

export function OtherWallets({ wallets }: { wallets: Wallet[] }) {
  return (
    <div className="mt-8">
      <h2 className="text-lg">Other wallets</h2>
      <p className="mt-1 max-w-xl text-sm text-muted">
        Wallets that are also yours, for example one a bot uses. Their positions count in the global PnL, and stock you move between your wallets keeps its cost.
      </p>
      {wallets.length > 0 ? (
        <ul className="mt-2 space-y-1 text-sm">
          {wallets.map((wallet) => (
            <li key={wallet.address}>
              {wallet.name}
              <span className="text-muted">
                {" "}
                ·{" "}
                <a className="num underline" href={`https://solscan.io/account/${wallet.address}`} target="_blank" rel="noreferrer">
                  {shortAddress(wallet.address)}
                </a>{" "}
                · <RemoveWallet wallet={wallet} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <AddWallet />
    </div>
  );
}

function AddWallet() {
  const { send, error, working } = useWallets();
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!(await send("POST", { address, name }))) return;
    setAddress("");
    setName("");
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 flex max-w-xl flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        Address
        <input
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          required
          autoComplete="off"
          spellCheck={false}
          className="rounded-xl border border-line bg-card px-3 py-2 text-base"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={60}
          autoComplete="off"
          placeholder="Bot wallet"
          className="rounded-xl border border-line bg-card px-3 py-2 text-base"
        />
      </label>
      <button type="submit" disabled={working} className="w-fit rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60">
        {working ? "Loading its history…" : "Add wallet"}
      </button>
      {error ? <p role="alert" className="text-sm text-loss">{error}</p> : null}
    </form>
  );
}

function RemoveWallet({ wallet }: { wallet: Wallet }) {
  const { send, error, working } = useWallets();
  return (
    <>
      <button
        type="button"
        disabled={working}
        aria-label={`Remove ${wallet.name}`}
        onClick={() => void send("DELETE", { address: wallet.address })}
        className="cursor-pointer underline disabled:opacity-60"
      >
        {working ? "Removing…" : "Remove"}
      </button>
      {error ? <span role="alert" className="ml-2 text-loss">{error}</span> : null}
    </>
  );
}
