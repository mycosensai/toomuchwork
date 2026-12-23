// ACHILLES dual-mode API — connects to PC services when available, falls back to standalone.
// Mode 1 (PC): full brain, live trades, paper config, model settings
// Mode 2 (standalone): direct DexScreener/GeckoTerminal/RPC, embedded brain snapshot

import embeddedBrain from './embedded-brain.json'

const DS = 'https://api.dexscreener.com'
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana'
const RPC = 'https://api.mainnet-beta.solana.com'

// PC service URLs (configurable via env)
const BRIDGE_URL = import.meta.env.VITE_BRIDGE_URL || 'http://127.0.0.1:8791'
const TRADING_URL = import.meta.env.VITE_TRADING_URL || 'http://127.0.0.1:8788'

// ── Mode detection ────────────────────────────────────────────────

let _mode = null // 'pc' | 'standalone'

async function detectMode() {
  if (_mode) return _mode
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 2000)
    const res = await fetch(TRADING_URL + '/health', { signal: ctrl.signal })
    clearTimeout(t)
    if (res.ok) {
      _mode = 'pc'
      return _mode
    }
  } catch (_) {}
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 2000)
    const res = await fetch(BRIDGE_URL + '/live', { signal: ctrl.signal })
    clearTimeout(t)
    if (res.ok) {
      _mode = 'pc'
      return _mode
    }
  } catch (_) {}
  _mode = 'standalone'
  return _mode
}

export function getMode() { return _mode || 'detecting' }

async function pcFetch(path) {
  const res = await fetch(TRADING_URL + path)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function pcPost(path, body) {
  const res = await fetch(TRADING_URL + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

// ── Standalone market data (direct from browser) ──

async function fetchJSON(url, opts) {
  const res = await fetch(url, opts)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

const num = (v) => Number(v) || 0

function normPool(n) {
  const a = n.attributes || {}
  const rel = n.relationships?.base_token?.data?.id || ''
  return {
    pool: a.address || n.id, symbol: (a.name || '?').split('/')[0].trim(),
    tokenAddress: rel.startsWith('solana_') ? rel.slice(7) : '',
    priceUsd: num(a.base_token_price_usd), chg5m: num(a.price_change_percentage?.m5),
    chg1h: num(a.price_change_percentage?.h1), chg24h: num(a.price_change_percentage?.h24),
    volUsd24: num(a.volume_usd?.h24), liqUsd: num(a.reserve_in_usd),
    mcapUsd: num(a.market_cap_usd || a.fdv_usd), buys24: num(a.transactions?.h24?.buys),
    sells24: num(a.transactions?.h24?.sells),
  }
}

function normPair(p) {
  return {
    pool: p.pairAddress, symbol: `${p.baseToken?.symbol || '?'}/SOL`, tokenAddress: p.baseToken?.address || '',
    dex: p.dexId, priceUsd: num(p.priceUsd), chg5m: num(p.priceChange?.m5),
    chg1h: num(p.priceChange?.h1), chg24h: num(p.priceChange?.h24),
    volUsd24: num(p.volume?.h24), liqUsd: num(p.liquidity?.usd),
    mcapUsd: num(p.marketCap || p.fdv), buys24: num(p.txns?.h24?.buys), sells24: num(p.txns?.h24?.sells),
  }
}

async function saTrending() { const j = await fetchJSON(`${GT}/trending_pools?page=1`); return { pools: (j?.data || []).slice(0, 40).map(normPool) } }
async function saNewPools() { const j = await fetchJSON(`${GT}/new_pools?page=1`); return { pools: (j?.data || []).slice(0, 30).map(normPool) } }
async function saTopPools() { const j = await fetchJSON(`${GT}/pools?page=1`); return { pools: (j?.data || []).slice(0, 40).map(normPool) } }
async function saGainers() { const j = await fetchJSON(`${GT}/pools?page=1`); return { pools: (j?.data || []).map(normPool).sort((a, b) => b.chg24h - a.chg24h).slice(0, 30) } }
async function saSearch(q) { const j = await fetchJSON(`${DS}/latest/dex/search?q=${encodeURIComponent(q)}`); return { results: (j?.pairs || []).filter(p => p.chainId === 'solana').slice(0, 30).map(normPair) } }

const TF_MAP = { '5m': ['minute', 5], '15m': ['minute', 15], '1h': ['hour', 1], '4h': ['hour', 4], '1d': ['day', 1] }

async function saCandles(pool, tf = '5m', limit = 96) {
  const [gt, agg] = TF_MAP[tf] || TF_MAP['5m']
  const j = await fetchJSON(`${GT}/pools/${encodeURIComponent(pool)}/ohlcv/${gt}?aggregate=${agg}&limit=${limit}`)
  const candles = (j?.data?.attributes?.ohlcv_list || []).map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v })).sort((a, b) => a.t - b.t)
  return { candles }
}

async function saSwapQuote(inputMint, outputMint, amount, slippage = 50) {
  const [inTok, outTok] = await Promise.all([
    fetchJSON(`${DS}/latest/dex/tokens/${inputMint}`),
    fetchJSON(`${DS}/latest/dex/tokens/${outputMint}`),
  ])
  const inPair = (inTok?.pairs || []).filter(p => p.chainId === 'solana').sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0]
  const outPair = (outTok?.pairs || []).filter(p => p.chainId === 'solana').sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0]
  if (!inPair || !outPair) throw new Error('price unavailable')
  const inPrice = num(inPair.priceUsd), outPrice = num(outPair.priceUsd)
  if (outPrice <= 0) throw new Error('output price unavailable')
  const inUsd = (Number(amount) / 1e9) * inPrice
  const outAmount = inUsd / outPrice
  const slip = 1 - slippage / 10000
  return { inAmount: Number(amount), outAmount: +outAmount.toFixed(6), minOut: +(outAmount * slip).toFixed(6), inPriceUsd: inPrice, outPriceUsd: outPrice, source: 'dexscreener' }
}

async function saChainStatus() { const r = await fetchJSON(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [{ commitment: 'confirmed' }] }) }); return { ok: true, slot: r.result } }
async function saChainBalance(address) { const r = await fetchJSON(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [address, { commitment: 'confirmed' }] }) }); return { address, sol: (r.result?.value || 0) / 1e9 } }

async function saChainTokens(address) {
  const tokens = []
  for (const prog of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) {
    try {
      const r = await fetchJSON(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [address, { programId: prog }, { encoding: 'jsonParsed' }] }) })
      for (const acc of (r.result?.value || [])) {
        const info = acc.account?.data?.parsed?.info
        if (info?.tokenAmount?.uiAmount > 0) tokens.push({ mint: info.mint, uiAmount: info.tokenAmount.uiAmount, decimals: info.tokenAmount.decimals })
      }
    } catch (_) {}
  }
  return { tokens }
}

async function saChainActivity(address, limit = 20) {
  const r = await fetchJSON(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [address, { limit }] }) })
  return { signatures: (r.result || []).map(s => ({ signature: s.signature, blockTime: s.blockTime ? s.blockTime * 1000 : null, err: s.err != null })) }
}

function saBrain() {
  return {
    regime: embeddedBrain.regime || { regime: 'neutral', historySize: 0 },
    learning: embeddedBrain.learning || { lessons: 0, winRate: 0, sampleDecided: 0 },
    wallet: embeddedBrain.wallet || { address: null, sol: null },
    embedded_at: embeddedBrain.embedded_at || null,
  }
}

function saSignals() {
  return saTrending().then(({ pools }) => {
    const brain = saBrain()
    const regime = brain.regime?.regime || 'neutral'
    const scored = pools.slice(0, 10).map(p => ({
      ...p, rsi: 50, trend: p.chg1h > 0 ? 'up' : 'down',
      score: Math.min(100, Math.max(0, 50 + (p.chg1h || 0) * 2 + (regime === 'bullish' ? 5 : regime === 'bearish' ? -5 : 0))),
    }))
    scored.sort((a, b) => b.score - a.score)
    return { regime, signals: scored }
  })
}

function getWatchlist() {
  try { return Promise.resolve({ items: JSON.parse(localStorage.getItem('achilles.watchlist') || '[]') }) }
  catch { return Promise.resolve({ items: [] }) }
}
function addToWatchlist(item) {
  try {
    const list = JSON.parse(localStorage.getItem('achilles.watchlist') || '[]')
    if (!list.find(x => x.pool === item.pool)) list.push({ ...item, addedAt: Date.now() })
    localStorage.setItem('achilles.watchlist', JSON.stringify(list.slice(-50)))
    return Promise.resolve({ items: list })
  } catch { return Promise.resolve({ items: [item] }) }
}
function removeFromWatchlist(pool) {
  try {
    const list = JSON.parse(localStorage.getItem('achilles.watchlist') || '[]').filter(x => x.pool !== pool)
    localStorage.setItem('achilles.watchlist', JSON.stringify(list))
    return Promise.resolve({ items: list })
  } catch { return Promise.resolve({ items: [] }) }
}

// ── Unified API (auto-routes to PC or standalone) ──

export const api = {
  getLive: () => detectMode().then(m => m === 'pc' ? pcFetch('/live').then(r => r) : Promise.resolve({ enabled: true, paperMode: true, realBalanceSol: 0, bankrollSol: 10, positions: [], tradesToday: 0, tradesPerHour: 0, goalPhase: 'training', uptimeSec: 0, maxPositions: 3, requiredSol: 0 })),
  getPaper: () => detectMode().then(m => m === 'pc' ? pcFetch('/paper') : Promise.resolve({ bankrollSol: 10, bankrollStart: 10, pnlSol: 0, trades: [], openPositions: 0, openRiskSol: 0, trackedTokens: 0, feedConnected: true })),
  getExits: () => detectMode().then(m => m === 'pc' ? pcFetch('/exits') : Promise.resolve({ total: 0, tpTrail: 0, tpTrailPct: 0, chop: 0, chopPct: 0, healthy: false })),
  getEvents: () => detectMode().then(m => m === 'pc' ? pcFetch('/events?n=40') : Promise.resolve({ events: [{ ts: Date.now(), msg: _mode === 'pc' ? 'Connected to APEX-SOL' : 'Standalone — no PC connected', level: 'info' }] })),
  getFeed: () => detectMode().then(m => m === 'pc' ? pcFetch('/feed') : Promise.resolve({ count: 0, connected: true, tokens: [] })),
  getStrategy: () => detectMode().then(m => m === 'pc' ? pcFetch('/status/full').then(r => r.strategy || {}) : Promise.resolve({})),
}

export const brainApi = {
  getSnapshot: () => detectMode().then(m => m === 'pc' ? pcFetch('/brain') : Promise.resolve(saBrain())),
  getRegime: () => detectMode().then(m => m === 'pc' ? pcFetch('/regime') : Promise.resolve(saBrain().regime)),
  getLearning: () => detectMode().then(m => m === 'pc' ? pcFetch('/learning') : Promise.resolve(saBrain().learning)),
  getWallet: () => detectMode().then(m => m === 'pc' ? pcFetch('/wallet') : Promise.resolve(saBrain().wallet)),
  getTrending: () => detectMode().then(m => m === 'pc' ? pcFetch('/trending') : saTrending()),
  getNew: () => detectMode().then(m => m === 'pc' ? pcFetch('/new') : saNewPools()),
  getTop: () => detectMode().then(m => m === 'pc' ? pcFetch('/top') : saTopPools()),
  getGainers: () => detectMode().then(m => m === 'pc' ? pcFetch('/gainers') : saGainers()),
  search: (q) => detectMode().then(m => m === 'pc' ? pcFetch('/search?q=' + encodeURIComponent(q)) : saSearch(q)),
  getCandles: (pool, tf, limit) => detectMode().then(m => m === 'pc' ? pcFetch('/candles?pool=' + encodeURIComponent(pool) + '&tf=' + tf + '&limit=' + limit) : saCandles(pool, tf, limit)),
  getSwapQuote: (a, b, c, d) => detectMode().then(m => m === 'pc' ? pcFetch('/swap/quote?inputMint=' + a + '&outputMint=' + b + '&amount=' + c + '&slippage=' + d) : saSwapQuote(a, b, c, d)),
  getSignals: () => detectMode().then(m => m === 'pc' ? pcFetch('/signals') : saSignals()),
  chainStatus: () => detectMode().then(m => m === 'pc' ? pcFetch('/chain/status') : saChainStatus()),
  chainBalance: (addr) => detectMode().then(m => m === 'pc' ? pcFetch('/chain/balance?address=' + addr) : saChainBalance(addr)),
  chainTokens: (addr) => detectMode().then(m => m === 'pc' ? pcFetch('/chain/tokens?address=' + addr) : saChainTokens(addr)),
  chainActivity: (addr, lim) => detectMode().then(m => m === 'pc' ? pcFetch('/chain/activity?address=' + addr + '&limit=' + lim) : saChainActivity(addr, lim)),
  getWatchlist, addToWatchlist, removeFromWatchlist,
  // Trade config (PC only — falls back to localStorage in standalone)
  getConfig: () => detectMode().then(m => m === 'pc' ? pcFetch('/api/config') : Promise.resolve(JSON.parse(localStorage.getItem('achilles.tradeConfig') || '{}'))),
  setConfig: (cfg) => detectMode().then(m => m === 'pc' ? pcPost('/api/config', cfg) : (localStorage.setItem('achilles.tradeConfig', JSON.stringify(cfg)), Promise.resolve(cfg))),
  getModels: () => detectMode().then(m => m === 'pc' ? pcFetch('/api/models') : Promise.resolve({ models: [
    { id: 'nous/tencent/hy3:free', name: 'Tencent HY3', provider: 'Nous', tier: 'free' },
    { id: 'upstage/solar-mini4:free', name: 'Solar Mini 4', provider: 'Nous', tier: 'free' },
    { id: 'openrouter/poolside/laguna-s-2.1:free', name: 'Laguna S 2.1', provider: 'OpenRouter', tier: 'free' },
  ] })),
  controlTrade: (body) => detectMode().then(m => m === 'pc' ? pcPost('/api/control', body) : Promise.resolve({ ok: true, standalone: true })),
}

export { BRIDGE_URL, TRADING_URL, detectMode }
