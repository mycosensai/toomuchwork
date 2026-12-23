// ACHILLES — Unified Trading + Wallet + Buyback + Market Command Center
// Gold/obsidian cyberpunk UI with Roman coin branding.
//
// Surfaces:
//   overview   — live trading + shared brain + buyback protocol status
//   charts     — TradingView-style candlesticks + indicators + TA readout
//   market     — trending / new / top / gainers / search (click → chart)
//   signals    — regime-fused signal ranking (shared brain + TA)
//   analytics  — full measurement/math toolkit + position sizing
//   agents     — fleet control with HUMAN-IN-THE-LOOP autonomy gates
//   strategies — strategy enable/disable
//   live       — live wallet + positions + exit health + event feed
//   buyback    — Token-2022 buyback & burn (wallet-signed, real txs)
//   launchpad  — token creation (wallet-signed, real txs)
//   wallet     — connect wallet + SOL + SPL holdings + on-chain activity
//   feed       — apex-sol token universe
//   paperconfig — paper training config
//   settings   — app settings
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { api, brainApi, detectMode } from './api'
import PaperConfig from './PaperConfig'
import { Connection, PublicKey } from '@solana/web3.js'
import * as walletLib from './wallet'
import * as protocol from './protocol'
import * as ta from './ta'
import CandlestickChart from './CandlestickChart'
import LineChart, { IndicatorPanel } from './LineChart'
import TokenTable from './TokenTable'
import { PnlValue, Stat, Loading, SectionTitle, formatSol, formatTime, truncateAddress } from './ui.jsx'

// ═══════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════

const WALLET_TYPES = ['phantom', 'solflare', 'backpack', 'glow']

const TRADING_AGENTS = [
  { id: 'whbAccumulation', name: 'WHB Accumulation', desc: 'Smart accumulation strategy for high-value wallets', status: 'active' },
  { id: 'senpiMarketPulse', name: 'Senpi Market Pulse', desc: 'Real-time market sentiment analysis and signal generation', status: 'active' },
  { id: 'paperLab', name: 'Paper Lab', desc: 'Paper trading sandbox — no real funds at risk', status: 'active' },
  { id: 'exitHealth', name: 'Exit Health', desc: 'Monitors exit health and TP/SL ratios', status: 'active' },
  { id: 'tokenUniverse', name: 'Token Universe', desc: 'Tracks and scores all tokens in the trading universe', status: 'active' },
  { id: 'fleetConsensus', name: 'Fleet Consensus', desc: '14-agent fleet agreement scoring', status: 'active' },
  { id: 'regimeDetector', name: 'Regime Detector', desc: 'Detects market regime (bull/bear/sideways) per lib/core/regime.js', status: 'active' },
  { id: 'goalPlanner', name: 'Goal Planner', desc: '$10→$100→$1k→$10k ladder with phase+expectancy gates', status: 'active' },
]

const TRADING_STRATEGIES_DATA = [
  { id: 'midcapMomentum', name: 'Midcap Momentum', desc: 'ATHENA STRATEGY_PROFILE — midcap momentum oscillator', status: 'active' },
  { id: 'buybackBurn', name: 'Buyback & Burn', desc: 'Token-2022 protocol — buyback, burn, stake', status: 'inactive' },
  { id: 'smartMoney', name: 'Smart Money Mirror', desc: 'Track and copy whale positions', status: 'inactive' },
  { id: 'memeSniper', name: 'Meme Sniper', desc: 'Pump.fun sniper with Jito bundles', status: 'inactive' },
  { id: 'swingTrader', name: 'Swing Trader', desc: 'Multi-day swing with logbook tracking', status: 'inactive' },
]

// Human-in-the-loop autonomy ladder — every agent action passes a gate.
const AUTONOMY_LEVELS = {
  observe: { label: 'OBSERVE', desc: 'Agent analyzes only — never proposes a trade', color: '#8a8a9a' },
  suggest: { label: 'SUGGEST', desc: 'Agent queues a proposed trade for human approval', color: '#4dd0e1' },
  approve: { label: 'APPROVE', desc: 'Agent stages the tx — one tap executes via wallet', color: '#ffb300' },
  auto:    { label: 'AUTO',    desc: 'Agent executes within hard limits — no prompt', color: '#3ddc97' },
}

const TIMEFRAME_BUTTONS = ['5m', '15m', '1h', '4h', '1d']

// ═══════════════════════════════════════════════════════════════
// POLLING HOOK — with cancellation, proper cleanup
// ═══════════════════════════════════════════════════════════════

function usePolling(fn, interval = 3000) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const fnRef = useRef(fn)
  fnRef.current = fn

  useEffect(() => {
    let cancelled = false
    let timer
    const tick = async () => {
      try {
        const d = await fnRef.current()
        if (!cancelled) { setData(d); setError(null) }
      } catch (e) {
        if (!cancelled) setError(e.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    tick()
    timer = setInterval(tick, interval)
    return () => { cancelled = true; clearInterval(timer) }
  }, [interval])

  return { data, error, loading }
}

// ═══════════════════════════════════════════════════════════════
// SWAP PANEL — Jupiter-style quote + wallet execution
// ═══════════════════════════════════════════════════════════════

const SOL_MINT = 'So11111111111111111111111111111111111111112'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const POPCAT_MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr'
const WIF_MINT = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm'
const ORCA_MINT = 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiw9QemQRD317B'

const POPULAR_TOKENS = [
  { mint: SOL_MINT, symbol: 'SOL', name: 'Solana', decimals: 9 },
  { mint: USDC_MINT, symbol: 'USDC', name: 'USD Coin', decimals: 6 },
  { mint: BONK_MINT, symbol: 'BONK', name: 'Bonk', decimals: 5 },
  { mint: JUP_MINT, symbol: 'JUP', name: 'Jupiter', decimals: 6 },
  { mint: POPCAT_MINT, symbol: 'POPCAT', name: 'Popcat', decimals: 9 },
  { mint: WIF_MINT, symbol: 'WIF', name: 'dogwifhat', decimals: 6 },
  { mint: ORCA_MINT, symbol: 'ORCA', name: 'Orca', decimals: 6 },
]

function SwapPanel({ wallet, walletProvider }) {
  const [fromMint, setFromMint] = useState(SOL_MINT)
  const [toMint, setToMint] = useState(BONK_MINT)
  const [amountSol, setAmountSol] = useState('0.1')
  const [slippage, setSlippage] = useState(50)
  const [quote, setQuote] = useState(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [swapMsg, setSwapMsg] = useState('')
  const [swapping, setSwapping] = useState(false)

  const fetchQuote = useCallback(async () => {
    setQuoteLoading(true)
    setQuote(null)
    try {
      const fromToken = POPULAR_TOKENS.find((t) => t.mint === fromMint)
      const decimals = fromToken?.decimals || 9
      const amountLamports = BigInt(Math.round(Number(amountSol) * 10 ** decimals))
      const q = await brainApi.swapQuote(fromMint, toMint, amountLamports.toString(), slippage)
      setQuote(q)
    } catch (e) {
      setSwapMsg(`Quote failed: ${e.message}`)
    } finally {
      setQuoteLoading(false)
    }
  }, [fromMint, toMint, amountSol, slippage])

  const executeSwap = useCallback(async () => {
    if (!wallet) { setSwapMsg('Connect wallet first', 'err'); return }
    if (!quote) { setSwapMsg('Get a quote first', 'err'); return }
    setSwapping(true)
    setSwapMsg('Opening Jupiter in your wallet to execute…')
    try {
      // Open Jupiter with the swap params — user confirms in their wallet
      const fromToken = POPULAR_TOKENS.find((t) => t.mint === fromMint)
      const decimals = fromToken?.decimals || 9
      const params = new URLSearchParams({
        inputMint: fromMint,
        outputMint: toMint,
        amount: BigInt(Math.round(Number(amountSol) * 10 ** decimals)).toString(),
        slippageBps: String(slippage),
      })
      window.open(`https://jup.ag/swap/${fromMint}/${toMint}?${params}`, '_blank')
      setSwapMsg('Jupiter opened in a new tab. Confirm the swap there — your wallet signs the tx.')
    } catch (e) {
      setSwapMsg(`Swap error: ${e.message}`)
    } finally {
      setSwapping(false)
    }
  }, [wallet, quote, fromMint, toMint, amountSol, slippage])

  return (
    <>
      <section className="card">
        <SectionTitle icon="🔄" title="Swap (Jupiter Routing)" />
        <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 16 }}>
          Get a live price quote, then execute via Jupiter in your wallet. Your wallet always signs — the app never holds keys.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
          <div>
            <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>FROM</label>
            <select value={fromMint} onChange={(e) => setFromMint(e.target.value)} style={{ width: '100%' }}>
              {POPULAR_TOKENS.map((t) => (
                <option key={t.mint} value={t.mint}>{t.symbol} — {t.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>TO</label>
            <select value={toMint} onChange={(e) => setToMint(e.target.value)} style={{ width: '100%' }}>
              {POPULAR_TOKENS.map((t) => (
                <option key={t.mint} value={t.mint}>{t.symbol} — {t.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>AMOUNT ({POPULAR_TOKENS.find((t) => t.mint === fromMint)?.symbol || 'TOKEN'})</label>
            <input type="number" step="0.01" min="0.001" value={amountSol} onChange={(e) => setAmountSol(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>SLIPPAGE (BPS)</label>
            <input type="number" step="10" min="10" max="500" value={slippage} onChange={(e) => setSlippage(Number(e.target.value))} />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <button className="btn btn-gold" disabled={quoteLoading} onClick={fetchQuote}>
            {quoteLoading ? 'Quoting…' : 'Get Quote'}
          </button>
          <button className="btn btn-obsidian" disabled={!quote || swapping} onClick={executeSwap}>
            {swapping ? '…' : 'Execute via Jupiter'}
          </button>
        </div>
        {quote && (
          <div className="grid" style={{ marginBottom: 12 }}>
            <Stat label="Rate" value={`1 SOL = ${quote.outAmount?.toFixed(4)}`} hint={`USD $${quote.outPriceUsd?.toFixed(4)}`} />
            <Stat label="Min Out" value={quote.minOut?.toFixed(4)} hint={`slippage ${slippage}bps`} />
            <Stat label="Liquidity" value={`$${(quote.outLiquidityUsd / 1e6).toFixed(1)}M`} hint={quote.source} />
          </div>
        )}
        {swapMsg && (
          <pre style={{ fontSize: 12, color: swapMsg.startsWith('Quote failed') || swapMsg.startsWith('Swap error') ? 'var(--red)' : 'var(--green)', whiteSpace: 'pre-wrap' }}>{swapMsg}</pre>
        )}
      </section>
    </>
  )
}

// ═══════════════════════════════════════════════════════════════
// WATCHLIST PANEL — track tokens, quick-add from trending
// ═══════════════════════════════════════════════════════════════

function WatchlistPanel({ trending, signals, selectedPool, onSelectPool }) {
  const [watchlist, setWatchlist] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    brainApi.getWatchlist().then((j) => setWatchlist(j.items || [])).finally(() => setLoading(false))
  }, [])

  const add = async (item) => {
    const j = await brainApi.addToWatchlist(item)
    setWatchlist(j.items || [])
  }

  const remove = async (pool) => {
    const j = await brainApi.removeFromWatchlist(pool)
    setWatchlist(j.items || [])
  }

  const trendingNotWatchlisted = (trending || [])
    .filter((t) => !watchlist.find((w) => w.pool === t.pool))
    .slice(0, 10)

  return (
    <>
      <section className="card">
        <SectionTitle icon="⭐" title={`Watchlist (${watchlist.length})`} />
        {loading ? (
          <Loading label="Loading watchlist…" />
        ) : watchlist.length === 0 ? (
          <p style={{ fontSize: 12, color: 'var(--muted)' }}>No tokens in watchlist. Add from trending below.</p>
        ) : (
          <table>
            <thead><tr><th>Token</th><th>Added</th><th></th></tr></thead>
            <tbody>
              {watchlist.map((w) => (
                <tr key={w.pool}>
                  <td style={{ fontWeight: 600 }}>{w.symbol}</td>
                  <td style={{ fontSize: 11, color: 'var(--muted)' }}>{w.addedAt ? new Date(w.addedAt).toLocaleDateString() : '—'}</td>
                  <td>
                    <button className="btn btn-obsidian" style={{ fontSize: 9, padding: '2px 8px' }} onClick={() => remove(w.pool)}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <SectionTitle icon="📡" title="Quick Add — Trending" />
        <TokenTable
          tokens={trendingNotWatchlisted}
          onSelect={(t) => { add({ pool: t.pool, symbol: t.symbol, tokenAddress: t.tokenAddress }); onSelectPool(t.pool) }}
          selectedPool={selectedPool}
          emptyText="No trending tokens"
        />
      </section>
    </>
  )
}

// ═══════════════════════════════════════════════════════════════
// TRADE PANEL — model config, trade settings, Hermes agent trigger
// ═══════════════════════════════════════════════════════════════

const NOUS_FREE_MODELS = [
  { id: 'nous/tencent/hy3:free', name: 'Tencent HY3 (free)', provider: 'Nous Portal' },
  { id: 'upstage/solar-mini4:free', name: 'Solar Mini 4 (free)', provider: 'Nous Portal' },
  { id: 'nous/meta-llama/llama-4-scout-17b-16e-instruct:free', name: 'Llama 4 Scout (free)', provider: 'Nous Portal' },
  { id: 'nous/deepseek/deepseek-r1:free', name: 'DeepSeek R1 (free)', provider: 'Nous Portal' },
  { id: 'nous/google/gemini-2.0-flash:free', name: 'Gemini 2.0 Flash (free)', provider: 'Nous Portal' },
];

function TradePanel({ wallet }) {
  const [config, setConfig] = useState({
    LLM_MODEL: 'nous/tencent/hy3:free',
    PAPER_MODE: true,
    MAX_POSITIONS: 3,
    PAPER_BANKROLL_SOL: 10,
    PAPER_BASE_POSITION_SOL: 0.1,
    PAPER_MIN_RATING: 5,
    PAPER_MIN_CONV: 50,
    PAPER_MIN_LIQ_USD: 5000,
    PAPER_MIN_MCAP_USD: 10000,
    PAPER_TP_PCT: 50,
    PAPER_SL_PCT: 20,
    PAPER_MAX_ENTRY_CHANGE5M: 30,
    PAPER_VOL_SURGE_MIN: 2,
  })
  const [models, setModels] = useState(NOUS_FREE_MODELS)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')
  const [mode, setMode] = useState('detecting')
  const [hermesMsg, setHermesMsg] = useState('')
  const [hermesRunning, setHermesRunning] = useState(false)

  useEffect(() => {
    brainApi.getConfig().then((cfg) => {
      if (cfg && Object.keys(cfg).length) setConfig((prev) => ({ ...prev, ...cfg }))
    }).catch(() => {})
    brainApi.getModels().then((m) => {
      if (m.models?.length) setModels(m.models)
    }).catch(() => {})
    // Detect mode
    detectMode().then((m) => setMode(m)).catch(() => setMode('standalone'))
  }, [])

  const update = (key, value) => setConfig((prev) => ({ ...prev, [key]: value }))

  const save = async () => {
    setSaving(true)
    setSaveMsg('Saving...')
    try {
      await brainApi.setConfig(config)
      setSaveMsg('Saved ✓')
    } catch (e) {
      setSaveMsg(`Save failed: ${e.message}`)
    } finally {
      setSaving(false)
    }
  }

  const startHermes = async () => {
    if (!wallet) { setHermesMsg('Connect wallet first', true); return }
    setHermesRunning(true)
    setHermesMsg('Sending trade command to Hermes agent...')
    try {
      await brainApi.controlTrade({ action: 'start', wallet: wallet.toBase58() })
      setHermesMsg('Hermes agent triggered — check your terminal for trading activity')
    } catch (e) {
      setHermesMsg(`Hermes trigger failed: ${e.message}`)
    } finally {
      setHermesRunning(false)
    }
  }

  const stopHermes = async () => {
    setHermesRunning(true)
    setHermesMsg('Stopping Hermes agent...')
    try {
      await brainApi.controlTrade({ action: 'stop' })
      setHermesMsg('Hermes agent stopped')
    } catch (e) {
      setHermesMsg(`Stop failed: ${e.message}`)
    } finally {
      setHermesRunning(false)
    }
  }

  const NumberField = ({ k, label, step = 1, min = 0, max = 999999 }) => (
    <div>
      <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>{label}</label>
      <input type="number" step={step} min={min} max={max} value={config[k]} onChange={(e) => update(k, Number(e.target.value))} />
    </div>
  )

  return (
    <>
      <section className="card">
        <SectionTitle icon="⚙" title={`Trade Config · Mode: ${mode.toUpperCase()}`} />
        <p style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 12 }}>
          {mode === 'pc'
            ? 'Connected to APEX-SOL — changes apply live to the trading engine.'
            : 'Standalone mode — config saved locally. Connect to PC for live trading.'}
        </p>

        <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 8, fontWeight: 700 }}>LLM MODEL (Nous Portal free only)</div>
        <div style={{ marginBottom: 16 }}>
          <select value={config.LLM_MODEL} onChange={(e) => update('LLM_MODEL', e.target.value)} style={{ width: '100%', maxWidth: 400 }}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.name} — {m.provider}</option>
            ))}
          </select>
          <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 4 }}>
            Only Nous Portal free models are allowed. Paid models are blocked by a code guard.
          </div>
        </div>

        <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 8, fontWeight: 700 }}>TRADING MODE</div>
        <div style={{ marginBottom: 16 }}>
          <label className="toggle">
            <input type="checkbox" checked={config.PAPER_MODE} onChange={(e) => update('PAPER_MODE', e.target.checked)} />
            <span className="tk" />
            <span className="tlab">{config.PAPER_MODE ? 'PAPER (safe)' : 'LIVE (real SOL)'}</span>
          </label>
        </div>

        <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 8, fontWeight: 700 }}>POSITION SIZING</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
          <NumberField k="MAX_POSITIONS" label="MAX POSITIONS" min={1} max={10} />
          <NumberField k="PAPER_BANKROLL_SOL" label="BANKROLL (SOL)" step={0.1} />
          <NumberField k="PAPER_BASE_POSITION_SOL" label="BASE SIZE (SOL)" step={0.01} />
        </div>

        <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 8, fontWeight: 700 }}>ENTRY GATES</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
          <NumberField k="PAPER_MIN_RATING" label="MIN RATING" step={0.5} />
          <NumberField k="PAPER_MIN_CONV" label="MIN CONVICTION" step={1} />
          <NumberField k="PAPER_MIN_LIQ_USD" label="MIN LIQUIDITY ($)" step={500} />
          <NumberField k="PAPER_MIN_MCAP_USD" label="MIN MCAP ($)" step={1000} />
          <NumberField k="PAPER_VOL_SURGE_MIN" label="MIN VOL SURGE (×)" step={0.5} />
          <NumberField k="PAPER_MAX_ENTRY_CHANGE5M" label="MAX 5M MOVE (%)" step={5} />
        </div>

        <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 8, fontWeight: 700 }}>EXITS</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
          <NumberField k="PAPER_TP_PCT" label="TAKE PROFIT (%)" step={5} />
          <NumberField k="PAPER_SL_PCT" label="STOP LOSS (%)" step={5} />
        </div>

        <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
          <button className="btn btn-gold" disabled={saving} onClick={save}>
            {saving ? 'Saving…' : 'Save Config'}
          </button>
        </div>
        {saveMsg && (
          <div style={{ fontSize: 12, color: saveMsg.includes('failed') ? 'var(--red)' : 'var(--green)', marginBottom: 12 }}>{saveMsg}</div>
        )}
      </section>

      <section className="card">
        <SectionTitle icon="🤖" title="Hermes Agent Control" />
        <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 12 }}>
          Trigger the Hermes agent to start/stop trading from your phone. The agent uses the config above and runs on Nous Portal free models only.
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-gold" disabled={hermesRunning} onClick={startHermes}>
            {hermesRunning ? '…' : 'Start Hermes Trading'}
          </button>
          <button className="btn btn-red" disabled={hermesRunning} onClick={stopHermes}>
            {hermesRunning ? '…' : 'Stop Hermes Trading'}
          </button>
        </div>
        {hermesMsg && (
          <div style={{ fontSize: 12, color: hermesMsg.includes('failed') ? 'var(--red)' : 'var(--green)', marginTop: 12, whiteSpace: 'pre-wrap' }}>{hermesMsg}</div>
        )}
      </section>
    </>
  )
}

// ═══════════════════════════════════════════════════════════════
// MAIN APPLICATION
// ═══════════════════════════════════════════════════════════════

export default function App() {
  // ── Navigation ──
  const [tab, setTab] = useState('overview')

  // ── Bridge ──
  const [connected, setConnected] = useState(false)

  // ── Wallet ──
  const [wallet, setWallet] = useState(null)
  const [walletProvider, setWalletProvider] = useState(null)
  const [walletType, setWalletType] = useState('')
  const [balance, setBalance] = useState(null)
  const [walletLoading, setWalletLoading] = useState(false)
  const [availableWallets, setAvailableWallets] = useState([])

  // ── Connection (shared RPC) ──
  const connection = useMemo(
    () => new Connection('https://api.mainnet-beta.solana.com', 'confirmed'),
    [],
  )

  // ── Buyback / Burn ──
  const [protocolState, setProtocolState] = useState(null)
  const [buybackMsg, setBuybackMsg] = useState({ text: '' })
  const [actionLoading, setActionLoading] = useState(false)
  const [buybackAuto, setBuybackAuto] = useState(false)
  const [buybackMint, setBuybackMint] = useState('')
  const [buybackAmount, setBuybackAmount] = useState('1000')
  const [mintMeta, setMintMeta] = useState(null)

  // ── Strategies ──
  const [tradingStrategies, setTradingStrategies] = useState(TRADING_STRATEGIES_DATA)

  // ── Human-in-the-loop agent controls ──
  const [agentAutonomy, setAgentAutonomy] = useState(() => {
    try { return JSON.parse(localStorage.getItem('achilles.autonomy') || '{}') } catch { return {} }
  })
  const [proposals, setProposals] = useState(() => {
    try { return JSON.parse(localStorage.getItem('achilles.proposals') || '[]') } catch { return [] }
  })
  const autonomyOf = (id) => agentAutonomy[id] || 'suggest'
  const setAutonomy = (id, level) => {
    const next = { ...agentAutonomy, [id]: level }
    setAgentAutonomy(next)
    localStorage.setItem('achilles.autonomy', JSON.stringify(next))
  }
  const persistProposals = (list) => {
    setProposals(list)
    localStorage.setItem('achilles.proposals', JSON.stringify(list))
  }

  // ── Launchpad ──
  const [launchpadName, setLaunchpadName] = useState('')
  const [launchpadTicker, setLaunchpadTicker] = useState('')
  const [launchpadSupply, setLaunchpadSupply] = useState('1000000')
  const [launchpadDecimals, setLaunchpadDecimals] = useState(9)
  const [launchpadMsg, setLaunchpadMsg] = useState({ text: '' })
  const [launchpadLoading, setLaunchpadLoading] = useState(false)
  const [launchedMint, setLaunchedMint] = useState(null)

  // ── Charts / Market ──
  const [selectedPool, setSelectedPool] = useState(null)
  const [selectedSymbol, setSelectedSymbol] = useState('')
  const [timeframe, setTimeframe] = useState('5m')
  const [showSMA, setShowSMA] = useState(true)
  const [showEMA, setShowEMA] = useState(true)
  const [showBB, setShowBB] = useState(false)
  const [marketMode, setMarketMode] = useState('trending')
  const [searchQuery, setSearchQuery] = useState('')

  // ── Analytics inputs ──
  const [calcWinRate, setCalcWinRate] = useState(55)
  const [calcAvgWin, setCalcAvgWin] = useState(0.8)
  const [calcAvgLoss, setCalcAvgLoss] = useState(0.3)
  const [calcBankroll, setCalcBankroll] = useState(10)

  // ── APEX bridge polling ──
  const { data: live } = usePolling(api.getLive, 3000)
  const { data: paper } = usePolling(api.getPaper, 5000)
  const { data: exits } = usePolling(api.getExits, 5000)
  const { data: events } = usePolling(() => api.getEvents(30), 3000)
  const { data: feed } = usePolling(api.getFeed, 3000)
  const { data: brain } = usePolling(brainApi.getSnapshot, 5000)

  // ── Market data polling ──
  const { data: trending } = usePolling(brainApi.getTrending, 30000)
  const { data: newPools } = usePolling(brainApi.getNew, 30000)
  const { data: topPools } = usePolling(brainApi.getTop, 30000)
  const { data: gainers } = usePolling(brainApi.getGainers, 30000)
  const { data: signals } = usePolling(brainApi.getSignals, 30000)
  const { data: chainStatus } = usePolling(brainApi.chainStatus, 15000)
  const { data: searchResults } = usePolling(
    () => (searchQuery.trim().length >= 2 ? brainApi.search(searchQuery.trim()) : Promise.resolve(null)),
    15000,
  )

  // ── Candles for selected pool ──
  const { data: candleData, loading: candlesLoading } = usePolling(
    () => (selectedPool ? brainApi.getCandles(selectedPool, timeframe, 120) : Promise.resolve(null)),
    30000,
  )
  const candles = candleData?.candles || null
  const analysis = candleData?.analysis || null

  // ── Wallet token holdings (on-chain) ──
  const [holdings, setHoldings] = useState([])
  const [activity, setActivity] = useState([])
  useEffect(() => {
    if (!wallet) { setHoldings([]); setActivity([]); return }
    let cancelled = false
    const load = async () => {
      try {
        const [tok, act] = await Promise.all([
          brainApi.chainTokens(wallet.toBase58()),
          brainApi.chainActivity(wallet.toBase58(), 15),
        ])
        if (!cancelled) { setHoldings(tok.tokens || []); setActivity(act.signatures || []) }
      } catch (_) { /* service offline */ }
    }
    load()
    const id = setInterval(load, 30000)
    return () => { cancelled = true; clearInterval(id) }
  }, [wallet])

  // ── Bridge health check ──
  useEffect(() => {
    let cancelled = false
    api.getLive().then(() => !cancelled && setConnected(true)).catch(() => !cancelled && setConnected(false))
    const id = setInterval(() => {
      api.getLive().then(() => !cancelled && setConnected(true)).catch(() => !cancelled && setConnected(false))
    }, 10000)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

  // ── Wallet detection (poll briefly at boot for late injection) ──
  useEffect(() => {
    const detect = () => setAvailableWallets(walletLib.listAvailableWallets())
    detect()
    const t1 = setTimeout(detect, 600)
    const t2 = setTimeout(detect, 1500)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [])

  // ── Eager reconnect if the wallet is still trusted ──
  useEffect(() => {
    let cancelled = false
    const last = localStorage.getItem('achilles.wallet')
    if (!last) return
    ;(async () => {
      const addr = await walletLib.eagerConnect(last)
      if (cancelled || !addr) return
      try {
        const provider = walletLib.detectProvider(last)
        setWallet(new PublicKey(addr))
        setWalletProvider(provider)
        setWalletType(last)
        const bal = await walletLib.fetchSolBalance(connection, new PublicKey(addr))
        setBalance(bal)
      } catch (_) {}
    })()
    return () => { cancelled = true }
  }, [connection])

  // ── Subscribe to wallet account/disconnect changes ──
  useEffect(() => {
    if (!walletProvider) return
    const unsub = walletLib.subscribe(walletProvider, {
      onAccountChange: async (pk) => {
        if (!pk) { handleDisconnect(); return }
        try {
          const addr = pk.toString ? pk.toString() : pk
          setWallet(new PublicKey(addr))
          const bal = await walletLib.fetchSolBalance(connection, new PublicKey(addr))
          setBalance(bal)
        } catch (_) {}
      },
      onDisconnect: () => handleDisconnect(),
    })
    return () => { try { unsub && unsub() } catch (_) {} }
  }, [walletProvider, connection])

  // ═══════════════════════════════════════════════════════════════
  // WALLET
  // ═══════════════════════════════════════════════════════════════

  const connectWallet = useCallback(async (type) => {
    setWalletLoading(true)
    setBuybackMsg({ text: '' })
    try {
      const { publicKey, provider, name } = await walletLib.connect(type)
      setWallet(publicKey)
      setWalletProvider(provider)
      setWalletType(name)
      localStorage.setItem('achilles.wallet', name)
      const bal = await walletLib.fetchSolBalance(connection, publicKey)
      setBalance(bal)
      setBuybackMsg({ text: `Connected ${name}: ${truncateAddress(publicKey, 10, 8)}` })
    } catch (e) {
      setBuybackMsg({ text: `Wallet error: ${e.message}`, err: true })
    } finally {
      setWalletLoading(false)
    }
  }, [connection])

  const handleDisconnect = useCallback(async () => {
    try { await walletLib.disconnect(walletProvider, walletType) } catch (_) {}
    localStorage.removeItem('achilles.wallet')
    setWallet(null)
    setWalletProvider(null)
    setWalletType('')
    setBalance(null)
    setMintMeta(null)
  }, [walletProvider, walletType])

  const refreshWallet = useCallback(async () => {
    if (!wallet) return
    try {
      const bal = await walletLib.fetchSolBalance(connection, wallet)
      setBalance(bal)
    } catch (e) {
      setBuybackMsg({ text: `Balance refresh: ${e.message}`, err: true })
    }
  }, [wallet, connection])

  useEffect(() => {
    if (!wallet) return
    refreshWallet()
    const id = setInterval(refreshWallet, 15000)
    return () => clearInterval(id)
  }, [wallet, refreshWallet])

  // ═══════════════════════════════════════════════════════════════
  // HUMAN-IN-THE-LOOP — proposal gate
  // ═══════════════════════════════════════════════════════════════

  const queueProposal = useCallback((proposal) => {
    const item = { id: `p_${Date.now()}`, ts: Date.now(), status: 'pending', ...proposal }
    persistProposals([item, ...proposals].slice(0, 50))
    setBuybackMsg({ text: `Proposal queued: ${item.title}` })
  }, [proposals])

  const resolveProposal = useCallback((id, approved) => {
    persistProposals(
      proposals.map((p) => (p.id === id ? { ...p, status: approved ? 'approved' : 'rejected', resolvedAt: Date.now() } : p)),
    )
  }, [proposals])

  // Gated action runner: 'observe' never acts, 'suggest' queues,
  // 'approve'/'auto' execute immediately.
  const gatedRun = useCallback(async (agentId, label, fn) => {
    const level = autonomyOf(agentId)
    if (level === 'observe') {
      setBuybackMsg({ text: `[OBSERVE] ${label} — analyzed, no action taken.` })
      return
    }
    if (level === 'suggest') {
      queueProposal({ agentId, title: label, kind: 'action' })
      return
    }
    if (!wallet) {
      setBuybackMsg({ text: 'Connect wallet first (Wallet tab).', err: true })
      return
    }
    setActionLoading(true)
    setBuybackMsg({ text: `${label}…` })
    try {
      const sig = await fn()
      setBuybackMsg({ text: `${label} ok — ${sig}` })
    } catch (e) {
      setBuybackMsg({ text: `${label} failed: ${e.message}`, err: true })
    } finally {
      setActionLoading(false)
    }
  }, [wallet, agentAutonomy, proposals, queueProposal])

  // ═══════════════════════════════════════════════════════════════
  // BUYBACK & BURN (real Token-2022 txs, wallet-signed)
  // ═══════════════════════════════════════════════════════════════

  const runBuybackAction = useCallback(async (label, fn) => {
    if (!wallet) return setBuybackMsg({ text: 'Connect wallet first', err: true })
    setActionLoading(true)
    setBuybackMsg({ text: `${label}…` })
    try {
      const sig = await fn()
      setBuybackMsg({ text: `${label} ok — ${sig}` })
    } catch (e) {
      setBuybackMsg({ text: `${label} failed: ${e.message}`, err: true })
    } finally {
      setActionLoading(false)
    }
  }, [wallet])

  const loadMintMeta = useCallback(async () => {
    if (!buybackMint || !protocol.isValidMint(buybackMint)) {
      setMintMeta(null)
      return
    }
    try {
      setMintMeta(await protocol.readMint(connection, buybackMint))
    } catch (e) {
      setMintMeta({ error: e.message })
    }
  }, [buybackMint, connection])

  useEffect(() => { loadMintMeta() }, [loadMintMeta])

  // ═══════════════════════════════════════════════════════════════
  // LAUNCHPAD (real create-mint / mint / burn / transfer txs)
  // ═══════════════════════════════════════════════════════════════

  const runLaunchpad = useCallback(async (action) => {
    if (!wallet) return setLaunchpadMsg({ text: 'Connect wallet first', err: true })
    setLaunchpadLoading(true)
    setLaunchpadMsg({ text: `${action}… (approve in your wallet)` })
    try {
      let result
      if (action === 'create') {
        if (!launchpadName.trim() || !launchpadTicker.trim()) {
          throw new Error('Name and ticker are required')
        }
        result = await protocol.createMint(connection, walletProvider, {
          decimals: launchpadDecimals,
        })
        setLaunchedMint(result.mint)
        setLaunchpadMsg({ text: `Mint created: ${result.mint}\nsig: ${result.signature}\nFund it with SOL for rent; then Mint Tokens to supply holders.` })
      } else if (action === 'mint') {
        const mint = launchedMint || buybackMint
        if (!protocol.isValidMint(mint)) throw new Error('No valid mint — create one or enter a mint in Buyback config')
        result = await protocol.mintSupply(connection, walletProvider, mint, launchpadSupply, launchpadDecimals)
        setLaunchpadMsg({ text: `Minted ${launchpadSupply} tokens to your ATA (${result.ata})\nsig: ${result.signature}` })
      } else if (action === 'burn') {
        const mint = launchedMint || buybackMint
        if (!protocol.isValidMint(mint)) throw new Error('No valid mint — create one or enter a mint in Buyback config')
        result = await protocol.burnTokens(connection, walletProvider, mint, launchpadSupply, launchpadDecimals)
        setLaunchpadMsg({ text: `Burned ${launchpadSupply} tokens from ${result.ata}\nsig: ${result.signature}` })
      } else if (action === 'freeze') {
        throw new Error('Freeze authority revoke must be done from the mint authority wallet directly — not exposed here for safety.')
      } else {
        throw new Error(`Unknown action: ${action}`)
      }
    } catch (e) {
      setLaunchpadMsg({ text: `${action} failed: ${e.message}`, err: true })
    } finally {
      setLaunchpadLoading(false)
    }
  }, [wallet, walletProvider, connection, launchpadDecimals, launchpadName, launchpadTicker, launchpadSupply, launchedMint, buybackMint])

  // ═══════════════════════════════════════════════════════════════
  // CHART / ANALYTICS MEMO
  // ═══════════════════════════════════════════════════════════════

  const chartOverlays = useMemo(() => {
    if (!candles) return []
    const closes = candles.map((c) => c.c)
    const out = []
    if (showSMA && closes.length >= 20) out.push({ name: 'SMA 20', data: ta.sma(closes, 20) })
    if (showEMA && closes.length >= 21) out.push({ name: 'EMA 21', data: ta.ema(closes, 21) })
    if (showBB && closes.length >= 20) {
      const bb = ta.bollinger(closes, 20, 2)
      out.push({ name: 'BB Upper', data: bb.upper })
      out.push({ name: 'BB Lower', data: bb.lower })
    }
    return out
  }, [candles, showSMA, showEMA, showBB])

  const rsiSeries = useMemo(() => (candles ? ta.rsi(candles.map((c) => c.c), 14) : []), [candles])
  const macdSeries = useMemo(() => (candles ? ta.macd(candles.map((c) => c.c)) : { hist: [] }), [candles])

  const kelly = useMemo(
    () => ta.kellyFraction(calcWinRate / 100, calcAvgWin, calcAvgLoss),
    [calcWinRate, calcAvgWin, calcAvgLoss],
  )

  const marketTokens = useMemo(() => {
    const map = { trending: trending?.pools, new: newPools?.pools, top: topPools?.pools, gainers: gainers?.pools, search: searchResults?.results }
    return map[marketMode] || []
  }, [marketMode, trending, newPools, topPools, gainers, searchResults])

  // ═══════════════════════════════════════════════════════════════
  // TABS
  // ═══════════════════════════════════════════════════════════════

  const tabs = [
    ['overview', 'Overview'],
    ['charts', 'Charts'],
    ['market', 'Market'],
    ['signals', 'Signals'],
    ['analytics', 'Analytics'],
    ['agents', 'Agents (HITL)'],
    ['strategies', 'Strategies'],
    ['live', 'Live Trading'],
    ['buyback', 'Buyback & Burn'],
    ['launchpad', 'Launchpad'],
    ['wallet', 'Wallet'],
    ['swap', 'Swap'],
    ['watchlist', 'Watchlist'],
    ['trade', 'Trade'],
    ['feed', 'Feed'],
    ['paperconfig', 'Paper Config'],
    ['settings', 'Settings'],
  ]

  // ═══════════════════════════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════════════════════════

  return (
    <div className="app">
      {/* ── Header ── */}
      <header className="header">
        <img src="./logo-512.png" alt="ACHILLES" className="header-logo" />
        <h1>ACHILLES</h1>
        <span className="sub">Standalone · No PC Required</span>
        <div className="spacer" />
        {wallet && (
          <span style={{ fontSize: 11, color: 'var(--gold)', marginRight: 12 }}>
            {truncateAddress(wallet, 6, 6)} · {balance != null ? `${balance.toFixed(4)} SOL` : '—'}
          </span>
        )}
        <span className={`dot ${connected ? 'dot-ok' : 'dot-bad'}`} />
        <span style={{ fontSize: 11, color: 'var(--muted)', letterSpacing: 1 }}>
          {connected ? 'BRIDGE CONNECTED' : 'BRIDGE OFFLINE'}
        </span>
      </header>

      {/* ── Navigation ── */}
      <nav className="nav">
        {tabs.map(([id, label]) => (
          <button key={id} className={`nav-btn ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {/* ── Content ── */}
      <main className="content">

        {/* ═══════════════════════ OVERVIEW ═══════════════════════ */}
        {tab === 'overview' && (
          <>
            <section className="card">
              <SectionTitle icon="⚡" title="Live Trading" />
              <div className="grid">
                <Stat label="Status" value={live?.enabled ? 'ENABLED' : 'DISABLED'} hint={live?.paperMode ? 'Paper mode' : 'LIVE wallet'} />
                <Stat label="Balance" value={formatSol(live?.realBalanceSol || live?.bankrollSol)} hint="SOL" />
                <Stat label="Positions" value={live?.positions?.length || 0} hint="open" />
                <Stat label="Trades Today" value={live?.tradesToday || 0} hint={`${live?.tradesPerHour || 0}/hr`} />
                <Stat label="Phase" value={live?.goalPhase || '—'} hint="goal planner" />
                <Stat label="Uptime" value={live?.uptimeSec ? `${Math.round(live.uptimeSec / 60)}m` : '—'} hint="session" />
                <Stat label="Chain" value={chainStatus?.ok ? 'LIVE' : 'OFFLINE'} hint={chainStatus?.ok ? `slot ${chainStatus.slot}` : 'rpc down'} />
              </div>
            </section>

            {brain && (
              <section className="card">
                <SectionTitle icon="🧠" title="Shared Brain (shared with APEX-SOL)" />
                <div className="grid">
                  <Stat label="Regime" value={brain.regime?.regime || '—'} hint={`${brain.regime?.historySize || 0} samples`} />
                  <Stat label="Learning" value={`${brain.learning?.lessons || 0} lessons`} hint={`${((brain.learning?.winRate || 0) * 100).toFixed(1)}% win`} />
                  <Stat label="Decided" value={brain.learning?.sampleDecided || 0} hint={`${brain.learning?.highConfidence || 0} high-conf`} />
                  <Stat label="BDUX Wallet" value={brain.wallet?.address ? `${brain.wallet.address.slice(0, 4)}…${brain.wallet.address.slice(-4)}` : '—'} hint={brain.wallet?.sol != null ? `${formatSol(brain.wallet.sol)} SOL` : 'address only'} />
                  <Stat label="Live Key" value={brain.wallet?.liveKey ? 'YES' : 'NO'} hint="stays in apex-sol" />
                  <Stat label="Data Dir" value="apex-sol/data" hint="shared source" />
                </div>
              </section>
            )}

            {signals?.signals?.length > 0 && (
              <section className="card">
                <SectionTitle icon="📡" title={`Top Signals (regime: ${signals.regime})`} />
                <TokenTable
                  tokens={signals.signals.map((s) => ({
                    pool: s.pool, symbol: s.symbol, tokenAddress: s.tokenAddress, priceUsd: s.priceUsd,
                    chg5m: s.chg5m, chg1h: s.chg1h, volUsd24: s.volUsd24, liqUsd: s.liqUsd,
                  }))}
                  onSelect={(t) => { setSelectedPool(t.pool); setSelectedSymbol(t.symbol); setTab('charts') }}
                  selectedPool={selectedPool}
                  emptyText="No signals"
                />
              </section>
            )}

            <section className="card">
              <SectionTitle icon="🛡" title="Human-in-the-Loop" />
              <div className="grid">
                <Stat label="Autonomy" value={Object.values(agentAutonomy).some((l) => l === 'auto') ? 'MIXED' : 'GATED'} hint="default: suggest" />
                <Stat label="Pending" value={proposals.filter((p) => p.status === 'pending').length} hint="awaiting approval" />
                <Stat label="Approved" value={proposals.filter((p) => p.status === 'approved').length} hint="session" />
                <Stat label="Rejected" value={proposals.filter((p) => p.status === 'rejected').length} hint="session" />
              </div>
            </section>
          </>
        )}

        {/* ═══════════════════════ CHARTS ═══════════════════════ */}
        {tab === 'charts' && (
          <>
            <section className="card">
              <SectionTitle icon="📈" title={`${selectedSymbol || 'Select a token'} · ${timeframe}`} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
                {TIMEFRAME_BUTTONS.map((tf) => (
                  <button key={tf} className={`btn ${timeframe === tf ? 'btn-gold' : 'btn-obsidian'}`} style={{ fontSize: 11, padding: '4px 12px' }} onClick={() => setTimeframe(tf)}>
                    {tf}
                  </button>
                ))}
                <span style={{ flex: 1 }} />
                <label style={{ fontSize: 10, color: 'var(--muted)' }}>
                  <input type="checkbox" checked={showSMA} onChange={(e) => setShowSMA(e.target.checked)} /> SMA20
                </label>
                <label style={{ fontSize: 10, color: 'var(--muted)' }}>
                  <input type="checkbox" checked={showEMA} onChange={(e) => setShowEMA(e.target.checked)} /> EMA21
                </label>
                <label style={{ fontSize: 10, color: 'var(--muted)' }}>
                  <input type="checkbox" checked={showBB} onChange={(e) => setShowBB(e.target.checked)} /> BB
                </label>
              </div>
              {!selectedPool ? (
                <p style={{ fontSize: 12, color: 'var(--muted)' }}>Pick a token in the Market tab to load candles.</p>
              ) : candlesLoading && !candles ? (
                <Loading label="Loading candles…" />
              ) : (
                <CandlestickChart candles={candles} overlays={chartOverlays} height={360} />
              )}
            </section>

            {candles && candles.length > 20 && (
              <section className="card">
                <SectionTitle icon="📊" title="Indicators" />
                <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>RSI (14) — overbought 70 / oversold 30</div>
                <IndicatorPanel values={rsiSeries} label="RSI 14" min={0} max={100} guides={[30, 50, 70]} height={80} />
                <div style={{ fontSize: 10, color: 'var(--muted)', margin: '8px 0 4px' }}>MACD histogram</div>
                <IndicatorPanel values={macdSeries.hist} label="MACD hist" type="hist" guides={[0]} height={80} />
              </section>
            )}

            {analysis?.ok && (
              <section className="card">
                <SectionTitle icon="🧮" title="TA Readout" />
                <div className="grid">
                  <Stat label="RSI" value={analysis.rsi} hint={analysis.rsiState} />
                  <Stat label="Trend" value={analysis.trend?.toUpperCase()} hint="EMA9 vs EMA21" />
                  <Stat label="ATR" value={analysis.atr} hint={`${analysis.atrPct}% of price`} />
                  <Stat label="Volatility" value={`${analysis.volatilityPct}%`} hint="stdev of returns" />
                  <Stat label="Max DD" value={`${analysis.maxDrawdownPct}%`} hint="window" />
                  <Stat label="Window Change" value={`${analysis.changePct}%`} hint={`${analysis.bars} bars`} />
                </div>
              </section>
            )}
          </>
        )}

        {/* ═══════════════════════ MARKET ═══════════════════════ */}
        {tab === 'market' && (
          <>
            <section className="card">
              <SectionTitle icon="🌐" title="Market Discovery" />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                {[
                  ['trending', 'Trending'], ['new', 'New Pools'], ['top', 'Top'],
                  ['gainers', 'Gainers'], ['search', 'Search'],
                ].map(([id, label]) => (
                  <button key={id} className={`btn ${marketMode === id ? 'btn-gold' : 'btn-obsidian'}`} style={{ fontSize: 11, padding: '4px 12px' }} onClick={() => setMarketMode(id)}>
                    {label}
                  </button>
                ))}
              </div>
              {marketMode === 'search' && (
                <input
                  placeholder="Search token name, symbol, or address…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ marginBottom: 12, width: '100%', maxWidth: 420 }}
                />
              )}
              <TokenTable
                tokens={marketTokens}
                onSelect={(t) => { setSelectedPool(t.pool); setSelectedSymbol(t.symbol); setTab('charts') }}
                selectedPool={selectedPool}
                emptyText={marketMode === 'search' ? 'Type ≥2 chars to search' : 'No data — is the trading service (8788) up?'}
              />
            </section>
          </>
        )}

        {/* ═══════════════════════ SIGNALS ═══════════════════════ */}
        {tab === 'signals' && (
          <section className="card">
            <SectionTitle icon="📡" title={`Signal Ranking — regime: ${signals?.regime || '…'}`} />
            <p style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 12 }}>
              Fuses the shared-brain regime detector with TA (RSI, EMA cross, 1h momentum). Score 0–100. Click a row to open the chart.
            </p>
            {signals?.signals?.length ? (
              <table>
                <thead>
                  <tr><th>Token</th><th>Price</th><th>1h</th><th>RSI</th><th>Trend</th><th>Liq</th><th>Score</th></tr>
                </thead>
                <tbody>
                  {signals.signals.map((s) => (
                    <tr key={s.pool} onClick={() => { setSelectedPool(s.pool); setSelectedSymbol(s.symbol); setTab('charts') }} style={{ cursor: 'pointer' }}>
                      <td style={{ fontWeight: 600 }}>{s.symbol}</td>
                      <td>{s.priceUsd >= 1 ? `$${s.priceUsd.toFixed(4)}` : `$${s.priceUsd?.toExponential(2)}`}</td>
                      <td><PnlValue value={s.chg1h} /></td>
                      <td>{s.rsi?.toFixed(1)}</td>
                      <td style={{ color: s.trend === 'up' ? 'var(--green)' : 'var(--red)' }}>{s.trend?.toUpperCase()}</td>
                      <td>{s.liqUsd >= 1e6 ? `$${(s.liqUsd / 1e6).toFixed(2)}M` : `$${(s.liqUsd / 1e3).toFixed(0)}k`}</td>
                      <td>
                        <span style={{
                          fontWeight: 700,
                          color: s.score >= 70 ? 'var(--green)' : s.score >= 50 ? 'var(--gold)' : 'var(--red)',
                        }}>{s.score}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <Loading label="Scoring trending pools…" />
            )}
          </section>
        )}

        {/* ═══════════════════════ ANALYTICS ═══════════════════════ */}
        {tab === 'analytics' && (
          <>
            <section className="card">
              <SectionTitle icon="🧮" title="Position Sizing (Kelly / Fixed-Fractional)" />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>WIN RATE %</label>
                  <input type="number" value={calcWinRate} min={1} max={99} onChange={(e) => setCalcWinRate(Number(e.target.value))} />
                </div>
                <div>
                  <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>AVG WIN (×)</label>
                  <input type="number" step="0.1" value={calcAvgWin} onChange={(e) => setCalcAvgWin(Number(e.target.value))} />
                </div>
                <div>
                  <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>AVG LOSS (×)</label>
                  <input type="number" step="0.1" value={calcAvgLoss} onChange={(e) => setCalcAvgLoss(Number(e.target.value))} />
                </div>
                <div>
                  <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>BANKROLL (SOL)</label>
                  <input type="number" step="0.1" value={calcBankroll} onChange={(e) => setCalcBankroll(Number(e.target.value))} />
                </div>
              </div>
              <div className="grid">
                <Stat label="Kelly fraction" value={`${(kelly * 100).toFixed(1)}%`} hint="full Kelly" />
                <Stat label="Half Kelly" value={`${(kelly * 50).toFixed(1)}%`} hint="conservative" />
                <Stat label="Suggested size" value={`${(calcBankroll * kelly * 0.5).toFixed(4)} SOL`} hint="half-Kelly" />
                <Stat label="EV per trade" value={`${ta.expectedValue(calcWinRate / 100, calcAvgWin * calcBankroll, calcAvgLoss * calcBankroll).toFixed(4)} SOL`} hint="expected value" />
              </div>
            </section>

            <section className="card">
              <SectionTitle icon="📐" title="Math Toolkit Reference" />
              <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
                Available live on the selected chart: SMA · EMA · RSI · MACD · Bollinger Bands ·
                ATR · VWAP · pivot points (R1–R3/S1–S3) · z-score · linear-regression forecast ·
                Pearson correlation · max drawdown · volatility · Sharpe-style ratio ·
                Kelly position sizing · expected value.
                <br /><br />
                Pivot levels (last bar): {
                  candles && candles.length > 2
                    ? (() => {
                        const p = ta.pivotPoints(candles)
                        return p ? `P ${p.pivot?.toFixed(6)} · R1 ${p.r1?.toFixed(6)} · S1 ${p.s1?.toFixed(6)}` : '—'
                      })()
                    : 'load a chart'
                }
              </p>
            </section>

            {candles && candles.length > 20 && (
              <section className="card">
                <SectionTitle icon="🔮" title="Forecast & Momentum (selected token)" />
                <div className="grid">
                  <Stat
                    label="LinReg forecast"
                    value={ta.linregForecast(candles.map((c) => c.c), 3).toFixed(7)}
                    hint="3 bars ahead"
                  />
                  <Stat
                    label="Vol z-score"
                    value={ta.zScore(candles.slice(-20).map((c) => c.v)).toFixed(2)}
                    hint="volume vs window"
                  />
                  <Stat
                    label="Sharpe-style"
                    value={ta.sharpe(ta.returns(candles.map((c) => c.c))).toFixed(2)}
                    hint="mean/σ scaled"
                  />
                  <Stat
                    label="Volatility"
                    value={`${(ta.volatility(ta.returns(candles.map((c) => c.c))) * 100).toFixed(2)}%`}
                    hint="bar stdev"
                  />
                </div>
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>VWAP (session)</div>
                  <LineChart
                    values={ta.vwap(candles)}
                    labels={[new Date(candles[0].t).toLocaleTimeString(), new Date(candles[candles.length - 1].t).toLocaleTimeString()]}
                    height={140}
                    color="#4dd0e1"
                  />
                </div>
              </section>
            )}
          </>
        )}

        {/* ═══════════════════════ AGENTS (HITL) ═══════════════════════ */}
        {tab === 'agents' && (
          <>
            <section className="card">
              <SectionTitle icon="🤖" title="Trading Agents — Autonomy Gates" />
              <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 12 }}>
                Human-in-the-loop ladder: OBSERVE (analyze only) → SUGGEST (queue for your approval)
                → APPROVE (stage the tx, you tap execute) → AUTO (execute within hard limits).
              </p>
              <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                {TRADING_AGENTS.map((agent) => {
                  const level = autonomyOf(agent.id)
                  return (
                    <div key={agent.id} className="stat">
                      <div className="label">{agent.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{agent.desc}</div>
                      <div style={{ marginTop: 8 }}>
                        <span className={`pill ${agent.status === 'active' ? 'p-enter' : 'p-exit'}`}>{agent.status.toUpperCase()}</span>
                      </div>
                      <div style={{ marginTop: 10, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {Object.entries(AUTONOMY_LEVELS).map(([k, v]) => (
                          <button
                            key={k}
                            onClick={() => setAutonomy(agent.id, k)}
                            style={{
                              fontSize: 9, padding: '3px 8px', cursor: 'pointer',
                              background: level === k ? v.color : 'transparent',
                              color: level === k ? '#05060f' : v.color,
                              border: `1px solid ${v.color}`,
                              fontWeight: level === k ? 700 : 400,
                            }}
                          >
                            {v.label}
                          </button>
                        ))}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 6 }}>
                        {AUTONOMY_LEVELS[level].desc}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            <section className="card">
              <SectionTitle icon="✅" title={`Proposal Queue (${proposals.filter((p) => p.status === 'pending').length} pending)`} />
              {proposals.length === 0 ? (
                <p style={{ fontSize: 12, color: 'var(--muted)' }}>No proposals yet. Set an agent to SUGGEST and its actions queue here for approval.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {proposals.slice(0, 20).map((p) => (
                    <div key={p.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: 10, border: '1px solid var(--line)', borderRadius: 6 }}>
                      <span style={{ fontSize: 11, color: 'var(--muted)', width: 70 }}>{formatTime(p.ts)}</span>
                      <span style={{ fontSize: 12, flex: 1 }}>{p.title}</span>
                      <span className={`pill ${p.status === 'pending' ? 'p-hold' : p.status === 'approved' ? 'p-enter' : 'p-exit'}`}>
                        {p.status.toUpperCase()}
                      </span>
                      {p.status === 'pending' && (
                        <>
                          <button className="btn btn-gold" style={{ fontSize: 10, padding: '3px 10px' }} onClick={() => resolveProposal(p.id, true)}>Approve</button>
                          <button className="btn btn-red" style={{ fontSize: 10, padding: '3px 10px' }} onClick={() => resolveProposal(p.id, false)}>Reject</button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* ═══════════════════════ STRATEGIES ═══════════════════════ */}
        {tab === 'strategies' && (
          <section className="card">
            <SectionTitle icon="📊" title="Trading Strategies" />
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
              {tradingStrategies.map((s, i) => (
                <div key={s.id} className="stat">
                  <div className="label">{s.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{s.desc}</div>
                  <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className={`pill ${s.status === 'active' ? 'p-enter' : 'p-hold'}`}>{s.status.toUpperCase()}</span>
                    <button
                      className="btn btn-obsidian"
                      style={{ fontSize: 10, padding: '4px 10px' }}
                      onClick={() => setTradingStrategies((prev) => prev.map((x, idx) => (idx === i ? { ...x, status: x.status === 'active' ? 'inactive' : 'active' } : x)))}
                    >
                      {s.status === 'active' ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ═══════════════════════ LIVE ═══════════════════════ */}
        {tab === 'live' && (
          <>
            <section className="card">
              <SectionTitle icon="💰" title="Live Wallet" />
              <div className="grid">
                <Stat label="Status" value={live?.enabled ? 'TRADING' : 'PAUSED'} hint={live?.paperMode ? 'paper' : 'REAL SOL'} />
                <Stat label="Real Balance" value={formatSol(live?.realBalanceSol)} hint="on-chain" />
                <Stat label="Bankroll" value={formatSol(live?.bankrollSol)} hint="virtual" />
                <Stat label="Positions" value={live?.positions?.length || 0} hint={`max: ${live?.maxPositions || 3}`} />
                <Stat label="Trades Today" value={live?.tradesToday || 0} hint={`${live?.tradesPerHour || 0}/hr`} />
                <Stat label="Required" value={formatSol(live?.requiredSol)} hint="min SOL" />
              </div>
            </section>

            {live?.positions?.length > 0 && (
              <section className="card">
                <SectionTitle icon="📈" title="Open Positions" />
                <table>
                  <thead><tr><th>Symbol</th><th>Size</th><th>Entry</th><th>Last</th><th>PnL</th><th>Peak</th></tr></thead>
                  <tbody>
                    {live.positions.map((p) => (
                      <tr key={p.symbol}>
                        <td>{p.symbol}</td>
                        <td>{formatSol(p.sizeSol)}</td>
                        <td>${p.entryPriceUsd?.toFixed(6)}</td>
                        <td>${p.lastPriceUsd?.toFixed(6)}</td>
                        <td><PnlValue value={p.pnlPct} /></td>
                        <td><PnlValue value={p.peakPnlPct} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}

            {exits && (
              <section className="card">
                <SectionTitle icon="🛡" title="Exit Health" />
                <div className="grid">
                  <Stat label="Total Closes" value={exits.total} hint="all-time" />
                  <Stat label="TP/Trail" value={exits.tpTrail} hint={`${exits.tpTrailPct}%`} />
                  <Stat label="Chop" value={exits.chop} hint={`${exits.chopPct}%`} />
                  <Stat label="Healthy" value={exits.healthy ? 'YES' : 'NO'} hint="TP dominant" />
                </div>
              </section>
            )}

            {events && (
              <section className="card">
                <SectionTitle icon="📡" title="Live Feed" />
                <div className="evlog">
                  {events.events?.slice(0, 20).map((e) => (
                    <div key={e.ts} className={`ev ${e.level || ''}`}>
                      <span style={{ color: 'var(--muted)' }}>{formatTime(e.ts)}</span>{' '}
                      {e.msg || e.symbol || JSON.stringify(e).slice(0, 80)}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* ═══════════════════════ BUYBACK & BURN ═══════════════════════ */}
        {tab === 'buyback' && (
          <>
            <section className="card">
              <SectionTitle icon="🔄" title="Buyback & Burn Protocol (Token-2022)" />
              <div className="grid">
                <Stat label="Wallet" value={wallet ? truncateAddress(wallet, 10, 8) : 'NOT CONNECTED'} hint={walletType || 'Wallet tab'} />
                <Stat label="SOL Balance" value={balance != null ? balance.toFixed(4) : '—'} hint="native" />
                <Stat label="Chain" value={chainStatus?.ok ? 'LIVE' : 'OFFLINE'} hint={chainStatus?.ok ? `slot ${chainStatus.slot} · v${chainStatus.version}` : 'rpc down'} />
                <Stat label="Mint" value={mintMeta?.address ? truncateAddress(mintMeta.address, 8, 6) : '—'} hint={mintMeta?.error ? 'invalid mint' : mintMeta ? `${mintMeta.uiSupply?.toFixed(0)} supply` : 'enter mint'} />
              </div>
            </section>

            <section className="card">
              <SectionTitle icon="🎯" title="Token Mint" />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>MINT ADDRESS</label>
                  <input value={buybackMint} onChange={(e) => setBuybackMint(e.target.value.trim())} placeholder="Token-2022 mint address" />
                </div>
                <div>
                  <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>AMOUNT (UI)</label>
                  <input type="number" value={buybackAmount} onChange={(e) => setBuybackAmount(e.target.value)} />
                </div>
              </div>
              {mintMeta && !mintMeta.error && (
                <div className="grid" style={{ marginBottom: 12 }}>
                  <Stat label="Decimals" value={mintMeta.decimals} />
                  <Stat label="Supply" value={mintMeta.uiSupply?.toFixed(2)} hint="UI units" />
                  <Stat label="Mint Authority" value={mintMeta.mintAuthority ? truncateAddress(mintMeta.mintAuthority, 8, 6) : 'REVOKED'} />
                  <Stat label="Freeze Authority" value={mintMeta.freezeAuthority ? truncateAddress(mintMeta.freezeAuthority, 8, 6) : 'REVOKED'} />
                </div>
              )}
            </section>

            <section className="card">
              <SectionTitle icon="⚙" title="Auto / Manual Toggle" />
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="toggle">
                  <input type="checkbox" checked={buybackAuto} onChange={(e) => setBuybackAuto(e.target.checked)} />
                  <span className="tk" />
                  <span className="tlab">{buybackAuto ? 'AUTO MODE' : 'MANUAL MODE'}</span>
                </label>
                {buybackAuto && (
                  <span style={{ fontSize: 11, color: 'var(--green)' }}>
                    Protocol executes via wallet prompt on each trigger (human-in-the-loop stays ON — every tx still requires wallet approval)
                  </span>
                )}
              </div>
            </section>

            <section className="card">
              <SectionTitle icon="🎯" title="Protocol Actions (wallet-signed, real transactions)" />
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                <button
                  className="btn btn-gold"
                  disabled={!wallet || !mintMeta || actionLoading}
                  onClick={() => runBuybackAction('burn', () => protocol.burnTokens(connection, walletProvider, buybackMint, buybackAmount, mintMeta?.decimals || 9))}
                >
                  {actionLoading ? '…' : 'Burn Tokens'}
                </button>
                <button
                  className="btn btn-obsidian"
                  disabled={!wallet || !mintMeta || actionLoading}
                  onClick={() => {
                    const to = window.prompt('Recipient address for token transfer:')
                    if (!to || !protocol.isValidMint(to)) return setBuybackMsg({ text: 'Invalid recipient', err: true })
                    runBuybackAction('transfer', () => protocol.transferTokens(connection, walletProvider, buybackMint, to, buybackAmount, mintMeta?.decimals || 9))
                  }}
                >
                  {actionLoading ? '…' : 'Transfer Tokens'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn btn-obsidian" onClick={refreshWallet}>Refresh Balance</button>
                <button className="btn btn-obsidian" onClick={loadMintMeta}>Refresh Mint</button>
              </div>
            </section>

            {buybackMsg.text && (
              <section className="card">
                <SectionTitle icon="💬" title="Last Response" />
                <pre style={{ fontSize: 12, color: buybackMsg.err ? 'var(--red)' : 'var(--green)', whiteSpace: 'pre-wrap' }}>{buybackMsg.text}</pre>
              </section>
            )}
          </>
        )}

        {/* ═══════════════════════ LAUNCHPAD ═══════════════════════ */}
        {tab === 'launchpad' && (
          <section className="card">
            <SectionTitle icon="🚀" title="Token Creation Launchpad" />
            <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 16 }}>
              Create a Token-2022 mint on Solana mainnet. Every action is signed by your connected
              wallet — the app never holds keys. Rent (~0.0014 SOL) is paid by the wallet.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 16 }}>
              <div>
                <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>TOKEN NAME</label>
                <input value={launchpadName} onChange={(e) => setLaunchpadName(e.target.value)} placeholder="e.g. MyToken" />
              </div>
              <div>
                <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>TICKER</label>
                <input value={launchpadTicker} onChange={(e) => setLaunchpadTicker(e.target.value)} placeholder="e.g. MTK" maxLength={6} />
              </div>
              <div>
                <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>SUPPLY (UI)</label>
                <input type="number" value={launchpadSupply} onChange={(e) => setLaunchpadSupply(e.target.value)} />
              </div>
              <div>
                <label style={{ fontSize: 10, color: 'var(--muted)', letterSpacing: 1 }}>DECIMALS</label>
                <input type="number" value={launchpadDecimals} onChange={(e) => setLaunchpadDecimals(Math.min(9, Math.max(0, Number(e.target.value))))} min={0} max={9} />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <button className="btn btn-gold" disabled={!wallet || launchpadLoading} onClick={() => runLaunchpad('create')}>
                {launchpadLoading ? '…' : 'Create Mint'}
              </button>
              <button className="btn btn-obsidian" disabled={!wallet || launchpadLoading || !launchedMint} onClick={() => runLaunchpad('mint')}>
                {launchpadLoading ? '…' : 'Mint Supply'}
              </button>
              <button className="btn btn-obsidian" disabled={!wallet || launchpadLoading || !launchedMint} onClick={() => runLaunchpad('burn')}>
                {launchpadLoading ? '…' : 'Burn'}
              </button>
            </div>

            {launchedMint && (
              <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 12, fontFamily: 'monospace', wordBreak: 'break-all' }}>
                Mint: {launchedMint}
              </div>
            )}

            {launchpadMsg.text && (
              <pre style={{ fontSize: 12, color: launchpadMsg.err ? 'var(--red)' : 'var(--green)', whiteSpace: 'pre-wrap' }}>{launchpadMsg.text}</pre>
            )}
          </section>
        )}

        {/* ═══════════════════════ WALLET ═══════════════════════ */}
        {tab === 'wallet' && (
          <>
            <section className="card">
              <SectionTitle icon="👛" title="Wallet Connection" />
              {!wallet ? (
                <>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                    {WALLET_TYPES.map((type) => {
                      const avail = availableWallets.includes(type)
                      return (
                        <button key={type} className={avail ? 'btn btn-gold' : 'btn btn-obsidian'} disabled={walletLoading} onClick={() => connectWallet(type)}>
                          {walletLoading ? 'Connecting…' : `${type.charAt(0).toUpperCase()}${type.slice(1)}${avail ? ' ✓' : ''}`}
                        </button>
                      )
                    })}
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--muted)' }}>
                    ✓ = wallet extension detected in this browser. Phantom, Solflare, Backpack and Glow
                    supported via Wallet Standard injection. If no wallet shows ✓, open ACHILLES inside
                    the wallet's in-app browser (phantom.app → browser).
                  </p>
                </>
              ) : (
                <>
                  <div className="grid" style={{ marginBottom: 16 }}>
                    <Stat label="Address" value={truncateAddress(wallet, 12, 8)} hint={walletType} />
                    <Stat label="SOL Balance" value={balance != null ? `${balance.toFixed(4)} SOL` : '—'} hint="native" />
                    <Stat label="Network" value="MAINNET" hint="api.mainnet-beta.solana.com" />
                    <Stat label="Chain Slot" value={chainStatus?.slot || '—'} hint={chainStatus?.ok ? `v${chainStatus.version}` : 'rpc down'} />
                  </div>
                  <button className="btn btn-red" onClick={handleDisconnect}>Disconnect</button>
                </>
              )}
            </section>

            {wallet && (
              <>
                <section className="card">
                  <SectionTitle icon="🪙" title={`Token Holdings (${holdings.length})`} />
                  {holdings.length === 0 ? (
                    <p style={{ fontSize: 12, color: 'var(--muted)' }}>No SPL / Token-2022 tokens found on this wallet.</p>
                  ) : (
                    <table>
                      <thead><tr><th>Mint</th><th>Amount</th><th>Decimals</th></tr></thead>
                      <tbody>
                        {holdings.map((h) => (
                          <tr key={h.mint}>
                            <td style={{ fontFamily: 'monospace', fontSize: 11 }}>{truncateAddress(h.mint, 10, 8)}</td>
                            <td>{h.uiAmount?.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td>
                            <td>{h.decimals}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>

                <section className="card">
                  <SectionTitle icon="⛓" title="On-Chain Activity (last 15)" />
                  {activity.length === 0 ? (
                    <p style={{ fontSize: 12, color: 'var(--muted)' }}>No recent transactions.</p>
                  ) : (
                    <div className="evlog">
                      {activity.map((s) => (
                        <div key={s.signature} className={`ev ${s.err ? 'err' : ''}`}>
                          <span style={{ color: 'var(--muted)' }}>{s.blockTime ? formatTime(s.blockTime) : '—'}</span>{' '}
                          <span style={{ fontFamily: 'monospace', fontSize: 10 }}>{s.signature.slice(0, 24)}…</span>
                          {s.err && <span style={{ color: 'var(--red)', marginLeft: 8 }}>FAILED</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </>
        )}

        {/* ═══════════════════════ SWAP ═══════════════════════ */}
        {tab === 'swap' && (
          <SwapPanel wallet={wallet} walletProvider={walletProvider} />
        )}

        {/* ═══════════════════════ WATCHLIST ═══════════════════════ */}
        {tab === 'watchlist' && (
          <WatchlistPanel
            trending={trending?.pools || []}
            signals={signals?.signals || []}
            selectedPool={selectedPool}
            onSelectPool={(pool) => { setSelectedPool(pool); setSelectedSymbol(pool); setTab('charts') }}
          />
        )}

        {/* ═══════════════════════ TRADE ═══════════════════════ */}
        {tab === 'trade' && <TradePanel wallet={wallet} />}

        {/* ═══════════════════════ FEED ═══════════════════════ */}
        {tab === 'feed' && (
          <section className="card">
            <SectionTitle icon="🔍" title={`Token Universe (${feed?.count || 0})`} />
            <span style={{ color: feed?.connected ? 'var(--green)' : 'var(--red)' }}>●</span>
            <table>
              <thead><tr><th>Symbol</th><th>Price</th><th>5m</th><th>1h</th><th>Vol</th><th>Surge</th><th>Trades</th><th>Liq</th><th>MCap</th></tr></thead>
              <tbody>
                {feed?.tokens?.slice(0, 50).map((t) => (
                  <tr key={t.symbol} style={{ background: t.interesting ? 'rgba(255, 179, 0, 0.03)' : 'transparent' }}>
                    <td>{t.symbol}</td>
                    <td>${t.priceUsd?.toFixed(6)}</td>
                    <td><PnlValue value={t.chg5m} /></td>
                    <td><PnlValue value={t.chg1h} /></td>
                    <td>{formatSol(t.volSol)}</td>
                    <td>{t.volSurge?.toFixed(1)}</td>
                    <td>{t.trades}</td>
                    <td>${(t.liqUsd / 1000).toFixed(0)}k</td>
                    <td>${(t.mcapUsd / 1000).toFixed(0)}k</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* ═══════════════════════ PAPER CONFIG ═══════════════════════ */}
        {tab === 'paperconfig' && <PaperConfig />}

        {/* ═══════════════════════ SETTINGS ═══════════════════════ */}
        {tab === 'settings' && (
          <section className="card">
            <SectionTitle icon="⚙" title="About" />
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.8 }}>
              <p>ACHILLES v2.0 — Trading + Wallet + Buyback + Market Command Center</p>
              <p>React 18 + Vite + Electron + Capacitor · Gold/Obsidian cyberpunk</p>
              <p>APEX-SOL bridge: http://127.0.0.1:8787 · Shared brain + on-chain knowledge: http://127.0.0.1:8788</p>
              <p>Market data: DexScreener + GeckoTerminal (no API keys required)</p>
              <p>Read-only by default — every trade tx is signed by your connected wallet.</p>
            </div>
          </section>
        )}

      </main>
    </div>
  )
}
