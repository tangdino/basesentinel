'use strict';
/**
 * Dislocation brief generator.
 *
 * For the most dislocated tokens the agent writes a short evidence-linked note: both
 * CoinGecko prices (aggregated + Base DEX), the gap between them, liquidity context,
 * and the fetch timestamp. Every number in the brief is quoted from the scan record —
 * nothing is paraphrased from memory. Briefs are archived as markdown under
 * archive/briefs/ and rendered in the dashboard. Every brief links the token contract
 * on Basescan and the pool on GeckoTerminal, so any reader can verify the Base
 * (chain id 8453) evidence in one click.
 */
const fs = require('fs');
const path = require('path');
const { THRESHOLD_PCT } = require('./dislocation');

const BRIEF_DIR = path.join(__dirname, '..', 'archive', 'briefs');
const fmtUsd = (v, dp = 2) => (v === null || v === undefined ? 'n/a' : '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: dp }));
const fmtPct = (v) => (v === null || v === undefined ? 'n/a' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

function buildBrief(t, fetchedAtIso) {
  const lines = [];
  const dex = t.dex || {};
  lines.push(`# BaseSentinel Dislocation Brief — ${t.symbol} (${t.name})`);
  lines.push('');
  lines.push(`- **Status:** ${t.status} — dislocation **${fmtPct(t.dislocationPct)}** (${t.direction || 'n/a'}), threshold ${THRESHOLD_PCT}%`);
  lines.push(`- **Chain:** Base (chain id 8453) · **Issuer:** ${t.issuer || 'n/a'}`);
  lines.push(`- **Base contract:** \`${t.address}\` · CoinGecko id: \`${t.coinId}\``);
  lines.push(`- **Verify on Basescan:** https://basescan.org/token/${t.address}`);
  lines.push(`- **Data fetched:** ${fetchedAtIso} · **Source:** ${t.source === 'sample' ? 'SAMPLE DATA (bundled demo dataset — not live market data)' : 'CoinGecko API (live)'}`);
  lines.push('- **Attribution:** Data by CoinGecko API');
  lines.push('');
  lines.push('## The two prices (evidence)');
  lines.push(`- **Aggregated price (view A):** **${fmtUsd(t.aggPriceUsd)}** — CoinGecko /coins/markets, volume-weighted across all tracked venues [fetched ${fetchedAtIso}]`);
  lines.push(`- **Base DEX price (view B):** **${fmtUsd(dex.dexPriceUsd)}** on **${dex.dexName || 'unknown venue'}** — source: ${dex.viewSource === 'onchain' ? 'CoinGecko Onchain API, Base network (top traded pool by reserve)' : 'CoinGecko /coins/{id}/tickers (deepest tracked Base DEX market)'}`);
  if (dex.poolAddress) {
    lines.push(`- **Pool:** \`${dex.poolAddress}\``);
    lines.push(`- **Pool page:** https://www.geckoterminal.com/base/pools/${dex.poolAddress}`);
  }
  lines.push(`- **Gap:** ${fmtUsd(Math.abs((dex.dexPriceUsd || 0) - (t.aggPriceUsd || 0)))} per token = **${fmtPct(t.dislocationPct)}** vs the aggregated reference`);
  lines.push('');
  lines.push('## Liquidity context');
  if (dex.liquidityUsd !== null && dex.liquidityUsd !== undefined) {
    lines.push(`- Pool reserve (Onchain): **${fmtUsd(dex.liquidityUsd, 0)}**`);
  } else {
    lines.push('- Pool reserve: **not available for this market** — the Onchain view returned no reserve figure for this pool, and tickers do not expose one. BaseSentinel reports the DEX activity proxy below instead of inventing a figure.');
  }
  lines.push(`- Deepest-DEX 24h volume: **${fmtUsd(dex.dexVolume24hUsd, 0)}**`);
  lines.push(`- All-venue 24h volume: **${fmtUsd(t.volume24hUsd, 0)}** · market cap: **${fmtUsd(t.marketCapUsd, 0)}**`);
  lines.push(`- 24h change (aggregated): **${fmtPct(t.change24hPct)}**`);
  lines.push(`- Confidence: **${t.confidence || 'n/a'}**${t.confidence === 'LOW' ? ' — deepest Base DEX market traded < $10k in 24h, so this gap may be a stale/illiquid quote rather than an executable dislocation' : ''}`);
  lines.push('');
  lines.push('## Reading');
  if (t.status === 'DISLOCATED' && t.direction === 'DEX_PREMIUM') {
    lines.push(`- The token trades at a **premium on Base** vs the global aggregated price. Holders on Base could in principle sell into the premium; issuer mint/redeem or arbitrage flow is what normally closes it.`);
  } else if (t.status === 'DISLOCATED' && t.direction === 'DEX_DISCOUNT') {
    lines.push(`- The token trades at a **discount on Base** vs the global aggregated price. If redemption/mint arbitrage is open, this gap is the kind that normally gets bought up — persistent discounts usually mean thin liquidity or redemption friction.`);
  } else {
    lines.push('- The Base price is broadly in line with the aggregated reference; no actionable dislocation at the current threshold.');
  }
  lines.push('- Note: CoinGecko does not expose an official underlying-equity (stock exchange) reference price in these endpoints, so this brief compares the token against CoinGecko\'s aggregated token price only — not against the NASDAQ/NYSE price of the underlying stock. The token is a tokenized representation; this brief makes no claim about rights in the underlying company.');
  lines.push('');
  lines.push('*Generated autonomously by BaseSentinel. Monitoring only — not financial advice, and no trades are placed.*');
  return lines.join('\n');
}

function saveBrief(token, fetchedAtIso) {
  fs.mkdirSync(BRIEF_DIR, { recursive: true });
  const md = buildBrief(token, fetchedAtIso);
  const stamp = fetchedAtIso.replace(/[:.]/g, '-');
  const file = path.join(BRIEF_DIR, `${token.symbol}-${token.coinId}-${stamp}.md`);
  fs.writeFileSync(file, md);
  return { file, markdown: md };
}

function listBriefs() {
  try {
    return fs.readdirSync(BRIEF_DIR).filter((f) => f.endsWith('.md')).sort().reverse()
      .map((f) => ({ id: f, path: path.join(BRIEF_DIR, f) }));
  } catch (_) { return []; }
}

function readBrief(id) {
  const safe = path.basename(id);
  try { return fs.readFileSync(path.join(BRIEF_DIR, safe), 'utf8'); } catch (_) { return null; }
}

module.exports = { buildBrief, saveBrief, listBriefs, readBrief, BRIEF_DIR };
