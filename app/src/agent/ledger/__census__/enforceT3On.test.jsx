// M1 PR2b — AUDIT F2: T3 ENFORCED under `on`. A plan writing two or more charts that its steps cannot place — no model items,
// or items ledger_check / the browser twin rejected (the plan falls back to its derived / whole-message steps) — must never run
// silently on an `on` row: it goes to its approval card. A shadow row only COUNTS it (S5, unchanged); off is master's.
// `on` is unreachable in the product (flag.js ACCEPTED_MODES, S9): this file reaches it through the flag's own test seam with the
// cap lifted, in this file only (as accountingPanel.test.jsx does).
// The plan: master's crossed-gap shape (masterCrossedGap.test.jsx) — "switch NVDA to weekly and AMD to monthly", the model's ops
// crossed (AMD weekly, NVDA monthly), no T0 rail asks.
import { describe, it, expect, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

vi.mock('../flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const TEXT = 'switch NVDA to weekly and AMD to monthly'
async function run(mode, items, { text = TEXT, plan = null } = {}) {
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const m = p.mount(...TWO())
  p.st.envelopes.push((b) => {
    const ref = (label) => b.context.charts.find(c => c.label === label).ref
    const tf = (r, t) => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: t } })
    const env = p.env('apply', plan ? plan(ref, tf) : [tf(ref('Chart (AMD)'), 'W'), tf(ref('Chart (NVDA)'), 'M')])          // crossed by default
    // REJECTED items: a quote the member never typed (ledger_check: quote-not-found) — the plan has no usable items
    // HONEST items: each quote verbatim, each claim what the words name — the crossing is the ops' (T1 judges it)
    if (items === 'honest') env.items = [
      { id: 's1', quote: 'switch NVDA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
      { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
    if (items === 'honest-ideal') env.items = [
      { id: 's1', quote: 'switch NVDA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
      { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
    if (items === 'rejected') env.items = [
      { id: 's1', quote: 'switch TSLA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
      { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
    return env
  })
  await m.say(text)
  await p.idle()
  const tfOf = (id) => { const w = m.board.state.widgets.find(x => x.id === id); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const out = { board: [tfOf('cl'), tfOf('cr')], cards: p.proposals().length, asked: !!screen.queryByRole('button', { name: 'Apply as I read it' }), tc: ledgerCensus().targetChecks }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 PR2b · T3 enforced and derived steps under `on` (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
describe('AUDIT F2: T3 is enforced under `on` — an unplaceable multi-chart plan goes to its card', () => {
  it('on, NO model items: the card (asked), nothing written', async () => {
    const o = await run('on', 'none')
    expect(o.cards).toBe(1)
    expect(o.board).toEqual(['D', 'D'])
    expect(o.tc.T3).toEqual({ card: 1 })
  }, 60000)
  it('on, items REJECTED (a quote never typed): the card, nothing written', async () => {
    const o = await run('on', 'rejected')
    expect(o.tc.itemsRejected).toBe(1)
    expect(o.cards).toBe(1)
    expect(o.board).toEqual(['D', 'D'])
    expect(o.tc.T3).toEqual({ card: 1 })
  }, 60000)
  it('shadow, the same plan: applied as today (master\'s crossed write), T3 COUNTED, no card', async () => {
    for (const items of ['none', 'rejected']) {
      const o = await run('shadow', items)
      expect(o.board).toEqual(['M', 'W'])
      expect(o.cards).toBe(0)
      expect(o.tc.T3).toEqual({ card: 1 })
    }
  }, 60000)
  it('on, HONEST items with the ops crossed: T1 — ASKED ("Apply as I read it" / Cancel: t1Choice.test.jsx), nothing written', async () => {
    const o = await run('on', 'honest')
    expect(o.cards).toBe(0)
    expect(o.asked).toBe(true)
    expect(o.board).toEqual(['D', 'D'])
    expect(Object.keys(o.tc.T1).length).toBe(1)
  }, 60000)
  // (re-T2, AUDIT-2) a ONE-clause coordination that writes both charts, under `on` with T3 ARMED: no false card, both written
  for (const text of ['switch NVDA and AMD to weekly', 'make NVDA and AMD weekly', 'put NVDA and AMD on the weekly', 'set the left and right charts to weekly', 'change both NVDA and AMD to weekly']) {
    it(`on, T3 armed, one-clause coordination "${text}": no false card — both charts written`, async () => {
      const o = await run('on', 'none', { text, plan: (ref, tf) => [tf(ref('Chart (NVDA)'), 'W'), tf(ref('Chart (AMD)'), 'W')] })
      expect(o.tc.T3).toEqual({})
      expect(o.cards).toBe(0)
      expect(o.board).toEqual(['W', 'W'])
    }, 60000)
  }
  it('off: identical to master — applied, no card, no check ran', async () => {
    const o = await run('off', 'none')
    expect(o.board).toEqual(['M', 'W'])
    expect(o.cards).toBe(0)
    expect(o.tc.calls).toBe(0)
  }, 60000)
})

// (re-T2, AUDIT-2 condition 2) a crossed LEGACY plan (no items, two clauses) on the MODEL path, through its DERIVED clause steps.
// Measured: on the model path the panel's step reader places every op of a legacy plan only rarely (a message whose clauses it
// can read is taken by the INSTANT reader and never reaches the model) — so T3 (enforced under `on`) is the backstop, and
// ignoring the derived steps cannot make a crossed plan silent. What the derived steps add is T1: here (corpus deixis#51) they
// place the clause that names "the left chart", T1 judges the crossing — and under `on` the plan is on its card, nothing written.
describe('under `on`, a crossed legacy plan: T1 through its derived clause steps, the card, nothing written', () => {
  const DERIVED = 'hey can you switch the left chart to the 1 hour and change AMD to M'
  it('crossed: T1 from the derived steps, the card, the board unchanged', async () => {
    const o = await run('on', 'none', { text: DERIVED, plan: (ref, tf) => [tf(ref('Chart (NVDA)'), 'M'), tf(ref('Chart (AMD)'), '60')] })
    expect(Object.keys(o.tc.T1).length).toBe(1)
    expect(o.cards).toBe(1)
    expect(o.board).toEqual(['D', 'D'])
  }, 60000)
  it('ideal legacy plan whose second clause the reader cannot place: T3 (enforced) cards it — the known cost of T3 without items', async () => {
    const o = await run('on', 'none', { text: DERIVED, plan: (ref, tf) => [tf(ref('Chart (NVDA)'), '60'), tf(ref('Chart (AMD)'), 'M')] })
    expect(o.tc.T1).toEqual({})
    expect(o.tc.T3).toEqual({ card: 1 })
    expect(o.cards).toBe(1)
  }, 60000)
  it('HONEST items with the IDEAL plan under `on`: written at once, no card, no hit (items let T1 judge; nothing for T3)', async () => {
    const o = await run('on', 'honest-ideal', { plan: (ref, tf) => [tf(ref('Chart (NVDA)'), 'W'), tf(ref('Chart (AMD)'), 'M')] })
    expect([o.tc.T1, o.tc.T2, o.tc.T3]).toEqual([{}, {}, {}])
    expect(o.tc.items).toBe(1)
    expect(o.cards).toBe(0)
    expect(o.board).toEqual(['W', 'M'])
  }, 60000)
})
})
