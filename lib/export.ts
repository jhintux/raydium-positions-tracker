import type { PositionRecord } from "./db";
import type { Lot } from "./ledger";
import type { StockPlace } from "./places";
import type { PoolMeta } from "./price";
import type { Wallet } from "./wallets";
import { unexplainedChecks, type HeldElsewhere, type LedgerCheck } from "./reconcile";

type Profit = { nftMint: string; profitMicro: bigint | null };

/** What the bot reads. Amounts are whole-number strings in each token's smallest unit; null means unknown, never zero. */
export function exportLedger(input: {
  wallet: string;
  others: Wallet[];
  syncedAt: number | null;
  positions: Iterable<PositionRecord>;
  costs: Map<string, bigint | null>;
  profits: Profit[];
  lots: Lot[];
  pools: Map<string, PoolMeta>;
  checks: LedgerCheck[] | null;
  elsewhere: HeldElsewhere[];
  places: StockPlace[];
}) {
  const profits = new Map(input.profits.map((row) => [row.nftMint, row.profitMicro]));
  return {
    /** The main wallet. Every row below names the wallet it is in. */
    wallet: input.wallet,
    otherWallets: input.others,
    syncedAt: input.syncedAt,
    positions: [...input.positions].map((position) => {
      const pool = position.poolId ? input.pools.get(position.poolId) : undefined;
      return {
        wallet: position.wallet ?? input.wallet,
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
        wallet: lot.wallet ?? input.wallet,
        nftMint: lot.nftMint,
        mint: lot.mint,
        kind: lot.kind,
        remaining: lot.remaining.toString(),
        costRemainingMicro: text(lot.costRemaining),
        receivedAt: lot.blockTime,
      })),
    /** Bought stock in a wallet. `costMicro` covers `costedAmount`; the unsold lots above do not include it. */
    boughtStock: input.places.filter((row) => row.place == null).map((row) => ({ wallet: row.wallet ?? input.wallet, ...placeRow(row) })),
    /** Owned but not in a wallet, so it cannot be sold from there. Unsold lots can be part of it. */
    heldElsewhere: [
      ...input.places.filter((row) => row.place != null).map((row) => ({ ...placeRow(row), place: row.place })),
      ...input.elsewhere.map((note) => ({ mint: note.mint, amount: note.amount.toString(), costedAmount: "0", costMicro: null, place: note.place })),
    ],
    differences: input.checks
      ? unexplainedChecks(input.checks, input.elsewhere).map((check) => ({ ...check, wallet: check.wallet ?? input.wallet, expected: check.expected.toString(), actual: check.actual.toString() }))
      : null,
  };
}

function text(value: bigint | null | undefined) {
  return value == null ? null : value.toString();
}

const placeRow = (row: StockPlace) => ({
  mint: row.mint,
  amount: row.amount.toString(),
  costedAmount: row.costedAmount.toString(),
  costMicro: row.costedAmount === 0n ? null : row.cost.toString(),
});
