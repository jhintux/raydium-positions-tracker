import { solOutside } from "./amounts";
import { USDC_MINT, WSOL_MINT } from "./constants";
import type { Lot } from "./ledger";
import type { ParsedEvent } from "./parse";
import { usdcMicro, type PoolMeta } from "./price";

/** A place where the ledger and the wallet disagree. Amounts are raw token units. */
export type LedgerCheck = {
  /** Absent for the main wallet. */
  wallet?: string;
  kind: "transaction" | "holding";
  mint: string;
  symbol: string | null;
  decimals: number;
  signature: string | null;
  blockTime: number | null;
  expected: bigint;
  actual: bigint;
};

/** Stock that left the wallet but is still owned, for example as collateral. Noted by hand. */
export type HeldElsewhere = { mint: string; symbol: string | null; decimals: number; amount: bigint; place: string };

/** Drops missing holdings a note covers. If more goes missing than was noted, the check comes back. */
export function unexplainedChecks(checks: LedgerCheck[], elsewhere: HeldElsewhere[]) {
  const noted = new Map(elsewhere.map((row) => [row.mint, row.amount]));
  return checks.filter((check) => check.kind !== "holding" || check.expected - check.actual > (noted.get(check.mint) ?? 0n));
}

type Group = {
  wallet?: string;
  signature: string;
  blockTime: number;
  events: ParsedEvent[];
  sol?: bigint;
  deltas: { mint: string; delta: bigint; decimals: number }[];
};

const DUST_MICRO = 1_000_000n;

/**
 * Position transactions whose recorded amounts do not explain the wallet's change. A swap in the same
 * transaction does: stock and what paid for it, USDC or SOL, then move in opposite directions. SOL is not compared because
 * wallets unwrap it into native SOL, which token balances do not show.
 */
export function unexplainedTransactions(groups: Group[], pools: Map<string, PoolMeta>): LedgerCheck[] {
  const checks: LedgerCheck[] = [];
  for (const group of groups) {
    if (group.events.length === 0) continue;
    const expected = new Map<string, bigint>();
    let poolSol = 0n;
    for (const event of group.events) {
      const pool = event.poolId ? pools.get(event.poolId) : undefined;
      const sign = event.kind === "open" || event.kind === "add" ? -1n : 1n;
      for (const [mint, amount] of [
        [event.mint0 ?? pool?.mint0, event.amount0 + event.fee0],
        [event.mint1 ?? pool?.mint1, event.amount1 + event.fee1],
      ] as const) {
        if (mint === WSOL_MINT) poolSol += sign * amount;
        else if (mint) expected.set(mint, (expected.get(mint) ?? 0n) + sign * amount);
      }
    }
    const actual = new Map(group.deltas.map((row) => [row.mint, row]));
    const gaps = [...expected].map(([mint, want]) => ({ mint, want, got: actual.get(mint)?.delta ?? 0n })).filter((row) => row.want !== row.got);
    const usdc = (actual.get(USDC_MINT)?.delta ?? 0n) - (expected.get(USDC_MINT) ?? 0n);
    const stock = gaps.filter((row) => row.mint !== USDC_MINT);
    const paid = usdc !== 0n ? usdc : solOutside(group.sol ?? 0n, new Map([[WSOL_MINT, poolSol]]));
    const swapped = paid !== 0n && stock.length > 0 && stock.every((row) => row.got > row.want !== paid > 0n);
    if (swapped) continue;
    for (const gap of gaps) {
      checks.push({
        ...(group.wallet ? { wallet: group.wallet } : {}),
        kind: "transaction",
        mint: gap.mint,
        ...describeMint(gap.mint, pools),
        signature: group.signature,
        blockTime: group.blockTime,
        expected: gap.want,
        actual: gap.got,
      });
    }
  }
  return checks;
}

/**
 * Stock the ledger still counts but the wallet no longer has, because it left without a sale.
 * The wallet holding more than the ledger is fine: that stock never came from a position.
 */
export function missingHoldings(lots: Lot[], balances: Map<string, bigint>, pools: Map<string, PoolMeta>, solPrice: bigint | null = null): LedgerCheck[] {
  const held = new Map<string, bigint>();
  for (const lot of lots) {
    if (lot.mint !== WSOL_MINT) held.set(lot.mint, (held.get(lot.mint) ?? 0n) + lot.remaining);
  }
  const checks: LedgerCheck[] = [];
  for (const [mint, expected] of held) {
    const actual = balances.get(mint) ?? 0n;
    if (expected <= actual) continue;
    const value = [...pools.values()].map((pool) => usdcMicro(pool, mint, expected - actual, pool.sqrtPriceX64, solPrice)).find((micro) => micro != null);
    if (value != null && value < DUST_MICRO) continue;
    checks.push({ kind: "holding", mint, ...describeMint(mint, pools), signature: null, blockTime: null, expected, actual });
  }
  return checks;
}

export function describeMint(mint: string, pools: Map<string, PoolMeta>) {
  for (const pool of pools.values()) {
    if (pool.mint0 === mint) return { symbol: pool.symbol0, decimals: pool.decimals0 ?? 0 };
    if (pool.mint1 === mint) return { symbol: pool.symbol1, decimals: pool.decimals1 ?? 0 };
  }
  return { symbol: null, decimals: 0 };
}
