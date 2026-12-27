import Link from "next/link";
import { PlaceNameForm, RemovePlaceName } from "@/components/place-name";
import { formatRaw, formatUsdc, shortAddress } from "@/lib/format";
import { unnamedAddresses, type StockMove, type StockPlace } from "@/lib/places";
import { formatDay } from "@/lib/time";

export function StockPlaces({ places, moves, names }: { places: StockPlace[] | null; moves: StockMove[]; names: Map<string, string> }) {
  if (places == null) {
    return (
      <p className="mt-8 text-sm text-muted">
        Stock outside the wallet has nowhere to be saved. Run supabase/migrations/ledger.sql on the database, then sync again.
      </p>
    );
  }
  const outside = places.filter((row): row is StockPlace & { place: string } => row.place != null);
  const unnamed = unnamedAddresses(moves, names);
  const used = [...names].filter(([address]) => moves.some((move) => move.address === address));
  if (outside.length === 0 && unnamed.length === 0 && used.length === 0) return null;
  return (
    <section className="mt-8 rounded-2xl border border-line bg-card p-6">
      <h2 className="text-lg">Stock outside your wallet</h2>
      <p className="mt-1 max-w-xl text-sm text-muted">
        Counted from what you sent and got back. It keeps its cost while it is away. Liquidations are not detected yet, so stock taken by one would still be listed.
      </p>
      {outside.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-1 text-sm">
          {outside.map((row) => (
            <li key={`${row.mint}-${row.place}`}>
              {formatRaw(row.amount, row.decimals)} {row.symbol ?? shortAddress(row.mint)} · {placeLabel(row.place, moves)}
              <span className="text-muted"> · {costLabel(row)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {unnamed.map(({ address, moves: list }) => (
        <div key={address} className="mt-4 border-t border-line pt-4 text-sm">
          <p>
            Whose address is{" "}
            <a className="underline" href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer">
              {shortAddress(address)}
            </a>
            ? If it is yours, give it a name. If it has Raydium positions of its own, add it in{" "}
            <Link className="underline" href="/settings">
              Settings
            </Link>{" "}
            instead.
          </p>
          <ul className="mt-1 text-muted">
            {list.map((move) => (
              <li key={`${move.signature}-${move.mint}`}>
                {formatDay(move.blockTime)}: {move.direction === "out" ? "you sent" : "you got"} {formatRaw(move.amount, move.decimals)} {move.symbol ?? shortAddress(move.mint)}
              </li>
            ))}
          </ul>
          <PlaceNameForm address={address} />
        </div>
      ))}
      {used.length > 0 ? (
        <ul className="mt-4 flex flex-col gap-1 text-sm text-muted">
          {used.map(([address, name]) => (
            <li key={address}>
              {shortAddress(address)} is {name} · <RemovePlaceName address={address} name={name} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const placeLabel = (place: string, moves: StockMove[]) => (moves.some((move) => move.address === place) ? shortAddress(place) : place);

function costLabel(row: StockPlace) {
  if (row.costedAmount === 0n) return "cost unknown";
  // A few units of rounding or interest do not make the cost partial.
  if (row.costedAmount * 1_000n >= row.amount * 999n) return `cost ${formatUsdc(row.cost)}`;
  return `cost ${formatUsdc(row.cost)} for ${formatRaw(row.costedAmount, row.decimals)}, the rest unknown`;
}
