import { ElsewhereForm, RemoveElsewhere } from "@/components/elsewhere";
import { unexplainedChecks, type HeldElsewhere, type LedgerCheck } from "@/lib/reconcile";
import { formatRaw, shortAddress } from "@/lib/format";
import { formatTimestamp } from "@/lib/time";
import { walletName, type Wallet } from "@/lib/wallets";

export function WalletCheck({ checks: saved, elsewhere, others }: { checks: LedgerCheck[] | null; elsewhere: HeldElsewhere[]; others: Wallet[] }) {
  if (saved == null) {
    return (
      <p className="mt-8 text-sm text-muted">
        The wallet check has nowhere to save its result. Run supabase/migrations/ledger.sql on the database, then sync again.
      </p>
    );
  }
  const checks = unexplainedChecks(saved, elsewhere);
  if (checks.length === 0) {
    return (
      <div className="mt-8 text-sm text-muted">
        <p>
          {elsewhere.length === 0
            ? "Wallet check: every position transaction and holding matches the wallet."
            : "Wallet check: everything matches the wallet, apart from stock you hold elsewhere."}
        </p>
        <Elsewhere notes={elsewhere} />
      </div>
    );
  }
  return (
    <section className="mt-8 rounded-2xl border border-line bg-card p-6">
      <h2 className="text-lg">Wallet check found {checks.length === 1 ? "1 difference" : `${checks.length} differences`}</h2>
      <p className="mt-1 max-w-xl text-sm text-muted">The global PnL may be off until these are explained.</p>
      <ul className="mt-3 flex flex-col gap-3 text-sm">
        {checks.map((check) => {
          const name = check.symbol ?? shortAddress(check.mint);
          const expected = `${formatRaw(check.expected, check.decimals)} ${name}`;
          const wallet = walletName(check.wallet, others);
          const actual = formatRaw(check.actual, check.decimals);
          return (
            <li key={`${check.wallet ?? ""}-${check.kind}-${check.mint}-${check.signature ?? ""}`}>
              {wallet ? <span className="text-muted">{wallet}: </span> : null}
              {check.kind === "holding" ? (
                <>
                  The ledger still counts {expected}, but the wallet has {actual}. The rest left without a sale for USDC or SOL, for example to another wallet.
                  <ElsewhereForm mint={check.mint} name={name} />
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
      <Elsewhere notes={elsewhere} />
    </section>
  );
}

function Elsewhere({ notes }: { notes: HeldElsewhere[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="mt-4 text-sm text-muted">
      <p>Held elsewhere, and still counted at today’s price. Remove a note when the stock comes back or is sold.</p>
      <ul className="mt-1 flex flex-col gap-1">
        {notes.map((note) => {
          const name = note.symbol ?? shortAddress(note.mint);
          return (
            <li key={note.mint}>
              {formatRaw(note.amount, note.decimals)} {name} · {note.place} · <RemoveElsewhere mint={note.mint} name={name} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
