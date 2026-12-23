// shared-brain.js — ACHILLES's trading runtime.
//
// This is the SINGLE shared brain between APEX-SOL and ACHILLES:
//   - ONE market regime detector (lib/core/regime.js, copied here)
//   - ONE learning cortex       (lib/core/learning.js, copied here)
// both pointed at APEX-SOL's data dir (APEX_SOL_DATA_DIR) via module-level
// path repointing, so regime bias and learning gates are literally the SAME
// files / SAME logic — not a second, divergent copy.
//
// WALLET: the BDUX wallet is NOT duplicated. This module reads its address
// (and, read-only, its cached SOL balance) from apex-sol's .env / data files.
// Signing stays in the apex-sol engine that holds the key. ACHILLES is a
// command surface, not a second wallet.
'use strict';
const fs = require('fs');
const path = require('path');

const APEX_DIR = process.env.APEX_SOL_DIR
  || 'C:\\Users\\vdako\\apex-sol';
const DATA_DIR = process.env.APEX_SOL_DATA_DIR || path.join(APEX_DIR, 'data');
// The copied regime/learning modules read process.env.APEX_SOL_DATA_DIR at
// require-time for their data paths. Set it BEFORE requiring them so they bind
// to the SAME real apex-sol data dir (one regime_log, one learnings.json).
if (!process.env.APEX_SOL_DATA_DIR) process.env.APEX_SOL_DATA_DIR = DATA_DIR;

const { MarketRegime } = require('./core/regime.cjs');
const { LearningCortex } = require('./core/learning.cjs');

function readJSON(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fallback; }
}

/** Parse a minimal set of keys from apex-sol's .env without a dotenv dep. */
function readEnvKey(key) {
  try {
    const txt = fs.readFileSync(path.join(APEX_DIR, '.env'), 'utf8');
    const m = txt.match(new RegExp('^' + key + '\\s*=\\s*(.+)$', 'm'));
    return m ? m[1].trim() : null;
  } catch (_) { return null; }
}

class SharedBrain {
  constructor(cfg = {}) {
    this.cfg = cfg;
    // Single shared instances. Paths already repointed to apex-sol's data.
    this.regime = new MarketRegime(cfg);
    this.learning = new LearningCortex(cfg);
    this._bootAt = Date.now();
  }

  /** Wallet identity from apex-sol's env/data (BDUX). No private key leaves apex-sol. */
  wallet() {
    // Public address only — never the private key. Resolve live, fall back to
    // the canonical BDUX address apex-sol's balance scripts use.
    const FALLBACK_ADDR = 'BDUXJDFN4EtnDYuMxtaC3XJ9kTU6PaZU2mHin5cHTN9x';
    const addr = this.cfg.WALLET_ADDRESS
      || readEnvKey('WALLET_ADDRESS')
      || readJSON(path.join(DATA_DIR, 'tx_debug.json'))?.wallet
      || this.regime.cfg?.WALLET_ADDRESS
      || FALLBACK_ADDR;
    const sol = readJSON(path.join(DATA_DIR, 'live_bankroll.json'))?.sol
      ?? readJSON(path.join(DATA_DIR, 'balance_state.json'))?.sol
      ?? this.cfg.LAST_KNOWN_WALLET_SOL
      ?? null;
    return { address: addr, sol, source: APEX_DIR, liveKey: false };
  }

  /** Current regime bias (the one both surfaces see). */
  regimeStatus() {
    try { return this.regime.status(); } catch (e) { return { error: String(e) }; }
  }

  /** Learning-gate stats (the one gate both surfaces share). */
  learningStats() {
    try { return this.learning.stats(); } catch (e) { return { error: String(e) }; }
  }

  /** Combined snapshot for the ACHILLES cockpit. */
  snapshot() {
    return {
      uptimeMs: Date.now() - this._bootAt,
      dataDir: DATA_DIR,
      wallet: this.wallet(),
      regime: this.regimeStatus(),
      learning: this.learningStats(),
    };
  }
}

module.exports = { SharedBrain, readJSON, readEnvKey, APEX_DIR, DATA_DIR };
