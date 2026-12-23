import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseTransaction } from "../lib/parse";

const WALLET = "Ect87LPJPhWad9AjDmECHpdiKG54mxkULgqXRLkFhtZ";
const SPCX = "Fuqs2tvKJpNgyrLYtpuQaZzf168gHSjTJYmA1PGdSpQF";
const CLOSED_AT = 1_700_000_000;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as unknown;

describe("a full close", () => {
  it("parses the final withdrawal and the close", () => {
    const parsed = parseTransaction(fixture("spcx-close"), WALLET);
    assert.ok(parsed);
    assert.deepEqual(
      parsed.events.map((e) => [e.kind, e.nftMint, e.amount0, e.amount1, e.fee0, e.fee1, e.blockTime]),
      [
        ["remove", SPCX, 3_313_588n, 699_657_846n, 0n, 1_242_354n, CLOSED_AT],
        ["close", SPCX, 0n, 0n, 0n, 0n, CLOSED_AT],
      ],
    );
  });

  it("labels the sale that followed as Titan", () => {
    assert.equal(parseTransaction(fixture("spcx-titan-sale"), WALLET)?.router, "Titan");
  });
});

describe("another program's logs", () => {
  it("does not read a RateX removal as a Raydium one", () => {
    assert.deepEqual(parseTransaction(fixture("ratex-remove"), WALLET)?.events ?? [], []);
  });
});
