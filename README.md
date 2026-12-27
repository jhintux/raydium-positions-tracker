# Raydium ledger

Ledger for the Raydium concentrated-liquidity positions of one or more wallets. History is fetched through a Solana RPC proxy and stored in Supabase.

```bash
npm install
```

Copy `.env.example` to `.env.local` and set:

- `SOLANA_RPC_URL` — server-only proxy URL. The Helius key stays on that worker.
- `SOLANA_RPC_KEY` — sent to the proxy as the `x-rpc-key` header (`openssl rand -hex 32`). The worker does not check it: a Cloudflare security rule on the proxy's hostname must block requests without it, or anyone can use the proxy.
- `DATABASE_URL` — Supabase transaction-pooler URI (port 6543).
- `SITE_PASSWORD` — opens the site, at least 12 characters. Without it every page stays closed. Use a long generated one: wrong guesses are slowed, not counted. Changing it signs every browser out.
- `BOT_API_KEY` — optional, at least 32 characters (`openssl rand -hex 32`). Opens `GET /api/ledger` and nothing else.

Apply the schema and copy the local SQLite ledger (this does not re-download history):

```bash
npm run import:sqlite
npm run dev
```

Open the app, enter the wallet if it is not already saved, then open the current month. A later sync of the current year asks only for transactions newer than the saved block time. Opening an earlier year loads only that year.

Other wallets of yours, for example one a bot uses, can be added in Settings. All wallets share one ledger: stock moved between them keeps its cost, and a sale uses only the stock of the wallet that sold. The global PnL is the total, with each wallet’s part below it.

Stock that moves from one position to another keeps its original cost, and stock bought with USDC or SOL goes in at what it cost. Bought stock that never enters a position is not part of the profit. To set a position's cost by hand, use the form at the bottom of its page.

The month page compares the ledger with the wallet after each sync that finds new transactions and lists any difference. Stock sent to a lending program the ledger knows (`PLACES` in `lib/constants.ts`) or to another address stays yours at the same cost until it comes back. The page asks for a name the first time it sees an address. Give two addresses of the same exchange the same name and they count as one place. Liquidations happen inside a program and are not seen yet.

In pools against SOL, and when stock is sold for SOL, the SOL counts in dollars at its price in that minute. The price comes from Coinbase's public market data, is saved once, and the request holds only a time. Position pages also show what the same SOL is worth now, which never changes the profit. If a price is missing, the profit stays unknown until a later sync finds it.

Months, years and times follow Lima, Peru.

The bot reads positions, costs and unsold stock with its key. Amounts are strings in each token's smallest unit, and `null` means unknown:

```bash
curl -H "Authorization: Bearer $BOT_API_KEY" https://<site>/api/ledger
```

`data/tracker.db` stays local and is not committed. The import copies the wallet and the ledger rows. It does not copy the Helius key stored in that file.
