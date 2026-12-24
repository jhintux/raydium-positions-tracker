import { USDC_MINT, WSOL_MINT } from "./constants";

/** Split a wallet receipt into principal and fees after a Token-2022 transfer fee. */
export function netOfTransferFee(principal: bigint, fee: bigint, transferFee: bigint) {
  const gross = principal + fee;
  if (gross <= 0n) return { principal: 0n, fee: 0n };
  const net = transferFee >= gross ? 0n : gross - transferFee;
  if (net === gross) return { principal, fee };
  const feeNet = (fee * net) / gross;
  return { fee: feeNet, principal: net - feeNet };
}

export function depositPaid(amount: bigint, transferFee: bigint) {
  return amount + transferFee;
}

export type BalanceDelta = {
  mint: string;
  delta: bigint;
  decimals: number;
};

/**
 * Stock that left the wallet beyond CLMM deposits and withdrawals, paid for in USDC
 * that did not come from the CLMM program. This catches a harvest-and-sell in one
 * transaction, where the net stock balance can be flat.
 */
export function inferSales(input: {
  stockMints: string[];
  deltas: Map<string, bigint>;
  clmmNet: Map<string, bigint>;
  usdcMint: string;
}) {
  const usdcOutside = (input.deltas.get(input.usdcMint) ?? 0n) - (input.clmmNet.get(input.usdcMint) ?? 0n);
  if (usdcOutside <= 0n) return [];

  return shareOut(soldStock(input, input.usdcMint), usdcOutside).map((row) => ({ mint: row.mint, amount: row.amount, usdc: row.paid }));
}

/** Smaller amounts are account rent and tips coming back, not the price of a sale. */
const MIN_SOL_SALE = 30_000_000n;

/** SOL that reached or left the wallet beyond what positions paid out or took in. */
export function solOutside(sol: bigint, clmmNet: Map<string, bigint>) {
  const outside = sol - (clmmNet.get(WSOL_MINT) ?? 0n);
  return outside >= MIN_SOL_SALE || outside <= -MIN_SOL_SALE ? outside : 0n;
}

/** Stock paid for in SOL. A transaction that also moves USDC outside the positions is left to `inferSales`. */
export function inferSolSales(input: {
  stockMints: string[];
  deltas: Map<string, bigint>;
  clmmNet: Map<string, bigint>;
  sol: bigint;
}) {
  if ((input.deltas.get(USDC_MINT) ?? 0n) !== (input.clmmNet.get(USDC_MINT) ?? 0n)) return [];
  const received = solOutside(input.sol, input.clmmNet);
  if (received <= 0n) return [];
  return shareOut(soldStock(input, USDC_MINT), received).map((row) => ({ mint: row.mint, amount: row.amount, sol: row.paid }));
}

/** Stock that reached the wallet from outside the positions, with the USDC or SOL that paid for it. */
export function inferBuys(input: {
  stockMints: string[];
  deltas: Map<string, bigint>;
  clmmNet: Map<string, bigint>;
  sol: bigint;
}) {
  const bought: { mint: string; amount: bigint }[] = [];
  for (const mint of input.stockMints) {
    const extra = (input.deltas.get(mint) ?? 0n) - (input.clmmNet.get(mint) ?? 0n);
    if (extra > 0n) bought.push({ mint, amount: extra });
  }
  const usdc = (input.clmmNet.get(USDC_MINT) ?? 0n) - (input.deltas.get(USDC_MINT) ?? 0n);
  if (usdc > 0n) return shareOut(bought, usdc).map((row) => ({ mint: row.mint, amount: row.amount, usdc: row.paid }));
  const sol = usdc === 0n ? -solOutside(input.sol, input.clmmNet) : 0n;
  if (sol <= 0n) return [];
  return shareOut(bought, sol).map((row) => ({ mint: row.mint, amount: row.amount, sol: row.paid }));
}

function soldStock(input: { stockMints: string[]; deltas: Map<string, bigint>; clmmNet: Map<string, bigint> }, usdcMint: string) {
  const sold: { mint: string; amount: bigint }[] = [];
  for (const mint of input.stockMints) {
    if (mint === usdcMint) continue;
    const extra = (input.clmmNet.get(mint) ?? 0n) - (input.deltas.get(mint) ?? 0n);
    if (extra > 0n) sold.push({ mint, amount: extra });
  }
  return sold;
}

function shareOut(sold: { mint: string; amount: bigint }[], paid: bigint) {
  const total = sold.reduce((sum, row) => sum + row.amount, 0n);
  let left = paid;
  return sold.map((row, index) => {
    const share = index === sold.length - 1 ? left : (paid * row.amount) / total;
    left -= share;
    return { ...row, paid: share };
  });
}
