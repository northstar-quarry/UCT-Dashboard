// ── M1 · THE LEDGER FLAG (design §3; AUDIT S9 / S10) ───────────────────────────────────────────────────────────────
//
//   browser   localStorage['uct.agent.ledger']   = 'shadow'            (anything else = off)
//   server    GET /api/agent/config → `ledger`   = 'shadow'            (absent = off; the server honours UCT_AGENT_LEDGER only
//                                                                       for an admin on UCT_AGENT_LEDGER_USERS — S10)
//   effective min(browser, server), off < shadow < on — read at EVERY ledger.open (per request), never cached here.
//
// ⛔ S9: PR1 ships with `on` UNREACHABLE. ACCEPTED is ['off', 'shadow'] — the value 'on' reads as off, on both sides,
// until PR2a turns on its own part. A config that never answered means off.

import { serverLedger } from '../agentClient'
import { MODE_RANK } from './types'

export const LEDGER_KEY = 'uct.agent.ledger'
/** The modes PR1 accepts (S9). A later PR adds 'on' here — and only for its own part. */
export const ACCEPTED_MODES = Object.freeze(['off', 'shadow'])

const accepted = (v) => (ACCEPTED_MODES.includes(v) ? v : 'off')

export function browserLedgerMode() {
  try { return accepted(String(globalThis.localStorage?.getItem(LEDGER_KEY) || '').trim().toLowerCase()) } catch { return 'off' }
}

export function serverLedgerMode() {
  try { return accepted(serverLedger()) } catch { return 'off' }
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

// the harness door (design §3): window.__uctAgentLedger('shadow') sets the browser key; anything else clears it
if (typeof window !== 'undefined') {
  window.__uctAgentLedger = (mode) => {
    try {
      if (accepted(String(mode || '')) === 'off') globalThis.localStorage?.removeItem(LEDGER_KEY)
      else globalThis.localStorage?.setItem(LEDGER_KEY, String(mode))
    } catch { /* no storage: stays off */ }
    return browserLedgerMode()
  }
}
