// M1 — T1's "Apply as I read it" CHOICE (design §1.3 T1; closes PR2b's known gap 1). Under `on`, a CROSSED plan with exactly one
// reading that fits every step is ASKED, not carded: "I read each part of your request as being about these charts: …", with
// "Apply as I read it" (exactly the re-aimed ops — each op on the chart its own words name) and Cancel (writes nothing). The
// choice is a card BUTTON, never words. End to end on the panel; `on` through the flag's test seam (cap lifted, this file only).
// The plan: "switch NVDA to weekly and AMD to monthly", the model's ops crossed (AMD weekly, NVDA monthly), honest items.
import { describe, it, expect, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger, registerTargets } from '../ledger'
import { checkRowTargets } from '../targetCheck'
import { stepChoiceSnapshot, stepChoiceStale } from '../../useAgent'
import { settingsWithRsi } from '../../__fixtures__/stateBoard'
import { mergeChartSettings } from '../../../components/chart/chartDefaults'

vi.mock('../flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const TEXT = 'switch NVDA to weekly and AMD to monthly'
async function run(mode, pick = null) {
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const m = p.mount(...TWO())
  p.st.envelopes.push((b) => {
    const ref = (label) => b.context.charts.find(c => c.label === label).ref
    const tf = (r, t) => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: t } })
    const env = p.env('apply', [tf(ref('Chart (AMD)'), 'W'), tf(ref('Chart (NVDA)'), 'M')])          // crossed
    env.items = [
      { id: 's1', quote: 'switch NVDA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
      { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
    return env
  })
  await m.say(TEXT)
  await p.idle()
  const tfOf = (id) => { const w = m.board.state.widgets.find(x => x.id === id); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const asked = { apply: !!screen.queryByRole('button', { name: 'Apply as I read it' }), cancel: !!screen.queryByRole('button', { name: 'Cancel' }),
    text: screen.getByTestId('agent-transcript').textContent }
  const before = [tfOf('cl'), tfOf('cr')]
  if (pick) { await m.click(pick); await p.idle() }
  const out = { asked, before, board: [tfOf('cl'), tfOf('cr')], cards: p.proposals().length, turns: p.turns(), tc: ledgerCensus().targetChecks }
  cleanup(); _setLedgerTestMode(null)
  return out
}

// (pins, 11-30) the same panel run with each piece configurable: the message, the model's ops and items, the disposition, the
// mount options, and what happens to the board BETWEEN the question and the pick
async function runWith({ mode = 'on', text = TEXT, disposition = 'apply', plan, items, board = TWO(), mountOpts = {}, hostPatch = null, between = null, pick = null }) {
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const m = p.mount(...board, mountOpts)
  if (hostPatch) Object.assign(m.h, hostPatch)
  p.st.envelopes.push((b) => {
    const ref = (label) => b.context.charts.find(c => c.label === label).ref
    return { ...p.env(disposition, plan(ref)), items: items(ref) }
  })
  await m.say(text)
  await p.idle()
  const w = (id) => m.board.state.widgets.find(x => x.id === id)
  const tfOf = (id) => w(id)?.opts?.settings?.tf || w(id)?.opts?.tf || 'D'
  const asked = !!screen.queryByRole('button', { name: 'Apply as I read it' })
  const cardsAtAsk = p.proposals().length
  const instancesBefore = p.instancesOn(m.board, 'cl').length
  if (between) between(m.board, m.h)
  let after = ''
  if (pick && asked) { after = await m.click(pick); await p.idle() }
  const out = { asked, cardsAtAsk, board: [tfOf('cl'), tfOf('cr')], after, turns: p.turns(),
    staleRecorded: p.st.calls.some(c => c[1] === '/api/agent/record' && JSON.stringify(c[2] || {}).includes('refused-stale-pick')),
    transcript: p.transcript(), cards: p.proposals().length, instances: p.instancesOn(m.board, 'cl').length, instancesBefore, tc: ledgerCensus().targetChecks }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 T1 · the "Apply as I read it" choice under `on` (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
describe('T1 under `on`: "Apply as I read it" / Cancel — a card button, each applying exactly its reading', () => {
  it('the question: each step\'s words and the chart they name; the two choices; nothing written yet', async () => {
    const o = await run('on')
    expect(o.asked.apply).toBe(true)
    expect(o.asked.cancel).toBe(true)
    expect(o.asked.text).toMatch(/I read each part of your request as being about these charts:/)
    expect(o.asked.text).toMatch(/“switch NVDA to weekly” → Chart \(NVDA\)/)
    expect(o.asked.text).toMatch(/“AMD to monthly” → Chart \(AMD\)/)
    expect(o.before).toEqual(['D', 'D'])
    expect(o.cards).toBe(0)
    expect(o.tc.T1).toEqual({ ask: 1 })
  }, 60000)
  it('"Apply as I read it": exactly the reading — NVDA weekly, AMD monthly (each op on the chart its words name)', async () => {
    const o = await run('on', 'Apply as I read it')
    expect(o.board).toEqual(['W', 'M'])
    expect(o.turns).toBe(1)                                      // no second model call: the choice runs the re-aimed ops
  }, 60000)
  it('Cancel: nothing written', async () => {
    const o = await run('on', 'Cancel')
    expect(o.board).toEqual(['D', 'D'])
  }, 60000)
  it('shadow and off: unchanged vs master — the crossed plan is written as master writes it, nothing asked', async () => {
    for (const mode of ['shadow', 'off']) {
      const o = await run(mode)
      expect(o.asked.apply).toBe(false)
      expect(o.board).toEqual(['M', 'W'])
      expect(o.cards).toBe(0)
    }
  }, 60000)
})
describe('T1 choice pins (11-30): a stale pick, a propose plan, the rails on Apply', () => {
  const tf = (r, t) => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: t } })
  const crossed = (ref) => [tf(ref('Chart (AMD)'), 'W'), tf(ref('Chart (NVDA)'), 'M')]
  const honest = (ref) => [
    { id: 's1', quote: 'switch NVDA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
    { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
  // two saved layouts holding the same two charts (the same widget ids): between the question and the pick only the open
  // layout — the board epoch chooseTarget checks — moves, so the re-aimed ops would still find both charts
  const LAYOUTS = { layouts: { entries: [{ id: 1, name: 'Mine' }, { id: 2, name: 'Other' }], active: 1 } }
  // "Apply as I read it" is bound to the board as it was when asked: each change between the question and the pick → refused
  // and recorded as a stale pick ('refused-stale-pick', as a rail pick is), nothing written. Each row trips exactly one check.
  const STALE = /Your board changed since I asked, so I didn’t change anything — ask again and pick from the charts as they are now\./
  const expectStale = (o) => {
    expect(o.asked).toBe(true)
    expect(o.board).toEqual(['D', 'D'])
    expect(o.after).toMatch(STALE)
    expect(o.staleRecorded).toBe(true)
    expect(o.cards).toBe(0)
    expect(o.turns).toBe(1)
  }
  it('stale pick — control: nothing changed between the question and the pick, the reading is applied', async () => {
    expect((await runWith({ plan: crossed, items: honest, pick: 'Apply as I read it' })).board).toEqual(['W', 'M'])
    const o = await runWith({ plan: crossed, items: honest, mountOpts: LAYOUTS, pick: 'Apply as I read it' })
    expect(o.board).toEqual(['W', 'M'])
    expect(o.staleRecorded).toBe(false)
  }, 60000)
  it('stale pick — another layout open (the board epoch moved, the same widget ids): refused, nothing written', async () => {
    expectStale(await runWith({ plan: crossed, items: honest, mountOpts: LAYOUTS, between: (b) => { b.state.layouts.activeId = 2 }, pick: 'Apply as I read it' }))
  }, 60000)
  it('stale pick — a chart the reading writes shows another ticker now (NVDA → TSLA): refused, nothing written', async () => {
    expectStale(await runWith({ plan: crossed, items: honest, between: (b) => { b.state.groupSyms = { ...b.state.groupSyms, 'N:cl': 'TSLA' } }, pick: 'Apply as I read it' }))
  }, 60000)
  it('stale pick — a chart the reading writes was removed: refused, nothing written', async () => {
    const o = await runWith({ plan: crossed, items: honest, between: (b) => { b.state.widgets = b.state.widgets.filter(w => w.id !== 'cl') }, pick: 'Apply as I read it' })
    expect(o.after).toMatch(STALE)
    expect(o.staleRecorded).toBe(true)
    expect(o.board).toEqual(['D', 'D'])                          // (cl is gone: its 'D' is the default read of no chart)
    expect(o.cards).toBe(0)
  }, 60000)
  it('stale pick — a chart was ADDED (the board around the reading changed): refused, nothing written', async () => {
    const add = (b) => { b.state.widgets = [...b.state.widgets, { id: 'cx', type: 'chart', x: 0, y: 20, w: 24, h: 10, color: 'A', opts: {} }] }
    expectStale(await runWith({ plan: crossed, items: honest, between: add, pick: 'Apply as I read it' }))
  }, 60000)
  it('stale pick — the board cannot be listed at the pick (charts.list throws): refused, nothing written', async () => {
    const o = await runWith({ plan: crossed, items: honest, pick: 'Apply as I read it',
      between: (_b, h) => { h.charts.list = () => { throw new Error('the board could not be read') } } })
    expectStale(o)
  }, 60000)
  it('stale pick — unreadable BOTH when asked and at the pick: an unreadable board never equals an unreadable board', () => {
    const host = { charts: { list: () => { throw new Error('the board could not be read') }, read: (r) => (r === 'c1' ? { ref: 'c1', symbol: 'NVDA' } : null) } }
    const ops = [{ action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }]
    const rest = stepChoiceSnapshot(host, ops).rest                       // the snapshot's record of the unreadable board
    expect(rest).toBeNull()
    // (the reading itself bound to its chart, the layout unchanged: only the unreadable board can make it stale)
    expect(stepChoiceStale({ layout: null, rest, charts: [{ chartRef: 'c1', fp: 'NVDA' }], ops }, host)).toBe(true)
    const readable = { charts: { ...host.charts, list: () => [{ ref: 'c1', symbol: 'NVDA' }] } }
    expect(stepChoiceStale({ layout: null, rest: '', charts: [{ chartRef: 'c1', fp: 'NVDA' }], ops }, readable)).toBe(false)   // control
  })
  it('a crossed plan the model PROPOSES keeps its approval card and is never asked', async () => {
    // (end to end, both layers: checkSteps cards a propose verdict (stepTargets.test.js "propose: …"), and the panel offers the
    //  choice only for disposition 'apply' (the stubbed-verdict row below) — each guard has its own row)
    const o = await runWith({ plan: crossed, items: honest, disposition: 'propose' })
    expect(o.tc.T1).toEqual({ ask: 1 })                          // T1 judged it (a single reading) …
    expect(o.asked).toBe(false)                                  // … but a propose plan is never the "Apply as I read it" question
    expect(o.transcript).not.toMatch(/I read each part of your request as being about these charts:/)
    expect(o.cardsAtAsk).toBe(1)
    expect(o.board).toEqual(['D', 'D'])
  }, 60000)
  it('the panel\'s own guard: a verdict that ASKS on a PROPOSE plan (checkSteps\' card conversion bypassed) → the card, no question', async () => {
    // (registerTargets seam: a stub check whose verdict carries the "Apply as I read it" ask whatever the disposition — so only
    //  useAgent's `disposition === 'apply'` keeps a propose plan off the question)
    registerTargets({ check: (_row, ops, ctx) => (ctx.path !== 'model' ? null : {
      verdict: { rule: 'T1', ask: { text: 'I read each part of your request as being about these charts:', lines: [],
        choices: [{ ref: 'steps:apply', label: 'Apply as I read it', ops: ops.map((o, i) => ({ ...o, target: ops[1 - i]?.target ?? o.target })) }, { ref: 'steps:cancel', label: 'Cancel', ops: [] }] } },
      hits: { T1: 'ask' }, targets: [], judged: true }) })
    try {
      const prop = await runWith({ plan: crossed, items: honest, disposition: 'propose' })
      expect(prop.asked).toBe(false)
      expect(prop.cardsAtAsk).toBe(1)
      expect(prop.board).toEqual(['D', 'D'])
      const app = await runWith({ plan: crossed, items: honest })        // (the stub is live: an apply plan IS asked)
      expect(app.asked).toBe(true)
    } finally { registerTargets({ check: checkRowTargets }) }
  }, 60000)
  // (fail closed) a reading bound to NO chart (chartsWrittenOn resolves none of its ops) has nothing to check a stale pick against
  const askingStub = (opsOf) => ({ check: (_row, ops, ctx) => (ctx.path !== 'model' ? null : {
    verdict: { rule: 'T1', ask: { text: 'I read each part of your request as being about these charts:', lines: [],
      choices: [{ ref: 'steps:apply', label: 'Apply as I read it', ops: opsOf(ops) }, { ref: 'steps:cancel', label: 'Cancel', ops: [] }] } },
    hits: { T1: 'ask' }, targets: [], judged: true }) })
  it('fail closed at the question: a reading whose ops resolve to no chart is never offered — the card, nothing written', async () => {
    registerTargets(askingStub((ops) => ops.map(o => ({ ...o, target: 'no-such-chart' }))))
    try {
      const o = await runWith({ plan: crossed, items: honest })
      expect(o.asked).toBe(false)
      expect(o.transcript).not.toMatch(/I read each part of your request as being about these charts:/)
      expect(o.cardsAtAsk).toBe(1)
      expect(o.board).toEqual(['D', 'D'])
      // a reading of NO chart-kind op that resolves to no chart at all (a watchlist op alone): not offered either
      registerTargets(askingStub(() => [{ action: 'watchlist.add', target: 'wl1', args: { symbols: ['AAPL'] } }]))
      const w = await runWith({ plan: crossed, items: honest })
      expect(w.asked).toBe(false)
      expect(w.cardsAtAsk).toBe(1)
      // (control: the same stub, its reading re-aimed onto REAL charts, is asked and applied)
      registerTargets(askingStub((ops) => ops.map((o, i) => ({ ...o, target: ops[1 - i]?.target ?? o.target }))))
      const real = await runWith({ plan: crossed, items: honest, pick: 'Apply as I read it' })
      expect(real.asked).toBe(true)
      expect(real.board).toEqual(['W', 'M'])
    } finally { registerTargets({ check: checkRowTargets }) }
  }, 60000)
  it('fail closed at the pick: a snapshot that binds a non-empty reading to no chart is stale', () => {
    const host = { charts: { list: () => [], read: () => null } }
    const ops = [{ action: 'chart.setTimeframe', target: 'no-such-chart', args: { timeframe: 'W' } }]
    const snap = stepChoiceSnapshot(host, ops)
    expect(snap.charts).toEqual([])
    expect(stepChoiceStale({ ops, ...snap }, host)).toBe(true)
    const wl = [{ action: 'watchlist.add', target: 'wl1', args: { symbols: ['AAPL'] } }]      // (no chart-kind op: the empty set alone)
    expect(stepChoiceStale({ ops: wl, ...stepChoiceSnapshot(host, wl) }, host)).toBe(true)
    expect(stepChoiceStale({ ops: [], ...stepChoiceSnapshot(host, []) }, host)).toBe(false)   // (control: nothing else differs)
  })
  it('fail closed by target kind: a PARTIAL reading (one chart op bound, another chart op bound to no chart) → the card, no question', async () => {
    // the first op re-aimed onto a real chart, the second aimed at a chart that resolves to none: the reading is not offered
    registerTargets(askingStub((ops) => [{ ...ops[0], target: ops[1].target }, { ...ops[1], target: 'no-such-chart' }]))
    try {
      const o = await runWith({ plan: crossed, items: honest })
      expect(o.asked).toBe(false)
      expect(o.cardsAtAsk).toBe(1)
      expect(o.board).toEqual(['D', 'D'])
      // a chart op plus an op of ANOTHER kind (a watchlist: it needs no chart, the rails meet it on Apply) is still offered
      registerTargets(askingStub((ops) => [{ ...ops[0], target: ops[1].target }, { action: 'watchlist.add', target: 'wl1', args: { symbols: ['AAPL'] } }]))
      expect((await runWith({ plan: crossed, items: honest })).asked).toBe(true)
    } finally { registerTargets({ check: checkRowTargets }) }
  }, 60000)
  it('fail closed by target kind at the pick: a chart op whose chart is not in the snapshot is stale', () => {
    const host = { charts: { list: () => [{ ref: 'c1', symbol: 'NVDA' }], read: (r) => (r === 'c1' ? { ref: 'c1', symbol: 'NVDA' } : null) } }
    const on = (t) => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: 'W' } })
    const bound = { layout: null, rest: '', charts: [{ chartRef: 'c1', fp: 'NVDA' }] }
    expect(stepChoiceStale({ ...bound, ops: [on('c1')] }, host)).toBe(false)                  // control: every chart op bound
    expect(stepChoiceStale({ ...bound, ops: [on('c1'), on('c9')] }, host)).toBe(true)         // c9 is in no snapshot
    expect(stepChoiceStale({ ...bound, ops: [on('c1'), { action: 'watchlist.add', target: 'wl1', args: { symbols: ['AAPL'] } }] }, host)).toBe(false)
  })
  it('"Apply as I read it" still goes through the rails: a re-aimed op the state rail refuses is refused, nothing written', async () => {
    // "add my Dark template to NVDA": the model crossed it onto AMD (no indicators to lose). The reading puts the template on NVDA,
    // whose RSI it would REPLACE under additive words — the state rail refuses the whole plan (as it refuses the ideal plan).
    const text = 'add my Dark template to NVDA and make AMD weekly'
    const prefs = { chart_templates: JSON.stringify([{ id: 't1', name: 'Dark', settings: mergeChartSettings(null) }]) }
    const board = [[{ id: 'cl', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N', opts: { settings: settingsWithRsi() } },
      { id: 'cr', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N', opts: {} }], { 'N:cl': 'NVDA', 'N:cr': 'AMD' }]
    const tpl = (r) => ({ action: 'chart.applyTemplate', target: r, args: { template: 'Dark' } })
    const o = await runWith({ text, board, hostPatch: { prefs: { read: () => prefs, merge: async () => true, write: async () => true } },
      plan: (ref) => [tpl(ref('Chart (AMD)')), tf(ref('Chart (NVDA)'), 'W')],
      items: (ref) => [
        { id: 's1', quote: 'add my Dark template to NVDA', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
        { id: 's2', quote: 'make AMD weekly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }],
      pick: 'Apply as I read it' })
    expect(o.asked).toBe(true)
    expect(o.cards).toBe(0)                                      // not even a card (applyTemplate is confirm-risk: past the rail, a card)
    expect(o.board).toEqual(['D', 'D'])
    expect(o.instances).toBe(o.instancesBefore)               // NVDA's indicators untouched
    expect(o.after).toMatch(/I didn’t change anything: you asked to add, but this would replace RSI/)
  }, 60000)
  it('a CONFIRM-risk op in the reading: "Apply as I read it" puts it on its approval card — nothing written', async () => {
    // (the same crossing, words that pick the template: no rail objects) chart.applyTemplate is risk 'confirm': its card, always
    const text = 'apply my Dark template to NVDA and make AMD weekly'
    const prefs = { chart_templates: JSON.stringify([{ id: 't1', name: 'Dark', settings: mergeChartSettings(null) }]) }
    const board = [[{ id: 'cl', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N', opts: { settings: settingsWithRsi() } },
      { id: 'cr', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N', opts: {} }], { 'N:cl': 'NVDA', 'N:cr': 'AMD' }]
    const tpl = (r) => ({ action: 'chart.applyTemplate', target: r, args: { template: 'Dark' } })
    const o = await runWith({ text, board, hostPatch: { prefs: { read: () => prefs, merge: async () => true, write: async () => true } },
      plan: (ref) => [tpl(ref('Chart (AMD)')), tf(ref('Chart (NVDA)'), 'W')],
      items: (ref) => [
        { id: 's1', quote: 'apply my Dark template to NVDA', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
        { id: 's2', quote: 'make AMD weekly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }],
      pick: 'Apply as I read it' })
    expect(o.asked).toBe(true)
    expect(o.board).toEqual(['D', 'D'])
    expect(o.instances).toBe(o.instancesBefore)
    expect(o.cards).toBe(1)
    expect(o.after).toMatch(/Chart \(NVDA\): Apply your chart template “Dark”/)    // the reading: the template on NVDA …
    expect(o.after).toMatch(/Chart \(AMD\): Switch timeframe to Weekly/)           // … AMD weekly — on the card, not yet run
  }, 60000)
  it('a click carrying a ref that is not the pending "Apply as I read it" (an earlier question\'s choice) runs nothing', async () => {
    _resetLedger(); _setLedgerTestMode('on')
    const p = setupPanel()
    const m = p.mount(...TWO())
    const sym = (r, s) => ({ action: 'chart.setSymbol', target: r, args: { symbol: s } })
    const refIn = (b) => (label) => b.context.charts.find(c => c.label === label).ref
    // first an earlier question with chart choices of its own (their refs are chart refs) …
    p.st.envelopes.push((b) => ({ ...p.env('apply', [sym(refIn(b)('Chart (AMD)'), 'AAPL'), sym(refIn(b)('Chart (NVDA)'), 'MSFT')]),
      items: [{ id: 's1', quote: 'switch the NVDA chart to AAPL', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: refIn(b)('Chart (NVDA)') }], depends_on: [] },
        { id: 's2', quote: 'the AMD chart to MSFT', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: refIn(b)('Chart (AMD)') }], depends_on: [] }] }))
    await m.say('switch the NVDA chart to AAPL and the AMD chart to MSFT')
    await p.idle()
    // … then the T1 question, pending
    p.st.envelopes.push((b) => ({ ...p.env('apply', crossed(refIn(b))), items: honest(refIn(b)) }))
    await m.say(TEXT)
    await p.idle()
    expect(screen.queryByRole('button', { name: 'Apply as I read it' })).toBeTruthy()
    await m.click('Chart (NVDA)')                                // the EARLIER question's button: chooseTarget with a chart ref
    await p.idle()
    const w = (id) => m.board.state.widgets.find(x => x.id === id)
    const tfOf = (id) => w(id)?.opts?.settings?.tf || w(id)?.opts?.tf || 'D'
    expect([tfOf('cl'), tfOf('cr')]).toEqual(['D', 'D'])          // the pending reading did not run on a foreign ref
    expect([m.board.state.groupSyms['N:cl'], m.board.state.groupSyms['N:cr']]).toEqual(['NVDA', 'AMD'])
    expect(p.proposals().length).toBe(0)
    expect(p.turns()).toBe(2)
    cleanup(); _setLedgerTestMode(null)
  }, 60000)
})
})
