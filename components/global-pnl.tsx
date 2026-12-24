import { Money } from "@/components/money";

type WalletPnl = { profitMicro: bigint | null; unknownPositions: number; wallets: { name: string; profitMicro: bigint | null }[] };

export function GlobalPnl({ profitMicro, unknownPositions, wallets }: WalletPnl) {
  return (
    <div className="mb-6 rounded-2xl border border-line bg-card p-4">
      <p className="text-sm text-muted">Global PnL</p>
      <p className="mt-1 text-3xl">
        <Money micro={profitMicro} signed />
      </p>
      <p className="mt-1 text-sm text-muted">
        {wallets.length > 1 ? `All saved history for ${wallets.length} wallets.` : "All saved history for this wallet."}
        {unknownPositions > 0 ? ` ${unknownPositions === 1 ? "1 position still has" : `${unknownPositions.toLocaleString("en-US")} positions still have`} an unknown profit.` : ""}
      </p>
      {wallets.length > 1 ? (
        <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          {wallets.map((wallet) => (
            <li key={wallet.name}>
              <span className="text-muted">{wallet.name}</span> <Money micro={wallet.profitMicro} signed />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
