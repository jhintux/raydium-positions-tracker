import { after, connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { GlobalPnl } from "@/components/global-pnl";
import { LoadYear } from "@/components/load-year";
import { MonthBoard, type PositionWire } from "@/components/month-board";
import { MonthNav } from "@/components/month-nav";
import { StockPlaces } from "@/components/stock-places";
import { SyncButton } from "@/components/sync-button";
import { WalletCheck } from "@/components/wallet-check";
import type { PositionView } from "@/lib/present";
import { getSettings, getSyncYear, loadChecks, loadCosts, loadElsewhere, loadFacts, loadOtherWallets, loadPlaceNames, loadPnlByWallet, loadStockMoves, loadStockPlaces, loadWalletPnl } from "@/lib/db";
import { notesInUse } from "@/lib/places";
import { openedLabel, presentMonth } from "@/lib/present";
import { requireSession } from "@/lib/session";
import { refreshInBackground, refreshSolPrice } from "@/lib/sync";
import { limaParts } from "@/lib/time";
import { MAIN_WALLET, walletName } from "@/lib/wallets";

export const instant = false;
export const maxDuration = 300;

export default function MonthPage({ params }: { params: Promise<{ year: string; month: string }> }) {
  return (
    <Suspense fallback={<p className="text-muted">Loading the month…</p>}>
      <MonthBody params={params} />
    </Suspense>
  );
}

async function MonthBody({ params }: { params: Promise<{ year: string; month: string }> }) {
  await connection();
  await requireSession();
  const { year: yearText, month: monthText } = await params;
  const year = Number(yearText);
  const month = Number(monthText);
  const now = new Date();
  const today = limaParts(now);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 2020 || year > 2100) {
    notFound();
  }
  const settings = await getSettings();
  if (!settings.wallet) {
    return (
      <p>
        Add a wallet in <Link href="/settings" className="underline">Settings</Link> before loading history.
      </p>
    );
  }
  await refreshSolPrice();
  const walletPnl = await loadWalletPnl();
  const others = await loadOtherWallets();
  const byWallet = others.length > 0 ? await loadPnlByWallet() : new Map<string, bigint | null>();
  const pnlByWallet = [{ address: "", name: MAIN_WALLET }, ...others].map((row) => ({ name: row.name, profitMicro: byWallet.get(row.address) ?? null }));
  if (year > today.year || (year === today.year && month > today.month)) {
    return (
      <>
        <GlobalPnl {...walletPnl} wallets={pnlByWallet} />
        <MonthNav year={year} month={month} today={today} />
        <p>That month has not started.</p>
      </>
    );
  }
  const saved = await getSyncYear(year);
  if (!saved) {
    return (
      <>
        <GlobalPnl {...walletPnl} wallets={pnlByWallet} />
        <MonthNav year={year} month={month} today={today} />
        {year === today.year ? (
          <section className="rounded-2xl border border-line bg-card p-6">
            <h1 className="text-3xl tracking-tight">Sync {year}</h1>
            <p className="mt-2 max-w-xl text-muted">
              The first sync loads 1 January through today. Months in this year are then read from the saved ledger. A later sync asks only for newer transactions.
            </p>
            <div className="mt-4">
              <SyncButton year={year} />
            </div>
          </section>
        ) : (
          <LoadYear key={year} year={year} />
        )}
      </>
    );
  }

  const facts = await loadFacts();
  const costs = await loadCosts();
  const checks = await loadChecks();
  const elsewhere = notesInUse(await loadElsewhere(), checks);
  const places = await loadStockPlaces();
  const moves = await loadStockMoves();
  const placeNames = await loadPlaceNames();
  after(refreshInBackground);
  for (const [nft, cost] of costs) {
    const position = facts.positions.get(nft);
    if (position) position.cost = cost;
  }
  const view = presentMonth({ ...facts, costs }, year, month, now);

  return (
    <>
      <GlobalPnl {...walletPnl} wallets={pnlByWallet} />
      <MonthNav year={year} month={month} today={today} />
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl tracking-tight">{view.title}</h1>
          <p className="mt-1 text-sm text-muted">
            {saved.txCount.toLocaleString("en-US")} transactions saved for {year}.
            {year === today.year ? " New ones are fetched when you open this page, at most every 10 minutes." : ""}
          </p>
        </div>
        {year === today.year ? <SyncButton year={year} label="Sync new transactions" /> : null}
      </div>
      <MonthBoard
        title={view.title}
        positions={view.positions.map((position) => wirePosition(position, walletName(facts.positions.get(position.nftMint)?.wallet, others)))}
        summary={{
          realizedMicro: wireMicro(view.realizedMicro),
          feeMicro: view.feeMicro.toString(),
          feeSaleMicro: view.feeSaleMicro.toString(),
          principalMicro: wireMicro(view.principalMicro),
        }}
      />
      <WalletCheck checks={checks} elsewhere={elsewhere} others={others} />
      <StockPlaces places={places} moves={moves} names={placeNames} />
    </>
  );
}

function wireMicro(value: bigint | null) {
  return value == null ? null : value.toString();
}

function wirePosition(position: PositionView, wallet: string | null): PositionWire {
  return {
    wallet,
    nftMint: position.nftMint,
    pair: position.pair,
    poolId: position.poolId,
    mint0: position.mint0,
    mint1: position.mint1,
    status: position.status,
    inRange: position.inRange,
    opened: openedLabel(position),
    daysLabel: position.daysLabel,
    deposited: position.deposited,
    costMicro: wireMicro(position.costMicro),
    current: position.current,
    currentValueMicro: wireMicro(position.currentValueMicro),
    withdrawn: position.withdrawn,
    feesCollected: position.feesCollected,
    feesUnsold: position.feesUnsold,
    feesSold: position.feesSold,
    feeSaleMicro: position.feeSaleMicro.toString(),
    profitMicro: wireMicro(position.profitMicro),
  };
}
