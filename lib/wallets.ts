import { PublicKey } from "@solana/web3.js";

export type Wallet = { address: string; name: string };

export function isWalletAddress(address: string) {
  try {
    return new PublicKey(address).toBytes().length === 32;
  } catch {
    return false;
  }
}

/**
 * A wallet that starts and ends like this address without being it. Scammers make such addresses and
 * leave tiny transfers in your history, hoping you copy theirs instead of yours.
 */
export function lookalike(address: string, wallets: string[]) {
  return wallets.find((wallet) => wallet !== address && wallet.slice(0, 4) === address.slice(0, 4) && wallet.slice(-4) === address.slice(-4)) ?? null;
}

export const MAIN_WALLET = "Main wallet";

/** The name to show for a row's wallet. Null for the main one, and when there is only one wallet to speak of. */
export function walletName(wallet: string | undefined, others: Wallet[]) {
  return wallet == null ? null : others.find((row) => row.address === wallet)?.name ?? null;
}
