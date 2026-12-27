import { after } from "next/server";
import { botKeyMatches } from "@/lib/auth";
import { getSettings, listSyncYears, loadChecks, loadCosts, loadElsewhere, loadFacts, loadOtherWallets, loadStockPlaces } from "@/lib/db";
import { exportLedger } from "@/lib/export";
import { notesInUse } from "@/lib/places";
import { presentPosition } from "@/lib/present";
import { refreshInBackground, refreshSolPrice } from "@/lib/sync";

export const maxDuration = 300;

/** Read-only, for the bot. BOT_API_KEY opens this and nothing else. */
export async function GET(request: Request) {
  if (!botKeyMatches(request.headers.get("authorization"))) {
    return Response.json({ error: "Send the bot key as a Bearer token." }, { status: 401 });
  }
  const settings = await getSettings();
  await refreshSolPrice();
  const facts = await loadFacts();
  const costs = await loadCosts();
  const years = await listSyncYears();
  const checks = await loadChecks();
  const elsewhere = notesInUse(await loadElsewhere(), checks);
  const places = await loadStockPlaces();
  after(refreshInBackground);
  for (const [nft, cost] of costs) {
    const position = facts.positions.get(nft);
    if (position) position.cost = cost;
  }
  const now = new Date();
  const profits = [...facts.positions.keys()].map((nft) => presentPosition({ ...facts, costs }, nft, now));
  return Response.json(
    exportLedger({
      wallet: settings.wallet,
      others: await loadOtherWallets(),
      syncedAt: years[0] ? Math.floor(years[0].updatedAt / 1000) : null,
      positions: facts.positions.values(),
      costs,
      profits,
      lots: facts.lots,
      pools: facts.pools,
      checks,
      elsewhere,
      places: places ?? [],
    }),
    { headers: { "cache-control": "no-store" } },
  );
}
