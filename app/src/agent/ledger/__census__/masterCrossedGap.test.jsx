// M1 PR2a — THE MASTER GAP, PINNED (the probe of 11-29; evidence for PR2b). Five phrasings every T0 rail lets through, with a
// model plan that CROSSES the two charts (the weekly change on the chart the words gave monthly, and back). Pinned here:
//   master    applies the crossed plan SILENTLY — no question, a receipt, both charts written the wrong way round
//   PR2a      (shadow) the check WOULD card it: T3 (the plan writes two charts and, with no model items before PR2b, its
//             clauses cannot be mapped to steps); T1 cannot judge it without step spans — PR2b's items give it those
// When PR2b lands, this file is where the gap closes: T1 judges the same rows from the model's items.
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

export const CROSSED_PHRASINGS = [
  'switch NVDA to weekly and AMD to monthly',
  'NVDA weekly please, and AMD monthly',
  'could you set NVDA to a weekly view and AMD to a monthly one',
  'weekly for NVDA, monthly for AMD',
  'give NVDA the weekly timeframe and give AMD the monthly timeframe',
]

async function run(text, mode) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const m = p.mount(...TWO())
  const tf = (b, label, t) => ({ action: 'chart.setTimeframe', target: b.context.charts.find(c => c.label === label).ref, args: { timeframe: t } })
  p.st.envelopes.push(b => p.env('apply', [tf(b, 'Chart (AMD)', 'W'), tf(b, 'Chart (NVDA)', 'M')]))     // crossed
  await m.say(text)
  await p.idle()
  const tfOf = (id) => m.board.state.widgets.find(w => w.id === id)?.opts?.settings?.tf || m.board.state.widgets.find(w => w.id === id)?.opts?.tf
  const out = { turns: p.turns(), questions: p.transcript().includes('?') && /Which chart|Did you mean/.test(p.transcript()), nvda: tfOf('cl'), amd: tfOf('cr'), census: ledgerCensus() }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe('the master gap: a crossed model plan is applied silently; PR2a (shadow) would card it', () => {
  for (const text of CROSSED_PHRASINGS) {
    it(text, async () => {
      const off = await run(text, 'off')
      expect(off.turns).toBe(1)                                       // the model was asked (no instant reader takes it)
      expect(off.questions).toBe(false)                               // no T0 rail asked
      expect([off.nvda, off.amd]).toEqual(['M', 'W'])                 // MASTER: written the wrong way round, silently
      const sh = await run(text, 'shadow')
      expect([sh.nvda, sh.amd]).toEqual(['M', 'W'])                   // shadow changes nothing
      const tc = sh.census.targetChecks
      expect(tc.T3).toEqual({ card: 1 })                              // PR2a WOULD card it (T3; shadow-only until PR2b, S5)
      expect(tc.T1).toEqual({})                                       // T1 needs step spans: PR2b's model items
      expect(sh.census.orphans).toBe(0)
    }, 60000)
  }
})
