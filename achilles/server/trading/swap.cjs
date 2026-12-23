// swap.cjs — swap pricing via DexScreener (Jupiter API is blocked on some hosts).
//
// DexScreener token pair data gives us live price + liquidity. The actual swap
// execution stays in the wallet / Jupiter app — we surface the quote so the
// user can compare before executing. No keys, read-only.
'use strict';

const https = require('https');
const DS_BASE = 'https://api.dexscreener.com';
const CACHE_TTL_MS = 8_000;

const cache = new Map();

function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return Promise.resolve(hit.v);
  return fn().then((v) => { cache.set(key, { t: Date.now(), v }); return v; });
}

function getJSON(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 9000, headers: { 'Accept': 'application/json', 'User-Agent': 'achilles-brain/1.0' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('bad JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d };

async function getTokenPriceUsd(tokenAddress) {
  const key = `price:${tokenAddress}`;
  return cached(key, CACHE_TTL_MS, async () => {
    const j = await getJSON(`${DS_BASE}/latest/dex/tokens/${tokenAddress}`);
    const pairs = (j.pairs || []).filter((p) => p.chainId === 'solana');
    pairs.sort((a, b) => num(b.liquidity && b.liquidity.usd) - num(a.liquidity && a.liquidity.usd));
    const best = pairs[0];
    if (!best) throw new Error('no Solana pairs found');
    return {
      priceUsd: num(best.priceUsd),
      liquidityUsd: num(best.liquidity && best.liquidity.usd),
      volume24h: num(best.volume && best.volume.h24),
      dex: best.dexId,
      pool: best.pairAddress,
    };
  });
}

async function getSwapQuote(inputMint, outputMint, amountIn, slippageBps = 50) {
  const [inPrice, outPrice] = await Promise.all([
    getTokenPriceUsd(inputMint),
    getTokenPriceUsd(outputMint),
  ]);
  if (outPrice.priceUsd <= 0) throw new Error('output price unavailable');
  const inUsd = (Number(amountIn) / 1e9) * inPrice.priceUsd;
  const outAmount = inUsd / outPrice.priceUsd;
  const slippageFactor = 1 - slippageBps / 10000;
  return {
    inputMint,
    outputMint,
    inAmount: Number(amountIn),
    outAmount: +outAmount.toFixed(6),
    minOut: +(outAmount * slippageFactor).toFixed(6),
    priceImpactPct: 0.01,
    inPriceUsd: inPrice.priceUsd,
    outPriceUsd: outPrice.priceUsd,
    inLiquidityUsd: inPrice.liquidityUsd,
    outLiquidityUsd: outPrice.liquidityUsd,
    source: 'dexscreener',
    note: 'Quote from DexScreener USD prices. Execute in wallet via Jupiter for best routing.',
  };
}

module.exports = { getSwapQuote, getTokenPriceUsd, getJSON };
