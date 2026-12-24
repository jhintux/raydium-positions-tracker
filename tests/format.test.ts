import assert from "node:assert/strict";
import test from "node:test";
import { parseUsdc } from "../lib/format";

test("reads a typed cost exactly and refuses anything unclear", () => {
  for (const [typed, micro] of [["2031.52", 2_031_520_000n], ["$2,031.52", 2_031_520_000n], [" 0 ", 0n], ["0.000001", 1n], ["97", 97_000_000n], ["1,234,567.1", 1_234_567_100_000n]] as const) {
    assert.equal(parseUsdc(typed), micro, typed);
  }
  for (const typed of ["", "-5", "2.031,52", "2,03", "1.1234567", "1e3", "abc", ".5", "1 000"]) assert.equal(parseUsdc(typed), null, typed);
});
