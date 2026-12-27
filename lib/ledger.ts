import { inferBuys, inferSales, inferSolSales } from "./amounts";
import { USDC_MINT } from "./constants";
import type { ParsedEvent } from "./parse";
import { usdcMicro, type PoolMeta } from "./price";
import { isSol, minuteOf, solPriceAt, solValue, type SolPrices } from "./sol";

export type SaleInput = {
  /** Which of your wallets it happened in. Absent for the main one, here and in lots, events and positions. */
  wallet?: string;
  signature: string;
  slot: number;
  txIndex: number;
  blockTime: number;
  mint: string;
  amount: bigint;
  /** What the sale paid. SOL counts at its price in that minute. */
  usdc: bigint;
  /** Lamports received, when the sale was paid in SOL. */
  sol?: bigint | null;
  router: string | null;
};

/** Stock bought outside the positions, at what it cost. */
export type BuyInput = Omit<SaleInput, "usdc" | "sol" | "router"> & { cost: bigint };

/**
 * Stock that left or reached a wallet without a trade. `place` is a known program's name, or the other address.
 * `to` is set when that address is another wallet of yours, so the stock is not away.
 */
export type MoveInput = Omit<BuyInput, "cost"> & { direction: "out" | "in"; place: string; byAddress: boolean; to?: { wallet?: string } };

export type Lot = {
  id: number;
  /** Empty for bought stock, which belongs to no position yet. */
  nftMint: string;
  mint: string;
  kind: "fee" | "principal" | "bought";
  amount: bigint;
  remaining: bigint;
  cost: bigint | null;
  costRemaining: bigint | null;
  blockTime: number;
  slot: number;
  txIndex: number;
  eventIndex: number;
  signature: string;
  /** The wallet that holds it now, or that it left from while it is at a place. */
  wallet?: string;
  /** Where the stock is when it is not in the wallet. */
  place?: string;
};

export type Sale = SaleInput & { id: number };

export type Match = {
  saleId: number;
  lotId: number;
  nftMint: string;
  mint: string;
  lotKind: Lot["kind"];
  amount: bigint;
  usdc: bigint;
  cost: bigint | null;
  blockTime: number;
  signature: string;
};

export type CashFlow = {
  nftMint: string;
  signature: string;
  blockTime: number;
  slot: number;
  txIndex: number;
  /** stock_moved: stock redeposited into another position, credited here at the cost it takes with it. */
  kind: "usdc_fee" | "usdc_principal" | "stock_moved";
  amount: bigint;
  cost: bigint | null;
};

export type BuiltPosition = {
  wallet?: string;
  nftMint: string;
  poolId: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  openedAt: number | null;
  closedAt: number | null;
  status: "open" | "closed";
  liquidity: bigint;
  cost: bigint | null;
};

type Working = {
  wallet?: string;
  liquidity: bigint;
  cost: bigint | null;
  depositedCost: bigint | null;
  openedAt: number | null;
  closedAt: number | null;
  poolId: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  status: "open" | "closed";
};

function stamp(row: { blockTime: number; slot: number; txIndex: number; eventIndex?: number }, phase: number) {
  return [row.blockTime, row.slot, row.txIndex, phase, row.eventIndex ?? 0] as const;
}

function before(a: readonly number[], b: readonly number[]) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

type SaleGroup = {
  wallet?: string;
  events: ParsedEvent[];
  deltas: { mint: string; delta: bigint }[];
  sol: bigint;
  signature: string;
  slot: number;
  txIndex: number;
  blockTime: number;
  router: string | null;
  place?: string | null;
  others?: { owner: string; mint: string; delta: bigint }[];
};

/** Minutes whose SOL price the ledger needs: activity in SOL pools, and stock bought or sold for SOL. */
export function solMinutes(groups: SaleGroup[], pools: Map<string, PoolMeta>, stockMints: string[]) {
  const minutes = new Set<number>();
  for (const { group, solSales, buys } of inferredTrades(groups, pools, stockMints)) {
    if (solSales.length > 0 || buys.some((buy) => "sol" in buy)) minutes.add(minuteOf(group.blockTime));
    for (const event of group.events) {
      const pool = event.poolId ? pools.get(event.poolId) : undefined;
      if (isSol(event.mint0 ?? pool?.mint0) || isSol(event.mint1 ?? pool?.mint1)) minutes.add(minuteOf(event.blockTime));
    }
  }
  return minutes;
}

export function salesForTransactions(
  groups: SaleGroup[],
  pools: Map<string, PoolMeta>,
  stockMints: string[],
  solPrices: SolPrices = new Map(),
) {
  const sales: SaleInput[] = [];
  for (const { group, usdcSales, solSales } of inferredTrades(groups, pools, stockMints)) {
    const base = { signature: group.signature, slot: group.slot, txIndex: group.txIndex, blockTime: group.blockTime, router: group.router, wallet: group.wallet };
    for (const sale of usdcSales) sales.push({ ...sale, ...base });
    for (const sale of solSales) {
      const usdc = solValue(sale.sol, solPriceAt(solPrices, group.blockTime));
      // Without a price the stock stays unsold, and the wallet check then lists it.
      if (usdc != null) sales.push({ ...sale, usdc, ...base });
    }
  }
  return sales;
}

/** What was bought, and what moved to or from another place, for `buildLedger`. */
export function stockActivity(
  groups: SaleGroup[],
  pools: Map<string, PoolMeta>,
  stockMints: string[],
  solPrices: SolPrices = new Map(),
) {
  const buys: BuyInput[] = [];
  const moves: MoveInput[] = [];
  for (const { group, usdcSales, solSales, buys: bought, deltas } of inferredTrades(groups, pools, stockMints)) {
    const base = { signature: group.signature, slot: group.slot, txIndex: group.txIndex, blockTime: group.blockTime, wallet: group.wallet };
    for (const buy of bought) {
      const cost = "usdc" in buy ? buy.usdc : solValue(buy.sol, solPriceAt(solPrices, group.blockTime));
      if (cost != null) buys.push({ mint: buy.mint, amount: buy.amount, cost, ...base });
    }
    // A swap through a router is a trade even when its payment is not one the ledger can price.
    if (group.events.length > 0 || group.router || bought.length + usdcSales.length + solSales.length > 0) continue;
    for (const mint of stockMints) {
      const delta = deltas.get(mint) ?? 0n;
      if (delta === 0n) continue;
      const direction = delta < 0n ? "out" : "in";
      const place = group.place ?? counterparty(group, mint, direction);
      if (place) moves.push({ mint, amount: delta < 0n ? -delta : delta, direction, place, byAddress: !group.place, ...base });
    }
  }
  return { buys, moves };
}

/** Whoever gained the most of what left, or lost the most of what arrived. */
function counterparty(group: SaleGroup, mint: string, direction: MoveInput["direction"]) {
  const sign = direction === "out" ? 1n : -1n;
  let best: { owner: string; size: bigint } | null = null;
  for (const row of group.others ?? []) {
    const size = row.mint === mint ? row.delta * sign : 0n;
    if (size > (best?.size ?? 0n)) best = { owner: row.owner, size };
  }
  return best?.owner ?? null;
}

function* inferredTrades(groups: SaleGroup[], pools: Map<string, PoolMeta>, stockMints: string[]) {
  for (const group of groups) {
    const clmmNet = new Map<string, bigint>();
    const add = (mint: string | null, amount: bigint) => {
      if (!mint || amount === 0n) return;
      clmmNet.set(mint, (clmmNet.get(mint) ?? 0n) + amount);
    };
    for (const event of group.events) {
      const pool = event.poolId ? pools.get(event.poolId) : undefined;
      const mint0 = event.mint0 ?? pool?.mint0 ?? null;
      const mint1 = event.mint1 ?? pool?.mint1 ?? null;
      const sign = event.kind === "open" || event.kind === "add" ? -1n : 1n;
      add(mint0, sign * (event.amount0 + event.fee0));
      add(mint1, sign * (event.amount1 + event.fee1));
    }
    const deltas = new Map(group.deltas.map((row) => [row.mint, row.delta]));
    // Borrowing against stock also sends stock out and brings USDC in, but nothing was sold.
    if (group.place && !group.router) {
      yield { group, deltas, usdcSales: [], solSales: [], buys: [] };
      continue;
    }
    yield {
      group,
      deltas,
      buys: inferBuys({ stockMints, deltas, clmmNet, sol: group.sol }),
      usdcSales: inferSales({ stockMints, deltas, clmmNet, usdcMint: USDC_MINT }),
      solSales: inferSolSales({ stockMints, deltas, clmmNet, sol: group.sol }),
    };
  }
}

export function linkEvents(events: ParsedEvent[], pools: Map<string, PoolMeta>) {
  const ordered = [...events].sort((a, b) => (before(stamp(a, 0), stamp(b, 0)) ? -1 : 1));
  const poolByNft = new Map<string, string>();
  const mintsByNft = new Map<string, { mint0: string | null; mint1: string | null }>();
  const ticksByNft = new Map<string, { lower: number; upper: number }>();
  for (const event of ordered) {
    if (event.poolId) poolByNft.set(event.nftMint, event.poolId);
    else event.poolId = poolByNft.get(event.nftMint) ?? null;
    if (event.mint0 || event.mint1) mintsByNft.set(event.nftMint, { mint0: event.mint0, mint1: event.mint1 });
    const remembered = mintsByNft.get(event.nftMint);
    const pool = event.poolId ? pools.get(event.poolId) : undefined;
    event.mint0 = event.mint0 ?? remembered?.mint0 ?? pool?.mint0 ?? null;
    event.mint1 = event.mint1 ?? remembered?.mint1 ?? pool?.mint1 ?? null;
    if (event.mint0 || event.mint1) mintsByNft.set(event.nftMint, { mint0: event.mint0, mint1: event.mint1 });
    if (event.tickLower != null && event.tickUpper != null) {
      ticksByNft.set(event.nftMint, { lower: event.tickLower, upper: event.tickUpper });
    } else {
      const ticks = ticksByNft.get(event.nftMint);
      event.tickLower = ticks?.lower ?? null;
      event.tickUpper = ticks?.upper ?? null;
    }
  }
  return ordered;
}

export function stockMintsOf(pools: Iterable<PoolMeta>) {
  const mints = new Set<string>();
  for (const pool of pools) {
    for (const mint of [pool.mint0, pool.mint1]) {
      if (mint && mint !== USDC_MINT && !isSol(mint)) mints.add(mint);
    }
  }
  return [...mints];
}

export function buildLedger(
  events: ParsedEvent[],
  salesIn: SaleInput[],
  pools: Map<string, PoolMeta>,
  costOverrides: Map<string, bigint> = new Map(),
  solPrices: SolPrices = new Map(),
  activity: { buys: BuyInput[]; moves: MoveInput[] } = { buys: [], moves: [] },
) {
  const orderedEvents = linkEvents(events, pools);
  const overrides = planOverrides(orderedEvents, costOverrides);

  const lots: Lot[] = [];
  const sales: Sale[] = salesIn.map((sale, index) => ({ ...sale, id: index + 1 }));
  const matches: Match[] = [];
  const cashFlows: CashFlow[] = [];
  const working = new Map<string, Working>();
  let lotId = 1;

  const ensure = (nft: string): Working => {
    const current = working.get(nft);
    if (current) return current;
    const created: Working = {
      // Unknown until its opening deposit, or a cost set by hand, is seen.
      liquidity: overrides.get(nft)?.startLiquidity ?? 0n,
      cost: overrides.get(nft)?.startCost ?? null,
      depositedCost: costOverrides.get(nft) ?? null,
      openedAt: null,
      closedAt: null,
      poolId: null,
      tickLower: null,
      tickUpper: null,
      status: "open",
    };
    working.set(nft, created);
    return created;
  };

  type Item =
    | { phase: 0; event: ParsedEvent }
    | { phase: 1; sale: Sale }
    | { phase: -1; buy: BuyInput }
    | { phase: 2; move: MoveInput };

  const items: Item[] = [
    ...orderedEvents.map((event) => ({ phase: 0 as const, event })),
    ...sales.map((sale) => ({ phase: 1 as const, sale })),
    ...activity.buys.map((buy) => ({ phase: -1 as const, buy })),
    ...activity.moves.map((move) => ({ phase: 2 as const, move })),
  ].sort((a, b) => (before(stampOf(a), stampOf(b)) ? -1 : 1));

  function stampOf(item: Item) {
    if (item.phase === 0) return stamp(item.event, 0);
    if (item.phase === 1) return stamp(item.sale, 1);
    return item.phase === -1 ? stamp(item.buy, -1) : stamp(item.move, 2);
  }

  for (const item of items) {
    if (item.phase === 1) {
      consumeSale(item.sale, lots, matches);
      continue;
    }
    if (item.phase === -1) {
      const { buy } = item;
      lots.push(makeLot(lotId++, { ...buy, nftMint: "", eventIndex: 0 }, buy.mint, "bought", buy.amount, buy.cost));
      continue;
    }
    if (item.phase === 2) {
      moveLots(item.move, lots, () => lotId++);
      continue;
    }
    const event = item.event;
    const state = ensure(event.nftMint);
    state.wallet ??= event.wallet;
    const override = overrides.get(event.nftMint);
    if (event.poolId) state.poolId = event.poolId;
    if (event.tickLower != null) state.tickLower = event.tickLower;
    if (event.tickUpper != null) state.tickUpper = event.tickUpper;
    const pool = event.poolId ? pools.get(event.poolId) : undefined;
    const solPrice = solPriceAt(solPrices, event.blockTime);

    if (event.kind === "open" || event.kind === "add") {
      if (event.kind === "open" && state.openedAt == null) {
        state.openedAt = event.blockTime;
        if (!override) {
          state.cost = 0n;
          state.depositedCost = 0n;
        }
      }
      state.liquidity += event.liquidity;
      // Always runs, so the moved stock leaves its old position even when this cost is set by hand.
      const paid = depositCost(event, pool, lots, solPrice, (moved) => {
        if (!moved.nftMint) return;
        const source = ensure(moved.nftMint);
        if (moved.cost == null) source.depositedCost = null;
        else if (moved.cost > 0n) cashFlows.push({ ...moved, cost: moved.cost, amount: moved.cost, kind: "stock_moved" });
      });
      if (override) {
        if (state.cost != null) state.cost += override.depositCost(event);
      } else if (paid == null) {
        state.cost = null;
        state.depositedCost = null;
      } else if (state.cost != null && state.depositedCost != null) {
        state.cost += paid;
        state.depositedCost += paid;
      }
      continue;
    }

    if (event.kind === "close") {
      state.status = "closed";
      state.closedAt = event.blockTime;
      state.liquidity = 0n;
      continue;
    }

    if (event.kind !== "remove" && event.kind !== "collect") continue;
    const released = event.kind === "remove" ? releaseCost(state, event.liquidity) : 0n;
    if (event.kind === "remove") {
      state.liquidity = event.liquidity >= state.liquidity ? 0n : state.liquidity - event.liquidity;
    }
    const mint0 = pool?.mint0 ?? event.mint0;
    const mint1 = pool?.mint1 ?? event.mint1;
    if (!mint0 || !mint1) continue;
    const shares = pool ? splitCost(pool, event, released, solPrice) : { cost0: null, cost1: null };
    const cashValue = (mint: string, raw: bigint) => {
      if (mint === USDC_MINT) return raw;
      return isSol(mint) && pool ? usdcMicro(pool, mint, raw, event.sqrtPriceX64, solPrice) : null;
    };
    recordSide(event, mint0, event.amount0, event.fee0, shares.cost0, cashValue, lots, cashFlows, () => lotId++);
    recordSide(event, mint1, event.amount1, event.fee1, shares.cost1, cashValue, lots, cashFlows, () => lotId++);
  }

  const positions: BuiltPosition[] = [...working.entries()].map(([nftMint, state]) => ({
    wallet: state.wallet,
    nftMint,
    poolId: state.poolId,
    tickLower: state.tickLower,
    tickUpper: state.tickUpper,
    openedAt: state.openedAt,
    closedAt: state.closedAt,
    status: state.status,
    liquidity: state.liquidity,
    cost: state.depositedCost,
  }));

  return {
    /** Stock that came out of positions. Bought stock has no position, so its profit is not counted. */
    lots: lots.filter((lot) => lot.kind !== "bought"),
    held: lots.filter((lot) => lot.remaining > 0n),
    sales,
    matches,
    cashFlows,
    positions,
  };
}

type Moved = Pick<CashFlow, "nftMint" | "signature" | "blockTime" | "slot" | "txIndex"> & { cost: bigint | null };

/**
 * What a deposit cost. Stock keeps its original cost: withdrawn from earlier positions first, then
 * bought, and harvested fees last. Only stock the ledger did not hold is priced at the deposit.
 */
function depositCost(event: ParsedEvent, pool: PoolMeta | undefined, lots: Lot[], solPrice: bigint | null, onMove: (moved: Moved) => void) {
  const mint0 = pool?.mint0 ?? event.mint0;
  const mint1 = pool?.mint1 ?? event.mint1;
  let total: bigint | null = mint0 && mint1 ? 0n : null;
  const add = (value: bigint | null) => {
    total = total == null || value == null ? null : total + value;
  };
  for (const [mint, amount] of [[mint0, event.amount0], [mint1, event.amount1]] as const) {
    if (!mint || amount === 0n) continue;
    let left = amount;
    if (mint !== USDC_MINT && !isSol(mint)) {
      for (const lot of heldLots(lots, mint, ["principal", "bought", "fee"], event.wallet)) {
        if (left === 0n) break;
        const taken = takeFromLot(lot, left);
        left -= taken.amount;
        add(taken.cost);
        onMove({ nftMint: lot.nftMint, signature: event.signature, blockTime: event.blockTime, slot: event.slot, txIndex: event.txIndex, cost: taken.cost });
      }
    }
    if (left > 0n) add(pool ? usdcMicro(pool, mint, left, event.sqrtPriceX64, solPrice) : null);
  }
  return total;
}

function heldLots(lots: Lot[], mint: string, order: Lot["kind"][], wallet: string | undefined, place?: string) {
  return order.flatMap((kind) => lots.filter((lot) => lot.kind === kind && lot.mint === mint && lot.remaining > 0n && lot.wallet === wallet && lot.place === place));
}

/** Moves stock between wallets and places without touching its cost. More coming back than went in is not a lot. */
function moveLots(move: MoveInput, lots: Lot[], nextId: () => number) {
  const order: Lot["kind"][] = ["principal", "bought", "fee"];
  const from = move.direction === "out" ? undefined : move.place;
  const to = move.to ? { wallet: move.to.wallet, place: undefined } : { wallet: move.wallet, place: move.direction === "out" ? move.place : undefined };
  const sources = heldLots(lots, move.mint, order, move.wallet, from);
  // An exchange can pay out to a different wallet than the one that sent the stock. A lending program does not.
  if (move.direction === "in" && move.byAddress) {
    for (const wallet of new Set(lots.map((lot) => lot.wallet))) {
      if (wallet !== move.wallet) sources.push(...heldLots(lots, move.mint, order, wallet, from));
    }
  }
  let left = move.amount;
  for (const lot of sources) {
    if (left === 0n) break;
    if (lot.remaining <= left) {
      left -= lot.remaining;
      lot.wallet = to.wallet;
      lot.place = to.place;
      continue;
    }
    const { amount, cost } = takeFromLot(lot, left);
    lot.amount -= amount;
    if (lot.cost != null && cost != null) lot.cost -= cost;
    lots.push({ ...lot, id: nextId(), amount, remaining: amount, cost, costRemaining: cost, ...to });
    left = 0n;
  }
}

function takeFromLot(lot: Lot, wanted: bigint) {
  const amount = lot.remaining < wanted ? lot.remaining : wanted;
  const cost =
    lot.costRemaining == null
      ? null
      : amount === lot.remaining
        ? lot.costRemaining
        : (lot.costRemaining * amount) / lot.remaining;
  lot.remaining -= amount;
  if (lot.costRemaining != null && cost != null) lot.costRemaining -= cost;
  return { amount, cost };
}

/** Spreads a cost set by hand over a position's deposits, in proportion to the liquidity each one added. */
function planOverrides(events: ParsedEvent[], costs: Map<string, bigint>) {
  const plans = new Map<string, { startLiquidity: bigint; startCost: bigint | null; depositCost: (event: ParsedEvent) => bigint }>();
  for (const [nft, cost] of costs) {
    const own = events.filter((event) => event.nftMint === nft);
    const liquidityOf = (kinds: ParsedEvent["kind"][]) =>
      own.reduce((total, event) => (kinds.includes(event.kind) ? total + event.liquidity : total), 0n);
    const added = liquidityOf(["open", "add"]);
    const opened = own.some((event) => event.kind === "open");
    const removed = liquidityOf(["remove"]);
    const total = opened || removed < added ? added : removed;
    const shares = new Map<ParsedEvent, bigint>();
    let given = 0n;
    let seen = 0n;
    for (const event of own) {
      if ((event.kind !== "open" && event.kind !== "add") || total === 0n) continue;
      seen += event.liquidity;
      const share = (cost * seen) / total - given;
      given += share;
      shares.set(event, share);
    }
    // Opened before the saved history: what it held at the start is only certain once it has closed.
    const complete = opened || own.some((event) => event.kind === "close");
    plans.set(nft, {
      startLiquidity: opened ? 0n : total - added,
      startCost: complete ? cost - given : null,
      depositCost: (event) => shares.get(event) ?? 0n,
    });
  }
  return plans;
}

function releaseCost(state: Working, removed: bigint) {
  if (removed <= 0n) return 0n;
  if (state.cost == null) return null;
  if (state.liquidity <= 0n) {
    state.cost = null;
    return null;
  }
  const take = removed >= state.liquidity ? state.cost : (state.cost * removed) / state.liquidity;
  state.cost -= take;
  return take;
}

function splitCost(pool: PoolMeta, event: ParsedEvent, released: bigint | null, solPrice: bigint | null) {
  if (released == null || !pool.mint0 || !pool.mint1) return { cost0: null, cost1: null };
  // One-sided withdrawals need no price, which a pool of two stocks does not have.
  if (event.amount0 === 0n && event.amount1 > 0n) return { cost0: 0n, cost1: released };
  if (event.amount1 === 0n && event.amount0 > 0n) return { cost0: released, cost1: 0n };
  const v0 = usdcMicro(pool, pool.mint0, event.amount0, event.sqrtPriceX64, solPrice);
  const v1 = usdcMicro(pool, pool.mint1, event.amount1, event.sqrtPriceX64, solPrice);
  if (v0 == null || v1 == null) return { cost0: null, cost1: null };
  const sum = v0 + v1;
  if (sum === 0n) return { cost0: 0n, cost1: 0n };
  const cost0 = (released * v0) / sum;
  return { cost0, cost1: released - cost0 };
}

/**
 * USDC, and SOL at its price in that minute, count as money received. Stock becomes a lot until it is
 * sold, and so does SOL whose price is missing, which keeps the position's profit unknown.
 */
function recordSide(
  event: ParsedEvent,
  mint: string,
  principal: bigint,
  fee: bigint,
  principalCost: bigint | null,
  cashValue: (mint: string, raw: bigint) => bigint | null,
  lots: Lot[],
  cashFlows: CashFlow[],
  nextId: () => number,
) {
  if (fee > 0n) {
    const cash = cashValue(mint, fee);
    if (cash != null) {
      cashFlows.push({
        nftMint: event.nftMint,
        signature: event.signature,
        blockTime: event.blockTime,
        slot: event.slot,
        txIndex: event.txIndex,
        kind: "usdc_fee",
        amount: cash,
        cost: 0n,
      });
    } else {
      lots.push(makeLot(nextId(), event, mint, "fee", fee, 0n));
    }
  }
  if (principal > 0n) {
    const cash = cashValue(mint, principal);
    if (cash != null) {
      cashFlows.push({
        nftMint: event.nftMint,
        signature: event.signature,
        blockTime: event.blockTime,
        slot: event.slot,
        txIndex: event.txIndex,
        kind: "usdc_principal",
        amount: cash,
        cost: principalCost,
      });
    } else {
      lots.push(makeLot(nextId(), event, mint, "principal", principal, principalCost));
    }
  }
}

function makeLot(id: number, event: Pick<ParsedEvent, "nftMint" | "blockTime" | "slot" | "txIndex" | "eventIndex" | "signature" | "wallet">, mint: string, kind: Lot["kind"], amount: bigint, cost: bigint | null): Lot {
  return {
    id,
    nftMint: event.nftMint,
    mint,
    kind,
    amount,
    remaining: amount,
    cost,
    costRemaining: cost,
    blockTime: event.blockTime,
    slot: event.slot,
    txIndex: event.txIndex,
    eventIndex: event.eventIndex,
    signature: event.signature,
    wallet: event.wallet,
  };
}

function consumeSale(sale: Sale, lots: Lot[], matches: Match[]) {
  let amountLeft = sale.amount;
  let usdcLeft = sale.usdc;
  for (const lot of heldLots(lots, sale.mint, ["fee", "principal", "bought"], sale.wallet)) {
    if (amountLeft === 0n) break;
    const { amount: take, cost } = takeFromLot(lot, amountLeft);
    const usdc = take === amountLeft ? usdcLeft : (usdcLeft * take) / amountLeft;
    amountLeft -= take;
    usdcLeft -= usdc;
    if (lot.kind === "bought") continue;
    matches.push({
      saleId: sale.id,
      lotId: lot.id,
      nftMint: lot.nftMint,
      mint: lot.mint,
      lotKind: lot.kind,
      amount: take,
      usdc,
      cost,
      blockTime: sale.blockTime,
      signature: sale.signature,
    });
  }
}
