// AUDIT-1 / AUDIT-2 (12-02) — THE SET NOUN DECIDES. An exclusion over a set of CHARTS ("every chart except the daily one") excludes
// charts — by ticker, "this one", "mine" or an attribute; an exclusion over a set that is NOT charts ("every timeframe except the
// daily", "remove every line except the trendline", "all indicators except RSI") excludes NO chart. Through the REAL panel
// (AgentPanel + useAgent + the board writer), the model plan scripted, asserting what is WRITTEN (op survival), not a reader:
//   ONE chart, DAILY:  "every chart except the daily one" → nothing left, nothing written; the timeframe / line forms → APPLIED (master)
//   daily + weekly:    "every chart except the daily one" → only the weekly chart changes; the timeframe / line forms → as master
//   generated negatives: non-chart set nouns × exclusion cues on a one-chart daily board → the op survives (applied)
//   MULTI-STEP (the board at the step that runs): ONE chart, WEEKLY — "make it daily, then add RSI to every chart except the daily one"
//     → RSI never written; and its mirror ("…except the weekly one"), pinned as the code behaves (named in the test).
// Under the shadow census (UCT_TEST_LEDGER set) the rows run in shadow only — the census' own mode; no skip.
// Evidence: LOCAL / SIMULATED (jsdom, scripted plans, no model call).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _setLedgerTestMode } from './ledger/flag'
import { _resetLedger } from './ledger/ledger'
import { repackAroundMoved, resolveResize } from '../pages/charts/ChartsWorkspace'
import { makeBoard } from './__fixtures__/board'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { excludedCharts } from './spatialCheck'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const GEOMETRY = { repack: (ws, id, rect) => repackAroundMoved(ws, id, rect), resize: (ws, id, rect, handle) => resolveResize(ws, { i: id, ...rect }, handle) }
const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']
let p
let cur = null
// charts: [[symbol, tf], …] → widgets w0, w1 …
const mount = (charts, sel = null) => {
  const widgets = charts.map(([, tf], i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf, settings: bareSettings() } }))
  cur = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, charts[i][0]])))
  if (sel) p.select(sel)
  return cur
}
const chartRef = (body, sym) => body.context.charts.find(c => c.label === `Chart (${sym})`).ref
const ixeRef = (body, sym) => body.context.indicatorEdits.find(x => x.symbol === sym).ref
const OP = {
  log: (b, s) => ({ action: 'chart.setScale', target: chartRef(b, s), args: { scale: 'log' } }),
  bars: (b, s) => ({ action: 'chart.setType', target: chartRef(b, s), args: { type: 'bars' } }),
  daily: (b, s) => ({ action: 'chart.setTimeframe', target: chartRef(b, s), args: { timeframe: 'D' } }),
  rsi: (b, s) => ({ action: 'indicator.add', target: ixeRef(b, s), args: { defId: 'rsi', inputs: [] } }),
}
const widgetOf = (b, id) => JSON.stringify(b.state.widgets.find(w => w.id === id) ?? null)
const tfOf = (b, id) => b.state.widgets.find(w => w.id === id)?.opts?.tf
const written = {
  log: (b, id) => /"logScale":true/.test(widgetOf(b, id)),
  bars: (b, id) => /"chartType":"bars"/.test(widgetOf(b, id)),
  rsi: (b, id) => p.brief(b, id).some(x => /^rsi/.test(x)),
}
const transcript = () => screen.getByTestId('agent-transcript').textContent
const reply = (said) => { const t = transcript(); const i = t.lastIndexOf(`${said}UCT Agent`); const j = i < 0 ? t.lastIndexOf(said) : i; return j < 0 ? '' : t.slice(j + said.length) }
const NOTHING_LEFT = /leaves nothing to change\. Nothing has changed\./
const TOLD = /\?|which chart|did you mean|nothing (?:has )?changed|leaves nothing|didn['’]?t change/i
async function pressApplies() {
  for (let n = 0; n < 4; n++) {
    const b = screen.queryAllByRole('button').find(x => /^(?:Apply|Approve)\b/i.test(x.textContent.trim()))
    if (!b) return
    fireEvent.click(b)
    await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle()
  }
}
const say = async (m, text, plan) => { p.st.envelopes.push((body) => p.env(plan.disp, plan.ops(body))); await m.say(text) }

// the timeframe / line forms (a set that is not charts) and the chart form, each carrying a chart-backed op the plan makes
const TF_FORM = 'put it on a log scale on every timeframe except the daily'
const LINE_FORM = 'remove every line except the trendline and put it on a log scale'
const CHART_FORM = 'switch every chart except the daily one to bars'
// generated negatives: a set that is NOT charts × an exclusion cue — the op survives on a one-chart board
const NON_CHART_NOUNS = ['timeframe', 'interval', 'indicator', 'line', 'drawing', 'pane', 'level', 'day', 'study', 'average']
const CUES = ['except', 'other than', 'apart from', 'excluding', 'but not']

describe('the set noun decides which exclusions remove a chart', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    const fresh = () => { cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() }

    it(`ONE chart (daily): "${CHART_FORM}" → nothing left, nothing written (apply and propose)`, async () => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mount([['NVDA', 'D']])
        const before = widgetOf(m.board, 'w0')
        await say(m, CHART_FORM, { disp, ops: (b) => [OP.bars(b, 'NVDA')] })
        expect(widgetOf(m.board, 'w0'), `[${disp}] ${transcript()}`).toBe(before)
        expect(reply(CHART_FORM), `[${disp}] ${transcript()}`).toMatch(NOTHING_LEFT)
        await pressApplies()
        expect(widgetOf(m.board, 'w0')).toBe(before)
      }
    }, 60000)
    it.each([[TF_FORM], [LINE_FORM]])('ONE chart (daily): "%s" — a set that is not charts → APPLIED, as master', async (text) => {
      const m = mount([['NVDA', 'D']])
      await say(m, text, { disp: 'apply', ops: (b) => [OP.log(b, 'NVDA')] })
      expect(written.log(m.board, 'w0'), transcript()).toBe(true)
    }, 60000)
    // (two charts: the existing every-except question — "Did you mean Chart (SPY)?" — then the member's pick; master's path)
    const pickSpy = async () => { const b = screen.queryAllByRole('button').find(x => x.textContent.trim() === 'Chart (SPY)'); expect(b, transcript()).toBeTruthy(); fireEvent.click(b); await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle(); await pressApplies() }
    it(`daily + weekly: "${CHART_FORM}", the plan writes both → asked "Did you mean Chart (SPY)?", then only the weekly chart changes`, async () => {
      const m = mount([['NVDA', 'D'], ['SPY', 'W']])
      const d0 = widgetOf(m.board, 'w0')
      await say(m, CHART_FORM, { disp: 'apply', ops: (b) => [OP.bars(b, 'NVDA'), OP.bars(b, 'SPY')] })
      expect(written.bars(m.board, 'w1'), transcript()).toBe(false)
      await pickSpy()
      expect(widgetOf(m.board, 'w0'), transcript()).toBe(d0)
      expect(written.bars(m.board, 'w1'), transcript()).toBe(true)
    }, 60000)
    // two charts, nothing clicked: "it" names one chart of two, so a question is asked (a genuine one: since 2026-12-04 the timeframe
    // set itself excludes no chart on any board — "every board" below); the member's pick decides. The line form likewise.
    it(`daily + weekly: "${TF_FORM}", the plan writes both → as master: asked "Did you mean Chart (SPY)?", then the daily chart untouched, the weekly one logged`, async () => {
      const m = mount([['NVDA', 'D'], ['SPY', 'W']])
      const d0 = widgetOf(m.board, 'w0')
      await say(m, TF_FORM, { disp: 'apply', ops: (b) => [OP.log(b, 'NVDA'), OP.log(b, 'SPY')] })
      await pickSpy()
      expect(widgetOf(m.board, 'w0'), transcript()).toBe(d0)
      expect(written.log(m.board, 'w1'), transcript()).toBe(true)
    }, 60000)
    it(`daily + weekly: "${LINE_FORM}", the plan writes both → as master: no chart excluded — "it" on two charts, nothing clicked, is asked with BOTH charts offered`, async () => {
      const m = mount([['NVDA', 'D'], ['SPY', 'W']])
      const before = [widgetOf(m.board, 'w0'), widgetOf(m.board, 'w1')]
      await say(m, LINE_FORM, { disp: 'apply', ops: (b) => [OP.log(b, 'NVDA'), OP.log(b, 'SPY')] })
      expect([widgetOf(m.board, 'w0'), widgetOf(m.board, 'w1')], transcript()).toEqual(before)
      const offered = screen.queryAllByRole('button').map(x => x.textContent.trim())
      expect(offered, transcript()).toEqual(expect.arrayContaining(['Chart (NVDA)', 'Chart (SPY)']))
    }, 60000)
    it.each(NON_CHART_NOUNS.flatMap(n => CUES.map(c => [n, c])))('ONE chart (daily): "put it on a log scale on every %s %s the daily" — not a chart set → the op survives', async (n, c) => {
      const m = mount([['NVDA', 'D']])
      const text = `put it on a log scale on every ${n} ${c} the daily`
      await say(m, text, { disp: 'apply', ops: (b) => [OP.log(b, 'NVDA')] })
      expect(written.log(m.board, 'w0'), transcript()).toBe(true)
    }, 60000)

    // ── MULTI-STEP: the exclusion is read against the board AT THE STEP that runs ──
    const STEP = 'make it daily, then add RSI to every chart except the daily one'
    it(`ONE chart (weekly): "${STEP}" → RSI never written; step 2 asked / nothing left (apply and propose)`, async () => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mount([['NVDA', 'W']], 'w0')
        await say(m, STEP, { disp, ops: (b) => [OP.daily(b, 'NVDA'), OP.rsi(b, 'NVDA')] })
        const why = `[${disp}] ${transcript()}`
        expect(written.rsi(m.board, 'w0'), why).toBe(false)
        expect(TOLD.test(reply(STEP)), why).toBe(true)
        await pressApplies()
        expect(written.rsi(m.board, 'w0'), why).toBe(false)
      }
    }, 60000)
    // the same order with a CHART op for step 2 (no other rail asks here: the exclusion gate alone decides): step 1 runs on the card,
    // step 2 is left out and SAID; the bars / log never reach the (now daily) chart — apply, propose, the card's Apply pressed
    it.each([['bars', 'switch every chart except the daily one to bars'], ['log', 'put every chart except the daily one on a log scale']])('ONE chart (weekly): "make it daily, then %s…" — the board at step 2 is daily → step 2 left out (said), only the daily switch offered', async (k, tail) => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mount([['NVDA', 'W']], 'w0')
        const text = `make it daily, then ${tail}`
        await say(m, text, { disp, ops: (b) => [OP.daily(b, 'NVDA'), OP[k](b, 'NVDA')] })
        const why = `[${disp}] ${transcript()}`
        expect(written[k](m.board, 'w0'), why).toBe(false)
        expect(reply(text), why).toMatch(/I left part of this out/)
        await pressApplies()
        expect(written[k](m.board, 'w0'), why).toBe(false)
        expect(tfOf(m.board, 'w0'), why).toBe('D')
      }
    }, 60000)
    // the MIRROR, pinned as the code behaves: "…except the weekly one" — read at step 1 the chart IS weekly, so step 1 is left out;
    // step 2 then meets the same (still weekly) chart: nothing is left — said plainly, nothing changed
    it.each([['bars', 'switch every chart except the weekly one to bars'], ['rsi', 'add RSI to every chart except the weekly one']])('MIRROR — ONE chart (weekly): "make it daily, then %s…" → read on the board at each step: nothing left / asked, nothing changed', async (k, tail) => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mount([['NVDA', 'W']], 'w0')
        const before = widgetOf(m.board, 'w0')
        const text = `make it daily, then ${tail}`
        await say(m, text, { disp, ops: (b) => [OP.daily(b, 'NVDA'), OP[k](b, 'NVDA')] })
        const why = `[${disp}] ${transcript()}`
        expect(widgetOf(m.board, 'w0'), why).toBe(before)
        expect(TOLD.test(reply(text)), why).toBe(true)
      }
    }, 60000)
  })
})

// ── EVERY BOARD (2026-12-04, the set-noun follow-up to #3706; the pin "2+ chart boards: PRESENT needless ask" flipped on purpose).
// An exclusion over a set that is NOT charts ("…every timeframe except the daily") excludes no chart on a board of ANY size, so the
// daily chart is never set aside by it and nothing asks needlessly. The same reader as #3706 (withoutNonChartSetCues: the set noun
// before the cue), now at the entry of excludedCharts on every board (spatialConstraints reads the set through it); no new word list.
const BOARDS = {
  one: [['NVDA', 'D']],
  two: [['NVDA', 'D'], ['SPY', 'W']],
  three: [['NVDA', 'D'], ['SPY', 'W'], ['QQQ', 'M']],
}
const NON_CHART_SET = [
  ['put it on a log scale on every timeframe except the daily', 'log'],
  ...['interval', 'line', 'pane', 'level', 'indicator', 'drawing'].map(n => [`put it on a log scale on every ${n} except the daily`, 'log']),
  ['put it on a log scale on all timeframes other than the daily', 'log'],
]
const allRefs = (m) => m.board.state.widgets.map(w => w.id)
describe('every board: a NON-chart set excludes no chart — applied, no needless ask (1, 2 and 3 charts)', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    it.each(Object.keys(BOARDS).flatMap(b => NON_CHART_SET.map(([t, k]) => [b, t, k])))('%s chart(s), the daily one CLICKED: "%s" → applied on the daily chart, nothing asked', async (board, text, k) => {
      const m = mount(BOARDS[board], 'w0')
      await say(m, text, { disp: 'apply', ops: (b) => [OP[k](b, 'NVDA')] })
      expect(written[k](m.board, 'w0'), transcript()).toBe(true)
      expect(reply(text).includes('?'), `no question · ${transcript()}`).toBe(false)
    }, 60000)
    it.each(['two', 'three'])('%s charts: "put every chart on a log scale on every timeframe except the daily" → every chart logged, nothing asked', async (board) => {
      const text = 'put every chart on a log scale on every timeframe except the daily'
      const m = mount(BOARDS[board])
      await say(m, text, { disp: 'apply', ops: (b) => BOARDS[board].map(([s0]) => OP.log(b, s0)) })
      for (const id of allRefs(m)) expect(written.log(m.board, id), `${id} · ${transcript()}`).toBe(true)
      expect(reply(text).includes('?'), transcript()).toBe(false)
    }, 60000)

    // ── GENUINE AMBIGUITY still asks (the controls): a set of CHARTS still excludes; "it" with nothing clicked on several charts
    it.each(['two', 'three'])('%s charts: "switch every chart except the daily one to bars", the plan writes all → the daily chart is never written', async (board) => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel()
        const m = mount(BOARDS[board])
        const d0 = widgetOf(m.board, 'w0')
        await say(m, CHART_FORM, { disp, ops: (b) => BOARDS[board].map(([s0]) => OP.bars(b, s0)) })
        await pressApplies()
        expect(widgetOf(m.board, 'w0'), `[${disp}] the daily chart never written · ${transcript()}`).toBe(d0)
      }
    }, 60000)
    it.each(['two', 'three'])('%s charts: a non-chart set whose exception NAMES a board chart by ticker keeps the exclusion — "put every chart on a log scale on every timeframe except the SPY one" → SPY never written', async (board) => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel()
        const m = mount(BOARDS[board])
        const s0 = widgetOf(m.board, 'w1')
        await say(m, 'put every chart on a log scale on every timeframe except the SPY one', { disp, ops: (b) => BOARDS[board].map(([s]) => OP.log(b, s)) })
        await pressApplies()
        expect(widgetOf(m.board, 'w1'), `[${disp}] SPY never written · ${transcript()}`).toBe(s0)
      }
    }, 60000)
    it.each(['two', 'three'])('%s charts, NOTHING clicked: "put it on a log scale on every timeframe except the daily" → "it" is asked; nothing written before the answer', async (board) => {
      const text = 'put it on a log scale on every timeframe except the daily'
      const m = mount(BOARDS[board])
      const before = allRefs(m).map(id => widgetOf(m.board, id))
      await say(m, text, { disp: 'apply', ops: (b) => [OP.log(b, 'NVDA')] })
      expect(allRefs(m).map(id => widgetOf(m.board, id)), transcript()).toEqual(before)
      const offered = screen.queryAllByRole('button').map(x => x.textContent.trim())
      expect(offered, transcript()).toEqual(expect.arrayContaining(['Chart (NVDA)', 'Chart (SPY)']))
    }, 60000)
  })
})

// ── THE BOARD AT EACH OP, every attribute an exclusion can describe (AUDIT-1 review, 12-02): "make it X, then <change> every chart
// except the X one" on ONE chart, the plan writing that chart — the later change is NEVER written (apply, propose, every Apply
// pressed). The earlier change is read as the executor plans it (executor.planOps); a change the gate cannot read (a resize) leaves
// the chart POSSIBLY excluded: the later op is dropped, never written.
const BOARD_AT_OP = [
  ['symbol', 'make it AAPL, then switch every chart except the AAPL one to bars', (b) => ({ action: 'chart.setSymbol', target: chartRef(b, 'NVDA'), args: { symbol: 'AAPL' } }), 'bars', 'W'],
  ['timeframe', 'make it daily, then switch every chart except the daily one to bars', (b) => OP.daily(b, 'NVDA'), 'bars', 'W'],
  ['chart type', 'make it bars, then put every chart except the bars one on a log scale', (b) => OP.bars(b, 'NVDA'), 'log', 'W'],
  ['size', 'make it bigger, then switch every chart except the big one to bars', () => ({ action: 'widget.resize', target: 'board', args: { widget: 'w0', edge: 'right', by: 6 } }), 'bars', 'W'],
]
describe('the board at each op — every attribute an exclusion describes (symbol, timeframe, chart type, size)', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel({ tickers: ['AAPL'] }) })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    it.each(BOARD_AT_OP)('ONE chart, %s: "%s" → the later change is never written', async (_a, text, first, k, tf) => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel({ tickers: ['AAPL'] })
        const m = mount([['NVDA', tf]], 'w0')
        await say(m, text, { disp, ops: (b) => [first(b), OP[k](b, 'NVDA')] })
        const why = `[${disp}] ${transcript()}`
        expect(written[k](m.board, 'w0'), why).toBe(false)
        await pressApplies()
        expect(written[k](m.board, 'w0'), why).toBe(false)
      }
    }, 60000)
  })
})

// ── the same, through a capability that READS ITS ENV (chartSetup.copyLook reads the other chart through env.peer — the executor's
// contract): "make the NVDA chart look like the SPY one, then switch every chart except the bars ones to weekly" — after step 1
// NVDA is a bars chart, so weekly never reaches it (read with a raw snapshot and no env, step 1 could not be read at all)
describe('the board at each op — a change read through the executor env (copyLook via env.peer)', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    it('NVDA (candles) + SPY (bars): "make the NVDA chart look like the SPY one, then switch every chart except the bars ones to weekly" → NVDA never weekly', async () => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel()
        const widgets = [['NVDA', bareSettings()], ['SPY', { ...bareSettings(), chartType: 'bars' }]].map(([, settings], i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings } }))
        const m = p.mount(widgets, { 'N:w0': 'NVDA', 'N:w1': 'SPY' })
        const text = 'make the NVDA chart look like the SPY one, then switch every chart except the bars ones to weekly'
        await say(m, text, { disp, ops: (b) => [{ action: 'chartSetup.copyLook', target: chartRef(b, 'NVDA'), args: { from: chartRef(b, 'SPY') } }, { action: 'chart.setTimeframe', target: chartRef(b, 'NVDA'), args: { timeframe: 'W' } }] })
        const why = `[${disp}] ${transcript()}`
        expect(tfOf(m.board, 'w0'), why).toBe('D')
        await pressApplies()
        expect(tfOf(m.board, 'w0'), why).toBe('D')
      }
    }, 60000)
  })
})

// ── the board at each op, a SIZE change through a BOARD op (AUDIT-2 second review: mutants N1 / N3 / N4) — TWO charts, SPY the bigger
// one at first; "make NVDA the big one, then switch every chart except the big one to bars": step 1 (widget.resize, a board op naming
// NVDA's widget) makes NVDA the big one — the gate cannot read a geometry change, so NVDA is POSSIBLY excluded (fail closed) and bars
// never reaches it. Apply and propose, every Apply pressed.
describe('the board at each op — a size change through a board op (resize), two charts', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    it.each([['to bars', 'bars'], ['on a log scale', 'log']])('NVDA (small) + SPY (big): "make NVDA the big one, then put every chart except the big one %s" → never written to NVDA', async (tail, k) => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel()
        const widgets = [['NVDA', 0, 8], ['SPY', 8, 16]].map(([, x, w], i) => ({ id: `w${i}`, x, y: 0, w, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
        // the board's own geometry (ChartsWorkspace's resize / repack), so the resize really runs
        const m = p.mount(widgets, { 'N:w0': 'NVDA', 'N:w1': 'SPY' }, { geometry: GEOMETRY })
        const text = `make NVDA the big one, then put every chart except the big one ${tail}`
        await say(m, text, { disp, ops: (b) => [{ action: 'widget.resize', target: 'board', args: { widget: 'w0', edge: 'right', by: 8 } }, OP[k](b, 'NVDA')] })
        const why = `[${disp}] ${transcript()}`
        expect(written[k](m.board, 'w0'), why).toBe(false)
        await pressApplies()
        expect(written[k](m.board, 'w0'), why).toBe(false)
      }
    }, 60000)
  })
})

// ── THE READER on a three-chart board (self-mutant pins, 2026-12-04): what is NOT a non-chart set keeps master's exclusion ──
describe('the set-noun reader: a chart set and a floating quantifier still exclude (three charts)', () => {
  const live = (() => {
    const rows = [['NVDA', 'D'], ['SPY', 'W'], ['QQQ', 'M']]
    const fb = makeBoard(rows.map(([, tf], i) => ({ id: `c${i}`, type: 'chart', x: i * 8, y: 0, w: 8, h: 10, color: 'N', opts: { settings: mergeChartSettings(null), tf } })),
      Object.fromEntries(rows.map(([s], i) => [`N:c${i}`, s])))
    return fb.host.charts.list()
  })()
  const syms = (t) => [...excludedCharts(t, live, null)].map(r => (live.find(c => c.ref === r) || {}).symbol || 'UNPLACED').sort()
  it.each([
    // a CHART set (EVERY_Q "all three"): the left chart is set aside, as master
    ['put a log scale on all three except the left one', ['NVDA']],
    // a FLOATING quantifier ("them all"): it points back at the charts, so the left chart is set aside, as master
    ['turn them all bars except the left one', ['NVDA']],
    // a CHART noun the chart-set reader does not end on ("each graph", "each cell"): still the charts, as master
    ['put a log scale on each graph except the left one', ['NVDA']],
    ['put a log scale on each cell except the left one', ['NVDA']],
    // a non-chart set: nothing set aside
    ['put a log scale on every timeframe except the daily', []],
    // ... also when a capitalised word that is NOT a board ticker follows (only a board ticker keeps the exclusion)
    ['put it on a log scale on every timeframe except the daily, and add RSI too', []],
    ['switch every timeframe except the daily to bars, and add the RSI', []],
  ])('"%s" → %j', (text, want) => {
    expect(syms(text)).toEqual(want)
  })
})
