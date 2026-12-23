// market.js — read-only Solana market data engine (browser).
// Sources: DexScreener (search/pairs), GeckoTerminal (trending pools + OHLCV).
// No API keys. Caches aggressively; degrades gracefully offline.

const DS = 'https://api.dexscreener.com'
const GT = 'https://api.geckoterminal.com/api/v2/networks/solana'
const CACHE_TTL = 10_000

const cache = new Map()
const inflight = new Map()

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.t < ttlMs) return hit.v
  if (inflight.has(key)) return inflight.get(key)
  const p = fn().then(
    (v) => { cache.set(key, { t: Date.now(), v }); inflight.delete(key); return v },
    (e) => { inflight.delete(key); throw e },
  )
  inflight.set(key, p)
  return p
}

async function getJSON(url, timeoutMs = 9000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }

// ── Trending / gainers (GeckoTerminal) ──────────────────────────────
export async function getTrendingPools() {
  return cached('trending', CACHE_TTL, async () => {
    const j = await getJSON(`${GT}/trending_pools?page=1`)
    return (j?.data || []).slice(0, 40).map(normPool)
  })
}

export async function getTopPools() {
  return cached('top', CACHE_TTL, async () => {
    const j = await getJSON(`${GT}/pools?page=1`)
    return (j?.data || []).slice(0, 40).map(normPool)
  })
}

export async function getNewPools() {
  return cached('new', CACHE_TTL, async () => {
    const j = await getJSON(`${GT}/new_pools?page=1`)
    return (j?.data || []).slice(0, 30).map(normPool)
  })
}

function normPool(n) {
  const a = n.attributes || {}
  const rel = n.relationships?.base_token?.data?.id || ''
  return {
    pool: a.address || n.id,
    symbol: a.name || '?',
    tokenAddress: rel.startsWith('solana_') ? rel.slice(7) : '',
    priceUsd: num(a.base_token_price_usd),
    chg5m: num(a.price_change_percentage?.m5),
    chg1h: num(a.price_change_percentage?.h1),
    chg24h: num(a.price_change_percentage?.h24),
    volUsd24: num(a.volume_usd?.h24),
    volUsd1: num(a.volume_usd?.h1),
    liqUsd: num(a.reserve_in_usd),
    mcapUsd: num(a.market_cap_usd || a.fdv_usd),
    fdvUsd: num(a.fdv_usd),
    buys24: num(a.transactions?.h24?.buys),
    sells24: num(a.transactions?.h24?.sells),
    createdAt: a.pool_created_at,
  }
}

// ── Search (DexScreener) ────────────────────────────────────────────
export async function searchTokens(query) {
  const q = String(query || '').trim()
  if (!q) return []
  return cached(`search:${q.toLowerCase()}`, CACHE_TTL, async () => {
    const j = await getJSON(`${DS}/latest/dex/search?q=${encodeURIComponent(q)}`)
    return (j?.pairs || [])
      .filter((p) => p.chainId === 'solana')
      .slice(0, 30)
      .map(normDsPair)
  })
}

function normDsPair(p) {
  return {
    pool: p.pairAddress,
    symbol: `${p.baseToken?.symbol || '?'}/SOL`,
    baseSymbol: p.baseToken?.symbol || '?',
    tokenAddress: p.baseToken?.address || '',
    dex: p.dexId,
    priceUsd: num(p.priceUsd),
    chg5m: num(p.priceChange?.m5),
    chg1h: num(p.priceChange?.h1),
    chg24h: num(p.priceChange?.h24),
    volUsd24: num(p.volume?.h24),
    liqUsd: num(p.liquidity?.usd),
    mcapUsd: num(p.marketCap || p.fdv),
    buys24: num(p.txns?.h24?.buys),
    sells24: num(p.txns?.h24?.sells),
  }
}

// ── OHLCV candles (GeckoTerminal) ───────────────────────────────────
// timeframe: 'minute' (5m candles via aggregate=5) | 'hour' | 'day'
export async function getCandles(pool, timeframe = '5m', limit = 96) {
  const key = `candles:${pool}:${timeframe}:${limit}`
  const ttl = timeframe === 'minute' ? 30_000 : 120_000
  return cached(key, ttl, async () => {
    const j = await getJSON(`${GT}/pools/${pool}/ohlcv/${timeframe}?aggregate=${timeframe === 'minute' ? 5 : 1}&limit=${limit}`)
    const list = j?.data?.attributes?.ohlcv_list || []
    // API returns newest-first; flip to oldest-first for charting.
    return list
      .map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v }))
      .sort((a, b) => a.t - b.t)
  })
}

export const TIMEFRAMES = [
  { id: '5m', gt: 'minute', label: '5m' },
  { id: '15m', gt: 'minute', label: '15m', aggregate: 15 },
  { id: '1h', gt: 'hour', label: '1H' },
  { id: '4h', gt: 'hour', label: '4H', aggregate: 4 },
  { id: '1d', gt: 'day', label: '1D' },
]

export async function getCandlesTf(pool, tfId, limit = 96) {
  const tf = TIMEFRAMES.find((t) => t.id === tfId) || TIMEFRAMES[0]
  const key = `candles:${pool}:${tfId}:${limit}`
  return cached(key, tf.gt === 'minute' ? 30_000 : 120_000, async () => {
    const agg = tf.aggregate || (tf.gt === 'minute' ? 5 : 1)
    const j = await getJSON(`${GT}/pools/${pool}/ohlcv/${tf.gt}?aggregate=${agg}&limit=${limit}`)
    const list = j?.data?.attributes?.ohlcv_list || []
    return list
      .map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v }))
      .sort((a, b) => a.t - b.t)
  })
}

// ── Trending keyword map (DexScreener token profiles, ranked) ───────
export async function getBoostedTokens() {
  return cached('boosted', 30_000, async () => {
    const j = await getJSON(`${DS}/token-boosts/latest/v1`).catch(() => ({}))
    return (Array.isArray(j) ? j : []).filter((t) => t.chainId === 'solana').slice(0, 25)
  })
}
