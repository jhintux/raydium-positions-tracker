import type { Lot, MoveInput } from "./ledger";
import { usdcMicro, type PoolMeta } from "./price";
import { describeMint, type HeldElsewhere, type LedgerCheck } from "./reconcile";

/** Stock outside the positions. `place` is null in the wallet, where only bought stock is listed. */
export type StockPlace = {
  mint: string;
  symbol: string | null;
  decimals: number;
  place: string | null;
  amount: bigint;
  /** The part of `amount` the ledger knows the cost of, and that cost. */
  costedAmount: bigint;
  cost: bigint;
};

/** A plain transfer of stock, with the address on the other side. */
export type StockMove = {
  signature: string;
  blockTime: number;
  mint: string;
  symbol: string | null;
  decimals: number;
  direction: "out" | "in";
  amount: bigint;
  address: string;
};

const DUST_MICRO = 1_000_000n;

/** Two addresses with the same name are one place, so stock can leave to one and return from the other. */
export function nameMoves(moves: MoveInput[], names: Map<string, string>): MoveInput[] {
  return moves.map((move) => (move.byAddress ? { ...move, place: names.get(move.place) ?? move.place } : move));
}

/** What is at each place now. It counts all stock sent there, also stock whose cost the ledger does not know. */
export function stockPlaces(held: Lot[], moves: MoveInput[], pools: Map<string, PoolMeta>, solPrice: bigint | null = null): StockPlace[] {
  const rows = new Map<string, StockPlace>();
  const row = (mint: string, place: string | null) => {
    const key = `${mint} ${place ?? ""}`;
    const current = rows.get(key) ?? { mint, ...describeMint(mint, pools), place, amount: 0n, costedAmount: 0n, cost: 0n };
    rows.set(key, current);
    return current;
  };
  for (const move of moves) {
    const target = row(move.mint, move.place);
    const next = target.amount + (move.direction === "out" ? move.amount : -move.amount);
    // More can come back than went in: interest, or stock another wallet of yours earned.
    target.amount = next > 0n ? next : 0n;
  }
  for (const lot of held) {
    if (!lot.place && lot.kind !== "bought") continue;
    const target = row(lot.mint, lot.place ?? null);
    if (!lot.place) target.amount += lot.remaining;
    if (lot.costRemaining == null) continue;
    target.costedAmount += lot.remaining;
    target.cost += lot.costRemaining;
  }
  return [...rows.values()].filter((item) => {
    if (item.amount === 0n) return false;
    const value = [...pools.values()].map((pool) => usdcMicro(pool, item.mint, item.amount, pool.sqrtPriceX64, solPrice)).find((micro) => micro != null);
    return value == null || value >= DUST_MICRO;
  });
}

export function addressMoves(moves: MoveInput[], pools: Map<string, PoolMeta>): StockMove[] {
  return moves.filter((move) => move.byAddress).map((move) => ({
    signature: move.signature, blockTime: move.blockTime, mint: move.mint, ...describeMint(move.mint, pools),
    direction: move.direction, amount: move.amount, address: move.place,
  }));
}

/** Transfers to or from addresses without a name yet, one entry per address. */
export function unnamedAddresses(moves: StockMove[], names: Map<string, string>) {
  const byAddress = new Map<string, StockMove[]>();
  for (const move of moves) {
    if (!names.has(move.address)) byAddress.set(move.address, [...(byAddress.get(move.address) ?? []), move]);
  }
  return [...byAddress].map(([address, list]) => ({ address, moves: list }));
}

/** Notes typed by hand only matter while the wallet check still finds that stock missing. */
export function notesInUse(notes: HeldElsewhere[], checks: LedgerCheck[] | null) {
  const missing = new Set((checks ?? []).filter((check) => check.kind === "holding").map((check) => check.mint));
  return notes.filter((note) => missing.has(note.mint));
}
