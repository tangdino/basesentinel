# BaseSentinel — 60–90 second X demo video script

**Format required by the Quest rules (§5):** a public post on X with a video demo of the
project, tagging **@buildonbase**. A Loom recording is explicitly acceptable. Target
runtime: **75 seconds**. Record at 1440×900 or higher; the dashboard is dark-themed and
reads well on mobile.

**Setup before recording:** `cp .env.example .env` (key optional — with the Analyst key
the board loads in ~20 s; keyless takes ~2–3 min, so pre-run one live cycle either way),
`npm start`, open http://localhost:4324. Pre-run `npm run agent:demo` once in a scratch
copy if you also want sample briefs/alerts visible in the archive panel; the main board
should be the LIVE board.

---

### 0:00–0:12 — Hook (show the dashboard header + board)
- "Tokenized stocks now trade on Base 24/7 — Coinbase's own tokenized stocks, Dinari
  dShares — even when Wall Street is closed. When the exchanges sleep, on-chain prices
  drift. BaseSentinel is the agent that watches the drift."

### 0:12–0:32 — The board: two prices, one gap
- Walk the columns: **Aggregated** (CoinGecko's global volume-weighted price) vs
  **Base DEX** (Aerodrome / Uniswap on Base). "280 tokenized stocks discovered on Base;
  the top ones are deep-checked every cycle. Dislocation = (Base DEX − aggregated) /
  aggregated. Beyond ±1.5%, the agent treats it as an event."
- Point at NVDAC / TSLAC rows: real reserves, real pool volume, one click to Basescan.

### 0:32–0:50 — The stale-quote guard (the honesty shot)
- Scroll to the top rows: MSTR **+6,799.24%**, NVDA **+634.94%** — both badged
  **STALE QUOTE**. "A naive bot would scream 'arbitrage!' — but those Dinari pools traded
  zero dollars in 24 hours. The quote is dead, so BaseSentinel shows it, flags it, and
  never alerts on it. Not crying wolf is the feature."

### 0:50–1:08 — The agent acts
- Click a token row → detail panel: contract on Basescan, pool on GeckoTerminal.
- (Optional, if briefs exist) open a brief: "For real dislocations the agent writes an
  evidence brief — both prices, the gap, liquidity, timestamps, verification links."
- Click **⚠ Simulate dislocation shock**: "A labelled simulation moves two DEX prices;
  watch DISLOCATION_DETECTED fire with before/after evidence in the alert log."

### 1:08–1:15 — Close
- "BaseSentinel: an autonomous dislocation watchdog for tokenized stocks, built on Base.
  It watches, it writes down why, and every number verifies on-chain. Data by CoinGecko
  API." — end card with repo link.

---

**Post copy (draft):** see `../files/submission-kit.md` — the X post must tag
@buildonbase and link this video; the submission form then links the X post.

**Fallback plan (if the live API is slow on recording day):** record against sample mode
(`npm run agent:demo`, then `npm start` and use the sample/shock buttons). Everything
works identically offline; the SAMPLE DATA badge stays visible throughout, which itself
demonstrates the labelling discipline. Live facts safe to state on camera (verified
2026-12-06): 280 tokenized stocks with a Base contract discovered live; 24 deep-checked
in the first keyed cycle; four dead Dinari pools (+14% to +6,799% phantom gaps, $0 volume)
quarantined as STALE_QUOTE; largest genuine gap NFLXC −0.67%; liquid Coinbase tokenized
stocks within ±0.67% of the aggregated price.
