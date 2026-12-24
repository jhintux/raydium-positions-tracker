import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { USDC_MINT } from "../lib/constants";
import { buildLedger, type SaleInput } from "../lib/ledger";
import type { ParsedEvent } from "../lib/parse";
import { presentPosition } from "../lib/present";
import type { PoolMeta } from "../lib/price";

const STOCK = "FjuBy7jjf9DXj9d3R7cHpvcnoFW2iQxf7F7P3vqx4Jza";
const POOL = "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv";
const DOLLAR = 1_000_000n;

const pool: PoolMeta = {
  id: POOL, mint0: STOCK, mint1: USDC_MINT, decimals0: 6, decimals1: 6,
  symbol0: "STOCK", symbol1: "USDC", sqrtPriceX64: 1n << 64n, tickCurrent: 0,
};
const pools = new Map([[POOL, pool]]);

/** Square-root price for a stock worth `root` squared dollars. */
const priced = (root: bigint) => root << 64n;

let clock = 0;
function event(patch: Partial<ParsedEvent> & Pick<ParsedEvent, "kind" | "nftMint">): ParsedEvent {
  clock += 1;
  return {
    signature: `tx${clock}`, slot: clock, txIndex: 0, eventIndex: 0, blockTime: 1_700_000_000 + clock,
    poolId: POOL, liquidity: 0n, amount0: 0n, amount1: 0n, fee0: 0n, fee1: 0n,
    sqrtPriceX64: priced(1n), mint0: STOCK, mint1: USDC_MINT, tickLower: -10, tickUpper: 10, ...patch,
  };
}
function sale(amount: bigint, usdc: bigint): SaleInput {
  clock += 1;
  return { signature: `tx${clock}`, slot: clock, txIndex: 0, blockTime: 1_700_000_000 + clock, mint: STOCK, amount, usdc, router: null };
}
const costOf = (ledger: ReturnType<typeof buildLedger>, nft: string) => ledger.positions.find((row) => row.nftMint === nft)?.cost;

/** Profit of a closed position, valuing any stock the ledger still holds at the given price root. */
function profit(ledger: ReturnType<typeof buildLedger>, events: ParsedEvent[], nft: string, root = 1n) {
  const facts = {
    ...ledger, events, pools: new Map([[POOL, { ...pool, sqrtPriceX64: priced(root) }]]),
    positions: new Map(), costs: new Map(ledger.positions.map((row) => [row.nftMint, row.cost])),
  };
  return presentPosition(facts, nft).profitMicro;
}

describe("stock moved into another position", () => {
  it("keeps its original cost instead of today's price", () => {
    // Bought in at $4, handed back as stock, redeposited when it trades at $1.
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n, sqrtPriceX64: priced(2n) }),
      event({ kind: "remove", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n, sqrtPriceX64: priced(1n) }),
      event({ kind: "close", nftMint: "A" }),
      event({ kind: "open", nftMint: "B", amount0: 100n * DOLLAR, amount1: 50n * DOLLAR, liquidity: 10n, sqrtPriceX64: priced(1n) }),
    ];
    const ledger = buildLedger(events, [], pools);
    assert.equal(costOf(ledger, "B"), 450n * DOLLAR);
    assert.equal(ledger.lots.reduce((total, lot) => total + lot.remaining, 0n), 0n);
    assert.equal(profit(ledger, events, "A"), 0n);
  });

  it("stops a closed position's profit from moving with the market", () => {
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "remove", nftMint: "A", amount0: 100n * DOLLAR, fee1: 7n * DOLLAR, liquidity: 10n }),
      event({ kind: "close", nftMint: "A" }),
      event({ kind: "open", nftMint: "B", amount0: 100n * DOLLAR, liquidity: 10n }),
    ];
    const ledger = buildLedger(events, [], pools);
    assert.equal(profit(ledger, events, "A", 1n), 7n * DOLLAR);
    assert.equal(profit(ledger, events, "A", 3n), 7n * DOLLAR);
  });

  it("carries only the share that moved and prices the rest at the deposit", () => {
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n, sqrtPriceX64: priced(2n) }),
      event({ kind: "remove", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n, sqrtPriceX64: priced(2n) }),
      event({ kind: "open", nftMint: "B", amount0: 25n * DOLLAR, liquidity: 10n }),
      event({ kind: "open", nftMint: "C", amount0: 80n * DOLLAR, liquidity: 10n }),
    ];
    const ledger = buildLedger(events, [], pools);
    assert.equal(costOf(ledger, "B"), 100n * DOLLAR);
    // 75 at the old $4 cost, plus 5 bought elsewhere at $1.
    assert.equal(costOf(ledger, "C"), 305n * DOLLAR);
  });

  it("moves withdrawn stock before harvested fees, whose cost is zero", () => {
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "remove", nftMint: "A", amount0: 100n * DOLLAR, fee0: 5n * DOLLAR, liquidity: 10n }),
      event({ kind: "open", nftMint: "B", amount0: 100n * DOLLAR, liquidity: 10n }),
    ];
    const ledger = buildLedger(events, [], pools);
    assert.equal(costOf(ledger, "B"), 100n * DOLLAR);
    assert.equal(ledger.lots.find((lot) => lot.kind === "fee")?.remaining, 5n * DOLLAR);
  });

  it("does not sell the same stock twice", () => {
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n, sqrtPriceX64: priced(2n) }),
      event({ kind: "remove", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "close", nftMint: "A" }),
      event({ kind: "open", nftMint: "B", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "remove", nftMint: "B", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "close", nftMint: "B" }),
    ];
    const ledger = buildLedger(events, [sale(100n * DOLLAR, 420n * DOLLAR)], pools);
    assert.equal(ledger.matches.length, 1);
    assert.equal(ledger.matches[0]?.nftMint, "B");
    assert.equal(ledger.matches[0]?.cost, 400n * DOLLAR);
    // $400 in, $420 out: the whole chain earned $20, once.
    assert.equal((profit(ledger, events, "A") ?? 0n) + (profit(ledger, events, "B") ?? 0n), 20n * DOLLAR);
  });

  it("stays unknown when the moved stock has no known cost", () => {
    const events = [
      event({ kind: "remove", nftMint: "OLD", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "close", nftMint: "OLD" }),
      event({ kind: "open", nftMint: "B", amount0: 100n * DOLLAR, liquidity: 10n }),
    ];
    const ledger = buildLedger(events, [], pools);
    assert.equal(costOf(ledger, "B"), null);
    assert.equal(profit(ledger, events, "OLD"), null);
  });
});

describe("a cost set by hand", () => {
  it("replaces the computed cost and flows to the next position", () => {
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "remove", nftMint: "A", amount0: 100n * DOLLAR, liquidity: 10n }),
      event({ kind: "open", nftMint: "B", amount0: 100n * DOLLAR, liquidity: 10n }),
    ];
    const ledger = buildLedger(events, [], pools, new Map([["A", 130n * DOLLAR]]));
    assert.equal(costOf(ledger, "A"), 130n * DOLLAR);
    assert.equal(costOf(ledger, "B"), 130n * DOLLAR);
  });

  it("spreads over several deposits by liquidity", () => {
    const events = [
      event({ kind: "open", nftMint: "A", amount0: 10n * DOLLAR, liquidity: 10n }),
      event({ kind: "remove", nftMint: "A", amount0: 10n * DOLLAR, liquidity: 10n }),
      event({ kind: "add", nftMint: "A", amount1: 30n * DOLLAR, liquidity: 30n }),
    ];
    const ledger = buildLedger(events, [], pools, new Map([["A", 80n * DOLLAR]]));
    assert.equal(costOf(ledger, "A"), 80n * DOLLAR);
    assert.equal(ledger.lots[0]?.cost, 20n * DOLLAR);
  });

  it("gives a cost to a position opened before the saved history", () => {
    const events = [
      event({ kind: "remove", nftMint: "OLD", amount0: 40n * DOLLAR, liquidity: 4n }),
      event({ kind: "remove", nftMint: "OLD", amount0: 60n * DOLLAR, liquidity: 6n }),
      event({ kind: "close", nftMint: "OLD" }),
    ];
    const ledger = buildLedger(events, [], pools, new Map([["OLD", 100n * DOLLAR]]));
    assert.equal(costOf(ledger, "OLD"), 100n * DOLLAR);
    assert.deepEqual(ledger.lots.map((lot) => lot.cost), [40n * DOLLAR, 60n * DOLLAR]);
  });
});
