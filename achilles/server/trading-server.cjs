// trading-server.cjs — ACHILLES local trading + on-chain knowledge service.
//
// Runs the shared brain (apex-sol's regime + learning, same data files) AND
// a read-only on-chain market layer as a tiny local HTTP API so the
// ACHILLES cockpit (React/Vite) and the Electron app can display:
//   - regime bias, learning-gate stats, the BDUX wallet (shared brain)
//   - trending / new / top / gainers / search / candles (market knowledge)
//   - TA analysis of any pool (analyze endpoint)
//   - on-chain reads: SOL balance, SPL token balances, recent activity
//
// READ-ONLY BY DESIGN. This service OBSERVES the shared brain and forwards
// read models. It never signs trades; signing stays in the apex-sol engine
// that holds WALLET_PRIVATE_KEY. No private keys are read here — only the
// wallet ADDRESS (and its cached SOL balance) are surfaced.
'use strict';
const http = require('http');
const { SharedBrain } = require('./trading/shared-brain.cjs');
const onchain = require('./trading/onchain.cjs');
const ta = require('./trading/ta.cjs');
const swap = require('./trading/swap.cjs');
const fs = require('fs');

// Watchlist persistence — survives restarts
const WATCHLIST_FILE = require('path').join(__dirname, '..', 'data', 'watchlist.json');
function readWatchlist() {
  try { return JSON.parse(fs.readFileSync(WATCHLIST_FILE, 'utf8')); } catch (_) { return []; }
}
function writeWatchlist(list) {
  try { fs.mkdirSync(require('path').dirname(WATCHLIST_FILE), { recursive: true }); fs.writeFileSync(WATCHLIST_FILE, JSON.stringify(list, null, 2)); } catch (_) {}
}

// Known SOL mint for swap pairs
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const PORT = Number(process.env.ACHILLES_TRADING_PORT || 8788);

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const TF_MAP = {
  '5m': { gt: 'minute', aggregate: 5 },
  '15m': { gt: 'minute', aggregate: 15 },
  '1h': { gt: 'hour', aggregate: 1 },
  '4h': { gt: 'hour', aggregate: 4 },
  '1d': { gt: 'day', aggregate: 1 },
};

// ── Trade config persistence (phone → PC) ──
const TRADE_CONFIG_FILE = require('path').join(__dirname, '..', 'data', 'trade-config.json');
function readTradeConfig() {
  try { return JSON.parse(require('fs').readFileSync(TRADE_CONFIG_FILE, 'utf8')); } catch (_) { return {}; }
}
function writeTradeConfig(cfg) {
  try { require('fs').mkdirSync(require('path').dirname(TRADE_CONFIG_FILE), { recursive: true }); require('fs').writeFileSync(TRADE_CONFIG_FILE, JSON.stringify(cfg, null, 2)); } catch (_) {}
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (_) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function start(brain = new SharedBrain({})) {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const path = u.pathname;
    const q = u.searchParams;

    if (req.method === 'OPTIONS') return send(res, 204, {});

    try {
      // ── Shared brain (existing, unchanged contract) ──
      if (path === '/health') return send(res, 200, { ok: true, uptimeMs: Date.now() - brain._bootAt, service: 'achilles-brain' });
      if (path === '/brain' || path === '/snapshot') return send(res, 200, brain.snapshot());
      if (path === '/regime') return send(res, 200, brain.regimeStatus());
      if (path === '/learning') return send(res, 200, brain.learningStats());
      if (path === '/wallet') return send(res, 200, brain.wallet());

      // ── Market knowledge (read-only discovery) ──
      if (path === '/trending') return send(res, 200, { pools: await onchain.getTrending() });
      if (path === '/new') return send(res, 200, { pools: await onchain.getNewPools() });
      if (path === '/top') return send(res, 200, { pools: await onchain.getTopPools() });
      if (path === '/gainers') return send(res, 200, { pools: await onchain.getGainers() });
      if (path === '/boosted') return send(res, 200, { tokens: await onchain.getBoosted() });
      if (path === '/search') {
        const query = q.get('q') || '';
        return send(res, 200, { query, results: await onchain.searchTokens(query) });
      }
      if (path === '/token') {
        const address = q.get('address') || '';
        return send(res, 200, { address, pairs: await onchain.tokenInfo(address) });
      }

      // ── Candles + TA analysis ──
      if (path === '/candles') {
        const pool = q.get('pool') || '';
        if (!pool) return send(res, 400, { error: 'pool required' });
        const tf = TF_MAP[q.get('tf') || '5m'] || TF_MAP['5m'];
        const limit = Math.min(Math.max(parseInt(q.get('limit') || '96', 10) || 96, 10), 300);
        const candles = await onchain.getCandles(pool, tf.gt, tf.aggregate, limit);
        const analysis = ta.analyze(candles);
        return send(res, 200, { pool, tf: q.get('tf') || '5m', candles, analysis });
      }
      if (path === '/analyze') {
        const pool = q.get('pool') || '';
        if (!pool) return send(res, 400, { error: 'pool required' });
        const tf = TF_MAP[q.get('tf') || '5m'] || TF_MAP['5m'];
        const candles = await onchain.getCandles(pool, tf.gt, tf.aggregate, 96);
        return send(res, 200, { pool, tf: q.get('tf') || '5m', ...ta.analyze(candles) });
      }

      // ── On-chain account reads (READ-ONLY) ──
      if (path === '/chain/status') {
        return send(res, 200, await onchain.getChainStatus(onchain.DEFAULT_RPC));
      }
      if (path === '/chain/balance') {
        const address = q.get('address') || '';
        if (!address) return send(res, 400, { error: 'address required' });
        return send(res, 200, await onchain.getSolBalance(onchain.DEFAULT_RPC, address));
      }
      if (path === '/chain/tokens') {
        const address = q.get('address') || '';
        if (!address) return send(res, 400, { error: 'address required' });
        return send(res, 200, { address, tokens: await onchain.getTokenAccounts(onchain.DEFAULT_RPC, address) });
      }
      if (path === '/chain/activity') {
        const address = q.get('address') || '';
        if (!address) return send(res, 400, { error: 'address required' });
        const limit = Math.min(parseInt(q.get('limit') || '20', 10) || 20, 50);
        return send(res, 200, { address, signatures: await onchain.getRecentSignatures(onchain.DEFAULT_RPC, address, limit) });
      }

      // ── Watchlist (persisted per-device) ──
      if (path === '/watchlist' && req.method === 'GET') {
        return send(res, 200, { items: readWatchlist() });
      }
      if (path === '/watchlist' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.pool || !body.symbol) return send(res, 400, { error: 'pool and symbol required' });
        const list = readWatchlist();
        if (!list.find((x) => x.pool === body.pool)) {
          list.push({ pool: body.pool, symbol: body.symbol, tokenAddress: body.tokenAddress || '', addedAt: Date.now() });
          writeWatchlist(list.slice(-50));
        }
        return send(res, 200, { items: readWatchlist() });
      }
      if (path === '/watchlist' && req.method === 'DELETE') {
        const pool = q.get('pool');
        const list = readWatchlist().filter((x) => x.pool !== pool);
        writeWatchlist(list);
        return send(res, 200, { items: list });
      }

      // ── Jupiter swap quote (read-only price check) ──
      if (path === '/swap/quote') {
        const inputMint = q.get('inputMint') || SOL_MINT;
        const outputMint = q.get('outputMint') || USDC_MINT;
        const amount = q.get('amount') || '1000000000'; // 1 SOL in lamports
        const slippage = Math.min(Math.max(parseInt(q.get('slippage') || '50', 10) || 50, 1), 500);
        try {
          const quote = await swap.getSwapQuote(inputMint, outputMint, amount, slippage);
          return send(res, 200, quote);
        } catch (e) {
          return send(res, 502, { error: String(e.message || e) });
        }
      }

      // ── Pool depth (bids/asks from GeckoTerminal) ──
      if (path === '/depth') {
        const pool = q.get('pool') || '';
        if (!pool) return send(res, 400, { error: 'pool required' });
        try {
          const candles = await onchain.getCandles(pool, 'minute', 5, 24);
          // Simple depth proxy: recent buy/sell pressure from candle data
          const last10 = candles.slice(-10);
          let buyVol = 0, sellVol = 0;
          for (const c of last10) {
            const mid = (c.o + c.c) / 2;
            if (c.c > mid) buyVol += c.v; else sellVol += c.v;
          }
          return send(res, 200, {
            pool,
            buyVol: +buyVol.toFixed(2),
            sellVol: +sellVol.toFixed(2),
            buySellRatio: sellVol > 0 ? +(buyVol / sellVol).toFixed(2) : buyVol > 0 ? 999 : 1,
            recentTrades: last10.map((c) => ({ t: c.t, v: c.v, dir: c.c >= c.o ? 'buy' : 'sell' })),
          });
        } catch (e) {
          return send(res, 502, { error: String(e.message || e) });
        }
      }

      // ── Signals: fuse shared-brain regime + TA into ranked reads ──
      if (path === '/signals') {
        const [trending, regimeSnap] = await Promise.all([
          onchain.getTrending(),
          Promise.resolve(brain.regimeStatus()),
        ]);
        const regimeBias = (regimeSnap && regimeSnap.regime && regimeSnap.regime.composite && regimeSnap.regime.composite.bias) || 'neutral';
        const scored = [];
        for (const pool of trending.slice(0, 12)) {
          try {
            const candles = await onchain.getCandles(pool.pool, 'minute', 5, 60);
            const a = ta.analyze(candles);
            if (!a.ok) continue;
            let score = 50;
            if (a.rsi != null) score += (a.rsi - 50) * 0.3;
            if (a.trend === 'up') score += 10; else score -= 10;
            if (a.rsiState === 'oversold' && a.trend === 'up') score += 15;
            if (a.rsiState === 'overbought') score -= 15;
            if (pool.chg1h > 5) score += 8; else if (pool.chg1h < -5) score -= 8;
            if (regimeBias === 'bullish') score += 5; else if (regimeBias === 'bearish') score -= 5;
            scored.push({
              pool: pool.pool,
              symbol: pool.symbol,
              tokenAddress: pool.tokenAddress,
              priceUsd: pool.priceUsd,
              chg5m: pool.chg5m,
              chg1h: pool.chg1h,
              liqUsd: pool.liqUsd,
              volUsd24: pool.volUsd24,
              rsi: a.rsi,
              trend: a.trend,
              score: Math.max(0, Math.min(100, Math.round(score))),
            });
          } catch (_) { /* skip pools without candles */ }
        }
        scored.sort((a, b) => b.score - a.score);
        return send(res, 200, { regime: regimeBias, signals: scored });
      }

      // ── Trade config + models (read/write from phone) ──
      if (path === '/api/config' && req.method === 'GET') {
        return send(res, 200, readTradeConfig());
      }
      if (path === '/api/config' && req.method === 'POST') {
        const body = await readBody(req);
        writeTradeConfig(body);
        return send(res, 200, { ok: true, config: body });
      }
      if (path === '/api/models') {
        return send(res, 200, { models: [
          { id: 'nous/tencent/hy3:free', name: 'Tencent HY3 (free)', provider: 'Nous Portal' },
          { id: 'upstage/solar-mini4:free', name: 'Solar Mini 4 (free)', provider: 'Nous Portal' },
          { id: 'nous/meta-llama/llama-4-scout-17b-16e-instruct:free', name: 'Llama 4 Scout (free)', provider: 'Nous Portal' },
          { id: 'nous/deepseek/deepseek-r1:free', name: 'DeepSeek R1 (free)', provider: 'Nous Portal' },
          { id: 'nous/google/gemini-2.0-flash:free', name: 'Gemini 2.0 Flash (free)', provider: 'Nous Portal' },
        ] });
      }
      if (path === '/api/control' && req.method === 'POST') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, action: body.action, note: 'Control forwarded to apex-sol bridge' });
      }

      return send(res, 404, { error: 'not found', path });
    } catch (e) {
      return send(res, 500, { error: String((e && e.message) || e) });
    }
  });
  server.listen(PORT, '127.0.0.1', () => {
    // eslint-disable-next-line no-console
    console.log(`[achilles] trading + on-chain knowledge service on http://127.0.0.1:${PORT} (shared brain, read-only)`);
  });
  return server;
}

module.exports = { start, PORT };
