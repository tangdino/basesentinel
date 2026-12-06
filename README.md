# 🛰️ BaseSentinel — Tokenized-Stock Dislocation Agent, built on Base

**Built on Base (chain id 8453) for the Base Stocks Maxxing Builder Quest 2026 — Agentic Stock Finance track.**

Tokenized stocks trade on Base around the clock — including nights, weekends and holidays,
when the underlying stock exchanges are closed. Their on-chain price on Base DEXes can
drift away from the global market price, and nobody watches that gap systematically.
BaseSentinel is an autonomous agent that does: it discovers the tokenized-stock universe
**on Base** (Coinbase tokenized stocks, Dinari dShares, Backed/bStocks issues), pulls
**two independent CoinGecko prices** for each token — the aggregated global price and the
actual Base DEX price — computes the **dislocation** between them, keeps watching in a
loop, writes evidence-linked briefs for the most dislocated tokens, and raises alerts the
moment a gap opens, widens, closes, or DEX liquidity/activity collapses.

BaseSentinel is a port to Base of the author's earlier Solana monitor ("Sentinel", built
for the Superteam × CoinGecko Long Tail hackathon). The agent architecture, dislocation
engine and stale-quote guard are reused; the entire data layer — universe, contracts,
DEX venues, pool evidence — is Base-native and was built during the Quest period.

**Data by CoinGecko API.**

---

## Dashboard

![BaseSentinel dashboard — live Base dislocation board with stale-quote guard](screenshots/dashboard.png)

*Live dashboard from the first keyed run (2026-12-06): 280 tokenized stocks discovered on
Base, 24 deep-checked. Note the STALE QUOTE badges — dead Dinari pools quoting phantom
gaps (MSTR +6,799% on a pool with $0 of 24h trading) are displayed but never alerted on —
while the liquid Coinbase tokenized stocks on Aerodrome sit within ±0.67% of the
aggregated price.*

## Quick start

Requirements: Node.js ≥ 20. **Zero npm dependencies** — nothing to install.

```bash
# 1. (optional) configure an API key — the app also runs keyless, see below
cp .env.example .env        # then paste your CoinGecko key into .env

# 2. dashboard (runs one scan on boot)
npm start                   # -> http://localhost:4324

# 3. or just the agent loop in the terminal
npm run agent -- --cycles 3 --interval 300
```

Offline / demo mode (no network, no key): everything runs end-to-end on a bundled synthetic
dataset that is labelled **SAMPLE DATA** everywhere it appears:

```bash
npm run agent:demo          # 2 sample cycles; cycle 2 applies a labelled simulated shock
npm start                   # then use the "sample data" / "simulate shock" buttons in the UI
```

A keyless live cycle takes ~3 minutes: the free CoinGecko tier allows only ~5–15 calls/min,
so the client paces requests (~4.5 s apart) and the deep-check budget is capped (see
Limitations). With an Analyst key the same cycle takes ~20 seconds and can cover more
tokens (`DEEP_LIMIT` in `.env`).

## How it works

```
CoinGecko categories ──> Universe discovery ──> Base DEX view ──> Dislocation engine
 (tokenized-stock,        (Base contracts via     (Onchain API,        │
  dinari-ecosystem,        /coins/list             Base network,        ├──> Briefs (archive/briefs/)
  bstocks-ecosystem,       platforms.base)         with a key;          └──> Monitor ──> Alert log (logs/alerts.jsonl)
  xstocks-ecosystem)                               tickers keyless)          Agent log ──> logs/agent.jsonl
```

1. **Universe discovery** (`src/coingecko.js`) — fetches CoinGecko's `tokenized-stock`,
   `dinari-ecosystem`, `bstocks-ecosystem` and `xstocks-ecosystem` category listings via
   `/coins/markets`, then resolves each coin's **Base contract address** from one cached
   `/coins/list?include_platform=true` call. Only tokens with a Base deployment enter the
   universe. If live discovery fails entirely, a curated fallback universe (top 40 by
   market cap, captured from live CoinGecko data on 2026-12-06, labelled as fallback)
   and finally the bundled sample dataset keep the app runnable.
2. **Two price views** — for the top tokens by market cap ("deep-checks"):
   - **View A, aggregated price:** `/coins/markets` `current_price` — CoinGecko's
     volume-weighted price across every venue it tracks.
   - **View B, Base DEX price:** with an API key, the Onchain API's deepest *traded* Base
     pool for the contract (`/onchain/networks/base/tokens/{address}/pools`), which also
     yields the true pool reserve and the pool address. Keyless, the Onchain per-token
     endpoints are gated (HTTP 401), so view B comes from `/coins/{id}/tickers`: Base DEX
     markets are identified by the ticker's `base` being the token's Base contract
     address on a known Base DEX (Aerodrome, Uniswap v3/v4 on Base, …); the deepest
     non-stale, non-anomalous market wins.
3. **Dislocation engine** (`src/dislocation.js`) — see the definition below. Tokens are
   flagged `DISLOCATED` (|gap| ≥ 1.5%), `WATCH` (≥ 0.75%) or `ALIGNED`, with a LOW
   confidence flag when the deepest DEX market traded < $10k in 24h. When that market
   traded < $1k in 24h the quote is not a live price at all: the token is flagged
   `STALE_QUOTE` instead — the gap is still displayed, but it never alerts, never gets
   a brief and never headlines as a dislocation. (On the first Base live run this guard
   quarantined four Dinari dShare pools quoting +14% to +6,799% phantom gaps on $0 of
   24h trading.)
4. **Briefs** (`src/briefs.js`) — for the most dislocated tokens, a markdown brief quoting
   both prices, the gap, liquidity context, fetch timestamps, and one-click verification
   links (token contract on Basescan, pool on GeckoTerminal). Archived in
   `archive/briefs/`, rendered in the dashboard.
5. **Monitor** (`src/monitor.js`) — each scan is diffed against the previous snapshot:
   `DISLOCATION_DETECTED` (crossed 1.5%), `DISLOCATION_WIDENED` (+1.0 pt while out),
   `DISLOCATION_CLOSED`, `LIQUIDITY_DROP` (true reserve −30%, Onchain mode only),
   `DEX_ACTIVITY_DROP` (same-venue DEX 24h volume −50%, the keyless activity proxy —
   named honestly, it is not a reserve measurement), `NEW_ENTRY`. Alerts append to
   `logs/alerts.jsonl` with before/after evidence; every cycle logs its decisions to
   `logs/agent.jsonl`.
6. **Simulated shock** — `--shock` (or the dashboard button) moves the DEX price of two
   in-threshold tokens (−6% / +4.5%) and cuts their DEX volume 55%, proving the alert path
   offline. Shock data is labelled **SIMULATED** in the UI, logs and alerts, and is never
   mixed into real data silently.

## The dislocation definition

```
dislocation % = (Base DEX price − aggregated price) / aggregated price × 100
```

The aggregated price is the best available global reference for the token; the DEX price is
what a Base user can actually execute at. Their gap is the **on-chain premium/discount** —
exactly what an arbitrageur or a risk monitor cares about. A positive value means the token
is more expensive on Base than globally; negative means cheaper on-chain.

**What BaseSentinel deliberately does NOT claim:** CoinGecko's API does not expose an
official underlying-equity reference price (e.g. the NASDAQ last trade of AAPL) in these
endpoints, so BaseSentinel never compares against the stock-exchange price. The reference
is CoinGecko's own aggregated token price, and every brief repeats this caveat. The tokens
are tokenized representations; nothing here claims rights in any underlying company.

## How the CoinGecko API is used

| Endpoint | Used for | Keyless? |
|---|---|---|
| `GET /coins/markets?category=tokenized-stock` (×2 pages) | Universe + aggregated price (view A) | ✅ |
| `GET /coins/markets?category=dinari-ecosystem` | Universe (Dinari dShares on Base) | ✅ |
| `GET /coins/markets?category=bstocks-ecosystem` | Universe (Backed/bStocks) | ✅ |
| `GET /coins/markets?category=xstocks-ecosystem` | Universe broadening | ✅ |
| `GET /coins/list?include_platform=true` | Base contract per coin (cached 6 h) | ✅ |
| `GET /coins/{id}/tickers` | Base DEX price (view B, keyless path) | ✅ |
| `GET /onchain/networks/base/tokens/{address}/pools` | DEX price + pool reserve + pool address (view B, keyed path) | ❌ 401 without a key |

Client behaviour: environment-first, then `.env`-driven key/plan switching
(`COINGECKO_API_KEY`, `COINGECKO_API_PLAN=pro|demo`; pro → `pro-api.coingecko.com` +
`x-cg-pro-api-key` header), in-memory response caching with per-endpoint TTLs, request
pacing, exponential backoff on HTTP 429. **No real key is ever committed** — only
`.env.example` ships; `.env` is git-ignored.

## How Base is involved (the §6.1 integration)

- **Chain:** everything on-chain here is **Base mainnet, chain id 8453**. The universe is
  defined by **Base contract addresses**: a tokenized stock only counts if CoinGecko lists
  a Base deployment for it (e.g. Coinbase's tokenized-stock contracts under
  `0xb200…`, Dinari dShares, Backed issues).
- **Venues:** view B is the price in **Base DEX pools** — Aerodrome Slipstream, Uniswap
  v3/v4 on Base and peers — read from the Onchain API's Base network data, including pool
  addresses and reserves.
- **Verifiability:** every token row links its contract on
  [Basescan](https://basescan.org) and every pool links its GeckoTerminal Base pool page;
  every brief carries both links. A judge can verify any number on the board against
  Base itself in one click.
- **Why Base:** Coinbase launched tokenized US stocks natively on Base, and Dinari's
  dShares also live here — Base is where the newest tokenized-stock liquidity is forming,
  and its pools are exactly where dislocations appear first when the underlying exchanges
  are closed.

## Verified behaviour (2026-12-06, Analyst key, live)

- Universe discovered live: **280 tokenized stocks with a Base contract** (818 category
  members seen; 538 skipped for having no Base platform).
- Deep-check: 24 tokens with a live Base DEX view in the first cycle (34 attempted; the
  remainder — mostly Dinari dShares whose Base pools never traded or list the share as
  the quote token — are reported `NO_DEX_VIEW`, not silently dropped).
- **Stale-quote guard fired on real data:** Dinari MSTR's only Base pool quoted $4,216.13
  vs a $61.11 aggregated price (**+6,799%**) with **$0** of 24h volume; NVDA (+635%),
  USFR (+167%) and AAPL (+14%) dShares were likewise dead-pool quotes. All four were
  flagged `STALE_QUOTE` — displayed, never alerted.
- Largest genuine dislocation among live, traded pools: **NFLXC −0.67%** (Netflix,
  Coinbase tokenized stock, Aerodrome Slipstream, $1.06M 24h pool volume); every liquid
  Coinbase tokenized stock sat within ±0.67% of the aggregated price, so no live brief was
  written in the verification cycle — briefs and `DISLOCATION_DETECTED` alerts are proven
  end-to-end by the labelled sample + simulated shock demo (`npm run agent:demo`), which
  fires `DISLOCATION_DETECTED` for NVDAC (−0.22% → −6.20%) and TSLAC (−0.37% → +4.11%)
  with full before/after evidence in `logs/alerts.jsonl`, and correctly keeps the dead
  Dinari NVDA pool quarantined as `STALE_QUOTE` even in sample mode.

## Honest limitations

- **Keyless Onchain gating.** Per-token pool prices and reserves need an API key; keyless
  view B comes from tickers, which expose no pool reserve and no pool address. In keyless
  mode "liquidity" on the board is the deepest-DEX 24h volume, labelled as such.
- **Deep-check budget.** At free-tier pacing, a cycle can only afford ~36 pool/ticker
  calls, so ~24 tokens get a DEX view per cycle, chosen by market cap. `DEEP_LIMIT` + a
  key lifts this substantially.
- **Deepest-market switching.** The keyless DEX view tracks the deepest market per scan;
  the monitor therefore only compares DEX volume like-for-like (same venue) before
  raising an activity alert.
- **Dinari pool orientation.** Some Dinari dShares appear on Base only as the *quote*
  token of their pools, or in pools that have never traded; those tokens honestly report
  `NO_DEX_VIEW` / `STALE_QUOTE` rather than a fabricated price.
- **No underlying reference price.** See the definition section — gaps are vs CoinGecko's
  aggregated token price, not vs the stock exchange.
- **Monitoring only.** BaseSentinel never trades, signs, or moves funds. It watches and writes.

## File layout

```
src/coingecko.js    CoinGecko client: Base universe discovery, both price views, cache/pacing/backoff
src/dislocation.js  Dislocation definition, thresholds, confidence + stale-quote guards
src/monitor.js      Snapshot diffing -> alert log; agent cycle log
src/briefs.js       Evidence-linked dislocation briefs (archive/briefs/)
src/agent.js        Agent loop + simulated shock
src/server.js       Dashboard server (port 4324)
public/index.html   Single-page dashboard
data/               universe-fallback.json (curated, labelled), sample-stocks.json (synthetic, labelled)
logs/               alerts.jsonl, agent.jsonl (runtime, git-ignored)
```

*BaseSentinel — built on Base. Research/monitoring only, not financial advice. Data by CoinGecko API.*
