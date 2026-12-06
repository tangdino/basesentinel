'use strict';
/**
 * BaseSentinel agent loop.
 *
 * One cycle = discover universe (CoinGecko categories + Base contracts) -> fetch the Base
 * DEX view for the top tokens -> dislocation engine -> briefs for the most dislocated ->
 * monitor diff -> alerts. Every cycle writes a human-readable decision entry to
 * logs/agent.jsonl.
 *
 * CLI:
 *   node src/agent.js                        # one live cycle
 *   node src/agent.js --cycles 3 --interval 300
 *   node src/agent.js --sample --cycles 2 --shock
 *       --sample  force the bundled sample dataset (offline demo)
 *       --shock   from cycle 2 on, feed a SIMULATED shock: the DEX price of two
 *                 deep-checked tokens currently inside the threshold is moved
 *                 (-6% / +4.5%) and their DEX volume cut 55%, so the shock visibly
 *                 crosses the threshold and proves the alert path offline. Always labelled
 *                 "simulated" in logs, alerts and the UI. Never mixed into real data silently.
 */
const { scanStocks, loadSampleStocks, config } = require('./coingecko');
const { analyzeAll, THRESHOLD_PCT } = require('./dislocation');
const { saveBrief } = require('./briefs');
const { diffAndAlert, logAgentCycle, loadState } = require('./monitor');

const latest = { stocks: [], mode: 'none', notes: [], fetchedAt: null, briefs: [], cycle: 0, simulated: false };

function applySimulatedShock(records) {
  const withDex = records.filter((r) => r.dex && r.dex.dexPriceUsd);
  // Prefer tokens currently INSIDE the threshold, so the shock demonstrably crosses it
  // (DISLOCATION_DETECTED); fall back to the largest tokens when all are already out.
  const inside = withDex.filter((r) => Math.abs(((r.dex.dexPriceUsd - r.aggPriceUsd) / r.aggPriceUsd) * 100) < THRESHOLD_PCT);
  const targets = (inside.length >= 2 ? inside : [...inside, ...withDex.filter((r) => !inside.includes(r))]).slice(0, 2);
  const moves = [-6, 4.5]; // % moves applied to the DEX price of targets[0], targets[1]
  const shocked = records.map((r) => (r.dex ? { ...r, dex: { ...r.dex } } : r));
  const desc = [];
  targets.forEach((t, i) => {
    const s = shocked.find((r) => r.coinId === t.coinId);
    if (!s) return;
    const before = s.dex.dexPriceUsd;
    s.dex.dexPriceUsd = Math.round(before * (1 + moves[i] / 100) * 1e6) / 1e6;
    if (s.dex.dexVolume24hUsd) s.dex.dexVolume24hUsd = Math.round(s.dex.dexVolume24hUsd * 0.45); // -55% activity
    desc.push(`${s.symbol} DEX $${before.toFixed(2)} -> $${s.dex.dexPriceUsd.toFixed(2)} (${moves[i]}%)`);
  });
  return { records: shocked, desc };
}

async function runCycle({ briefTopN = 3, forceSample = false, shock = false } = {}) {
  latest.cycle += 1;
  const cycleNo = latest.cycle;
  const decisions = [];
  let records, mode, notes;
  if (forceSample) {
    records = loadSampleStocks().map((r) => ({ ...r, dex: r.dex ? { ...r.dex } : r.dex }));
    mode = 'sample';
    notes = ['Sample mode forced (offline/demo run).'];
    decisions.push('Data source: bundled SAMPLE dataset (forced) — no live API call made.');
  } else {
    ({ records, mode, notes } = await scanStocks({ deepLimit: Number(process.env.DEEP_LIMIT || 24) }));
    decisions.push(mode === 'live'
      ? `Data source: CoinGecko API live (plan=${config.plan}).`
      : 'Data source: live API unreachable, fell back to bundled SAMPLE dataset.');
  }
  for (const n of notes) decisions.push(`Scanner note: ${n}`);

  let simulated = false;
  if (shock) {
    const out = applySimulatedShock(records);
    records = out.records;
    simulated = true;
    decisions.push(`SIMULATED SHOCK applied (${out.desc.join('; ')}; DEX volume -55%) to exercise the alert path. This is a simulation, not market data.`);
  }

  const fetchedAt = new Date().toISOString();
  const analyzed = analyzeAll(records);
  const checked = analyzed.filter((r) => r.dislocationPct !== null);
  const stale = checked.filter((r) => r.status === 'STALE_QUOTE');
  const liveChecked = checked.filter((r) => r.status !== 'STALE_QUOTE');
  const dislocated = checked.filter((r) => r.status === 'DISLOCATED');
  decisions.push(`Universe: ${records.length} tokenized stocks on Base; deep-checked ${checked.length} with a Base DEX view; ${dislocated.length} beyond the ${THRESHOLD_PCT}% dislocation threshold.`);
  if (stale.length) {
    decisions.push(`Excluded ${stale.length} stale quote(s) (deepest Base DEX market traded < $1,000 in 24h, so the quoted price is not live): ${stale.map((t) => t.symbol).join(', ')}.`);
  }
  if (liveChecked.length) {
    decisions.push(`Most dislocated: ${liveChecked.slice(0, 3).map((t) => `${t.symbol} ${t.dislocationPct > 0 ? '+' : ''}${t.dislocationPct}%`).join(', ')}.`);
  }

  const briefs = [];
  for (const t of dislocated.slice(0, briefTopN)) {
    const { file } = saveBrief(t, fetchedAt);
    briefs.push({ symbol: t.symbol, coinId: t.coinId, dislocationPct: t.dislocationPct, file: file.split('/').pop() });
  }
  decisions.push(briefs.length
    ? `Wrote ${briefs.length} dislocation briefs (top dislocated) into archive/briefs/.`
    : 'No token beyond threshold — no new dislocation briefs this cycle.');

  const { alerts } = diffAndAlert(analyzed, { simulated });
  if (alerts.length) {
    for (const a of alerts) decisions.push(`ALERT ${a.type} ${a.symbol}: ${a.evidence}`);
  } else {
    decisions.push('Monitor: no threshold crossings or liquidity events against the previous snapshot.');
  }

  Object.assign(latest, { stocks: analyzed, mode, notes, fetchedAt, briefs, simulated });
  const entry = { cycle: cycleNo, mode, simulated, universe: records.length, checked: checked.length, dislocated: dislocated.length, alerts: alerts.length, decisions };
  logAgentCycle(entry);
  return { ...entry, alerts, briefs };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const cycles = Number(get('--cycles', '1'));
  const interval = Number(get('--interval', '0'));
  const forceSample = args.includes('--sample');
  const shock = args.includes('--shock');
  (async () => {
    for (let i = 0; i < cycles; i++) {
      const r = await runCycle({ forceSample, shock: shock && i > 0 });
      console.log(`[cycle ${r.cycle}] mode=${r.mode} universe=${r.universe} checked=${r.checked} dislocated=${r.dislocated} alerts=${Array.isArray(r.alerts) ? r.alerts.length : r.alerts}`);
      for (const d of r.decisions) console.log(`  - ${d}`);
      if (i < cycles - 1 && interval > 0) await sleep(interval * 1000);
    }
  })().catch((e) => { console.error('Agent failed:', e); process.exit(1); });
}

module.exports = { runCycle, latest };
