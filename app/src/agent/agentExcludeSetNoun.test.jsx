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
    // two charts: the timeframe form is MASTER's reading — the daily chart set aside (a two-chart board keeps every reader as master
    // has it); the line form excludes no chart (master too)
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

// ── PINNED ON PURPOSE: today a NON-chart set on a board of 2+ charts is read by master's readers, which set the daily chart aside
// ("…every timeframe except the daily"): a NEEDLESS ask (or a card for the rest) — never a wrong write. The set-noun follow-up
// (2+ charts) is expected to flip these rows to "applied"; until then they hold the safety half: nothing applied before the member
// answers, and the chart the misreading excludes (the daily one) is NEVER written, before or after any Apply is pressed.
const NEEDLESS = [
  ['hide it on every timeframe except the daily', 'log'],
  ['add RSI to every indicator except the daily one', 'rsi'],
  ...['line', 'pane', 'level'].map(n => [`put it on a log scale on every ${n} except the daily`, 'log']),
]
describe('2+ chart boards: PRESENT needless ask for a non-chart set (pinned on purpose; the set-noun follow-up flips it)', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    it.each(NEEDLESS.flatMap(([t, k]) => [['the daily chart only', t, k], ['both charts', t, k]]))('daily NVDA + weekly SPY, the plan writes %s: "%s" → an ask or a card, nothing applied; the daily chart never written', async (which, text, k) => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel()
        const m = mount([['NVDA', 'D'], ['SPY', 'W']])
        const before = [widgetOf(m.board, 'w0'), widgetOf(m.board, 'w1')]
        const syms = which === 'both charts' ? ['NVDA', 'SPY'] : ['NVDA']
        await say(m, text, { disp, ops: (b) => syms.map(s0 => OP[k](b, s0)) })
        const why = `[${disp}] ${transcript()}`
        expect([widgetOf(m.board, 'w0'), widgetOf(m.board, 'w1')], `nothing applied · ${why}`).toEqual(before)
        const asked = reply(text).includes('?') || screen.queryAllByTestId('agent-proposal').length > 0
        expect(asked, `an ask or a card · ${why}`).toBe(true)
        await pressApplies()
        expect(widgetOf(m.board, 'w0'), `the daily chart never written · ${why}`).toBe(before[0])
      }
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
