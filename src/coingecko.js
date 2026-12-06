'use strict';
/**
 * CoinGecko API client for BaseSentinel.
 *
 * Modes (from environment, then .env):
 *   - COINGECKO_API_KEY set + COINGECKO_API_PLAN=pro  -> https://pro-api.coingecko.com, header x-cg-pro-api-key
 *   - COINGECKO_API_KEY set + COINGECKO_API_PLAN=demo -> https://api.coingecko.com,      header x-cg-demo-api-key
 *   - no key                                          -> https://api.coingecko.com,      no header (free, rate-limited)
 *
 * BaseSentinel needs TWO CoinGecko views of every tokenized stock on Base:
 *   (A) Aggregated price  — /coins/markets (categories tokenized-stock, dinari-ecosystem,
 *       bstocks-ecosystem, xstocks-ecosystem): CoinGecko's volume-weighted price across
 *       every venue it tracks.
 *   (B) Base DEX price    — the price actually executable on-chain on Base (chain id 8453).
 *
 * Universe rule: a category member only enters the universe if CoinGecko lists a **Base**
 * deployment for it (platforms.base from /coins/list?include_platform=true). On the first
 * live run (2026-12-06) this found 263 tokenized-stock coins with a Base contract —
 * Coinbase tokenized stocks (0xb200… contracts), Dinari dShares, Backed/bStocks issues.
 *
 * View (B):
 *   - With a key (Analyst plan), the Onchain API: the token's pools on the Base network
 *     (/onchain/networks/base/tokens/{address}/pools), deepest traded pool by reserve,
 *     which also provides true pool liquidity (reserve_in_usd).
 *   - Keyless, per-token Onchain endpoints are gated (HTTP 401), so view (B) falls back
 *     to /coins/{id}/tickers: Base DEX markets are identified by the ticker's `base`
 *     being the token's Base contract address on a known Base DEX (Aerodrome, Uniswap
 *     v3/v4 on Base, ...). Tickers expose no pool reserve, so keyless runs report the
 *     DEX 24h volume proxy and say so, instead of inventing a reserve figure.
 *
 * The client implements: in-memory response cache (per-endpoint TTL), request pacing
 * (min interval between calls), exponential backoff on HTTP 429. If live universe
 * discovery fails entirely, callers fall back to a curated universe file / bundled
 * sample dataset — always clearly labelled, never silently.
 */
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  const out = {};
  try {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (_) { /* no .env file: keyless mode */ }
  return out;
}

const fileEnv = loadEnvFile();
const API_KEY = process.env.COINGECKO_API_KEY || fileEnv.COINGECKO_API_KEY || '';
const API_PLAN = (process.env.COINGECKO_API_PLAN || fileEnv.COINGECKO_API_PLAN || (API_KEY ? 'pro' : '')).toLowerCase();

const BASE_URL = API_PLAN === 'pro' ? 'https://pro-api.coingecko.com' : 'https://api.coingecko.com';
const HEADERS = {};
if (API_KEY && API_PLAN === 'pro') HEADERS['x-cg-pro-api-key'] = API_KEY;
if (API_KEY && API_PLAN === 'demo') HEADERS['x-cg-demo-api-key'] = API_KEY;

// Free tier is ~5-15 calls/min; pace conservatively when keyless, faster with a key.
const MIN_INTERVAL_MS = API_KEY ? 400 : 4500;

const cache = new Map(); // url -> { at, body }
let lastCallAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function apiGet(pathname, { ttl = 60_000 } = {}) {
  const url = `${BASE_URL}/api/v3${pathname}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return { body: hit.body, fromCache: true };

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastCallAt));
    if (wait) await sleep(wait);
    lastCallAt = Date.now();
    try {
      const res = await fetch(url, { headers: { accept: 'application/json', ...HEADERS } });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') || 0);
        const backoff = retryAfter ? retryAfter * 1000 : 5000 * 2 ** attempt;
        lastErr = new Error(`HTTP 429 rate limited; backing off ${backoff}ms`);
        await sleep(backoff);
        continue;
      }
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = body && body.status && body.status.error_message ? body.status.error_message : `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      cache.set(url, { at: Date.now(), body });
      return { body, fromCache: false };
    } catch (e) {
      lastErr = e;
      if (e.status && e.status !== 429) throw e; // 401/403 etc: no point retrying
      await sleep(1500 * 2 ** attempt);
    }
  }
  throw lastErr || new Error('CoinGecko request failed');
}

/* ------------------------------------------------------------------ universe */

// Base DEX market identifiers as they appear in /coins/{id}/tickers (keyless view B).
const BASE_DEX_IDS = new Set([
  'aerodrome', 'aerodrome-slipstream', 'aero-slipstream-base', 'uniswap-v3-base',
  'uniswap-v2-base', 'uniswap-v4-base', 'baseswap', 'sushiswap-base', 'sushi-base',
  'pancakeswap-v3-base', 'pancakeswap-v2-base', 'alien-base', 'balancer-v2-base',
  'curve-base', 'maverick-protocol', 'dackieswap', 'rocketswap', 'basex', 'swapbased',
  'solidly-base', 'velodrome-finance-v2', 'o1-launchpad', 'bankr',
]);

function issuerOf(coinId, name) {
  const s = `${coinId} ${name || ''}`.toLowerCase();
  if (s.includes('coinbase-tokenized') || s.includes('coinbase tokenized')) return 'Coinbase';
  if (s.includes('dinari')) return 'Dinari';
  if (s.includes('bstock') || s.includes('backed')) return 'Backed / bStocks';
  if (s.includes('xstock')) return 'Backed xStocks';
  if (s.includes('ondo')) return 'Ondo';
  return 'Other';
}

function loadFallbackUniverse() {
  const p = path.join(__dirname, '..', 'data', 'universe-fallback.json');
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
  return parsed.tokens.map((t) => ({ ...t, issuer: issuerOf(t.coinId, t.name), universeSource: 'curated-fallback' }));
}

/** Base contract address per CoinGecko coin id, from one (heavily cached) /coins/list call. */
async function fetchAddressMap(notes) {
  try {
    const { body } = await apiGet('/coins/list?include_platform=true', { ttl: 6 * 3600_000 });
    const map = new Map();
    for (const c of body || []) {
      const addr = c.platforms && c.platforms.base;
      if (addr) map.set(c.id, String(addr).toLowerCase());
    }
    return map;
  } catch (e) {
    notes.push(`/coins/list (Base address discovery) failed: ${e.message}; using curated fallback addresses.`);
    const map = new Map();
    for (const t of loadFallbackUniverse()) map.set(t.coinId, t.address.toLowerCase());
    return map;
  }
}

/**
 * Discover the Base tokenized-stock universe from live CoinGecko category listings.
 * Returns records with view (A) — the aggregated price — already attached:
 *   { coinId, symbol, name, issuer, address, aggPriceUsd, change24hPct, marketCapUsd, volume24hUsd, universeSource }
 * Throws if live discovery fails completely (caller falls back).
 */
async function discoverUniverse(notes) {
  const byId = new Map();
  const queries = [
    '/coins/markets?vs_currency=usd&category=tokenized-stock&per_page=250&page=1&price_change_percentage=24h',
    '/coins/markets?vs_currency=usd&category=tokenized-stock&per_page=250&page=2&price_change_percentage=24h',
    '/coins/markets?vs_currency=usd&category=dinari-ecosystem&per_page=250&page=1&price_change_percentage=24h',
    '/coins/markets?vs_currency=usd&category=bstocks-ecosystem&per_page=250&page=1&price_change_percentage=24h',
    '/coins/markets?vs_currency=usd&category=xstocks-ecosystem&per_page=250&page=1&price_change_percentage=24h',
  ];
  let ok = 0;
  for (const q of queries) {
    try {
      const { body } = await apiGet(q, { ttl: 300_000 });
      for (const c of body || []) if (!byId.has(c.id)) byId.set(c.id, c);
      ok += 1;
    } catch (e) {
      notes.push(`markets fetch failed (${q.split('?')[1].slice(0, 40)}...): ${e.message}`);
    }
  }
  if (!ok || byId.size === 0) throw new Error('live universe discovery failed on every category query');

  const addresses = await fetchAddressMap(notes);
  const records = [];
  let noBase = 0;
  for (const c of byId.values()) {
    const address = addresses.get(c.id);
    if (!address) { noBase += 1; continue; } // not on Base -> not BaseSentinel's universe
    records.push({
      coinId: c.id,
      symbol: (c.symbol || '?').toUpperCase(),
      name: c.name || c.symbol || c.id,
      issuer: issuerOf(c.id, c.name),
      address,
      aggPriceUsd: c.current_price ?? null,
      change24hPct: c.price_change_percentage_24h ?? null,
      marketCapUsd: c.market_cap ?? null,
      volume24hUsd: c.total_volume ?? null, // all venues, from the aggregated view
      universeSource: 'live',
    });
  }
  notes.push(`Universe: ${records.length} tokenized stocks with a Base contract (${noBase} category members skipped: no Base platform).`);
  records.sort((a, b) => (b.marketCapUsd || 0) - (a.marketCapUsd || 0));
  return records;
}

/* ------------------------------------------------------------------ DEX view */

/** View (B) via the Onchain API (requires a key): the token's deepest traded Base pool. */
async function dexViewOnchain(rec) {
  const { body } = await apiGet(`/onchain/networks/base/tokens/${rec.address}/pools?page=1`, { ttl: 300_000 });
  const pools = (body.data || []).filter((p) => {
    const rel = p.relationships && p.relationships.base_token && p.relationships.base_token.data;
    return rel && rel.id === `base_${rec.address}`;
  });
  if (!pools.length) return null;
  // Prefer pools that actually traded in the last 24h: the deepest-by-reserve pool can be
  // a dead pool whose quoted price is days old. Only when no pool traded at all do we fall
  // back to the deepest pool overall — the dislocation engine flags that quote as stale.
  const traded = pools.filter((p) => Number((p.attributes.volume_usd || {}).h24 || 0) > 0);
  const candidates = traded.length ? traded : pools;
  candidates.sort((a, b) => Number(b.attributes.reserve_in_usd || 0) - Number(a.attributes.reserve_in_usd || 0));
  const top = candidates[0];
  const a = top.attributes;
  return {
    dexPriceUsd: a.base_token_price_usd !== null && a.base_token_price_usd !== undefined ? Number(a.base_token_price_usd) : null,
    dexName: (top.relationships.dex && top.relationships.dex.data && top.relationships.dex.data.id) || 'base-dex',
    poolAddress: a.address || null,
    liquidityUsd: a.reserve_in_usd !== null && a.reserve_in_usd !== undefined ? Number(a.reserve_in_usd) : null,
    dexVolume24hUsd: a.volume_usd ? Number(a.volume_usd.h24) : null,
    viewSource: 'onchain',
  };
}

/** View (B) keyless via /coins/{id}/tickers: deepest non-stale Base DEX market for the contract. */
async function dexViewTickers(rec) {
  const { body } = await apiGet(`/coins/${rec.coinId}/tickers?page=1`, { ttl: 300_000 });
  const addr = rec.address.toLowerCase();
  const candidates = (body.tickers || []).filter((t) =>
    t.base && t.base.toLowerCase() === addr &&
    BASE_DEX_IDS.has(t.market && t.market.identifier) &&
    !t.is_stale && !t.is_anomaly &&
    t.converted_last && t.converted_last.usd > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => (b.converted_volume.usd || 0) - (a.converted_volume.usd || 0));
  const top = candidates[0];
  return {
    dexPriceUsd: top.converted_last.usd,
    dexName: top.market.name || top.market.identifier,
    poolAddress: null, // tickers do not expose the pool address
    liquidityUsd: null, // tickers do not expose pool reserve — never invented
    dexVolume24hUsd: top.converted_volume ? top.converted_volume.usd : null,
    viewSource: 'tickers',
  };
}

/** Attach view (B) to a universe record. Never throws: failures become dexError notes. */
async function fetchDexView(rec, notes) {
  if (API_KEY) {
    try {
      const v = await dexViewOnchain(rec);
      if (v) return v;
      notes.push(`${rec.symbol}: Onchain returned no Base pool with this token as base; trying tickers.`);
    } catch (e) {
      notes.push(`${rec.symbol}: Onchain pool fetch failed (${e.message}); trying tickers.`);
    }
  }
  try {
    const v = await dexViewTickers(rec);
    if (v) return v;
    notes.push(`${rec.symbol}: no live Base DEX ticker found on CoinGecko (illiquid or unlisted on tracked DEXes).`);
    return null;
  } catch (e) {
    notes.push(`${rec.symbol}: tickers fetch failed: ${e.message}`);
    return null;
  }
}

/* ------------------------------------------------------------------ samples */

function loadSampleStocks() {
  const p = path.join(__dirname, '..', 'data', 'sample-stocks.json');
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
  return parsed.stocks.map((r) => ({ ...r, source: 'sample' }));
}

/**
 * Full BaseSentinel scan. Returns { records, mode: 'live'|'sample', notes }.
 * records are universe records with a `dex` view attached (or null) for the top
 * `deepLimit` by market cap; the rest carry dex: undefined (not deep-checked).
 */
async function scanStocks({ deepLimit = 24 } = {}) {
  const notes = [];
  let universe;
  try {
    universe = await discoverUniverse(notes);
  } catch (e) {
    notes.push(`Live universe discovery failed (${e.message}) — running on bundled SAMPLE data (labelled as such).`);
    return { records: loadSampleStocks(), mode: 'sample', notes };
  }
  // Deep-check in market-cap order until `deepLimit` tokens WITH a DEX view are found.
  // Some category members hold a Base contract but have no tracked Base DEX market;
  // without this, they would burn the whole keyless check budget.
  const maxAttempts = deepLimit + 12;
  let attempts = 0;
  let withView = 0;
  notes.push(API_KEY
    ? `Deep-checking by market cap until ${deepLimit} tokens have a Base DEX view (max ${maxAttempts} attempts; raise DEEP_LIMIT to check more of the universe).`
    : `Deep-checking by market cap until ${deepLimit} tokens have a Base DEX view (max ${maxAttempts} attempts; keyless pacing makes full-universe checks slow — raise DEEP_LIMIT with an API key).`);
  for (const rec of universe) {
    rec.source = 'live';
    if (withView >= deepLimit || attempts >= maxAttempts) { rec.dex = undefined; continue; }
    attempts += 1;
    rec.dex = await fetchDexView(rec, notes);
    if (rec.dex) withView += 1;
  }
  notes.push(`Deep-check result: ${withView} of ${attempts} attempted tokens have a live Base DEX view.`);
  return { records: universe, mode: 'live', notes };
}

module.exports = { scanStocks, loadSampleStocks, fetchDexView, config: { hasKey: Boolean(API_KEY), plan: API_PLAN || 'keyless', base: BASE_URL, chainId: 8453 } };
