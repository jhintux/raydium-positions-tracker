import { deletePlaceName, loadStockMoves, savePlaceName } from "@/lib/db";
import { refuseStranger } from "@/lib/session";
import { rebuildSaved } from "@/lib/sync";

export const maxDuration = 300;

/** Names an address that stock was sent to or came from, then follows the stock again with that name. */
export async function POST(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { address?: unknown; name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return Response.json({ error: "Enter a name, for example Backpack." }, { status: 400 });
  const move = (await loadStockMoves()).find((row) => row.address === body?.address);
  if (!move) return Response.json({ error: "No stock moved to or from that address." }, { status: 404 });
  return change(() => savePlaceName(move.address, name), "The name is saved");
}

export async function DELETE(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  if (typeof body?.address !== "string") return Response.json({ error: "Choose an address." }, { status: 400 });
  const address = body.address;
  return change(() => deletePlaceName(address), "The name is removed");
}

async function change(write: () => Promise<void>, done: string) {
  try {
    await write();
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not save the name." }, { status: 500 });
  }
  try {
    await rebuildSaved();
  } catch (error) {
    console.error("[places] rebuild failed", error);
    return Response.json({ error: `${done}, but the ledger could not be recalculated. Press Sync new transactions on the current month.` }, { status: 500 });
  }
  return Response.json({ ok: true });
}
