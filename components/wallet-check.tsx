import type { LedgerCheck } from "@/lib/reconcile";
import { formatRaw, shortAddress } from "@/lib/format";
import { formatTimestamp } from "@/lib/time";

export function WalletCheck({ checks }: { checks: LedgerCheck[] | null }) {
  if (checks == null) {
    return (
      <p className="mt-8 text-sm text-muted">
        The wallet check has nowhere to save its result. Run supabase/migrations/ledger.sql on the database, then sync again.
      </p>
    );
  }
  if (checks.length === 0) {
    return <p className="mt-8 text-sm text-muted">Wallet check: every position transaction and holding matches the wallet.</p>;
  }
  return (
    <section className="mt-8 rounded-2xl border border-line bg-card p-6">
      <h2 className="text-lg">Wallet check found {checks.length === 1 ? "1 difference" : `${checks.length} differences`}</h2>
      <p className="mt-1 max-w-xl text-sm text-muted">The global PnL may be off until these are explained.</p>
      <ul className="mt-3 flex flex-col gap-2 text-sm">
        {checks.map((check) => {
          const name = check.symbol ?? shortAddress(check.mint);
          const expected = `${formatRaw(check.expected, check.decimals)} ${name}`;
          const actual = formatRaw(check.actual, check.decimals);
          return (
            <li key={`${check.kind}-${check.mint}-${check.signature ?? ""}`}>
              {check.kind === "holding" ? (
                <>
                  The ledger still counts {expected}, but the wallet has {actual}. The rest left without a USDC sale, for example to another wallet.
                </>
              ) : (
                <>
                  {check.blockTime == null ? "" : `${formatTimestamp(check.blockTime)}: `}the ledger expected a change of {expected}, but the wallet changed by {actual}.{" "}
                  <a className="underline" href={`https://solscan.io/tx/${check.signature}`} target="_blank" rel="noreferrer">
                    Solscan
                  </a>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
