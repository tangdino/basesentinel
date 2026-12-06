'use strict';
/**
 * BaseSentinel dashboard server (Node stdlib http only — zero dependencies).
 *
 *   npm start            -> http://localhost:4324
 *
 * On boot it runs one agent cycle so the dashboard has data immediately, then serves:
 *   GET  /                  single-page dashboard
 *   GET  /api/status        mode (live/sample), plan, last fetch time, cycle count
 *   GET  /api/stocks        latest analyzed tokenized stocks (both prices + dislocation)
 *   GET  /api/briefs        archived brief list; /api/briefs/<file> returns one brief (markdown)
 *   GET  /api/alerts        alert/decision log entries
 *   GET  /api/agentlog      agent cycle log entries
 *   POST /api/scan          run a cycle now  (query: sample=1, shock=1)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { runCycle, latest } = require('./agent');
const { listBriefs, readBrief } = require('./briefs');
const { readJsonl, ALERTS_FILE, AGENT_LOG_FILE, loadState } = require('./monitor');
const { config } = require('./coingecko');

const PORT = Number(process.env.PORT || 4324);
const INDEX = path.join(__dirname, '..', 'public', 'index.html');
let scanning = false;

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function doScan(opts) {
  if (scanning) return { busy: true };
  scanning = true;
  try { return await runCycle(opts); }
  finally { scanning = false; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/') return send(res, 200, fs.readFileSync(INDEX), 'text/html; charset=utf-8');
    if (url.pathname === '/api/status') {
      const state = loadState();
      return send(res, 200, {
        mode: latest.mode, simulated: Boolean(latest.simulated), plan: config.plan, hasKey: config.hasKey,
        chain: 'base', chainId: config.chainId,
        fetchedAt: latest.fetchedAt, cycle: latest.cycle, stocks: latest.stocks.length,
        checked: latest.stocks.filter((s) => s.dislocationPct !== null && s.dislocationPct !== undefined).length,
        dislocated: latest.stocks.filter((s) => s.status === 'DISLOCATED').length,
        lastScan: state.lastScan, scanning,
      });
    }
    if (url.pathname === '/api/stocks') return send(res, 200, { mode: latest.mode, fetchedAt: latest.fetchedAt, stocks: latest.stocks });
    if (url.pathname === '/api/briefs') return send(res, 200, listBriefs().map((b) => ({ id: b.id })));
    if (url.pathname.startsWith('/api/briefs/')) {
      const md = readBrief(decodeURIComponent(url.pathname.slice('/api/briefs/'.length)));
      return md ? send(res, 200, md, 'text/plain; charset=utf-8') : send(res, 404, { error: 'brief not found' });
    }
    if (url.pathname === '/api/alerts') return send(res, 200, readJsonl(ALERTS_FILE, 100));
    if (url.pathname === '/api/agentlog') return send(res, 200, readJsonl(AGENT_LOG_FILE, 50));
    if (url.pathname === '/api/scan' && req.method === 'POST') {
      const result = await doScan({ forceSample: url.searchParams.get('sample') === '1', shock: url.searchParams.get('shock') === '1' });
      return send(res, 200, result || { busy: true });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, 500, { error: String(e && e.message || e) });
  }
});

server.listen(PORT, async () => {
  console.log(`BaseSentinel dashboard: http://localhost:${PORT}  (built on Base, chain id 8453 · Data by CoinGecko API)`);
  try {
    const r = await doScan({});
    console.log(`Initial cycle: mode=${r.mode} universe=${r.universe} checked=${r.checked} dislocated=${r.dislocated} alerts=${Array.isArray(r.alerts) ? r.alerts.length : r.alerts}`);
  } catch (e) {
    console.error('Initial scan failed:', e.message);
  }
});
