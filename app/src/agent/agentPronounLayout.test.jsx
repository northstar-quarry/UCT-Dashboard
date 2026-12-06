// RC-F (charts fulfilment audit 12-06, 3c): "make it a 2x2 with QQQ, IWM, SMH, ARKK, all hourly except ARKK daily" asked "Which
// chart do you mean?" for every plan with chart ops: the deictic screen resolved "it" to a chart before reading the plan. ROOT
// CAUSE: screenDeicticOps never asked whether the pointer is the object of a CHART change. Now: when every clause holding the
// pointer says no change of its own once the pointer is lifted (the instant parser reads none there) and the plan carries an op
// aimed at no chart (the layout), the pointer is that op's — each chart op stands on its chart's NAME (unnamed → asked; the click
// does not answer for "it"). Through the real panel (useAgent); the model's plan is scripted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const W = (id, x) => ({ id, x, y: 0, w: 8, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const GRID4 = ['QQQ', 'IWM', 'NVDA', 'AAPL']
const gridOp = (b) => ({ action: 'chartGrid.set', target: (b.context.board || [])[0]?.ref || 'board', args: { symbols: GRID4, timeframe: '60' } })
const tfOn = (b, sym, tf = '60') => ({ action: 'chart.setTimeframe', target: (b.context.charts || []).find(c => new RegExp(`\\(${sym}`).test(c.label) || c.symbol === sym)?.ref, args: { timeframe: tf } })
async function run(syms, say, plan, { select = null } = {}) {
  const ws = syms.map((s, i) => W(`w${i}`, i * 8))
  const m = p.mount(ws, Object.fromEntries(ws.map((w, i) => [`N:${w.id}`, syms[i]])))
  if (select) p.select(select)
  const before = JSON.stringify(m.board.state)
  p.st.envelopes.push((b) => p.env('apply', plan(b)))
  const out = String(await m.say(say) || '')
  const text = screen.queryByTestId('agent-transcript')?.textContent || ''
  return { out, text, wrote: JSON.stringify(m.board.state) !== before, state: m.board.state, asked: /which chart/i.test(out || text.slice(-400)) }
}
const SAY = 'make it a 2x2 with QQQ, IWM, NVDA, AAPL, all hourly except AAPL daily'

describe('RC-F: a layout pointer is not a chart — the 3c sentence and paraphrases run with no question', () => {
  it.each([
    SAY,
    'turn it into a 2x2 of QQQ, IWM, NVDA and AAPL, all hourly',
    'make it a grid of QQQ, IWM, NVDA and AAPL, hourly',
  ])('"%s" on QQQ + IWM, plan chartGrid.set + hourly on QQQ and IWM → applied, no question', async (say) => {
    const r = await run(['QQQ', 'IWM'], say, (b) => [gridOp(b), tfOn(b, 'QQQ'), tfOn(b, 'IWM')])
    expect(r.asked, r.out).toBe(false)
    expect(r.wrote, r.out).toBe(true)
  }, 60000)
  it('the grid op alone (no chart ops) → applied, no question', async () => {
    const r = await run(['QQQ', 'IWM'], SAY, (b) => [gridOp(b)])
    expect(r.asked, r.out).toBe(false)
    expect(r.wrote, r.out).toBe(true)
  }, 60000)
})

describe('RC-F negative controls: still asked, nothing written', () => {
  it('"make it weekly and put QQQ and IWM in a 2x2" — the pointer\'s clause says a CHART change — plan weekly on QQQ + the grid', async () => {
    const r = await run(['QQQ', 'IWM'], 'make it weekly and put QQQ and IWM in a 2x2', (b) => [tfOn(b, 'QQQ', 'W'), gridOp(b)])
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
  it('a board the words do not name (SPY + NVDA), plan grid + hourly on both → asked', async () => {
    const r = await run(['SPY', 'NVDA'], SAY, (b) => [gridOp(b), tfOn(b, 'SPY'), tfOn(b, 'NVDA')])
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
  it('a chart op on a chart the words do not name (QQQ + IWM + SPY, hourly on SPY) → asked', async () => {
    const r = await run(['QQQ', 'IWM', 'SPY'], SAY, (b) => [gridOp(b), tfOn(b, 'QQQ'), tfOn(b, 'SPY')])
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
  // (coordinator control 1) a CLICKED chart the words do not name: "it" is the layout, never the click — no write to it
  it('SPY clicked (not named), plan grid + hourly on SPY → asked, nothing written', async () => {
    const r = await run(['QQQ', 'IWM', 'SPY'], SAY, (b) => [gridOp(b), tfOn(b, 'SPY')], { select: 'w2' })
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
  it('control: SPY clicked, plan grid + hourly on the NAMED QQQ / IWM only → applied, no question', async () => {
    const r = await run(['QQQ', 'IWM', 'SPY'], SAY, (b) => [gridOp(b), tfOn(b, 'QQQ'), tfOn(b, 'IWM')], { select: 'w2' })
    expect(r.asked, r.out).toBe(false)
    expect(r.wrote, r.out).toBe(true)
  }, 60000)
})

// (coordinator control 2) a clause the parser cannot read ("make it pop with …"): condition 3 (each chart op on a NAMED chart)
// still holds — the pointer is read as the layout's (the parser reads no change in "make pop with QQQ"), so named ops run and an
// unnamed one is asked
describe('RC-F: an unreadable pointer clause ("make it pop with QQQ, IWM, NVDA, AAPL")', () => {
  it('plan grid + hourly on the named QQQ / IWM → applied, no question', async () => {
    const r = await run(['QQQ', 'IWM'], 'make it pop with QQQ, IWM, NVDA, AAPL', (b) => [gridOp(b), tfOn(b, 'QQQ'), tfOn(b, 'IWM')])
    expect(r.asked, r.out).toBe(false)
    expect(r.wrote, r.out).toBe(true)
  }, 60000)
  it('plan grid + hourly on the UNNAMED SPY → asked, nothing written', async () => {
    const r = await run(['QQQ', 'IWM', 'SPY'], 'make it pop with QQQ, IWM, NVDA, AAPL', (b) => [gridOp(b), tfOn(b, 'SPY')])
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
})

describe('RC-F: each condition is required', () => {
  // condition 2: with NO op aimed at no chart (no layout in the plan) the pointer may be a chart — asked as before
  it('"make it pop with QQQ and IWM", plan hourly on QQQ + IWM only (no layout op) → asked, nothing written', async () => {
    const r = await run(['QQQ', 'IWM'], 'make it pop with QQQ and IWM', (b) => [tfOn(b, 'QQQ'), tfOn(b, 'IWM')])
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
  // condition 1 is EVERY pointer clause: one that says a change keeps the pointer a chart
  it('"make it weekly, then make it a 2x2 with QQQ, IWM, NVDA, AAPL", plan weekly on QQQ + the grid → asked, nothing written', async () => {
    const r = await run(['QQQ', 'IWM'], 'make it weekly, then make it a 2x2 with QQQ, IWM, NVDA, AAPL', (b) => [tfOn(b, 'QQQ', 'W'), gridOp(b)])
    expect(r.asked, r.out).toBe(true)
    expect(r.wrote, r.out).toBe(false)
  }, 60000)
})

describe('RC-F review (AUDIT-1 pre-empt): the screen only ADDS asks — it never moves an op to another chart', () => {
  // (b) master read "it" as the click and RE-AIMED the plan's op onto it (screenDeicticOps' `aimed`): here the named op stays put
  it('IWM clicked, plan grid (no timeframe of its own) + hourly on the NAMED QQQ → the QQQ chart is hourly, the IWM chart never, no question', async () => {
    const ws = ['QQQ', 'IWM'].map((s, i) => W(`w${i}`, i * 8))
    const m = p.mount(ws, { 'N:w0': 'QQQ', 'N:w1': 'IWM' })
    p.select('w1')
    p.st.envelopes.push((b) => p.env('apply', [{ ...gridOp(b), args: { symbols: GRID4, timeframe: null } }, tfOn(b, 'QQQ')]))
    const out = String(await m.say('make it a 2x2 with QQQ, IWM, NVDA, AAPL, all hourly'))
    const st = m.board.state
    const tfOfSym = (sym) => st.widgets.filter(w => w.type === 'chart' && st.groupSyms[`N:${w.id}`] === sym).map(w => w.opts?.tf)
    expect(/which chart/i.test(out), out).toBe(false)
    expect(tfOfSym('QQQ'), out).toEqual(['60'])
    expect(tfOfSym('IWM'), out).not.toContain('60')
  }, 60000)
  // (c) the clicked chart IS named in the words: it acts, no question
  it('QQQ clicked and named, plan grid + hourly on QQQ → applied, no question', async () => {
    const r = await run(['QQQ', 'IWM'], SAY, (b) => [gridOp(b), tfOn(b, 'QQQ')], { select: 'w0' })
    expect(r.asked, r.out).toBe(false)
    expect(r.wrote, r.out).toBe(true)
  }, 60000)
})
