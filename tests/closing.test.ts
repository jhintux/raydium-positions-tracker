import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closeTimeOf, settleMissing, type CloseEvidence } from "../lib/closing";
import { fetchYear } from "../lib/helius";
import { comparePositions, presentPosition } from "../lib/present";
import { syncIsDue, yearIsFinal } from "../lib/time";

const WALLET = "Ect87LPJPhWad9AjDmECHpdiKG54mxkULgqXRLkFhtZ";
const SPCX = "Fuqs2tvKJpNgyrLYtpuQaZzf168gHSjTJYmA1PGdSpQF";
const step = (kind: CloseEvidence["kind"], liquidity: bigint, blockTime: number): CloseEvidence => ({ kind, liquidity, blockTime });

describe("a position NFT that left the wallet", () => {
  const history = [step("open", 100n, 10), step("remove", 40n, 20)];

  it("waits for a sync when no close is recorded", () => {
    const result = settleMissing([{ nftMint: SPCX, status: "open", closedAt: null }], [], new Map([[SPCX, history]]));
    assert.deepEqual(result, [{ nftMint: SPCX, status: "closed_pending_sync", closedAt: null }]);
  });

  it("repairs a row that was closed without evidence", () => {
    const result = settleMissing([{ nftMint: SPCX, status: "closed", closedAt: 999 }], [], new Map([[SPCX, history]]));
    assert.deepEqual(result, [{ nftMint: SPCX, status: "closed_pending_sync", closedAt: null }]);
  });

  it("dates the close from the close event", () => {
    const events = [...history, step("remove", 60n, 30), step("close", 0n, 31)];
    const result = settleMissing([{ nftMint: SPCX, status: "closed_pending_sync", closedAt: null }], [], new Map([[SPCX, events]]));
    assert.deepEqual(result, [{ nftMint: SPCX, status: "closed", closedAt: 31 }]);
  });

  it("leaves held and already settled positions alone", () => {
    const events = new Map([[SPCX, [...history, step("close", 0n, 31)]]]);
    assert.deepEqual(settleMissing([{ nftMint: SPCX, status: "open", closedAt: null }], [SPCX], events), []);
    assert.deepEqual(settleMissing([{ nftMint: SPCX, status: "closed", closedAt: 31 }], [], events), []);
  });

  it("accepts a full withdrawal as evidence, but only when the open is known", () => {
    assert.equal(closeTimeOf([...history, step("remove", 60n, 30)]), 30);
    assert.equal(closeTimeOf([step("remove", 60n, 30)]), null);
    assert.equal(closeTimeOf([step("open", 5n, 1), step("remove", 5n, 2), step("add", 9n, 3)]), null);
    assert.equal(closeTimeOf([]), null);
  });

  it("shows no profit while the close is pending", () => {
    const view = presentPosition({
      events: [], lots: [], matches: [], cashFlows: [], sales: [], pools: new Map(),
      costs: new Map([[SPCX, 2_031_520_000n]]),
      positions: new Map([[SPCX, {
        nftMint: SPCX, poolId: null, tickLower: null, tickUpper: null, openedAt: 10, closedAt: null,
        status: "closed_pending_sync" as const, liquidity: 0n, amount0: 0n, amount1: 0n, feeOwed0: 0n, feeOwed1: 0n, inRange: null, cost: null,
      }]]),
    }, SPCX);
    assert.equal(view.profitMicro, null);
    assert.equal(view.status, "closed_pending_sync");
  });

  it("sorts pending between open and closed", () => {
    const rows = (["closed", "closed_pending_sync", "open"] as const).map((status) => ({ status, openedAt: 1 }));
    assert.deepEqual(rows.sort(comparePositions).map((row) => row.status), ["open", "closed_pending_sync", "closed"]);
  });
});

describe("sync timing", () => {
  const minute = 60_000;

  it("is due after ten minutes, or at once when a close is pending", () => {
    assert.equal(syncIsDue(0, 9 * minute, false), false);
    assert.equal(syncIsDue(0, 10 * minute, false), true);
    assert.equal(syncIsDue(0, 1, true), true);
  });

  it("does not call a year final until it was synced after it ended", () => {
    const end = Date.parse("2027-01-01T00:00:00-05:00");
    assert.equal(yearIsFinal(2026, end - minute), false);
    assert.equal(yearIsFinal(2026, end + minute), false);
    assert.equal(yearIsFinal(2026, end + 60 * minute), true);
  });

  it("asks only for the missing tail of a past year", async () => {
    const realFetch = globalThis.fetch;
    const realUrl = process.env.SOLANA_RPC_URL;
    let sent: { params: [string, { filters: { blockTime: Record<string, number> } }] } | undefined;
    process.env.SOLANA_RPC_URL = "http://localhost/rpc";
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return Response.json({ result: { data: [] } });
    }) as typeof fetch;
    try {
      await fetchYear(WALLET, 2024, 1_735_000_000);
    } finally {
      globalThis.fetch = realFetch;
      if (realUrl === undefined) delete process.env.SOLANA_RPC_URL;
      else process.env.SOLANA_RPC_URL = realUrl;
    }
    assert.deepEqual(sent?.params[1].filters.blockTime, { gt: 1_735_000_000 - 120, lt: Date.parse("2025-01-01T00:00:00-05:00") / 1000 });
  });
});
