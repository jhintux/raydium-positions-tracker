import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { USDC_MINT } from "../lib/constants";
import { exportLedger } from "../lib/export";
import { buildLedger, salesForTransactions, stockActivity } from "../lib/ledger";
import { parseTransaction, type ParsedEvent } from "../lib/parse";
import { addressMoves, nameMoves, notesInUse, stockPlaces, unnamedAddresses } from "../lib/places";
import type { PoolMeta } from "../lib/price";
import { missingHoldings } from "../lib/reconcile";

const STOCK = "FjuBy7jjf9DXj9d3R7cHpvcnoFW2iQxf7F7P3vqx4Jza";
const DOLLAR = 1_000_000n;
const SHARE = 1_000_000n;
const EXCHANGE = "exchange-in";

// One share trades at $1.
const pool: PoolMeta = {
  id: "pool", mint0: STOCK, mint1: USDC_MINT, decimals0: 6, decimals1: 6,
  symbol0: "STOCK", symbol1: "USDC", sqrtPriceX64: 1n << 64n, tickCurrent: 0,
};
const pools = new Map([["pool", pool]]);

type Options = { router?: string | null; place?: string | null; other?: string; events?: ParsedEvent[]; sol?: bigint };
const tx = (time: number, stock: bigint, usdc: bigint, { router = null, place = null, other, events = [], sol = 0n }: Options = {}) => ({
  signature: `tx${time}`, slot: time, txIndex: 0, blockTime: time, router, place, events, sol,
  deltas: [{ mint: STOCK, delta: stock }, { mint: USDC_MINT, delta: usdc }],
  others: other ? [{ owner: "small", mint: STOCK, delta: stock < 0n ? 1n : -1n }, { owner: other, mint: STOCK, delta: -stock }] : [],
});
const event = (time: number, patch: Partial<ParsedEvent> & Pick<ParsedEvent, "kind" | "nftMint">): ParsedEvent => ({
  signature: `tx${time}`, slot: time, txIndex: 0, eventIndex: 0, blockTime: time, poolId: "pool", liquidity: 10n,
  amount0: 0n, amount1: 0n, fee0: 0n, fee1: 0n, sqrtPriceX64: 1n << 64n, mint0: STOCK, mint1: USDC_MINT, tickLower: -10, tickUpper: 10, ...patch,
});

function build(groups: ReturnType<typeof tx>[], events: ParsedEvent[] = [], names = new Map<string, string>()) {
  const activity = stockActivity(groups, pools, [STOCK]);
  const moves = nameMoves(activity.moves, names);
  const ledger = buildLedger(events, salesForTransactions(groups, pools, [STOCK]), pools, new Map(), new Map(), { buys: activity.buys, moves });
  const cost = (nft: string) => ledger.positions.find((row) => row.nftMint === nft)?.cost;
  return { ...activity, ...ledger, cost, places: stockPlaces(ledger.held, moves, pools) };
}
const buy = (time: number, shares: bigint, dollars: bigint) => tx(time, shares * SHARE, -dollars * DOLLAR, { router: "Titan" });
const open = (time: number, nftMint: string, shares: bigint) => event(time, { kind: "open", nftMint, amount0: shares * SHARE });

describe("bought stock", () => {
  it("goes into a position at what it cost, not at the pool's price", () => {
    const ledger = build([buy(1, 10n, 30n)], [open(2, "A", 4n)]);
    assert.equal(ledger.cost("A"), 12n * DOLLAR);
    assert.equal(ledger.held[0]?.costRemaining, 18n * DOLLAR);
    assert.equal(ledger.lots.length, 0);
    assert.equal(ledger.cashFlows.length, 0);
  });

  it("is used before harvested fees and after withdrawn stock", () => {
    const events = [
      open(2, "A", 5n),
      event(3, { kind: "remove", nftMint: "A", amount0: 5n * SHARE, fee0: 3n * SHARE }),
      open(5, "B", 7n),
    ];
    const ledger = build([buy(4, 2n, 8n)], events);
    // Five withdrawn shares at $1 and two bought at $4. The three fee shares stay.
    assert.equal(ledger.cost("B"), 13n * DOLLAR);
    assert.deepEqual(ledger.held.map((lot) => [lot.kind, lot.remaining]), [["fee", 3n * SHARE]]);
  });

  it("adds no profit to any position when it is sold again", () => {
    const ledger = build([buy(1, 2n, 2n), tx(2, -2n * SHARE, 9n * DOLLAR, { router: "Titan" })]);
    assert.equal(ledger.matches.length, 0);
    assert.equal(ledger.held.length, 0);
  });
});

describe("stock at a place", () => {
  it("keeps its cost while it is lent and when it comes back", () => {
    const groups = [buy(1, 10n, 30n), tx(2, -10n * SHARE, 0n, { place: "Kamino" })];
    const away = build(groups);
    assert.deepEqual(away.places.map((row) => [row.place, row.amount, row.costedAmount, row.cost]), [["Kamino", 10n * SHARE, 10n * SHARE, 30n * DOLLAR]]);
    assert.equal(missingHoldings(away.held.filter((lot) => !lot.place), new Map(), pools).length, 0);

    // It comes back with a little interest, which has no cost to give.
    const back = build([...groups, tx(3, 10n * SHARE + 5n, 0n, { place: "Kamino" })], [open(4, "A", 10n)]);
    assert.equal(back.cost("A"), 30n * DOLLAR);
    assert.equal(back.places.length, 0);
  });

  it("cannot be sold or deposited while it is away", () => {
    const groups = [buy(1, 10n, 30n), tx(2, -10n * SHARE, 0n, { other: EXCHANGE })];
    const ledger = build(groups, [open(3, "A", 4n)]);
    assert.equal(ledger.cost("A"), 4n * DOLLAR);
    assert.equal(ledger.places[0]?.costedAmount, 10n * SHARE);
  });

  it("shares the cost when only part of it leaves", () => {
    const ledger = build([buy(1, 10n, 30n), tx(2, -4n * SHARE, 0n, { place: "Nest" })]);
    assert.deepEqual(ledger.held.map((lot) => [lot.place ?? "wallet", lot.remaining, lot.costRemaining]), [["wallet", 6n * SHARE, 18n * DOLLAR], ["Nest", 4n * SHARE, 12n * DOLLAR]]);
  });

  it("shows stock whose cost it never knew", () => {
    const [row] = build([tx(2, -4n * SHARE, 0n, { place: "Nest" })]).places;
    assert.deepEqual([row?.amount, row?.costedAmount], [4n * SHARE, 0n]);
  });

  it("does not take a loan against stock for a sale", () => {
    const ledger = build([buy(1, 10n, 30n), tx(2, -10n * SHARE, 6n * DOLLAR, { place: "Nest" })]);
    assert.equal(ledger.sales.length, 0);
    assert.equal(ledger.places[0]?.place, "Nest");
  });

  it("does not take a swap it cannot price for a transfer", () => {
    assert.deepEqual(build([tx(1, -SHARE, 0n, { router: "OKX", other: "market" }), tx(2, SHARE, 0n, { router: "OKX", other: "market" })]).moves, []);
  });
});

describe("named addresses", () => {
  const groups = [buy(1, 10n, 30n), tx(2, -10n * SHARE, 0n, { other: EXCHANGE }), tx(3, 10n * SHARE, 0n, { other: "exchange-out" })];

  it("asks about each address until it has a name", () => {
    const moves = addressMoves(build(groups).moves, pools);
    assert.deepEqual(unnamedAddresses(moves, new Map([[EXCHANGE, "Backpack"]])).map((row) => row.address), ["exchange-out"]);
    assert.equal(moves[0]?.symbol, "STOCK");
  });

  it("treats two addresses with one name as one place", () => {
    assert.equal(build(groups).places[0]?.place, EXCHANGE);
    const names = new Map([[EXCHANGE, "Backpack"], ["exchange-out", "Backpack"]]);
    const named = build(groups, [open(4, "A", 10n)], names);
    assert.equal(named.places.length, 0);
    assert.equal(named.cost("A"), 30n * DOLLAR);
  });
});

it("a hand-written note is used only while the wallet check misses that stock", () => {
  const note = [{ mint: STOCK, symbol: "STOCK", decimals: 6, amount: 5n, place: "Nest" }];
  const check = { kind: "holding" as const, mint: STOCK, symbol: "STOCK", decimals: 6, signature: null, blockTime: null, expected: 5n, actual: 0n };
  assert.equal(notesInUse(note, []).length, 0);
  assert.equal(notesInUse(note, [check]).length, 1);
});

it("the bot sees bought stock with its cost, apart from stock that is away", () => {
  const { places } = build([buy(1, 10n, 30n), tx(2, -4n * SHARE, 0n, { place: "Nest" })]);
  const read = exportLedger({ wallet: "w", others: [], syncedAt: 1, positions: [], costs: new Map(), profits: [], lots: [], pools, checks: [], elsewhere: [], places });
  assert.deepEqual(read.boughtStock, [{ wallet: "w", mint: STOCK, amount: "6000000", costedAmount: "6000000", costMicro: "18000000" }]);
  assert.deepEqual(read.heldElsewhere, [{ mint: STOCK, amount: "4000000", costedAmount: "4000000", costMicro: "12000000", place: "Nest" }]);
});

it("reads the place and the other side of a transfer from the transaction", () => {
  const wallet = "11111111111111111111111111111111";
  const balance = (owner: string, amount: string) => ({ accountIndex: 1, mint: STOCK, owner, uiTokenAmount: { amount, decimals: 6 } });
  const parsed = parseTransaction({
    signature: "s", slot: 1, blockTime: 1,
    transaction: { message: { accountKeys: [wallet], instructions: [{ programId: "HxbLPNuQD7KKDVQoSQgY1cLMLrsaoseT65Xoczh7zHQW" }] } },
    meta: { preTokenBalances: [balance(wallet, "9"), balance("vault", "1")], postTokenBalances: [balance(wallet, "2"), balance("vault", "8")] },
  }, wallet);
  assert.equal(parsed?.place, "Nest");
  assert.deepEqual(parsed?.others, [{ owner: "vault", mint: STOCK, delta: 7n }]);
});
