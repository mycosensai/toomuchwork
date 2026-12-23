// onchain.cjs — read-only on-chain knowledge layer for the ACHILLES
// shared-brain service (Node, CommonJS, zero deps).
//
// Responsibilities:
//  1. Trending / new / top pool discovery (GeckoTerminal + DexScreener).
//  2. OHLCV candles for any pool.
//  3. On-chain account reads (SOL balance, SPL token balances) via RPC.
//  4. Token metadata via DexScreener pairs.
// Everything here is READ-ONLY. No keys, no signing, no sends.
'use strict';

const http = require('http');
const https = require('https');

const GT_BASE = 'https://api.geckoterminal.com/api/v2/networks/solana';
const DS_BASE = 'https://api.dexscreener.com';
const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';
const CACHE_TTL_MS = 12_000;
const REQ_TIMEOUT_MS = 9000;

const cache = new Map();
const inflight = new Map();

function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return Promise.resolve(hit.v);
  if (inflight.has(key)) return inflight.get(key);
  const p = fn()
    .then((v) => { cache.set(key, { t: Date.now(), v }); inflight.delete(key); return v; })
    .catch((e) => { inflight.delete(key); throw e; });
  inflight.set(key, p);
  return p;
}

function getJSON(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: REQ_TIMEOUT_MS, headers: { 'Accept': 'application/json', 'User-Agent': 'achilles-brain/1.0' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 4e6) req.destroy(new Error('response too large')); });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error(`bad JSON from ${url}`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`timeout ${url}`)));
    req.on('error', reject);
  });
}

function rpc(rpcUrl, method, params) {
  const url = new URL(rpcUrl);
  const body = JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params: params || [] });
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      { method: 'POST', timeout: REQ_TIMEOUT_MS, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          try {
            const j = JSON.parse(data);
            if (j.error) return reject(new Error(j.error.message || 'rpc error'));
            resolve(j.result);
          } catch (e) { reject(new Error(`rpc parse fail: ${data.slice(0, 120)}`)); }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('rpc timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d };

// ── Pool normalization (GeckoTerminal) ──────────────────────────────
function normPool(n) {
  const a = n.attributes || {};
  const rel = (n.relationships && n.relationships.base_token && n.relationships.base_token.data && n.relationships.base_token.data.id) || '';
  return {
    pool: a.address || n.id,
    name: a.name || '?',
    symbol: (a.name || '?').split('/')[0].trim(),
    tokenAddress: rel.startsWith('solana_') ? rel.slice(7) : '',
    priceUsd: num(a.base_token_price_usd),
    chg5m: num(a.price_change_percentage && a.price_change_percentage.m5),
    chg1h: num(a.price_change_percentage && a.price_change_percentage.h1),
    chg24h: num(a.price_change_percentage && a.price_change_percentage.h24),
    volUsd24: num(a.volume_usd && a.volume_usd.h24),
    volUsd1: num(a.volume_usd && a.volume_usd.h1),
    liqUsd: num(a.reserve_in_usd),
    mcapUsd: num(a.market_cap_usd || a.fdv_usd),
    fdvUsd: num(a.fdv_usd),
    buys24: num(a.transactions && a.transactions.h24 && a.transactions.h24.buys),
    sells24: num(a.transactions && a.transactions.h24 && a.transactions.h24.sells),
    poolCreatedAt: a.pool_created_at || null,
  };
}

async function getTrendingPools() {
  return cached('trending', CACHE_TTL_MS, async () => {
    const j = await getJSON(`${GT_BASE}/trending_pools?page=1`);
    return (j?.data || []).slice(0, 40).map(normPool);
  });
}

async function getTopPools() {
  return cached('top', CACHE_TTL_MS, async () => {
    const j = await getJSON(`${GT_BASE}/pools?page=1`);
    return (j?.data || []).slice(0, 40).map(normPool);
  });
}

async function getNewPools() {
  return cached('new', CACHE_TTL_MS, async () => {
    const j = await getJSON(`${GT_BASE}/new_pools?page=1`);
    return (j?.data || []).slice(0, 30).map(normPool);
  });
}

async function getGainers() {
  // /pools?sort= triggers GeckoTerminal 429 rate limits; reuse the cached
  // /pools fetch and sort client-side by 24h change instead.
  const pools = await getTopPools();
  return [...pools].sort((a, b) => (b.chg24h || 0) - (a.chg24h || 0)).slice(0, 30);
}

function searchTokens(query) {
  const q = String(query || '').trim();
  if (!q) return Promise.resolve([]);
  return cached(`search:${q.toLowerCase()}`, CACHE_TTL_MS, async () => {
    const j = await getJSON(`${DS_BASE}/latest/dex/search?q=${encodeURIComponent(q)}`);
    return (j && j.pairs || []).filter((p) => p.chainId === 'solana').slice(0, 30).map((p) => ({
      pool: p.pairAddress,
      name: `${p.baseToken && p.baseToken.symbol || '?'}/SOL`,
      symbol: (p.baseToken && p.baseToken.symbol) || '?',
      tokenAddress: (p.baseToken && p.baseToken.address) || '',
      dex: p.dexId,
      priceUsd: num(p.priceUsd),
      chg5m: num(p.priceChange && p.priceChange.m5),
      chg1h: num(p.priceChange && p.priceChange.h1),
      chg24h: num(p.priceChange && p.priceChange.h24),
      volUsd24: num(p.volume && p.volume.h24),
      liqUsd: num(p.liquidity && p.liquidity.usd),
      mcapUsd: num(p.marketCap || p.fdv),
      buys24: num(p.txns && p.txns.h24 && p.txns.h24.buys),
      sells24: num(p.txns && p.txns.h24 && p.txns.h24.sells),
    }));
  });
}

function tokenInfo(address) {
  if (!address) return Promise.resolve([]);
  return cached(`token:${address}`, CACHE_TTL_MS, async () => {
    const j = await getJSON(`${DS_BASE}/latest/dex/tokens/${address}`);
    return (j && j.pairs || []).filter((p) => p.chainId === 'solana').slice(0, 10).map((p) => ({
      dex: p.dexId,
      pool: p.pairAddress,
      quote: p.quoteToken && p.quoteToken.symbol,
      priceUsd: num(p.priceUsd),
      liqUsd: num(p.liquidity && p.liquidity.usd),
      volUsd24: num(p.volume && p.volume.h24),
      chg5m: num(p.priceChange && p.priceChange.m5),
      chg1h: num(p.priceChange && p.priceChange.h1),
      chg24h: num(p.priceChange && p.priceChange.h24),
      mcapUsd: num(p.marketCap || p.fdv),
      fdvUsd: num(p.fdv),
      createdAt: p.pairCreatedAt || null,
    }));
  });
}

// timeframe: 'minute'|'hour'|'day', aggregate multiplies
function getCandles(pool, timeframe = 'minute', aggregate = 5, limit = 96) {
  const key = `candles:${pool}:${timeframe}:${aggregate}:${limit}`;
  const ttl = timeframe === 'minute' ? 30_000 : 120_000;
  return cached(key, ttl, async () => {
    const j = await getJSON(`${GT_BASE}/pools/${encodeURIComponent(pool)}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}`);
    const list = (j && j.data && j.data.attributes && j.data.attributes.ohlcv_list) || [];
    return list
      .map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v }))
      .sort((a, b) => a.t - b.t);
  });
}

const getBoosted = () => cached('boosted', 30_000, async () => {
  try {
    const j = await getJSON(`${DS_BASE}/token-boosts/latest/v1`);
    return (Array.isArray(j) ? j : []).filter((t) => t.chainId === 'solana').slice(0, 25);
  } catch (_) { return []; }
});

// ── On-chain reads ──────────────────────────────────────────────────
async function getSolBalance(rpcUrl, address) {
  const res = await rpc(rpcUrl || DEFAULT_RPC, 'getBalance', [address, { commitment: 'confirmed' }]);
  return { address, lamports: res && res.value != null ? res.value : 0, sol: (res && res.value != null ? res.value : 0) / 1e9 };
}

// SPL + Token-2022 balances in one call. Returns [{mint, amount, decimals, uiAmount}]
async function getTokenAccounts(rpcUrl, owner) {
  const url = rpcUrl || DEFAULT_RPC;
  const TOKEN_PROG = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const TOKEN22_PROG = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const out = [];
  for (const prog of [TOKEN_PROG, TOKEN22_PROG]) {
    let res;
    try {
      res = await rpc(url, 'getTokenAccountsByOwner', [
        owner,
        { programId: prog },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      ]);
    } catch (_) { continue; }
    for (const acc of (res && res.value) || []) {
      const info = acc.account && acc.account.data && acc.account.data.parsed && acc.account.data.parsed.info;
      if (!info) continue;
      const ta = info.tokenAmount || {};
      out.push({
        mint: info.mint,
        amount: ta.amount || '0',
        decimals: ta.decimals || 0,
        uiAmount: ta.uiAmount || 0,
      });
    }
  }
  return out.filter((t) => Number(t.uiAmount) > 0);
}

// Recent signatures (last N) — "listen to on-chain activity" for an account.
async function getRecentSignatures(rpcUrl, address, limit = 20) {
  const res = await rpc(rpcUrl || DEFAULT_RPC, 'getSignaturesForAddress', [address, { limit }]);
  return (res || []).map((s) => ({
    signature: s.signature,
    slot: s.slot,
    blockTime: s.blockTime ? s.blockTime * 1000 : null,
    err: s.err != null,
    memo: s.memo || null,
  }));
}

// Slot / health — proves the RPC is live.
async function getChainStatus(rpcUrl) {
  const url = rpcUrl || DEFAULT_RPC;
  try {
    const [slot, version] = await Promise.all([
      rpc(url, 'getSlot', [{ commitment: 'confirmed' }]),
      rpc(url, 'getVersion', []),
    ]);
    return { ok: true, slot, version: version && version['solana-core'] };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

module.exports = {
  getTrending: getTrendingPools,
  getTrendingPools,
  getTopPools,
  getNewPools,
  getGainers,
  searchTokens,
  tokenInfo,
  getCandles,
  getBoosted,
  getSolBalance,
  getTokenAccounts,
  getRecentSignatures,
  getChainStatus,
  DEFAULT_RPC,
};
