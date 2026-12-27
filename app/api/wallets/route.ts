import { deleteOtherWallet, getSettings, listSyncYears, loadOtherWallets, saveOtherWallet } from "@/lib/db";
import { refuseStranger } from "@/lib/session";
import { rebuildSaved, syncYear } from "@/lib/sync";
import { isWalletAddress, lookalike } from "@/lib/wallets";

export const maxDuration = 300;

/** Follows one more wallet of yours, and loads its history for every year already saved. */
export async function POST(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { address?: unknown; name?: unknown } | null;
  const address = typeof body?.address === "string" ? body.address.trim() : "";
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!isWalletAddress(address)) return Response.json({ error: "Enter a Solana wallet address." }, { status: 400 });
  if (!name) return Response.json({ error: "Enter a name, for example Bot wallet." }, { status: 400 });
  const { wallet: main } = await getSettings();
  if (!main) return Response.json({ error: "Save your main wallet first." }, { status: 400 });
  if (address === main) return Response.json({ error: "That is already your main wallet." }, { status: 400 });
  const others = await loadOtherWallets();
  if (lookalike(address, [main, ...others.map((row) => row.address)])) {
    return Response.json({ error: "This address starts and ends like one of your wallets, but it is a different one. That is a common scam. Copy the address from your wallet app, not from a transaction history." }, { status: 400 });
  }
  return change(() => saveOtherWallet({ address, name }), "The wallet is saved, but its history could not be loaded", async () => {
    for (const { year } of await listSyncYears()) await syncYear(year);
  });
}

export async function DELETE(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  if (typeof body?.address !== "string") return Response.json({ error: "Choose a wallet." }, { status: 400 });
  const address = body.address;
  return change(() => deleteOtherWallet(address), "The wallet is removed, but the ledger could not be recalculated", rebuildSaved);
}

async function change(write: () => Promise<void>, failure: string, recalculate: () => Promise<unknown>) {
  try {
    await write();
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not save the wallet." }, { status: 500 });
  }
  try {
    await recalculate();
  } catch (error) {
    console.error("[wallets] recalculation failed", error);
    return Response.json({ error: `${failure}. Press Sync new transactions on the current month.` }, { status: 500 });
  }
  return Response.json({ ok: true });
}
