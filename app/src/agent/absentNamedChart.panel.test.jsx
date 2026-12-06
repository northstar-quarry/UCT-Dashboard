// ABSENT NAMED CHART (safety, T3; found by the bd10 single-chart probe 12-06): "switch the AMD chart to hourly" on a board that
// shows only NVDA switched NVDA — the words name a chart by a ticker the board does not have, and the plan's change landed on
// another chart with no question. Rule: when the words name a chart ("the X chart") by a ticker UCT's own ticker search knows
// and no board chart shows it (its symbol, or a symbol it compares), a plan op that changes an EXISTING board chart — one the
// plan does not itself load that ticker onto — is asked about. It only ever adds an ask: nothing is redirected or dropped.
// Through the REAL Agent panel; the model is scripted (whether a real model plans this is unverified); fixture tickers only.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _resetGrounding } from './nl/tickers'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = ''; _resetGrounding() })

const W = (id, x, w, extra = {}) => ({ id, x, y: 0, w, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: { ...bareSettings(), ...extra } } })
const ONE = (sym, extra) => ({ widgets: [W('c1', 0, 24, extra)], syms: [sym] })
const TWO = (a, b) => ({ widgets: [W('c1', 0, 12), W('c2', 12, 12)], syms: [a, b] })

const boardRef = (b) => b.context.board?.[0]?.ref
const cref = (b, S) => (b.context.charts || []).find(c => c.symbol === S)?.ref
const wid = (b, S) => { const cs = b.context.charts || []; const c = cs.find(x => x.symbol === S); const ws = (b.context.board?.[0]?.widgets || []).filter(w => w.type === 'chart'); return (cs.length === 1 && ws.length === 1 ? ws[0] : ws.find(w => w.position === c?.position))?.id }
const tab = (b, S, name = 'Big Picture', t = 'W') => ({ action: 'chart.addTab', target: boardRef(b), args: { widget: wid(b, S), timeframe: t, name } })
const tf = (b, S, t = '60') => ({ action: 'chart.setTimeframe', target: cref(b, S), args: { timeframe: t } })
const sym = (b, S, to) => ({ action: 'chart.setSymbol', target: cref(b, S), args: { symbol: to } })

const ASK = /isn.t on your board/
// a plan of two target kinds (a board tab + a chart change): useAgent asks with its own fixed line (the deixis question's text and
// choices are dropped there, unchanged by this fix) — still a question, nothing written
const ASK_ANY = /isn.t on your board|Which chart do you mean/
const state = (m) => Object.fromEntries(m.board.state.widgets.filter(w => w.type === 'chart').map(w => [w.id,
  { sym: m.board.state.groupSyms[`N:${w.id}`], tf: w.opts?.tf || null, tabs: (w.opts?.chartTabs || []).map(t => `${t.name}:${t.tf}`) }]))

async function run(board, say, plan) {
  const p = setupPanel()
  const m = p.mount(board.widgets, Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  const before = state(m)
  if (plan) p.st.envelopes.push((b) => p.env('apply', plan(b)))
  const out = String(await m.say(say) || '')
  return { out, before, after: state(m), turns: p.turns() }
}

describe('asks: the words name a chart the board does not have, and the plan changes another chart', () => {
  it('1 chart (NVDA): "…to the NVDA chart and switch the AMD chart to hourly", both ops on NVDA', async () => {
    const r = await run(ONE('NVDA'), 'add a weekly tab called Big Picture to the NVDA chart and switch the AMD chart to hourly', (b) => [tab(b, 'NVDA'), tf(b, 'NVDA')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('1 chart (NVDA): "add a daily tab called Swing to the AMD chart", the tab planned on NVDA', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the AMD chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(ASK)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('1 chart (NVDA): the ticker as the member typed it ("the amd chart") is what the question names', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the amd chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).toMatch(/amd isn.t on your board/)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('2 charts (NVDA, SPY): a tab and a timeframe for "the AMD chart", both planned on SPY (two kinds: the fixed line)', async () => {
    const r = await run(TWO('NVDA', 'SPY'), 'add a daily tab called Swing to the AMD chart and switch the AMD chart to hourly', (b) => [tab(b, 'SPY', 'Swing', 'D'), tf(b, 'SPY')])
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('2 charts (NVDA, SPY): "switch the AMD chart to hourly", planned on SPY → the question names AMD as typed, offers the charts', async () => {
    const r = await run(TWO('NVDA', 'SPY'), 'switch the AMD chart to hourly', (b) => [tf(b, 'SPY')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(/AMD isn.t on your board\. Which chart do you mean\?/)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('1 chart (NVDA): "switch the AMD chart to hourly", planned on NVDA → asked, NVDA untouched', async () => {
    const r = await run(ONE('NVDA'), 'switch the AMD chart to hourly', (b) => [tf(b, 'NVDA')])
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
})

describe('controls: unchanged', () => {
  it('the named ticker IS on the board → acts', async () => {
    const r = await run(ONE('NVDA'), 'add a weekly tab called Big Picture to the NVDA chart and switch the NVDA chart to hourly', (b) => [tab(b, 'NVDA'), tf(b, 'NVDA')])
    expect(r.out).not.toMatch(ASK)
    expect(r.after.c1.tabs).toContain('Big Picture:W')
  }, 60000)
  it.each([
    ['switch to AMD', (b) => [sym(b, 'NVDA', 'AMD')]],
    ['put AMD on the chart', (b) => [sym(b, 'NVDA', 'AMD')]],
    ['show me AMD hourly', (b) => [sym(b, 'NVDA', 'AMD'), tf(b, 'NVDA')]],
    ['pull up the AMD chart', (b) => [sym(b, 'NVDA', 'AMD')]],
    ['pull up the AMD chart on the hourly', (b) => [sym(b, 'NVDA', 'AMD'), tf(b, 'NVDA')]],
  ])('a symbol change: "%s" → acts, never asked about AMD', async (say, plan) => {
    const r = await run(ONE('NVDA'), say, plan)
    expect(r.out).not.toMatch(ASK)
    expect(r.after.c1.sym).toBe('AMD')
  }, 60000)
  it('"the AMD chart" where AMD is a COMPARED symbol of the chart → not this question (as master)', async () => {
    const r = await run(ONE('NVDA', { comparisonSymbols: [{ sym: 'AMD', enabled: true }] }), 'add a daily tab called Swing to the AMD chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
  it('a word that is not a ticker in a chart\'s place ("the line chart") → not this question', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the line chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
  it('a word in the chart slot that is a word before it is a ticker (the all chart: ALL is also a ticker) → not this question', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the all chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
})
