import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { USDC_MINT } from "../lib/constants";
import { exportLedger } from "../lib/export";
import { buildLedger, salesForTransactions, stockActivity } from "../lib/ledger";
import type { ParsedEvent } from "../lib/parse";
import { addressMoves, nameMoves, ownTransfers, stockPlaces } from "../lib/places";
import type { PoolMeta } from "../lib/price";
import { lookalike, walletName } from "../lib/wallets";

const STOCK = "FjuBy7jjf9DXj9d3R7cHpvcnoFW2iQxf7F7P3vqx4Jza";
const MAIN = "main-address";
const BOT = "bot-address";
const ONE = 1_000_000n;

// One share trades at $1.
const pool: PoolMeta = {
  id: "pool", mint0: STOCK, mint1: USDC_MINT, decimals0: 6, decimals1: 6,
  symbol0: "STOCK", symbol1: "USDC", sqrtPriceX64: 1n << 64n, tickCurrent: 0,
};
const pools = new Map([["pool", pool]]);

const tx = (time: number, wallet: string | undefined, stock: bigint, usdc: bigint, other?: string, place: string | null = null) => ({
  signature: `tx${time}`, slot: time, txIndex: 0, blockTime: time, router: usdc === 0n ? null : "Titan", place, events: [], sol: 0n, wallet,
  deltas: [{ mint: STOCK, delta: stock * ONE }, { mint: USDC_MINT, delta: usdc * ONE }],
  others: other ? [{ owner: other, mint: STOCK, delta: -stock * ONE }] : [],
});
/** The same transfer as each wallet sees it. */
const transfer = (time: number, from: string, to: string, shares: bigint) => [
  tx(time, from === MAIN ? undefined : from, -shares, 0n, to),
  tx(time, to === MAIN ? undefined : to, shares, 0n, from),
];
const event = (time: number, wallet: string | undefined, nftMint: string, patch: Partial<ParsedEvent>): ParsedEvent => ({
  wallet, nftMint, kind: "open", signature: `tx${time}`, slot: time, txIndex: 0, eventIndex: 0, blockTime: time, poolId: "pool", liquidity: 10n,
  amount0: 0n, amount1: 0n, fee0: 0n, fee1: 0n, sqrtPriceX64: 1n << 64n, mint0: STOCK, mint1: USDC_MINT, tickLower: -10, tickUpper: 10, ...patch,
});

function build(groups: ReturnType<typeof tx>[], events: ParsedEvent[] = [], names = new Map<string, string>()) {
  const activity = stockActivity(groups, pools, [STOCK]);
  const moves = ownTransfers(activity.moves, MAIN, [BOT]);
  const named = nameMoves(moves, names);
  const ledger = buildLedger(events, salesForTransactions(groups, pools, [STOCK]), pools, new Map(), new Map(), { buys: activity.buys, moves: named });
  return { ...ledger, moves, places: stockPlaces(ledger.held, named, pools), position: (nft: string) => ledger.positions.find((row) => row.nftMint === nft) };
}

describe("several wallets in one ledger", () => {
  it("keeps the cost of stock sent from one wallet to the other", () => {
    const ledger = build([tx(1, BOT, 10n, -30n), ...transfer(2, BOT, MAIN, 10n)], [event(3, undefined, "A", { amount0: 10n * ONE })]);
    assert.equal(ledger.position("A")?.cost, 30n * ONE);
    assert.equal(ledger.position("A")?.wallet, undefined);
    assert.equal(ledger.held.length, 0);
  });

  it("splits a lot when only part of it is sent", () => {
    const ledger = build([tx(1, undefined, 10n, -30n), ...transfer(2, MAIN, BOT, 4n)]);
    assert.deepEqual(ledger.held.map((lot) => [lot.wallet, lot.remaining, lot.costRemaining]), [[undefined, 6n * ONE, 18n * ONE], [BOT, 4n * ONE, 12n * ONE]]);
    assert.deepEqual(ledger.places.map((row) => [row.wallet, row.place, row.amount]), [[undefined, null, 6n * ONE], [BOT, null, 4n * ONE]]);
  });

  it("does not list a transfer between your wallets as stock outside or ask whose address it is", () => {
    const ledger = build(transfer(1, BOT, MAIN, 5n), [], new Map([[BOT, "Old name"]]));
    assert.equal(ledger.places.length, 0);
    assert.equal(addressMoves(ledger.moves, pools).length, 0);
  });

  it("sells and deposits only the stock of the wallet that does it", () => {
    const out = (time: number, wallet: string | undefined, nft: string) => [
      event(time, wallet, nft, { amount0: 5n * ONE }),
      event(time + 1, wallet, nft, { kind: "remove", amount0: 5n * ONE }),
    ];
    const ledger = build([tx(5, BOT, -5n, 9n)], [...out(1, undefined, "MINE"), ...out(3, BOT, "BOTS")]);
    assert.deepEqual(ledger.matches.map((row) => [row.nftMint, row.usdc]), [["BOTS", 9n * ONE]]);
    assert.deepEqual(ledger.lots.filter((lot) => lot.remaining > 0n).map((lot) => lot.nftMint), ["MINE"]);
    assert.equal(ledger.position("BOTS")?.wallet, BOT);
  });

  it("follows stock that leaves one wallet for an exchange and returns to the other", () => {
    const ledger = build([tx(1, undefined, 10n, -30n), tx(2, undefined, -10n, 0n, "exchange"), tx(3, BOT, 10n, 0n, "exchange")]);
    assert.deepEqual(ledger.held.map((lot) => [lot.wallet, lot.place, lot.costRemaining]), [[BOT, undefined, 30n * ONE]]);
  });

  it("does not hand one wallet's loan collateral to the other", () => {
    const ledger = build([tx(1, undefined, 10n, -30n), tx(2, undefined, -10n, 0n, undefined, "Kamino"), tx(3, BOT, 10n, 0n, undefined, "Kamino")]);
    assert.deepEqual(ledger.held.map((lot) => [lot.wallet, lot.place]), [[undefined, "Kamino"]]);
  });

  it("tells the bot which wallet holds what", () => {
    const { lots, places } = build([tx(3, BOT, 2n, -2n)], [event(1, BOT, "A", { amount0: ONE }), event(2, BOT, "A", { kind: "remove", amount0: ONE })]);
    const read = exportLedger({ wallet: MAIN, others: [{ address: BOT, name: "Bot" }], syncedAt: 1, positions: [], costs: new Map(), profits: [], lots, pools, checks: [], elsewhere: [], places });
    assert.deepEqual([read.unsoldLots[0]?.wallet, read.boughtStock[0]?.wallet], [BOT, BOT]);
  });
});

it("spots an address made to look like one of yours", () => {
  const mine = "AbCd1111111111111111111111111111111111WxYz";
  assert.equal(lookalike("AbCd2222222222222222222222222222222222WxYz", [mine]), mine);
  assert.equal(lookalike(mine, [mine]), null);
  assert.equal(lookalike("AbCd2222222222222222222222222222222222WxYy", [mine]), null);
});

it("names only wallets other than the main one", () => {
  assert.equal(walletName(undefined, [{ address: BOT, name: "Bot" }]), null);
  assert.equal(walletName(BOT, [{ address: BOT, name: "Bot" }]), "Bot");
});
