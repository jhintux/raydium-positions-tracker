import Decimal from "decimal.js";
import { WSOL_MINT } from "./constants";

/** What one SOL cost, in micro USD, by the start of the minute it was traded in (Unix seconds). */
export type SolPrices = Map<number, bigint>;

const CANDLES_URL = "https://api.exchange.coinbase.com/products/SOL-USD/candles";
const LOOKBACK_SECONDS = 300;
/** Older than this, a saved price is history and no longer "now". */
const CURRENT_FOR_SECONDS = 86_400;

export const minuteOf = (time: number) => Math.floor(time / 60) * 60;

export const solPriceAt = (prices: SolPrices, time: number) => prices.get(minuteOf(time)) ?? null;

export function solValue(lamports: bigint, price: bigint | null) {
  if (lamports === 0n) return 0n;
  return price == null ? null : (lamports * price + 500_000_000n) / 1_000_000_000n;
}

export function latestSolPrice(prices: SolPrices, nowSeconds: number) {
  const minute = Math.max(...prices.keys());
  return minute > nowSeconds - CURRENT_FOR_SECONDS ? { minute, price: prices.get(minute)! } : null;
}

export const isSol = (mint: string | null | undefined) => mint === WSOL_MINT;

/** Closing price of the minute, or of the last one traded in the five minutes before it. */
export function readCandles(body: unknown, minute: number) {
  if (!Array.isArray(body)) return null;
  const rows = body.filter((row): row is number[] => Array.isArray(row) && Number(row[0]) <= minute && Number(row[0]) >= minute - LOOKBACK_SECONDS && Number(row[4]) > 0);
  const last = rows.sort((a, b) => b[0] - a[0])[0];
  return last ? BigInt(new Decimal(last[4]).mul(1_000_000).toFixed(0)) : null;
}

/** Coinbase's public market data. The request holds a time and nothing about the wallet. */
export async function fetchSolPrice(minute: number, timeoutMs = 8_000) {
  const url = `${CANDLES_URL}?granularity=60&start=${minute - LOOKBACK_SECONDS}&end=${minute}`;
  try {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
      if (response.status === 429 && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) throw new Error(`Coinbase returned ${response.status}.`);
      return readCandles(await response.json(), minute);
    }
  } catch (error) {
    console.error("[sol] price not available", { minute, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
