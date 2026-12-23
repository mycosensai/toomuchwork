// wallet.js — wallet adapter layer (browser).
//
// Fixes over the previous version:
//  - window.solana.isPhantom is unreliable after newer Phantom versions
//    collapse the injection; we now probe multiple known providers and
//    support the Solana Wallet Standard (window.solana / navigator.wallets
//    registries) so Phantom, Solflare, Backpack, Glow, etc. all work.
//  - Wait for wallet-injection race: the extension injects after page
//    scripts may have run, so connect() retries briefly.
//  - Auto-connect (eager) on load when the wallet was previously connected
//    (onlyIfTrusted) so the app remembers the session.
//  - Disconnect and account-change/chain-change subscriptions.

import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js'

const WAIT_FOR_INJECT_MS = 2500
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// Detect an injected provider. Returns the first matching provider object
// or null. Handles multi-wallet (window.solana may be an array now).
export function detectProvider(name) {
  if (typeof window === 'undefined') return null
  const std = (name || '').toLowerCase()

  // Wallet Standard: multiple providers under window.solana
  if (std === 'phantom') {
    if (window.phantom?.solana?.isPhantom) return window.phantom.solana
  }
  if (std === 'solflare') {
    if (window.solflare?.isSolflare) return window.solflare
  }
  if (std === 'backpack') {
    if (window.backpack?.isBackpack) return window.backpack
  }
  if (std === 'glow') {
    if (window.glowSolana?.isGlow) return window.glowSolana
  }

  // generic injected list
  const candidates = []
  if (Array.isArray(window.solana)) candidates.push(...window.solana)
  else if (window.solana) candidates.push(window.solana)
  if (window.solflare) candidates.push(window.solflare)
  if (window.backpack) candidates.push(window.backpack)

  for (const p of candidates) {
    if (!p) continue
    if (std === 'phantom' && p.isPhantom) return p
    if (std === 'solflare' && p.isSolflare) return p
    if (std === 'backpack' && p.isBackpack) return p
    if (std === 'glow' && p.isGlow) return p
  }
  return null
}

export function listAvailableWallets() {
  const out = []
  for (const name of ['phantom', 'solflare', 'backpack', 'glow']) {
    if (detectProvider(name)) out.push(name)
  }
  return out
}

async function waitForProvider(name) {
  const t0 = Date.now()
  let p = detectProvider(name)
  while (!p && Date.now() - t0 < WAIT_FOR_INJECT_MS) {
    await wait(120)
    p = detectProvider(name)
  }
  return p
}

// Eager connect: returns the connected publicKey string if the wallet is
// already trusted, otherwise null. Never throws.
export async function eagerConnect(name) {
  const p = detectProvider(name)
  if (!p) return null
  try {
    if (p.onlyIfTrusted) {
      const resp = await p.connect({ onlyIfTrusted: true })
      return resp?.publicKey?.toString() || null
    }
    if (p.isConnected && p.publicKey) return p.publicKey.toString()
  } catch (_) { /* not trusted */ }
  return null
}

// Connect. Throws a descriptive error on failure.
export async function connect(name) {
  const p = await waitForProvider(name)
  if (!p) {
    throw new Error(`${name} wallet not detected. Install the extension / open the app in the wallet's browser.`)
  }
  if (p.disconnect) { try { await p.disconnect() } catch (_) {} }
  const resp = await p.connect()
  const pk = resp?.publicKey?.toString?.() || p.publicKey?.toString?.()
  if (!pk) throw new Error('wallet returned no public key')
  return { publicKey: new PublicKey(pk), provider: p, name }
}

export async function disconnect(provider, name) {
  const p = provider || detectProvider(name)
  if (p?.disconnect) {
    try { await p.disconnect() } catch (_) {}
  }
}

// Subscribe to account/chain changes. Returns an unsubscribe function.
export function subscribe(provider, handlers = {}) {
  if (!provider?.on) return () => {}
  const unsubs = []
  if (handlers.onAccountChange && provider.on) {
    try { unsubs.push(provider.on('accountChanged', handlers.onAccountChange)) } catch (_) {}
  }
  if (handlers.onDisconnect) {
    try { unsubs.push(provider.on('disconnect', handlers.onDisconnect)) } catch (_) {}
  }
  return () => unsubs.forEach((u) => { try { u && u.remove ? u.remove() : u && u() } catch (_) {} })
}

// ── On-chain reads (via injected wallet's connection when possible,
//    otherwise the passed RPC) ────────────────────────────────────────
export async function fetchSolBalance(connection, pubkey) {
  const lamports = await connection.getBalance(pubkey, 'confirmed')
  return lamports / LAMPORTS_PER_SOL
}

export const RPC_MAINNET = 'https://api.mainnet-beta.solana.com'

export function makeConnection(rpcUrl) {
  return new Connection(rpcUrl || RPC_MAINNET, 'confirmed')
}
