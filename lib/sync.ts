import { USDC_MINT } from "./constants";
import {
  countFreshOpenPositions,
  countOpenPositions,
  countTransactions,
  eachRawTransaction,
  getSettings,
  getSyncYear,
  loadCostOverrides,
  loadOtherWallets,
  loadPlaceNames,
  loadPools,
  loadSolPrices,
  loadWalletYear,
  markMissingClosed,
  markWalletYear,
  markYear,
  positionCosts,
  replaceDerived,
  saveChecks,
  savePools,
  saveSolPrice,
  saveStockPlaces,
  upsertTransaction,
} from "./db";
import { fetchYear, solanaRpcUrl } from "./helius";
import { buildLedger, linkEvents, salesForTransactions, solMinutes, stockActivity, stockMintsOf } from "./ledger";
import { refreshOpenPositions } from "./live";
import { parseTransaction, type ParsedEvent } from "./parse";
import { addressMoves, nameMoves, ownTransfers, stockPlaces } from "./places";
import { fetchPoolAccounts, fetchPoolNames, mergePool, rpcConnection } from "./pools";
import type { PoolMeta } from "./price";
import { fetchSolPrice, isSol, latestSolPrice, minuteOf, type SolPrices } from "./sol";
import { missingHoldings, unexplainedTransactions, type LedgerCheck } from "./reconcile";
import { limaParts, syncIsDue, yearIsFinal, yearStart, yearWindow } from "./time";

export async function syncYear(year: number, options: { rebuildOnlyIfNew?: boolean } = {}) {
  const settings = await getSettings();
  if (!settings.wallet) throw new Error("Add a wallet in Settings first.");
  solanaRpcUrl();
  const now = new Date();
  const currentYear = limaParts(now).year;
  if (year > currentYear) throw new Error("That year has not started.");
  const existing = await getSyncYear(year);
  const others: { address: string; saved: Awaited<ReturnType<typeof loadWalletYear>> }[] = [];
  for (const { address } of await loadOtherWallets()) others.push({ address, saved: await loadWalletYear(address, year) });
  const final = (saved: { updatedAt: number } | null) => saved != null && year < currentYear && yearIsFinal(year, saved.updatedAt);
  if (existing && final(existing) && others.every((other) => final(other.saved))) {
    return { year, fetched: 0, stored: existing.txCount, message: `${year} is already saved.` };
  }

  console.info(`[sync] ${year} starting`, { newestStored: existing?.newestBlockTime ?? null });
  const rows = await fetchYear(settings.wallet, year, existing?.newestBlockTime ?? null);
  const otherRows: typeof rows = [];
  const newestOfOthers = new Map<string, number | null>();
  for (const { address, saved } of others) {
    const found = await fetchYear(address, year, saved?.newestBlockTime ?? null);
    newestOfOthers.set(address, found.reduce<number | null>((latest, row) => (row.blockTime != null && row.blockTime > (latest ?? 0) ? row.blockTime : latest), saved?.newestBlockTime ?? null));
    otherRows.push(...found);
  }
  console.info(`[sync] ${year} fetched ${rows.length + otherRows.length} transactions`);
  const window = yearWindow(year, now);
  const yearEnd = yearStart(year + 1);
  const storedBefore = await countTransactions(window.gte, yearEnd);
  let newest = existing?.newestBlockTime ?? null;
  const mine = new Set(rows);
  for (const row of [...rows, ...otherRows]) {
    const signature = row.signature ?? row.transaction?.signatures?.[0];
    if (!signature || row.blockTime == null || row.meta?.err) continue;
    if (row.slot == null) console.error("[sync] transaction is missing slot", signature);
    await upsertTransaction({
      signature,
      slot: row.slot ?? 0,
      txIndex: row.transactionIndex ?? 0,
      blockTime: row.blockTime,
      raw: JSON.stringify(row),
    });
    if (mine.has(row) && (newest == null || row.blockTime > newest)) newest = row.blockTime;
  }

  const stored = await countTransactions(window.gte, yearEnd);
  // existing.txCount is what the last finished rebuild covered; a mismatch means that rebuild never completed.
  const mark = async () => {
    await markYear(year, newest, stored);
    for (const [address, latest] of newestOfOthers) await markWalletYear(address, year, latest);
  };
  const fetched = rows.length + otherRows.length;
  if (options.rebuildOnlyIfNew && stored === storedBefore && stored === existing?.txCount && others.every((other) => other.saved)) {
    await mark();
    return { year, fetched, stored, message: `${year} is up to date.` };
  }
  // Marked only after the rebuild, so a failed rebuild is retried by the next sync.
  const rebuilt = await rebuild(settings.wallet);
  await mark();
  const message = fetched === 0
    ? `${year} is up to date. ${rebuilt}`
    : `Saved ${fetched.toLocaleString("en-US")} transactions for ${year}. ${rebuilt}`;
  return { year, fetched, stored, message };
}

/** Recalculates the ledger from saved transactions, without fetching new ones. */
export async function rebuildSaved() {
  const { wallet } = await getSettings();
  if (!wallet) throw new Error("Add a wallet in Settings first.");
  return rebuild(wallet);
}

async function rebuild(main: string) {
  const others = (await loadOtherWallets()).map((row) => row.address);
  const groups: {
    wallet?: string;
    events: ParsedEvent[];
    deltas: { mint: string; delta: bigint; decimals: number }[];
    sol: bigint;
    signature: string;
    slot: number;
    txIndex: number;
    blockTime: number;
    router: string | null;
    place: string | null;
    others: { owner: string; mint: string; delta: bigint }[];
  }[] = [];
  const decimals = new Map<string, number>([[USDC_MINT, 6]]);
  for (const row of await eachRawTransaction()) {
    const text = String(row.raw_json);
    const raw: unknown = JSON.parse(text);
    // A transfer between two of your wallets is read once from each side.
    for (const address of [main, ...others]) {
      const parsed = text.includes(address) ? parseTransaction(raw, address) : null;
      if (!parsed) continue;
      for (const delta of parsed.deltas) decimals.set(delta.mint, delta.decimals);
      const wallet = address === main ? undefined : address;
      groups.push({ ...parsed, wallet, events: parsed.events.map((event) => ({ ...event, wallet })) });
    }
  }

  const discovered = new Map<string, PoolMeta>();
  for (const group of groups) {
    for (const event of group.events) {
      if (!event.poolId) continue;
      const current = discovered.get(event.poolId) ?? emptyPool(event.poolId);
      current.mint0 = current.mint0 ?? event.mint0;
      current.mint1 = current.mint1 ?? event.mint1;
      if (current.mint0) current.decimals0 = current.decimals0 ?? decimals.get(current.mint0) ?? null;
      if (current.mint1) current.decimals1 = current.decimals1 ?? decimals.get(current.mint1) ?? null;
      discovered.set(event.poolId, current);
    }
  }

  const ids = [...discovered.keys()];
  let chain = new Map<string, PoolMeta>();
  let names = new Map<string, { symbol0: string | null; symbol1: string | null; mint0: string | null; mint1: string | null; decimals0: number | null; decimals1: number | null }>();
  try {
    chain = await fetchPoolAccounts(rpcConnection(), ids);
    names = await fetchPoolNames(ids);
  } catch {
    chain = new Map();
  }
  const pools = new Map<string, PoolMeta>();
  for (const id of ids) {
    pools.set(id, mergePool(id, chain.get(id), names.get(id), discovered.get(id)));
  }
  await savePools([...pools.values()]);

  const events = groups.flatMap((group) => group.events);
  linkEvents(events, pools);
  const stockMints = stockMintsOf(pools.values());
  const { prices, missing } = await solPricesFor(solMinutes(groups, pools, stockMints));
  const sales = salesForTransactions(groups, pools, stockMints, prices);
  const { buys, moves: allMoves } = stockActivity(groups, pools, stockMints, prices);
  const moves = ownTransfers(allMoves, main, others);
  const namedMoves = nameMoves(moves, await loadPlaceNames());
  const { held, ...ledger } = buildLedger(events, sales, pools, await loadCostOverrides(), prices, { buys, moves: namedMoves });
  await replaceDerived({ ...ledger, events });
  await positionCosts(ledger.positions);
  await saveStockPlaces(stockPlaces(held, namedMoves, pools, currentSolPrice(prices)), addressMoves(moves, pools));

  let liveNote = "Live positions were not refreshed.";
  try {
    const checks: LedgerCheck[] = unexplainedTransactions(groups, pools);
    const live = await readWallets([main, ...others]);
    for (const [address, balances] of live.balances) {
      const wallet = address === main ? undefined : address;
      const here = held.filter((lot) => !lot.place && lot.wallet === wallet);
      checks.push(...missingHoldings(here, balances, pools, currentSolPrice(prices)).map((check) => (wallet ? { ...check, wallet } : check)));
    }
    await savePools(live.pools.map((pool) => mergePool(pool.id, pool, names.get(pool.id), pools.get(pool.id))));
    await markMissingClosed(live.heldMints);
    await saveChecks(checks);
    liveNote = `${live.pools.length.toLocaleString("en-US")} open pool prices refreshed.`;
  } catch (error) {
    console.error("[sync] live positions failed", error);
    liveNote = "History was saved, but live position accounts could not be read.";
  }
  return missing > 0 ? `${liveNote} ${missing.toLocaleString("en-US")} SOL prices are missing, so profits that need them stay unknown until the next sync.` : liveNote;
}

/** The open positions and balances of every wallet. All must be read, or a position in the missing one would look closed. */
async function readWallets(addresses: string[]) {
  const heldMints: string[] = [];
  const balances = new Map<string, Map<string, bigint>>();
  const pools = new Map<string, PoolMeta>();
  for (const address of addresses) {
    const live = await refreshOpenPositions(address);
    heldMints.push(...live.heldMints);
    balances.set(address, live.balances);
    for (const pool of live.pools) pools.set(pool.id, pool);
  }
  return { heldMints, balances, pools: [...pools.values()] };
}

/** Each past minute is asked for once and then read from the database. */
async function solPricesFor(minutes: Set<number>) {
  const prices = await loadSolPrices();
  let missing = 0;
  for (const minute of minutes) {
    if (prices.has(minute)) continue;
    const price = await fetchSolPrice(minute);
    if (price != null && (await saveSolPrice(minute, price))) prices.set(minute, price);
    else missing += 1;
  }
  return { prices, missing };
}

const currentSolPrice = (prices: SolPrices) => latestSolPrice(prices, Date.now() / 1000)?.price ?? null;

/** Saves today's SOL price for pages that show it, when a SOL pool exists and the last one is over a minute old. */
export async function refreshSolPrice() {
  const pools = await loadPools();
  if (![...pools.values()].some((pool) => isSol(pool.mint0) || isSol(pool.mint1))) return;
  const minute = minuteOf(Date.now() / 1000);
  const latest = latestSolPrice(await loadSolPrices(), minute);
  if (latest && latest.minute >= minute - 60) return;
  const price = await fetchSolPrice(minute, 2_500);
  if (price != null) await saveSolPrice(minute, price);
}

function emptyPool(id: string): PoolMeta {
  return {
    id,
    mint0: null,
    mint1: null,
    decimals0: null,
    decimals1: null,
    symbol0: null,
    symbol1: null,
    sqrtPriceX64: null,
    tickCurrent: null,
  };
}

let refresh: Promise<void> | null = null;
let lastFailure = 0;

/** Refreshes prices, then fetches new history when it is stale or a position vanished without a saved close. */
export function refreshInBackground() {
  refresh ??= refreshPricesIfStale()
    .then((newlyPending) => syncHistoryIfStale(newlyPending > 0))
    .catch((error: unknown) => {
      lastFailure = Date.now();
      console.error("[sync] background refresh failed", error);
    })
    .finally(() => {
      refresh = null;
    });
  return refresh;
}

async function syncHistoryIfStale(closePending: boolean) {
  const nowMs = Date.now();
  if (!process.env.SOLANA_RPC_URL?.trim() || nowMs - lastFailure < 60_000) return;
  const current = limaParts(new Date(nowMs)).year;
  for (const year of [current - 1, current]) {
    const saved = await getSyncYear(year);
    if (!saved) continue;
    const due = year < current ? !yearIsFinal(year, saved.updatedAt) : syncIsDue(saved.updatedAt, nowMs, closePending);
    if (due) await syncYear(year, { rebuildOnlyIfNew: true });
  }
}

export async function refreshPricesIfStale() {
  const settings = await getSettings();
  if (!settings.wallet || !process.env.SOLANA_RPC_URL?.trim()) return 0;
  const open = await countOpenPositions();
  if (open === 0) return 0;
  const fresh = await countFreshOpenPositions(Date.now() - 60_000);
  if (fresh === open) return 0;
  const stale = await loadPools();
  try {
    const others = (await loadOtherWallets()).map((row) => row.address);
    const live = await withTimeout(readWallets([settings.wallet, ...others]), 20_000, "Live position read timed out.");
    const names = await withTimeout(fetchPoolNames(live.pools.map((pool) => pool.id)), 20_000, "Pool name read timed out.");
    await savePools(live.pools.map((pool) => mergePool(pool.id, pool, names.get(pool.id), stale.get(pool.id))));
    return await markMissingClosed(live.heldMints);
  } catch (error) {
    console.error("[sync] stale price refresh failed", error);
    return 0;
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
