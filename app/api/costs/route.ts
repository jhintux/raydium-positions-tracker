import { deleteCostOverride, positionExists, saveCostOverride } from "@/lib/db";
import { parseUsdc } from "@/lib/format";
import { refuseStranger } from "@/lib/session";
import { rebuildSaved } from "@/lib/sync";

export const maxDuration = 300;

/** Sets a position's cost by hand, then recalculates every position from the saved history. */
export async function POST(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { nftMint?: unknown; cost?: unknown; note?: unknown } | null;
  const nftMint = typeof body?.nftMint === "string" ? body.nftMint : "";
  const cost = typeof body?.cost === "string" ? parseUsdc(body.cost) : null;
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "";
  if (cost == null) return Response.json({ error: "Enter the cost in USDC, for example 2031.52." }, { status: 400 });
  if (!nftMint || !(await positionExists(nftMint))) return Response.json({ error: "That position is not in the ledger." }, { status: 404 });
  return change(() => saveCostOverride(nftMint, cost, note), "The cost is saved");
}

export async function DELETE(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { nftMint?: unknown } | null;
  if (typeof body?.nftMint !== "string") return Response.json({ error: "Choose a position." }, { status: 400 });
  const nftMint = body.nftMint;
  return change(() => deleteCostOverride(nftMint), "The cost set by hand is removed");
}

async function change(write: () => Promise<void>, done: string) {
  try {
    await write();
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not save the cost." }, { status: 500 });
  }
  try {
    await rebuildSaved();
  } catch (error) {
    console.error("[costs] rebuild failed", error);
    return Response.json({ error: `${done}, but profits could not be recalculated. Press Sync new transactions on the current month.` }, { status: 500 });
  }
  return Response.json({ ok: true });
}
