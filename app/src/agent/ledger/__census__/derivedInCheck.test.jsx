// M1 PR2a — DERIVED STEPS STAY INSIDE THE CHECK (AUDIT-1 + AUDIT-2 ruling (b), 11-29). A legacy model plan (no items, two or more
// clauses) is split into derived clause steps for T1 / T2 / T3 and the verdict — and those steps are NEVER added to the ledger
// row (its step set stays the request's own, which PR3's accounting reads). A derived WRITE clause no plan op landed on is counted,
// content-free (targetChecks.uncoveredWrite); no "Not acted on" logic is added here (dropped-clause accounting is PR2b's items).
// Shadow, through the real panel:
//   (1) a plan omitting a derived write clause → uncoveredWrite +1, and no row step comes from a derived clause
//   (2) one-clause COORDINATIONS with their ideal plan (both charts written) → 0 T1 / T2 / T3 hits
//   (3) CROSSED legacy plans (master's five crossed phrasings, no items) → still a T1 or T3 hit; master's board as before
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, TWO, bareSettings } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger, registerTargets } from '../ledger'
import { checkRowTargets } from '../targetCheck'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

async function run({ text, board = TWO(), plan, check = true }) {
  _resetLedger(); _setLedgerTestMode('shadow')
  // the CONTROL: the same run with the target check unregistered — the row's steps are then the request's own (PR1 / PR3)
  registerTargets(check ? { check: checkRowTargets } : null)
  const p = setupPanel()
  const m = p.mount(...board)
  p.st.envelopes.push((b) => p.env('apply', plan((label) => b.context.charts.find(c => c.label === label)?.ref, b)))
  await m.say(text)
  await p.idle()
  const tfOf = (id) => { const w = m.board.state.widgets.find(x => x.id === id); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const c = ledgerCensus()
  const row = c.rows.find(r => r.entry === 'send')
  // the row's step SET, by what a step is (source, span, parent) — the check must leave it exactly as the request made it
  const out = { tc: c.targetChecks, rowSteps: JSON.stringify((row?.steps || []).map(s => [s.spanSource, s.span, s.parent || null])), board: m.board.state.widgets.filter(w => w.type === 'chart').map(w => tfOf(w.id)) }
  cleanup(); _setLedgerTestMode(null); registerTargets({ check: checkRowTargets })
  return out
}
const tf = (ref, t) => ({ action: 'chart.setTimeframe', target: ref, args: { timeframe: t } })

describe('derived steps stay inside the check: they judge, they never become row steps', () => {
  it('(1) a plan omitting a derived WRITE clause: uncoveredWrite +1 against the full plan, and no row step from a derived clause', async () => {
    const ONE = [[{ id: 'c', type: 'chart', x: 0, y: 0, w: 24, h: 10, color: 'N', opts: { settings: bareSettings() } }], { 'N:c': 'QQQ' }]
    // accountingPanel's own DROP message (it reaches the model): the full plan does both write clauses; the other drops "add rsi"
    const text = 'make the qqq chart weekly, then add rsi, and tell me what you think of the setup'
    const full = await run({ text, board: ONE,
      plan: (ref, b) => [tf(ref('Chart (QQQ)'), 'W'), { action: 'indicator.add', target: (b.context.indicatorEdits || [])[0]?.ref, args: { defId: 'rsi', inputs: null } }] })
    const dropped = await run({ text, board: ONE, plan: (ref) => [tf(ref('Chart (QQQ)'), 'W')] })
    expect(full.tc.calls).toBeGreaterThan(0)                    // the model path's check ran
    expect(dropped.tc.uncoveredWrite - full.tc.uncoveredWrite).toBe(1)
    // no row step is added by the check: the step set equals the control's (the same run with the check unregistered)
    expect(dropped.rowSteps).toBe((await run({ text, board: ONE, plan: (ref) => [tf(ref('Chart (QQQ)'), 'W')], check: false })).rowSteps)
    expect(full.rowSteps).toBe((await run({ text, board: ONE, check: false,
      plan: (ref, b) => [tf(ref('Chart (QQQ)'), 'W'), { action: 'indicator.add', target: (b.context.indicatorEdits || [])[0]?.ref, args: { defId: 'rsi', inputs: null } }] })).rowSteps)
  }, 60000)
  for (const text of ['switch NVDA and AMD to weekly', 'make NVDA and AMD weekly', 'put NVDA and AMD on the weekly', 'set the left and right charts to weekly', 'change both NVDA and AMD to weekly']) {
    it(`(2) one-clause coordination, ideal plan — 0 false T1 / T2 / T3: "${text}"`, async () => {
      const o = await run({ text, plan: (ref) => [tf(ref('Chart (NVDA)'), 'W'), tf(ref('Chart (AMD)'), 'W')] })
      expect([o.tc.T1, o.tc.T2, o.tc.T3]).toEqual([{}, {}, {}])
      expect(o.board).toEqual(['W', 'W'])
    }, 60000)
  }
  for (const text of ['switch NVDA to weekly and AMD to monthly', 'NVDA weekly please, and AMD monthly', 'could you set NVDA to a weekly view and AMD to a monthly one',
    'weekly for NVDA, monthly for AMD', 'give NVDA the weekly timeframe and give AMD the monthly timeframe']) {
    it(`(3) a crossed LEGACY plan (no items) still hits T1 or T3 — "${text}"`, async () => {
      const o = await run({ text, plan: (ref) => [tf(ref('Chart (AMD)'), 'W'), tf(ref('Chart (NVDA)'), 'M')] })
      expect(Object.keys(o.tc.T1).length + Object.keys(o.tc.T3).length).toBeGreaterThan(0)
      expect(o.board).toEqual(['M', 'W'])                       // shadow: master's write, unchanged
    }, 60000)
  }
})
