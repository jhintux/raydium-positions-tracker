import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { USDC_MINT, WSOL_MINT } from "../lib/constants";
import type { Lot } from "../lib/ledger";
import type { ParsedEvent } from "../lib/parse";
import type { PoolMeta } from "../lib/price";
import { missingHoldings, unexplainedTransactions } from "../lib/reconcile";

const STOCK = "FjuBy7jjf9DXj9d3R7cHpvcnoFW2iQxf7F7P3vqx4Jza";
const pool: PoolMeta = {
  id: "pool", mint0: STOCK, mint1: USDC_MINT, decimals0: 6, decimals1: 6,
  symbol0: "STOCK", symbol1: "USDC", sqrtPriceX64: 1n << 64n, tickCurrent: 0,
};
const pools = new Map([["pool", pool]]);

function group(event: Partial<ParsedEvent>, deltas: [string, bigint][]) {
  return {
    signature: "tx", blockTime: 1, deltas: deltas.map(([mint, delta]) => ({ mint, delta, decimals: 6 })),
    events: [{
      signature: "tx", slot: 1, txIndex: 0, eventIndex: 0, blockTime: 1, nftMint: "nft", poolId: "pool", kind: "remove" as const,
      liquidity: 1n, amount0: 0n, amount1: 0n, fee0: 0n, fee1: 0n, sqrtPriceX64: null, mint0: STOCK, mint1: USDC_MINT,
      tickLower: null, tickUpper: null, ...event,
    }],
  };
}
const lot = (mint: string, remaining: bigint) => ({ mint, remaining }) as Lot;

describe("position transactions against the wallet", () => {
  it("accepts a withdrawal the wallet received in full", () => {
    assert.deepEqual(unexplainedTransactions([group({ amount0: 5n, amount1: 7n, fee1: 1n }, [[STOCK, 5n], [USDC_MINT, 8n]])], pools), []);
  });

  it("accepts a deposit", () => {
    assert.deepEqual(unexplainedTransactions([group({ kind: "open", amount0: 5n, amount1: 7n }, [[STOCK, -5n], [USDC_MINT, -7n]])], pools), []);
  });

  it("accepts a harvest that is sold in the same transaction", () => {
    assert.deepEqual(unexplainedTransactions([group({ fee0: 5n }, [[USDC_MINT, 9n]])], pools), []);
  });

  it("flags a withdrawal the wallet did not receive", () => {
    const checks = unexplainedTransactions([group({ amount0: 5n, amount1: 7n }, [[STOCK, 5n], [USDC_MINT, 3n]])], pools);
    assert.deepEqual(checks.map((row) => [row.symbol, row.expected, row.actual]), [["USDC", 7n, 3n]]);
  });

  it("flags stock and USDC that both fall short, which no swap explains", () => {
    assert.equal(unexplainedTransactions([group({ amount0: 5n, amount1: 7n }, [])], pools).length, 2);
  });
});

describe("ledger holdings against the wallet", () => {
  it("flags stock that left the wallet without a sale", () => {
    const [check] = missingHoldings([lot(STOCK, 3_000_000n), lot(STOCK, 2_000_000n)], new Map([[STOCK, 1_000_000n]]), pools);
    assert.equal(check?.expected, 5_000_000n);
    assert.equal(check?.actual, 1_000_000n);
  });

  it("ignores extra stock in the wallet, gaps under a dollar and wrapped SOL", () => {
    assert.deepEqual(missingHoldings([lot(STOCK, 1n)], new Map([[STOCK, 9n]]), pools), []);
    assert.deepEqual(missingHoldings([lot(STOCK, 999_999n)], new Map(), pools), []);
    assert.deepEqual(missingHoldings([lot(WSOL_MINT, 5_000_000n)], new Map(), pools), []);
  });
});
