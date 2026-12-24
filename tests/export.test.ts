import assert from "node:assert/strict";
import test from "node:test";
import type { PositionRecord } from "../lib/db";
import { exportLedger } from "../lib/export";
import type { Lot } from "../lib/ledger";

const position = (nftMint: string): PositionRecord => ({
  nftMint, poolId: "pool", tickLower: -10, tickUpper: 10, openedAt: 1, closedAt: null, status: "open",
  liquidity: 12345678901234567890n, amount0: 0n, amount1: 0n, feeOwed0: 0n, feeOwed1: 0n, inRange: true, cost: null,
});
const lot = (id: number, remaining: bigint, costRemaining: bigint | null): Lot => ({
  id, nftMint: "a", mint: "stock", kind: "principal", amount: 10n, remaining, cost: 5n, costRemaining,
  blockTime: 7, slot: 1, txIndex: 0, eventIndex: 0, signature: "s",
});

test("the bot gets exact amounts, unknown costs as null, and only unsold stock", () => {
  const result = exportLedger({
    wallet: "w", others: [], syncedAt: 9,
    positions: [position("a"), position("b")],
    costs: new Map([["a", 2_000_000n], ["b", null]]),
    profits: [{ nftMint: "a", profitMicro: -1n }, { nftMint: "b", profitMicro: null }],
    lots: [lot(1, 0n, 0n), lot(2, 4n, 2n), lot(3, 4n, null)],
    pools: new Map(), checks: null, elsewhere: [], places: [],
  });
  const read = JSON.parse(JSON.stringify(result));
  assert.equal(read.positions[0].liquidity, "12345678901234567890");
  assert.deepEqual(read.positions.map((row: { costMicro: string | null; profitMicro: string | null }) => [row.costMicro, row.profitMicro]), [["2000000", "-1"], [null, null]]);
  assert.deepEqual(read.unsoldLots.map((row: { costRemainingMicro: string | null }) => row.costRemainingMicro), ["2", null]);
  assert.equal(read.differences, null);
});
