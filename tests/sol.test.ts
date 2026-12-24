import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { USDC_MINT, WSOL_MINT } from "../lib/constants";
import { buildLedger, salesForTransactions, solMinutes, stockMintsOf } from "../lib/ledger";
import { parseTransaction, type ParsedEvent } from "../lib/parse";
import { pairLabel, presentMonth, presentPosition } from "../lib/present";
import type { PoolMeta } from "../lib/price";
import { unexplainedTransactions } from "../lib/reconcile";
import { latestSolPrice, minuteOf, readCandles, solValue } from "../lib/sol";

const STOCK = "FjuBy7jjf9DXj9d3R7cHpvcnoFW2iQxf7F7P3vqx4Jza";
const WALLET = "11111111111111111111111111111111";
const SOL = 1_000_000_000n;
const DOLLAR = 1_000_000n;
const SHARE = 1_000_000_000n;
const START = 1_790_000_040;

// Same decimals on both sides, so a square-root price of 1 means one share costs one SOL.
const pool: PoolMeta = {
  id: "pool", mint0: WSOL_MINT, mint1: STOCK, decimals0: 9, decimals1: 9,
  symbol0: "WSOL", symbol1: "STOCK", sqrtPriceX64: 1n << 64n, tickCurrent: 0,
};
const pools = new Map([["pool", pool]]);
const at = (minutes: number) => START + minutes * 60;
const prices = new Map([[at(0), 100n * DOLLAR], [at(1), 120n * DOLLAR], [at(2), 110n * DOLLAR]]);

function event(patch: Partial<ParsedEvent> & Pick<ParsedEvent, "kind" | "blockTime">): ParsedEvent {
  return {
    signature: `tx${patch.blockTime}`, slot: patch.blockTime, txIndex: 0, eventIndex: 0, nftMint: "A", poolId: "pool",
    liquidity: 10n, amount0: 0n, amount1: 0n, fee0: 0n, fee1: 0n, sqrtPriceX64: 1n << 64n,
    mint0: WSOL_MINT, mint1: STOCK, tickLower: -10, tickUpper: 10, ...patch,
  };
}
const group = (blockTime: number, events: ParsedEvent[], sol: bigint, deltas: [string, bigint][] = []) => ({
  signature: `tx${blockTime}`, slot: blockTime, txIndex: 0, blockTime, router: "OKX", events, sol,
  deltas: deltas.map(([mint, delta]) => ({ mint, delta, decimals: 9 })),
});

// 2 SOL and 1 share go in at $100 a SOL. 1 SOL, 2 shares and 0.1 SOL of fees come out at $120.
const events = () => [
  event({ kind: "open", blockTime: at(0), amount0: 2n * SOL, amount1: SHARE }),
  event({ kind: "remove", blockTime: at(1), amount0: SOL, amount1: 2n * SHARE, fee0: SOL / 10n }),
  event({ kind: "close", blockTime: at(1), eventIndex: 1 }),
];
const soldForSol = group(at(2), [], 2n * SOL, [[STOCK, -2n * SHARE]]);

function facts(solPrices = prices) {
  const list = events();
  const sales = salesForTransactions([soldForSol], pools, [STOCK], solPrices);
  const ledger = buildLedger(list, sales, pools, new Map(), solPrices);
  return { ...ledger, events: list, pools, solPrices, positions: new Map(), costs: new Map(ledger.positions.map((row) => [row.nftMint, row.cost])) };
}

describe("a pool against SOL", () => {
  it("counts SOL at its price in the minute it moved", () => {
    const view = presentPosition(facts(), "A", new Date(at(3) * 1000));
    assert.equal(view.costMicro, 300n * DOLLAR);
    // $132 of SOL received, plus two shares sold for 2 SOL at $110.
    assert.equal(view.profitMicro, 132n * DOLLAR + 220n * DOLLAR - 300n * DOLLAR);
  });

  it("shows today's value without letting it change the profit", () => {
    const base = facts();
    const later = at(60 * 24 * 90);
    const today = { ...base, solPrices: new Map([...prices, [later, 60n * DOLLAR]]) };
    const view = presentPosition(today, "A", new Date(later * 1000));
    assert.equal(view.profitMicro, 52n * DOLLAR);
    assert.deepEqual(view.solReceived, { amount: "1.1 SOL", thenMicro: 132n * DOLLAR, nowMicro: 66n * DOLLAR });
    assert.match(view.timeline.at(-1)!.detail, /2 STOCK for 2 SOL \(\$220\.00 then, \$120\.00 now\)/);
  });

  it("puts the same profit in the month", () => {
    const month = presentMonth(facts(), 2026, 9, new Date(at(3) * 1000));
    assert.equal(month.feeMicro, 12n * DOLLAR);
    assert.equal(month.realizedMicro, 52n * DOLLAR);
  });

  for (const minute of [0, 1]) {
    it(`leaves the profit unknown when the price of minute ${minute} is missing`, () => {
      const partial = new Map([...prices].filter(([time]) => time !== at(minute)));
      const view = facts(partial);
      assert.equal(presentPosition(view, "A", new Date(at(3) * 1000)).profitMicro, null);
      assert.equal(presentMonth(view, 2026, 9, new Date(at(3) * 1000)).realizedMicro, null);
    });
  }

  it("names the stock first", () => {
    assert.equal(pairLabel(pool), "STOCK / SOL");
    assert.equal(pairLabel({ ...pool, mint0: USDC_MINT, symbol0: "USDC" }), "STOCK / USDC");
  });
});

describe("stock sold for SOL", () => {
  const sales = (row: ReturnType<typeof group>) => salesForTransactions([row], pools, stockMintsOf(pools.values()), prices);

  it("is a sale at that minute's price", () => {
    const [sale] = sales(soldForSol);
    assert.equal(sale?.usdc, 220n * DOLLAR);
    assert.equal(sale?.sol, 2n * SOL);
  });

  it("is not seen in account rent, a deposit, a purchase or a USDC sale", () => {
    assert.deepEqual(sales(group(at(2), [], 6_000_000n, [[STOCK, -SHARE]])), []);
    assert.deepEqual(sales(group(at(0), [events()[0]], -2n * SOL, [[STOCK, -SHARE]])), []);
    assert.deepEqual(sales(group(at(2), [], -SOL, [[STOCK, SHARE]])), []);
    const [usdcSale, ...rest] = sales(group(at(2), [], SOL, [[STOCK, -SHARE], [USDC_MINT, 5n]]));
    assert.equal(usdcSale?.usdc, 5n);
    assert.equal(usdcSale?.sol, undefined);
    assert.equal(rest.length, 0);
  });

  it("does not mistake SOL the pool paid out for a sale", () => {
    assert.deepEqual(sales(group(at(1), [events()[1]], (SOL * 11n) / 10n, [[STOCK, 2n * SHARE]])), []);
  });

  it("explains a withdrawal that was swapped in the same transaction", () => {
    const row = group(at(1), [events()[1]], (SOL * 31n) / 10n, []);
    assert.deepEqual(unexplainedTransactions([row], pools), []);
    assert.equal(unexplainedTransactions([{ ...row, sol: (SOL * 11n) / 10n }], pools).length, 1);
  });

  it("asks only for the minutes it needs", () => {
    const quiet = group(at(9), [], 0n, [[STOCK, -SHARE]]);
    assert.deepEqual([...solMinutes([group(at(0), [events()[0]], 0n), soldForSol, quiet], pools, [STOCK])], [at(0), at(2)]);
  });
});

describe("the wallet's SOL change", () => {
  it("adds wrapped and native SOL and leaves out the network fee", () => {
    const parsed = parseTransaction({
      signature: "s", slot: 1, blockTime: 1, transaction: { message: { accountKeys: [WALLET] } },
      meta: {
        fee: 5_000, preBalances: [10_000_000], postBalances: [30_000_000 - 5_000],
        preTokenBalances: [{ accountIndex: 1, mint: STOCK, owner: WALLET, uiTokenAmount: { amount: "7", decimals: 9 } }],
        postTokenBalances: [{ accountIndex: 2, mint: WSOL_MINT, owner: WALLET, uiTokenAmount: { amount: "4", decimals: 9 } }],
      },
    }, WALLET);
    assert.equal(parsed?.sol, 20_000_004n);
  });
});

describe("SOL prices", () => {
  it("takes the minute's close, or the last one traded just before it", () => {
    const rows = [[at(1), 1, 9, 2, 117.47, 5], [at(0), 1, 9, 2, 117.5312345, 5]];
    assert.equal(readCandles(rows, at(1)), 117_470_000n);
    assert.equal(readCandles(rows, at(0)), 117_531_235n);
    assert.equal(readCandles(rows, at(10)), null);
    assert.equal(readCandles({ message: "error" }, at(1)), null);
  });

  it("does not call an old price today's", () => {
    assert.equal(latestSolPrice(prices, at(10))?.price, 110n * DOLLAR);
    assert.equal(latestSolPrice(prices, at(60 * 24 * 2)), null);
    assert.equal(latestSolPrice(new Map(), at(0)), null);
    assert.equal(minuteOf(at(1) + 59), at(1));
    assert.equal(solValue(SOL, null), null);
    assert.equal(solValue(0n, null), 0n);
  });
});
