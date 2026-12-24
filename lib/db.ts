import postgres from "postgres";
import { readStatus, settleMissing, type CloseEvidence, type PositionStatus, type StatusRow } from "./closing";
import type { CashFlow, Lot, Match, Sale } from "./ledger";
import type { BuiltPosition } from "./ledger";
import type { ParsedEvent } from "./parse";
import type { StockMove, StockPlace } from "./places";
import type { Wallet } from "./wallets";
import type { PoolMeta } from "./price";
import type { HeldElsewhere, LedgerCheck } from "./reconcile";
import type { SolPrices } from "./sol";

type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;
type Row = Record<string, unknown>;
type Cell = string | number | boolean | null;

const globalForSql = globalThis as unknown as { ledgerSql?: Sql; ledgerSqlVersion?: number };
const sqlClientVersion = 4;

export function getSql() {
  const url = process.env.DATABASE_URL?.trim() ?? "";
  if (!url) throw new Error("DATABASE_URL is not set.");
  if (!globalForSql.ledgerSql || globalForSql.ledgerSqlVersion !== sqlClientVersion) {
    if (globalForSql.ledgerSql) void globalForSql.ledgerSql.end({ timeout: 1 });
    globalForSql.ledgerSql = guardSql(postgres(url, {
      prepare: false,
      fetch_types: false,
      max: 4,
      idle_timeout: 20,
      connect_timeout: 10,
      connection: { statement_timeout: 15_000 },
      ssl: { rejectUnauthorized: false },
    }));
    globalForSql.ledgerSqlVersion = sqlClientVersion;
  }
  return globalForSql.ledgerSql;
}

function guardSql(sql: Sql): Sql {
  return new Proxy(sql, {
    apply(target, thisArg, args: unknown[]) {
      const problem = undefinedArgument(args);
      if (problem) throw new Error(problem);
      return Reflect.apply(target, thisArg, args);
    },
    get(target, prop, receiver) {
      if (prop === "begin") {
        return (...args: unknown[]) => {
          const last = args.at(-1);
          if (typeof last === "function") {
            const callback = last as (tx: Sql) => unknown;
            args[args.length - 1] = (tx: Sql) => callback(guardSql(tx));
          }
          return Reflect.apply(target.begin, target, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function undefinedArgument(args: unknown[]): string | null {
  const strings = args[0] as TemplateStringsArray | undefined;
  if (strings && Array.isArray(strings.raw)) {
    for (let index = 1; index < args.length; index += 1) {
      const value = args[index];
      if (value === undefined) {
        const before = strings[index - 1]?.replace(/\s+/g, " ").trim().slice(-70) ?? "";
        const after = strings[index]?.replace(/\s+/g, " ").trim().slice(0, 50) ?? "";
        return `Undefined query value after \`${before}\` before \`${after}\``;
      }
      const nested = helperProblem(value, strings[index - 1] ?? "");
      if (nested) return nested;
    }
    return null;
  }
  return helperProblem({ first: args[0], rest: args.slice(1) }, "");
}

function helperProblem(value: unknown, before: string): string | null {
  if (!value || typeof value !== "object" || !("first" in value) || !("rest" in value)) return null;
  const first = value.first;
  const rest = value.rest;
  const columns = Array.isArray(rest) ? rest.flat().filter((item): item is string => typeof item === "string") : [];
  const rows = Array.isArray(first) ? first : [first];
  const records = rows.filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row));
  if (records.length === 0) return null;
  const sqlBefore = before.replace(/\s+/g, " ").trim().slice(-48);
  if (/\bvalues$/i.test(sqlBefore) && Array.isArray(first) && !Array.isArray(first[0])) {
    const column = columns[0] ?? Object.keys(records[0])[0] ?? "column";
    return `Undefined query value: values() read "${column}" on the row array. Use insert into table \${sql(rows, columns)}.`;
  }
  for (const row of records) {
    const names = columns.length ? columns : Object.keys(row);
    for (const column of names) {
      if (row[column] === undefined) {
        const id = row.signature ?? row.nft_mint ?? row.id ?? "";
        return `Undefined query value for ${column}${id ? ` (${String(id)})` : ""}.`;
      }
    }
  }
  return null;
}

function integer(value: unknown) {
  if (value == null || value === "") return null;
  return Number(value);
}

function requiredInteger(value: unknown) {
  return Number(value);
}

function integerText(value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isInteger(value)) return String(value);
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return value.trim();
  return null;
}

function big(value: unknown) {
  if (value == null || value === "") return null;
  const text = integerText(value);
  if (text == null) {
    console.error("[ledger] ignored non-integer", value === undefined ? "undefined" : String(value).slice(0, 80));
    return null;
  }
  return BigInt(text);
}

type SqlRows = Row[] & { columns?: { name: string }[] };

function readCell(row: Row, column: string, columns?: { name: string }[]) {
  if (column in row && row[column] !== undefined) return row[column];
  const index = columns?.findIndex((item) => item.name === column) ?? -1;
  const byIndex = index >= 0 ? (row as unknown as unknown[])[index] : undefined;
  if (byIndex !== undefined) {
    console.error("[ledger] column missing by name; read it by position", { column, index, keys: Object.keys(row) });
    return byIndex;
  }
  return row[column];
}

function requiredBig(value: unknown, where: string, row: Row) {
  const text = integerText(value);
  if (text != null) return BigInt(text);
  const preview: Record<string, string> = {};
  for (const [key, cell] of Object.entries(row)) {
    const shown = cell === undefined ? "undefined" : cell === null ? "null" : String(cell);
    preview[key] = shown.length > 48 ? `${shown.slice(0, 48)}…` : shown;
  }
  let host = "unknown";
  try {
    host = new URL(process.env.DATABASE_URL ?? "").host;
  } catch {
    host = "unparsed";
  }
  console.error("[ledger] cannot read integer", { where, host, value: value === undefined ? "undefined" : value, keys: Object.keys(row), preview });
  const shown = value === undefined ? "undefined" : JSON.stringify(value);
  throw new Error(`Cannot read ${where} (${shown}). Row keys: ${Object.keys(row).join(", ") || "(none)"}`);
}

function text(value: bigint | null) {
  return value == null ? null : value.toString();
}

async function insertChunks(rows: Record<string, Cell>[], columns: string[], write: (slice: Record<string, Cell>[]) => Promise<unknown>) {
  const size = 100;
  for (let offset = 0; offset < rows.length; offset += size) {
    const slice = rows.slice(offset, offset + size);
    if (slice.length === 0) continue;
    for (const row of slice) {
      for (const column of columns) {
        if (!(column in row)) throw new Error(`Insert row is missing ${column}.`);
        if (row[column] === undefined) throw new Error(`Undefined value for ${column}.`);
      }
    }
    await write(slice);
  }
}

export type Settings = { wallet: string };

export async function loadWalletPnl() {
  const sql = getSql();
  const [row] = await sql<Row[]>`
    select profit_micro::text as profit_micro, unknown_positions::int as unknown_positions, positions::int as positions
    from wallet_global_pnl
  `;
  return {
    profitMicro: big(row?.profit_micro),
    unknownPositions: Number(row?.unknown_positions ?? 0),
    positions: Number(row?.positions ?? 0),
  };
}

/** Profit of each wallet, the main one under "". The columns exist whenever another wallet does. */
export async function loadPnlByWallet() {
  const rows = await getSql()<Row[]>`
    select coalesce(p.wallet, '') as wallet, sum(v.profit_micro)::bigint::text as profit_micro
    from wallet_position_pnl v
    left join positions p on p.nft_mint = v.nft_mint
    group by 1
  `;
  return new Map(rows.map((row) => [String(row.wallet), big(row.profit_micro)]));
}

/** Your wallets besides the one in settings. */
export async function loadOtherWallets(): Promise<Wallet[]> {
  const { wallet: main } = await getSettings();
  const rows = await ifTableExists("wallets", async () => await getSql()<Row[]>`select address, name from wallets where address <> ${main} order by name`);
  return (rows ?? []).map((row) => ({ address: String(row.address), name: String(row.name) }));
}

export async function saveOtherWallet(wallet: Wallet) {
  await requireTable("wallets", async () => await getSql()`
    insert into wallets (address, name) values (${wallet.address}, ${wallet.name})
    on conflict (address) do update set name = excluded.name
  `);
}

/** Its saved transactions stay: some also belong to another wallet, and without this one they count for nothing. */
export async function deleteOtherWallet(address: string) {
  await requireTable("wallets", async () => await getSql().begin(async (tx) => {
    await tx`delete from wallets where address = ${address}`;
    await tx`delete from wallet_years where address = ${address}`;
    await tx`delete from positions where wallet = ${address}`;
  }));
}

export async function loadWalletYear(address: string, year: number) {
  const [row] = await getSql()<Row[]>`select newest_block_time, updated_at from wallet_years where address = ${address} and year = ${year}`;
  return row ? { newestBlockTime: integer(row.newest_block_time), updatedAt: requiredInteger(row.updated_at) } : null;
}

export async function markWalletYear(address: string, year: number, newestBlockTime: number | null) {
  await getSql()`
    insert into wallet_years (address, year, newest_block_time, updated_at) values (${address}, ${year}, ${newestBlockTime}, ${Date.now()})
    on conflict (address, year) do update set newest_block_time = excluded.newest_block_time, updated_at = excluded.updated_at
  `;
}

export async function getSettings(): Promise<Settings> {
  const sql = getSql();
  const [row] = await sql<Row[]>`select wallet from settings where id = ${1}`;
  return { wallet: String(row?.wallet ?? "") };
}

export async function saveSettings(wallet: string, clearHistory: boolean) {
  const sql = getSql();
  await sql.begin(async (tx) => {
    if (clearHistory) await clearHistoryTables(tx);
    await tx`update settings set wallet = ${wallet} where id = 1`;
  });
}

async function clearHistoryTables(tx: Tx) {
  await tx`delete from sale_matches`;
  await tx`delete from sales`;
  await tx`delete from lots`;
  await tx`delete from cash_flows`;
  await tx`delete from events`;
  await tx`delete from positions`;
  await tx`delete from pools`;
  await tx`delete from transactions`;
  await tx`delete from sync_years`;
  await tx`delete from position_costs`;
  // cost_overrides and place_names stay: they are typed by hand and keyed by position or address.
  const [added] = await tx<Row[]>`
    select to_regclass('ledger_checks') is not null as checks, to_regclass('held_elsewhere') is not null as elsewhere,
      to_regclass('stock_places') is not null and to_regclass('stock_moves') is not null as places,
      to_regclass('wallet_years') is not null as wallets
  `;
  if (added?.checks) await tx`delete from ledger_checks`;
  if (added?.elsewhere) await tx`delete from held_elsewhere`;
  if (added?.wallets) await tx`delete from wallet_years`;
  if (added?.places) {
    await tx`delete from stock_places`;
    await tx`delete from stock_moves`;
  }
}

export async function clearHistory() {
  const sql = getSql();
  await sql.begin(async (tx) => {
    await clearHistoryTables(tx);
  });
}

export type SyncYear = { year: number; newestBlockTime: number | null; txCount: number; updatedAt: number };

function syncYear(row: Row): SyncYear {
  return {
    year: requiredInteger(row.year),
    newestBlockTime: integer(row.newest_block_time),
    txCount: requiredInteger(row.tx_count),
    updatedAt: requiredInteger(row.updated_at),
  };
}

export async function listSyncYears(): Promise<SyncYear[]> {
  const sql = getSql();
  const rows = await sql<Row[]>`select year, newest_block_time, tx_count, updated_at from sync_years order by year desc`.simple();
  return rows.map(syncYear);
}

export async function getSyncYear(year: number): Promise<SyncYear | null> {
  const sql = getSql();
  const [row] = await sql<Row[]>`select year, newest_block_time, tx_count, updated_at from sync_years where year = ${year}`;
  return row ? syncYear(row) : null;
}

export async function upsertTransaction(row: { signature: string; slot: number; txIndex: number; blockTime: number; raw: string }) {
  const sql = getSql();
  await sql`
    insert into transactions (signature, slot, tx_index, block_time, raw_json)
    values (${row.signature}, ${row.slot}, ${row.txIndex}, ${row.blockTime}, ${row.raw})
    on conflict (signature) do update set
      slot = excluded.slot,
      tx_index = excluded.tx_index,
      block_time = excluded.block_time,
      raw_json = excluded.raw_json
  `;
}

export async function countTransactions(gte: number, lt: number | null) {
  const sql = getSql();
  if (lt == null) {
    const [row] = await sql<Row[]>`select count(*)::int as n from transactions where block_time >= ${gte}`;
    return requiredInteger(row?.n ?? 0);
  }
  const [row] = await sql<Row[]>`select count(*)::int as n from transactions where block_time >= ${gte} and block_time < ${lt}`;
  return requiredInteger(row?.n ?? 0);
}

export async function markYear(year: number, newestBlockTime: number | null, txCount: number) {
  const sql = getSql();
  const updatedAt = Date.now();
  await sql`
    insert into sync_years (year, newest_block_time, tx_count, updated_at)
    values (${year}, ${newestBlockTime}, ${txCount}, ${updatedAt})
    on conflict (year) do update set
      newest_block_time = excluded.newest_block_time,
      tx_count = excluded.tx_count,
      updated_at = excluded.updated_at
  `;
}

export async function eachRawTransaction() {
  const sql = getSql();
  return sql<Row[]>`select raw_json from transactions order by block_time, slot, tx_index`;
}

export async function savePools(pools: PoolMeta[]) {
  const sql = getSql();
  const now = Date.now();
  for (const pool of pools) {
    await sql`
      insert into pools (id, mint0, mint1, decimals0, decimals1, symbol0, symbol1, sqrt_price_x64, tick_current, updated_at)
      values (
        ${pool.id}, ${pool.mint0}, ${pool.mint1}, ${pool.decimals0}, ${pool.decimals1},
        ${pool.symbol0}, ${pool.symbol1}, ${pool.sqrtPriceX64?.toString() ?? null}, ${pool.tickCurrent}, ${now}
      )
      on conflict (id) do update set
        mint0 = coalesce(excluded.mint0, pools.mint0),
        mint1 = coalesce(excluded.mint1, pools.mint1),
        decimals0 = coalesce(excluded.decimals0, pools.decimals0),
        decimals1 = coalesce(excluded.decimals1, pools.decimals1),
        symbol0 = coalesce(excluded.symbol0, pools.symbol0),
        symbol1 = coalesce(excluded.symbol1, pools.symbol1),
        sqrt_price_x64 = coalesce(excluded.sqrt_price_x64, pools.sqrt_price_x64),
        tick_current = coalesce(excluded.tick_current, pools.tick_current),
        updated_at = excluded.updated_at
    `;
  }
}

export async function loadPools() {
  const sql = getSql();
  const pools = new Map<string, PoolMeta>();
  for (const row of await sql<Row[]>`select * from pools`) {
    pools.set(String(row.id), {
      id: String(row.id),
      mint0: row.mint0 == null ? null : String(row.mint0),
      mint1: row.mint1 == null ? null : String(row.mint1),
      decimals0: integer(row.decimals0),
      decimals1: integer(row.decimals1),
      symbol0: row.symbol0 == null ? null : String(row.symbol0),
      symbol1: row.symbol1 == null ? null : String(row.symbol1),
      sqrtPriceX64: big(row.sqrt_price_x64),
      tickCurrent: integer(row.tick_current),
    });
  }
  return pools;
}

/** Background syncs can overlap a manual one; rebuilds must replace the derived tables one at a time. */
async function lockRebuild(tx: Tx) {
  await tx`select pg_advisory_xact_lock(${72_011})`;
}

export async function replaceDerived(input: {
  events: ParsedEvent[];
  lots: Lot[];
  sales: Sale[];
  matches: Match[];
  cashFlows: CashFlow[];
  positions: BuiltPosition[];
}) {
  const sql = getSql();
  await sql.begin(async (tx) => {
    await lockRebuild(tx);
    await tx`delete from sale_matches`;
    await tx`delete from sales`;
    await tx`delete from lots`;
    await tx`delete from cash_flows`;
    await tx`delete from events`;
    // Left by an old parser bug that filed another program's event under the wallet address.
    await tx`delete from positions where nft_mint = (select wallet from settings where id = 1)`;
    const eventRows = input.events.map((event) => ({
      signature: event.signature,
      slot: event.slot,
      tx_index: event.txIndex,
      event_index: event.eventIndex,
      block_time: event.blockTime,
      nft_mint: event.nftMint,
      pool_id: event.poolId,
      kind: event.kind,
      liquidity: event.liquidity.toString(),
      amount0: event.amount0.toString(),
      amount1: event.amount1.toString(),
      fee0: event.fee0.toString(),
      fee1: event.fee1.toString(),
      sqrt_price_x64: text(event.sqrtPriceX64),
      mint0: event.mint0,
      mint1: event.mint1,
      tick_lower: event.tickLower,
      tick_upper: event.tickUpper,
    }));
    await insertChunks(eventRows, Object.keys(eventRows[0] ?? {}), async (slice) => {
      await tx`insert into events ${tx(
        slice,
        "signature",
        "slot",
        "tx_index",
        "event_index",
        "block_time",
        "nft_mint",
        "pool_id",
        "kind",
        "liquidity",
        "amount0",
        "amount1",
        "fee0",
        "fee1",
        "sqrt_price_x64",
        "mint0",
        "mint1",
        "tick_lower",
        "tick_upper",
      )}`;
    });
    // The columns come with the table that names your other wallets, so they exist once one is used.
    const manyWallets = [...input.lots, ...input.positions].some((row) => row.wallet != null);
    const lotRows = input.lots.map((lot) => ({
      ...(manyWallets ? { wallet: lot.wallet ?? null } : {}),
      id: lot.id,
      nft_mint: lot.nftMint,
      mint: lot.mint,
      kind: lot.kind,
      amount: lot.amount.toString(),
      remaining: lot.remaining.toString(),
      cost: text(lot.cost),
      cost_remaining: text(lot.costRemaining),
      block_time: lot.blockTime,
      slot: lot.slot,
      tx_index: lot.txIndex,
      event_index: lot.eventIndex,
      signature: lot.signature,
    }));
    await insertChunks(lotRows, Object.keys(lotRows[0] ?? {}), async (slice) => {
      await tx`insert into lots ${tx(slice, "id", "nft_mint", "mint", "kind", "amount", "remaining", "cost", "cost_remaining", "block_time", "slot", "tx_index", "event_index", "signature", ...(manyWallets ? ["wallet"] : []))}`;
    });
    // The column comes with sol_prices, and a sale in SOL is only recorded once that table has its price.
    const paidInSol = input.sales.some((sale) => sale.sol != null);
    const saleRows = input.sales.map((sale) => ({
      id: sale.id,
      signature: sale.signature,
      block_time: sale.blockTime,
      slot: sale.slot,
      tx_index: sale.txIndex,
      mint: sale.mint,
      amount: sale.amount.toString(),
      usdc: sale.usdc.toString(),
      router: sale.router,
      ...(paidInSol ? { sol: text(sale.sol ?? null) } : {}),
    }));
    await insertChunks(saleRows, Object.keys(saleRows[0] ?? {}), async (slice) => {
      await tx`insert into sales ${tx(slice, "id", "signature", "block_time", "slot", "tx_index", "mint", "amount", "usdc", "router", ...(paidInSol ? ["sol"] : []))}`;
    });
    const matchRows = input.matches.map((match) => ({
      sale_id: match.saleId,
      lot_id: match.lotId,
      nft_mint: match.nftMint,
      mint: match.mint,
      lot_kind: match.lotKind,
      amount: match.amount.toString(),
      usdc: match.usdc.toString(),
      cost: text(match.cost),
      block_time: match.blockTime,
      signature: match.signature,
    }));
    await insertChunks(matchRows, Object.keys(matchRows[0] ?? {}), async (slice) => {
      await tx`insert into sale_matches ${tx(slice, "sale_id", "lot_id", "nft_mint", "mint", "lot_kind", "amount", "usdc", "cost", "block_time", "signature")}`;
    });
    const cashRows = input.cashFlows.map((cash) => ({
      nft_mint: cash.nftMint,
      signature: cash.signature,
      block_time: cash.blockTime,
      slot: cash.slot,
      tx_index: cash.txIndex,
      kind: cash.kind,
      amount: cash.amount.toString(),
      cost: text(cash.cost),
    }));
    await insertChunks(cashRows, Object.keys(cashRows[0] ?? {}), async (slice) => {
      await tx`insert into cash_flows ${tx(slice, "nft_mint", "signature", "block_time", "slot", "tx_index", "kind", "amount", "cost")}`;
    });
    const now = Date.now();
    for (const position of input.positions) {
      await tx`
        insert into positions (nft_mint, pool_id, tick_lower, tick_upper, opened_at, closed_at, status, liquidity, updated_at)
        values (
          ${position.nftMint}, ${position.poolId}, ${position.tickLower}, ${position.tickUpper},
          ${position.openedAt}, ${position.closedAt}, ${position.status}, ${position.liquidity.toString()}, ${now}
        )
        on conflict (nft_mint) do update set
          pool_id = coalesce(excluded.pool_id, positions.pool_id),
          tick_lower = coalesce(excluded.tick_lower, positions.tick_lower),
          tick_upper = coalesce(excluded.tick_upper, positions.tick_upper),
          opened_at = excluded.opened_at,
          closed_at = excluded.closed_at,
          status = excluded.status,
          liquidity = excluded.liquidity,
          updated_at = excluded.updated_at
      `;
      await tx`update positions set liquidity = ${position.liquidity.toString()} where nft_mint = ${position.nftMint}`;
      if (manyWallets) await tx`update positions set wallet = ${position.wallet ?? null} where nft_mint = ${position.nftMint}`;
    }
  });
}

export type PositionRecord = {
  wallet?: string;
  nftMint: string;
  poolId: string | null;
  tickLower: number | null;
  tickUpper: number | null;
  openedAt: number | null;
  closedAt: number | null;
  status: PositionStatus;
  liquidity: bigint;
  amount0: bigint | null;
  amount1: bigint | null;
  feeOwed0: bigint;
  feeOwed1: bigint;
  inRange: boolean | null;
  cost: bigint | null;
};

const walletOf = (row: Row) => (row.wallet ? { wallet: String(row.wallet) } : {});

export async function loadFacts() {
  const sql = getSql();
  const eventRows = await sql<Row[]>`select * from events order by block_time, slot, tx_index, event_index` as SqlRows;
  const events: ParsedEvent[] = eventRows.map((row) => {
    const at = `events ${String(row.signature ?? "?")}#${String(row.event_index ?? "?")}`;
    const value = (column: string) => requiredBig(readCell(row, column, eventRows.columns), `${at}.${column}`, row);
    return {
      signature: String(row.signature),
      slot: requiredInteger(row.slot),
      txIndex: requiredInteger(row.tx_index),
      eventIndex: requiredInteger(row.event_index),
      blockTime: requiredInteger(row.block_time),
      nftMint: String(row.nft_mint),
      poolId: row.pool_id == null ? null : String(row.pool_id),
      kind: String(row.kind) as ParsedEvent["kind"],
      liquidity: value("liquidity"),
      amount0: value("amount0"),
      amount1: value("amount1"),
      fee0: value("fee0"),
      fee1: value("fee1"),
      sqrtPriceX64: big(row.sqrt_price_x64),
      mint0: row.mint0 == null ? null : String(row.mint0),
      mint1: row.mint1 == null ? null : String(row.mint1),
      tickLower: integer(row.tick_lower),
      tickUpper: integer(row.tick_upper),
    };
  });
  const lotRows = await sql<Row[]>`select * from lots` as SqlRows;
  const lots: Lot[] = lotRows.map((row) => {
    const at = `lots ${String(row.id ?? "?")}`;
    const value = (column: string) => requiredBig(readCell(row, column, lotRows.columns), `${at}.${column}`, row);
    return {
      ...walletOf(row),
      id: requiredInteger(row.id),
      nftMint: String(row.nft_mint),
      mint: String(row.mint),
      kind: String(row.kind) as Lot["kind"],
      amount: value("amount"),
      remaining: value("remaining"),
      cost: big(row.cost),
      costRemaining: big(row.cost_remaining),
      blockTime: requiredInteger(row.block_time),
      slot: requiredInteger(row.slot),
      txIndex: requiredInteger(row.tx_index),
      eventIndex: requiredInteger(row.event_index),
      signature: String(row.signature),
    };
  });
  const matchRows = await sql<Row[]>`select * from sale_matches` as SqlRows;
  const matches: Match[] = matchRows.map((row) => {
    const at = `sale_matches ${String(row.id ?? "?")}`;
    const value = (column: string) => requiredBig(readCell(row, column, matchRows.columns), `${at}.${column}`, row);
    return {
      saleId: requiredInteger(row.sale_id),
      lotId: requiredInteger(row.lot_id),
      nftMint: String(row.nft_mint),
      mint: String(row.mint),
      lotKind: String(row.lot_kind) as Match["lotKind"],
      amount: value("amount"),
      usdc: value("usdc"),
      cost: big(row.cost),
      blockTime: requiredInteger(row.block_time),
      signature: String(row.signature),
    };
  });
  const cashRows = await sql<Row[]>`select * from cash_flows` as SqlRows;
  const cashFlows: CashFlow[] = cashRows.map((row) => ({
    nftMint: String(row.nft_mint),
    signature: String(row.signature),
    blockTime: requiredInteger(row.block_time),
    slot: requiredInteger(row.slot),
    txIndex: requiredInteger(row.tx_index),
    kind: String(row.kind) as CashFlow["kind"],
    amount: requiredBig(readCell(row, "amount", cashRows.columns), `cash_flows ${String(row.id ?? "?")}.amount`, row),
    cost: big(row.cost),
  }));
  const sales = (await sql<Row[]>`select * from sales`).map((row) => ({
    id: requiredInteger(row.id),
    signature: String(row.signature),
    router: row.router == null ? null : String(row.router),
    mint: String(row.mint),
    amount: requiredBig(row.amount, `sales ${String(row.id)}.amount`, row),
    sol: big(row.sol),
  }));
  const positions = new Map<string, PositionRecord>();
  const positionRows = await sql<Row[]>`select * from positions` as SqlRows;
  for (const row of positionRows) {
    const liquidity = readCell(row, "liquidity", positionRows.columns);
    if (liquidity == null) console.error("[ledger] position liquidity missing", String(row.nft_mint ?? ""));
    positions.set(String(row.nft_mint), {
      ...walletOf(row),
      nftMint: String(row.nft_mint),
      poolId: row.pool_id == null ? null : String(row.pool_id),
      tickLower: integer(row.tick_lower),
      tickUpper: integer(row.tick_upper),
      openedAt: integer(row.opened_at),
      closedAt: integer(row.closed_at),
      status: readStatus(row.status),
      liquidity: requiredBig(liquidity ?? "0", `positions ${String(row.nft_mint ?? "?")}.liquidity`, row),
      amount0: big(row.amount0),
      amount1: big(row.amount1),
      feeOwed0: big(row.fee_owed0) ?? 0n,
      feeOwed1: big(row.fee_owed1) ?? 0n,
      inRange: row.in_range == null ? null : Boolean(row.in_range),
      cost: null,
    });
  }
  return { events, lots, matches, cashFlows, sales, positions, pools: await loadPools(), solPrices: await loadSolPrices() };
}

export async function positionCosts(positions: BuiltPosition[]) {
  const sql = getSql();
  await sql.begin(async (tx) => {
    await lockRebuild(tx);
    await tx`delete from position_costs`;
    const rows = positions.map((position) => ({ nft_mint: position.nftMint, cost: text(position.cost) }));
    await insertChunks(rows, ["nft_mint", "cost"], async (slice) => {
      await tx`insert into position_costs ${tx(slice, "nft_mint", "cost")}`;
    });
  });
}

export async function loadCosts() {
  const sql = getSql();
  const costs = new Map<string, bigint | null>();
  for (const row of await sql<Row[]>`select nft_mint, cost from position_costs`) {
    costs.set(String(row.nft_mint), big(row.cost));
  }
  return costs;
}

/** Runs a query on a table that ledger.sql adds later; null means that file has not been run yet. */
async function ifTableExists<T>(table: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;
    console.error(`[ledger] ${table} does not exist. Run supabase/migrations/ledger.sql.`);
    return null;
  }
}

/** Saved SOL prices by minute. Empty when the table is missing, which leaves SOL pools without a profit. */
export async function loadSolPrices(): Promise<SolPrices> {
  const rows = await ifTableExists("sol_prices", async () => await getSql()<Row[]>`select minute, price from sol_prices`);
  return new Map((rows ?? []).map((row) => [requiredInteger(row.minute), requiredBig(row.price, "sol_prices.price", row)]));
}

/** False when the table is missing, so callers do not count with a price that will be gone on the next read. */
export async function saveSolPrice(minute: number, price: bigint) {
  const saved = await ifTableExists("sol_prices", async () => {
    await getSql()`
      insert into sol_prices (minute, price) values (${minute}, ${price.toString()})
      on conflict (minute) do nothing
    `;
    return true;
  });
  return saved === true;
}

/** Costs set by hand, in micro USDC, for a position's total deposits. */
export async function loadCostOverrides() {
  const costs = new Map<string, bigint>();
  const rows = await ifTableExists("cost_overrides", async () => await getSql()<Row[]>`select nft_mint, cost from cost_overrides`);
  for (const row of rows ?? []) costs.set(String(row.nft_mint), requiredBig(row.cost, `cost_overrides ${String(row.nft_mint)}.cost`, row));
  return costs;
}

const runLedgerSql = "The database is missing a table. Run supabase/migrations/ledger.sql, then try again.";

/** For writes typed by hand, which must not be dropped quietly when the table is missing. */
async function requireTable(table: string, run: () => Promise<unknown>) {
  if ((await ifTableExists(table, async () => ((await run()), true))) == null) throw new Error(runLedgerSql);
}

export async function loadCostOverride(nftMint: string) {
  const rows = await ifTableExists("cost_overrides", async () => await getSql()<Row[]>`select cost, note from cost_overrides where nft_mint = ${nftMint}`);
  const row = rows?.[0];
  return row ? { cost: requiredBig(row.cost, `cost_overrides ${nftMint}.cost`, row), note: String(row.note ?? "") } : null;
}

export async function saveCostOverride(nftMint: string, cost: bigint, note: string) {
  await requireTable("cost_overrides", async () => await getSql()`
    insert into cost_overrides (nft_mint, cost, note) values (${nftMint}, ${cost.toString()}, ${note})
    on conflict (nft_mint) do update set cost = excluded.cost, note = excluded.note
  `);
}

export async function deleteCostOverride(nftMint: string) {
  await requireTable("cost_overrides", async () => await getSql()`delete from cost_overrides where nft_mint = ${nftMint}`);
}

export async function positionExists(nftMint: string) {
  const [row] = await getSql()<Row[]>`
    select exists (select 1 from positions where nft_mint = ${nftMint}) or exists (select 1 from events where nft_mint = ${nftMint}) as found
  `;
  return row?.found === true;
}

export async function loadElsewhere(): Promise<HeldElsewhere[]> {
  const rows = await ifTableExists("held_elsewhere", async () => await getSql()<Row[]>`select * from held_elsewhere order by place, symbol`);
  return (rows ?? []).map((row) => ({
    mint: String(row.mint),
    symbol: row.symbol == null ? null : String(row.symbol),
    decimals: requiredInteger(row.decimals),
    amount: requiredBig(row.amount, "held_elsewhere.amount", row),
    place: String(row.place),
  }));
}

export async function saveElsewhere(row: HeldElsewhere) {
  await requireTable("held_elsewhere", async () => await getSql()`
    insert into held_elsewhere (mint, symbol, decimals, amount, place)
    values (${row.mint}, ${row.symbol}, ${row.decimals}, ${row.amount.toString()}, ${row.place})
    on conflict (mint) do update set symbol = excluded.symbol, decimals = excluded.decimals, amount = excluded.amount, place = excluded.place
  `);
}

export async function deleteElsewhere(mint: string) {
  await requireTable("held_elsewhere", async () => await getSql()`delete from held_elsewhere where mint = ${mint}`);
}

/** Names given to addresses that stock was sent to or came from. */
export async function loadPlaceNames() {
  const rows = await ifTableExists("place_names", async () => await getSql()<Row[]>`select address, name from place_names order by name`);
  return new Map((rows ?? []).map((row) => [String(row.address), String(row.name)]));
}

export async function savePlaceName(address: string, name: string) {
  await requireTable("place_names", async () => await getSql()`
    insert into place_names (address, name) values (${address}, ${name})
    on conflict (address) do update set name = excluded.name
  `);
}

export async function deletePlaceName(address: string) {
  await requireTable("place_names", async () => await getSql()`delete from place_names where address = ${address}`);
}

export async function saveStockPlaces(places: StockPlace[], moves: StockMove[]) {
  await ifTableExists("stock_places", async () => {
    await getSql().begin(async (tx) => {
      await lockRebuild(tx);
      await tx`delete from stock_places`;
      await tx`delete from stock_moves`;
      const manyWallets = places.some((row) => row.wallet != null);
      const placeRows = places.map((row) => ({
        ...(manyWallets ? { wallet: row.wallet ?? "" } : {}),
        mint: row.mint, symbol: row.symbol, decimals: row.decimals, place: row.place ?? "",
        amount: row.amount.toString(), costed_amount: row.costedAmount.toString(), cost: row.cost.toString(),
      }));
      await insertChunks(placeRows, Object.keys(placeRows[0] ?? {}), async (slice) => {
        await tx`insert into stock_places ${tx(slice, "mint", "symbol", "decimals", "place", "amount", "costed_amount", "cost", ...(manyWallets ? ["wallet"] : []))}`;
      });
      const moveRows = moves.map((row) => ({
        signature: row.signature, block_time: row.blockTime, mint: row.mint, symbol: row.symbol, decimals: row.decimals,
        direction: row.direction, amount: row.amount.toString(), address: row.address,
      }));
      await insertChunks(moveRows, Object.keys(moveRows[0] ?? {}), async (slice) => {
        await tx`insert into stock_moves ${tx(slice, "signature", "block_time", "mint", "symbol", "decimals", "direction", "amount", "address")}`;
      });
    });
  });
}

/** Null when the table is missing, so the page can say nothing was saved. */
export async function loadStockPlaces(): Promise<StockPlace[] | null> {
  const rows = await ifTableExists("stock_places", async () => await getSql()<Row[]>`select * from stock_places order by place, symbol`);
  return rows?.map((row) => ({
    ...walletOf(row),
    mint: String(row.mint),
    symbol: row.symbol == null ? null : String(row.symbol),
    decimals: requiredInteger(row.decimals),
    place: row.place === "" ? null : String(row.place),
    amount: requiredBig(row.amount, "stock_places.amount", row),
    costedAmount: requiredBig(row.costed_amount, "stock_places.costed_amount", row),
    cost: requiredBig(row.cost, "stock_places.cost", row),
  })) ?? null;
}

export async function loadStockMoves(): Promise<StockMove[]> {
  const rows = await ifTableExists("stock_moves", async () => await getSql()<Row[]>`select * from stock_moves order by block_time, mint`);
  return (rows ?? []).map((row) => ({
    signature: String(row.signature),
    blockTime: requiredInteger(row.block_time),
    mint: String(row.mint),
    symbol: row.symbol == null ? null : String(row.symbol),
    decimals: requiredInteger(row.decimals),
    direction: row.direction === "out" ? "out" : "in",
    amount: requiredBig(row.amount, "stock_moves.amount", row),
    address: String(row.address),
  }));
}

export async function saveChecks(checks: LedgerCheck[]) {
  await ifTableExists("ledger_checks", async () => {
    await getSql().begin(async (tx) => {
      await lockRebuild(tx);
      await tx`delete from ledger_checks`;
      const manyWallets = checks.some((check) => check.wallet != null);
      const rows = checks.map((check) => ({
        ...(manyWallets ? { wallet: check.wallet ?? null } : {}),
        kind: check.kind,
        mint: check.mint,
        symbol: check.symbol,
        decimals: check.decimals,
        signature: check.signature,
        block_time: check.blockTime,
        expected: check.expected.toString(),
        actual: check.actual.toString(),
      }));
      await insertChunks(rows, Object.keys(rows[0] ?? {}), async (slice) => {
        await tx`insert into ledger_checks ${tx(slice, "kind", "mint", "symbol", "decimals", "signature", "block_time", "expected", "actual", ...(manyWallets ? ["wallet"] : []))}`;
      });
    });
  });
}

/** Null when the table is missing, so the page can say the check did not run. */
export async function loadChecks(): Promise<LedgerCheck[] | null> {
  const rows = await ifTableExists("ledger_checks", async () => await getSql()<Row[]>`select * from ledger_checks order by block_time nulls first, id`);
  return rows?.map((row) => ({
    ...walletOf(row),
    kind: row.kind === "holding" ? "holding" : "transaction",
    mint: String(row.mint),
    symbol: row.symbol == null ? null : String(row.symbol),
    decimals: requiredInteger(row.decimals),
    signature: row.signature == null ? null : String(row.signature),
    blockTime: integer(row.block_time),
    expected: requiredBig(row.expected, "ledger_checks.expected", row),
    actual: requiredBig(row.actual, "ledger_checks.actual", row),
  })) ?? null;
}

export async function upsertLivePosition(row: {
  nftMint: string;
  poolId: string;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  amount0: bigint;
  amount1: bigint;
  feeOwed0: bigint;
  feeOwed1: bigint;
  inRange: boolean;
}) {
  const sql = getSql();
  const updatedAt = Date.now();
  await sql`
    insert into positions (
      nft_mint, pool_id, tick_lower, tick_upper, opened_at, closed_at, status, liquidity,
      amount0, amount1, fee_owed0, fee_owed1, in_range, updated_at
    ) values (
      ${row.nftMint}, ${row.poolId}, ${row.tickLower}, ${row.tickUpper}, null, null, 'open', ${row.liquidity.toString()},
      ${row.amount0.toString()}, ${row.amount1.toString()}, ${row.feeOwed0.toString()}, ${row.feeOwed1.toString()},
      ${row.inRange}, ${updatedAt}
    )
    on conflict (nft_mint) do update set
      pool_id = excluded.pool_id,
      tick_lower = excluded.tick_lower,
      tick_upper = excluded.tick_upper,
      status = 'open',
      closed_at = null,
      liquidity = excluded.liquidity,
      amount0 = excluded.amount0,
      amount1 = excluded.amount1,
      fee_owed0 = excluded.fee_owed0,
      fee_owed1 = excluded.fee_owed1,
      in_range = excluded.in_range,
      updated_at = excluded.updated_at
  `;
}

/** Settles positions whose NFT is gone. Returns how many were newly found without a saved close. */
export async function markMissingClosed(openNfts: string[]) {
  const sql = getSql();
  const positionRows = await sql<Row[]>`select nft_mint, status, closed_at from positions`;
  const rows: StatusRow[] = positionRows.map((row) => ({
    nftMint: String(row.nft_mint),
    status: readStatus(row.status),
    closedAt: integer(row.closed_at),
  }));
  const events = new Map<string, CloseEvidence[]>();
  const eventRows = await sql<Row[]>`
    select nft_mint, kind, liquidity, block_time from events
    where kind in ('open', 'add', 'remove', 'close')
    order by block_time, slot, tx_index, event_index
  `;
  for (const row of eventRows) {
    const nft = String(row.nft_mint);
    const list = events.get(nft) ?? [];
    list.push({ kind: String(row.kind), liquidity: requiredBig(row.liquidity, `events ${nft}.liquidity`, row), blockTime: requiredInteger(row.block_time) });
    events.set(nft, list);
  }
  const changes = settleMissing(rows, openNfts, events);
  const now = Date.now();
  for (const change of changes) {
    if (change.status === "closed") {
      await sql`
        update positions
        set status = 'closed', closed_at = ${change.closedAt}, amount0 = '0', amount1 = '0', liquidity = '0', in_range = false, updated_at = ${now}
        where nft_mint = ${change.nftMint}
      `;
    } else {
      await sql`
        update positions
        set status = 'closed_pending_sync', closed_at = null, in_range = null, updated_at = ${now}
        where nft_mint = ${change.nftMint}
      `;
    }
  }
  return changes.filter((change) => change.status === "closed_pending_sync").length;
}

export async function countOpenPositions() {
  const sql = getSql();
  const [row] = await sql<Row[]>`select count(*)::int as n from positions where status = 'open'`;
  return requiredInteger(row?.n ?? 0);
}

export async function countFreshOpenPositions(updatedAfter: number) {
  const sql = getSql();
  const [row] = await sql<Row[]>`
    select count(*)::int as n from positions as p
    join pools as o on o.id = p.pool_id
    where p.status = 'open' and p.amount0 is not null and o.updated_at >= ${updatedAfter}
  `;
  return requiredInteger(row?.n ?? 0);
}

export async function poolsNeedingRefresh(maxAgeMs: number) {
  const sql = getSql();
  const cutoff = Date.now() - maxAgeMs;
  const rows = await sql<Row[]>`
    select distinct pool_id as id from positions
    where status = 'open' and pool_id is not null
    and pool_id not in (select id from pools where updated_at >= ${cutoff})
  `;
  return rows.map((row) => String(row.id));
}
