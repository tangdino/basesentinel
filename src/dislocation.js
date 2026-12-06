'use strict';
/**
 * Dislocation engine.
 *
 * Definition:  dislocation % = (Base DEX price − aggregated price) / aggregated price × 100
 *
 * Why this definition:
 *   - The aggregated price (CoinGecko /coins/markets) is CoinGecko's volume-weighted price
 *     for the token across every venue it tracks — the best available "global reference"
 *     for the token itself.
 *   - The DEX price is what the token actually trades for on-chain on Base (deepest pool /
 *     deepest tracked Base DEX market). That is the price a Base user can really get.
 *   - The gap between them is therefore the on-chain premium/discount: how much more (or
 *     less) the token costs on Base than the global reference implies. That is precisely
 *     the quantity an arbitrageur — or a monitoring agent — cares about.
 *
 * Honest limitation: CoinGecko's API does NOT expose an official underlying-equity
 * reference price (e.g. the NASDAQ last trade for AAPL) in these endpoints, so
 * BaseSentinel never claims to compare against the stock-exchange price. The reference
 * is CoinGecko's own aggregated token price, and the README says so.
 *
 * Thin-market guard: a dislocation printed off a DEX market with almost no 24h volume is
 * usually a stale/illiquid quote, not an opportunity. Records carry a confidence flag so
 * the UI and briefs can say so instead of shouting about phantom 40% "arbitrages".
 *
 * Stale-quote guard (inherited from Sentinel's first Analyst-key live run, 2026-12-03,
 * and just as necessary on Base — e.g. Dinari dShares whose only Base pool has never
 * traded): the Onchain view can surface a pool that still holds reserve but has not
 * traded at all — its quoted price is days old and produced phantom +200-700%
 * "dislocations" for real tokens. Below MIN_DEX_VOLUME_USD of 24h DEX volume the record
 * is therefore STALE_QUOTE: the gap is still computed and displayed, but it never alerts,
 * never gets a brief and never headlines as a dislocation.
 */

const THRESHOLD_PCT = 1.5;   // |dislocation| at/above this = DISLOCATED (alert-worthy)
const WATCH_PCT = 0.75;      // |dislocation| at/above this = WATCH
const THIN_DEX_VOLUME_USD = 10_000; // below this 24h DEX volume, confidence is LOW
const MIN_DEX_VOLUME_USD = 1_000;   // below this 24h DEX volume, the quote is stale, not a price

function computeDislocation(rec) {
  const out = { ...rec };
  const agg = rec.aggPriceUsd;
  const dex = rec.dex && typeof rec.dex === 'object' ? rec.dex.dexPriceUsd : null;
  if (rec.dex === undefined) {
    out.dislocationPct = null;
    out.status = 'NOT_CHECKED';
    out.direction = null;
    out.confidence = null;
    return out;
  }
  if (!rec.dex || dex === null || dex === undefined || !agg) {
    out.dislocationPct = null;
    out.status = 'NO_DEX_VIEW';
    out.direction = null;
    out.confidence = null;
    return out;
  }
  const pct = ((dex - agg) / agg) * 100;
  out.dislocationPct = Math.round(pct * 100) / 100;
  out.direction = pct > 0.05 ? 'DEX_PREMIUM' : pct < -0.05 ? 'DEX_DISCOUNT' : 'ALIGNED';
  const dexVol = rec.dex.dexVolume24hUsd;
  if (dexVol !== null && dexVol !== undefined && dexVol < MIN_DEX_VOLUME_USD) {
    out.status = 'STALE_QUOTE';
    out.confidence = 'LOW';
    return out;
  }
  const abs = Math.abs(pct);
  out.status = abs >= THRESHOLD_PCT ? 'DISLOCATED' : abs >= WATCH_PCT ? 'WATCH' : 'ALIGNED';
  out.confidence = dexVol !== null && dexVol !== undefined && dexVol < THIN_DEX_VOLUME_USD ? 'LOW' : 'OK';
  return out;
}

/** Compute dislocations for all records; deep-checked ones sort first by |dislocation|. */
function analyzeAll(records) {
  const analyzed = records.map(computeDislocation);
  const checked = analyzed.filter((r) => r.dislocationPct !== null)
    .sort((a, b) => Math.abs(b.dislocationPct) - Math.abs(a.dislocationPct));
  const rest = analyzed.filter((r) => r.dislocationPct === null);
  return [...checked, ...rest];
}

module.exports = { analyzeAll, computeDislocation, THRESHOLD_PCT, WATCH_PCT, THIN_DEX_VOLUME_USD, MIN_DEX_VOLUME_USD };
