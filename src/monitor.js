'use strict';
/**
 * BaseSentinel monitor: dislocation / liquidity change detection between consecutive scans.
 *
 * The snapshot keeps every deep-checked token (keyed by CoinGecko coin id). On each new
 * scan the monitor diffs against the previous snapshot and appends alerts to
 * logs/alerts.jsonl (the agent's decision log):
 *   DISLOCATION_DETECTED  |dislocation| is beyond the 1.5% threshold and was not last scan
 *   DISLOCATION_WIDENED   already dislocated, and |dislocation| grew by >= 1.0 pt
 *   DISLOCATION_CLOSED    was dislocated last scan, back inside the threshold now
 *   LIQUIDITY_DROP        true pool reserve (Onchain view) fell >= 30%
 *   DEX_ACTIVITY_DROP     keyless proxy: deepest DEX market 24h volume fell >= 50%
 *                         (used only when no reserve figure exists — named honestly,
 *                          it is an activity drop, not a measured liquidity drop)
 *   NEW_ENTRY             token deep-checked for the first time after the first scan
 * Every alert carries before/after evidence. Simulated-shock alerts are flagged
 * `simulated: true` end-to-end.
 */
const fs = require('fs');
const path = require('path');
const { THRESHOLD_PCT } = require('./dislocation');

const ROOT = path.join(__dirname, '..');
const STATE_FILE = path.join(ROOT, 'data', 'state.json');
const ALERTS_FILE = path.join(ROOT, 'logs', 'alerts.jsonl');
const AGENT_LOG_FILE = path.join(ROOT, 'logs', 'agent.jsonl');

const WIDEN_PTS = 1.0;
const LIQUIDITY_DROP_PCT = -30;
const DEX_ACTIVITY_DROP_PCT = -50;

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch (_) { return { snapshot: {}, lastScan: null }; }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function appendJsonl(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + '\n');
}

function readJsonl(file, limit = 100) {
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map((l) => JSON.parse(l)).reverse();
  } catch (_) { return []; }
}

const pctChange = (from, to) => (from === null || from === undefined || !from || to === null || to === undefined ? null : ((to - from) / Math.abs(from)) * 100);
const fmtUsd = (v) => (v === null || v === undefined ? 'n/a' : '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }));
const fmtPct = (v) => (v === null || v === undefined ? 'n/a' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

/** Diff the new analyzed set against the stored snapshot. Returns { alerts } and persists state + alerts. */
function diffAndAlert(analyzed, { simulated = false } = {}) {
  const state = loadState();
  const prev = state.snapshot || {};
  const hadPrev = Object.keys(prev).length > 0;
  const now = new Date().toISOString();
  const alerts = [];
  const checked = analyzed.filter((r) => r.dex !== undefined);

  for (const t of checked) {
    const p = prev[t.coinId];
    const base = { at: now, symbol: t.symbol, coinId: t.coinId, simulated };
    if (!p) {
      if (hadPrev && t.dex) { // only announce tokens that actually produced a DEX view
        alerts.push({
          ...base, type: 'NEW_ENTRY', severity: 'info',
          evidence: `Deep-checked for the first time: aggregated $${t.aggPriceUsd ?? 'n/a'}, Base DEX $${t.dex.dexPriceUsd ?? 'n/a'}, dislocation ${fmtPct(t.dislocationPct)}.${t.status === 'STALE_QUOTE' ? ' Quote flagged STALE (deepest Base DEX market 24h volume under $1,000) — not treated as a live dislocation.' : ''}`,
        });
      }
      continue;
    }
    const wasOut = p.status ? p.status === 'DISLOCATED'
      : p.dislocationPct !== null && Math.abs(p.dislocationPct) >= THRESHOLD_PCT;
    const isOut = t.status === 'DISLOCATED';
    if (isOut && !wasOut) {
      alerts.push({
        ...base, type: 'DISLOCATION_DETECTED', severity: 'high',
        evidence: `|Dislocation| crossed the ${THRESHOLD_PCT}% threshold: ${fmtPct(p.dislocationPct)} -> ${fmtPct(t.dislocationPct)}. Aggregated $${p.aggPriceUsd} -> $${t.aggPriceUsd}; Base DEX $${p.dexPriceUsd} -> $${t.dex ? t.dex.dexPriceUsd : 'n/a'} (${t.dex ? t.dex.dexName : 'no DEX view'}).`,
      });
    } else if (isOut && wasOut && Math.abs(t.dislocationPct) - Math.abs(p.dislocationPct) >= WIDEN_PTS) {
      alerts.push({
        ...base, type: 'DISLOCATION_WIDENED', severity: 'high',
        evidence: `Dislocation widened ${fmtPct(p.dislocationPct)} -> ${fmtPct(t.dislocationPct)} (aggregated $${t.aggPriceUsd}, Base DEX $${t.dex ? t.dex.dexPriceUsd : 'n/a'}).`,
      });
    } else if (!isOut && wasOut) {
      alerts.push({
        ...base, type: 'DISLOCATION_CLOSED', severity: 'info',
        evidence: `Dislocation closed: ${fmtPct(p.dislocationPct)} -> ${fmtPct(t.dislocationPct)} (back inside the ${THRESHOLD_PCT}% threshold).`,
      });
    }
    // Liquidity: prefer the true reserve when the Onchain view provided one on both scans.
    const liqPct = p.liquidityUsd !== null && p.liquidityUsd !== undefined && t.dex
      ? pctChange(p.liquidityUsd, t.dex.liquidityUsd) : null;
    if (liqPct !== null && liqPct <= LIQUIDITY_DROP_PCT) {
      alerts.push({
        ...base, type: 'LIQUIDITY_DROP', severity: 'high',
        evidence: `Pool reserve fell ${liqPct.toFixed(1)}% (${fmtUsd(p.liquidityUsd)} -> ${fmtUsd(t.dex.liquidityUsd)}) since ${p.at}.`,
      });
    } else if (liqPct === null) {
      // Compare like-for-like: only when the deepest DEX venue is the same on both scans —
      // a venue switch changes the volume figure without any real activity change.
      const sameVenue = t.dex && p.dexName && t.dex.dexName === p.dexName;
      const actPct = sameVenue ? pctChange(p.dexVolume24hUsd, t.dex.dexVolume24hUsd) : null;
      if (actPct !== null && actPct <= DEX_ACTIVITY_DROP_PCT) {
        alerts.push({
          ...base, type: 'DEX_ACTIVITY_DROP', severity: 'medium',
          evidence: `Deepest-DEX (${t.dex.dexName}) 24h volume fell ${actPct.toFixed(1)}% (${fmtUsd(p.dexVolume24hUsd)} -> ${fmtUsd(t.dex.dexVolume24hUsd)}) since ${p.at}. (Activity proxy — no pool-reserve figure available for this market.)`,
        });
      }
    }
  }

  const snapshot = {};
  for (const t of checked) {
    snapshot[t.coinId] = {
      at: now, symbol: t.symbol, status: t.status, aggPriceUsd: t.aggPriceUsd,
      dexPriceUsd: t.dex ? t.dex.dexPriceUsd : null,
      dexName: t.dex ? t.dex.dexName : null,
      dislocationPct: t.dislocationPct,
      liquidityUsd: t.dex ? t.dex.liquidityUsd : null,
      dexVolume24hUsd: t.dex ? t.dex.dexVolume24hUsd : null,
    };
  }
  state.snapshot = snapshot;
  state.lastScan = now;
  saveState(state);

  for (const a of alerts) appendJsonl(ALERTS_FILE, a);
  return { alerts };
}

function logAgentCycle(entry) {
  appendJsonl(AGENT_LOG_FILE, { at: new Date().toISOString(), ...entry });
}

module.exports = { diffAndAlert, logAgentCycle, loadState, readJsonl, ALERTS_FILE, AGENT_LOG_FILE };
