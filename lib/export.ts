import type { PositionRecord } from "./db";
import type { Lot } from "./ledger";
import type { PoolMeta } from "./price";
import { unexplainedChecks, type HeldElsewhere, type LedgerCheck } from "./reconcile";

type Profit = { nftMint: string; profitMicro: bigint | null };

/** What the bot reads. Amounts are whole-number strings in each token's smallest unit; null means unknown, never zero. */
export function exportLedger(input: {
  wallet: string;
  syncedAt: number | null;
  positions: Iterable<PositionRecord>;
  costs: Map<string, bigint | null>;
  profits: Profit[];
  lots: Lot[];
  pools: Map<string, PoolMeta>;
  checks: LedgerCheck[] | null;
  elsewhere: HeldElsewhere[];
}) {
  const profits = new Map(input.profits.map((row) => [row.nftMint, row.profitMicro]));
  return {
    wallet: input.wallet,
    syncedAt: input.syncedAt,
    positions: [...input.positions].map((position) => {
      const pool = position.poolId ? input.pools.get(position.poolId) : undefined;
      return {
        nftMint: position.nftMint,
        poolId: position.poolId,
        mint0: pool?.mint0 ?? null,
        mint1: pool?.mint1 ?? null,
        tickLower: position.tickLower,
        tickUpper: position.tickUpper,
        status: position.status,
        openedAt: position.openedAt,
        closedAt: position.closedAt,
        liquidity: position.liquidity.toString(),
        costMicro: text(input.costs.get(position.nftMint)),
        profitMicro: text(profits.get(position.nftMint)),
      };
    }),
    unsoldLots: input.lots
      .filter((lot) => lot.remaining > 0n)
      .map((lot) => ({
        nftMint: lot.nftMint,
        mint: lot.mint,
        kind: lot.kind,
        remaining: lot.remaining.toString(),
        costRemainingMicro: text(lot.costRemaining),
        receivedAt: lot.blockTime,
      })),
    /** Part of the unsold lots, but not in the wallet, so it cannot be sold from there. */
    heldElsewhere: input.elsewhere.map((note) => ({ mint: note.mint, amount: note.amount.toString(), place: note.place })),
    differences: input.checks
      ? unexplainedChecks(input.checks, input.elsewhere).map((check) => ({ ...check, expected: check.expected.toString(), actual: check.actual.toString() }))
      : null,
  };
}

function text(value: bigint | null | undefined) {
  return value == null ? null : value.toString();
}
