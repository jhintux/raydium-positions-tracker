# Raydium ledger

Ledger for one wallet’s Raydium concentrated-liquidity positions. History is fetched through a Solana RPC proxy and stored in Supabase.

```bash
npm install
```

Copy `.env.example` to `.env.local` and set:

- `SOLANA_RPC_URL` — server-only proxy URL. The Helius key stays on that worker.
- `DATABASE_URL` — Supabase transaction-pooler URI (port 6543).

Apply the schema and copy the local SQLite ledger (this does not re-download history):

```bash
npm run import:sqlite
npm run dev
```

Open the app, enter the wallet if it is not already saved, then open the current month. A later sync of the current year asks only for transactions newer than the saved block time. Opening an earlier year loads only that year.

Stock that moves from one position to another keeps its original cost. To set a position's cost by hand, add a row in the Supabase SQL editor, in millionths of a USDC, then sync:

```sql
insert into cost_overrides (nft_mint, cost, note) values ('<position NFT>', '2031520000', 'why')
on conflict (nft_mint) do update set cost = excluded.cost, note = excluded.note;
```

The month page compares the ledger with the wallet after each sync that finds new transactions and lists any difference.

`data/tracker.db` stays local and is not committed. The import copies the wallet and the ledger rows. It does not copy the Helius key stored in that file.
