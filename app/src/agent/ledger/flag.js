// ── M1 · THE LEDGER FLAG (design §3; AUDIT S9 / S10) ───────────────────────────────────────────────────────────────
//
//   browser   localStorage['uct.agent.ledger']   = 'shadow' | 'on'     (anything else = off)
//   server    GET /api/agent/config → `ledger`   = 'shadow' | 'on'     (absent = off; the server honours UCT_AGENT_LEDGER only
//                                                                       for an admin on UCT_AGENT_LEDGER_USERS — S10)
//   effective min(browser, server), off < shadow < on — read at EVERY ledger.open (per request), never cached here.
//
// ⛔ ON-2 (the switch; S9 lifted for ONE allowlisted admin): `on` is reachable only when BOTH sides say it — the browser key
// AND a server that answered `on`, which it does only for an admin on UCT_AGENT_LEDGER_USERS while UCT_AGENT_LEDGER=on. Every
// member, and every admin not on the list, stays exactly as before. A config that never answered means off. Under `on` the
// turn body carries `ledger: 'on'` (agentClient.withTurnLedger) so the server asks the model for step items.

import { serverLedger, serverPlanner } from '../agentClient'
import { MODE_RANK } from './types'

export const LEDGER_KEY = 'uct.agent.ledger'
/** The modes this flag accepts (ON-2 adds 'on'; the server still decides who may have it). */
export const ACCEPTED_MODES = Object.freeze(['off', 'shadow', 'on'])

const accepted = (v) => (ACCEPTED_MODES.includes(v) ? v : 'off')

export function browserLedgerMode() {
  try { return accepted(String(globalThis.localStorage?.getItem(LEDGER_KEY) || '').trim().toLowerCase()) } catch { return 'off' }
}

// AUDIT-2 F2: planner v2 never asks the model for items and has no step-target enforcement path, so under a v2 server the
// server side is capped at shadow (the server's ledger_mode caps itself too): T1 / T3 never enforce on a v2 turn.
export function serverLedgerMode() {
  try {
    const s = accepted(serverLedger())
    return s === 'on' && serverPlanner() === 'v2' ? 'shadow' : s
  } catch { return 'off' }
}

// TEST SEAM (like trace._resetTurns): the census run (UCT_TEST_LEDGER=shadow, ledger/__census__/shadowSetup.js) sets the
// effective mode without a browser key or a server — capped by ACCEPTED like every other read.
let testMode = null
export const _setLedgerTestMode = (mode) => { testMode = mode == null ? null : accepted(mode) }

/** The effective mode for a request about to open: min(browser, server). */
export function ledgerMode() {
  if (testMode != null) return testMode
  const b = browserLedgerMode()
  if (b === 'off') return 'off'
  const s = serverLedgerMode()
  return MODE_RANK[b] <= MODE_RANK[s] ? b : s
}

// the harness door (design §3): window.__uctAgentLedger('shadow' | 'on') sets the browser key; anything else clears it
if (typeof window !== 'undefined') {
  window.__uctAgentLedger = (mode) => {
    try {
      if (accepted(String(mode || '')) === 'off') globalThis.localStorage?.removeItem(LEDGER_KEY)
      else globalThis.localStorage?.setItem(LEDGER_KEY, String(mode))
    } catch { /* no storage: stays off */ }
    return browserLedgerMode()
  }
}
