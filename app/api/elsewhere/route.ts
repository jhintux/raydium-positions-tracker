import { deleteElsewhere, loadChecks, saveElsewhere } from "@/lib/db";
import { refuseStranger } from "@/lib/session";

/** Notes that the stock a wallet check found missing is still owned, somewhere else. */
export async function POST(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { mint?: unknown; place?: unknown } | null;
  const place = typeof body?.place === "string" ? body.place.trim().slice(0, 60) : "";
  if (!place) return Response.json({ error: "Say where the stock is, for example Nest." }, { status: 400 });
  const check = (await loadChecks())?.find((row) => row.kind === "holding" && row.mint === body?.mint);
  if (!check) return Response.json({ error: "The wallet check no longer lists that stock. Reload the page." }, { status: 404 });
  return change(() => saveElsewhere({ mint: check.mint, symbol: check.symbol, decimals: check.decimals, amount: check.expected - check.actual, place }));
}

export async function DELETE(request: Request) {
  const refused = await refuseStranger();
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { mint?: unknown } | null;
  if (typeof body?.mint !== "string") return Response.json({ error: "Choose a stock." }, { status: 400 });
  const mint = body.mint;
  return change(() => deleteElsewhere(mint));
}

async function change(write: () => Promise<void>) {
  try {
    await write();
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Could not save the note." }, { status: 500 });
  }
}
