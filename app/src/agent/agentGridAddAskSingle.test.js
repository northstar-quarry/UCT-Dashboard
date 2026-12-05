// Chart grid composition (inventory #7), the two remaining add cases, on EVERY path (instant reader and the model's plan):
//  1. ADD + a count / grid shape ("add 4 charts for SPY QQQ IWM DIA") on a board with charts could mean the whole grid
//     (GRID-REUSE, 11-04) or more charts (ADD NEVER REPLACES, 11-13): the instant reader ASKS (add beside / replace). The
//     model's plan for the same words was silently re-tiled into a grid that reuses the member's chart — now it gets the
//     SAME question (multiChart.js addQuestion, one helper for both paths), and nothing changes until a choice.
//  2. ONE chart added to a full board ("add a chart with SPY", or the model's add plan) was refused ("no empty space") while
//     two or more were re-tiled beside the board's charts (chartGrid.set new_charts). One screen for every path now: a
//     single add that does not fit is re-tiled the same way — the member's chart kept, one change, one Undo.
// Real planner, policy, runtime and Undo on the fixture board; the scripted plans are what the model returns for the words.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { planOps, collectTargets, prepareOps } from './executor'
import { commitPlan, undoEntry } from './runtime'
import { screenChartGrid, gridChoiceFor, multiChartPlan } from './multiChart'
import { chartRailRefusal } from './chartRail'
import { fastParse } from './fastPath'
import { makeBoard } from './__fixtures__/board'

registerBuiltins()
const CTX = { surface: 'charts' }
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
beforeEach(() => {
  globalThis.fetch = vi.fn(async (url) => {
    const q = /ticker-search\?q=([^&]+)/.exec(String(url))
    if (q) return json({ results: [{ ticker: decodeURIComponent(q[1]).toUpperCase() }] })
    return json({})
  })
})
const FULL = () => makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N' }], { 'N:c1': 'NVDA' })
const QUAD = () => makeBoard([
  { id: 'a', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'b', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' },
  { id: 'c', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N' }, { id: 'd', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N' }],
{ 'N:a': 'SPY', 'N:b': 'QQQ', 'N:c': 'NVDA', 'N:d': 'TSLA' })
const addCharts = (symbols) => [{ action: 'widget.addCharts', target: 'workspace', args: { symbols, timeframe: null, chart_type: null, exact: null } }]
const reuseGrid = (symbols) => [{ action: 'chartGrid.set', target: 'board', args: { symbols, timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null } }]
const charts = (b) => b.state.widgets.filter(w => w.type === 'chart')
const syms = (b) => charts(b).map(w => b.host.charts.read(w.id).symbol).sort()
const T4 = ['SPY', 'QQQ', 'IWM', 'DIA']

// the model path exactly as useAgent runs it: the screen, then its own question (an add plan it re-tiled into a reusing grid)
// or the one replace-or-add question
const modelAsk = (b, text, ops) => { const g = screenChartGrid(ops, text, b.host); return g.ask || gridChoiceFor(g.ops, text, b.host) }

describe('1 · ADD + a count on a board with charts: the model\'s plan is ASKED, like the instant reader', () => {
  const instant = multiChartPlan('add four charts for SPY, QQQ, IWM and DIA', { host: FULL().host })
  it('(the instant reader asks it: add beside / replace)', () => {
    expect(instant.kind).toBe('ask')
    expect(instant.choices.map(c => c.ref).sort()).toEqual(['grid:add', 'grid:replace'])
  })
  for (const text of ['add 4 charts for SPY QQQ IWM DIA', 'add 4 charts: SPY QQQ IWM DIA', 'include four charts for SPY QQQ IWM and DIA']) {
    it(`"${text}" (the model's ADD plan) → the same question: add beside (new charts) or replace; nothing changed`, () => {
      const b = FULL()
      const before = JSON.stringify(b.state)
      const q = modelAsk(b, text, addCharts(T4))
      expect(q?.kind, `"${text}" must be asked`).toBe('ask')
      expect(q.text).toBe(instant.text)
      expect(q.choices).toEqual(instant.choices)
      expect(q.options.add[0].args.new_charts).toBe(true)
      expect(q.options.replace[0].args.replace).toBe('charts')
      expect(JSON.stringify(b.state)).toBe(before)
    })
  }
  // a grid the MODEL planned itself is not this screen's to ask about: the chart rail guards it (ADDITIVE: an add said, and the
  // plan would change the charts the member has → refused, nothing written); a new-charts grid runs as the add it is
  // (12-04 regression found by the light lane: agentChartRail's KEPT / continued-2×2 flows were pre-empted by a question)
  it('"add 4 charts for …" with the MODEL\'s own reusing grid → no question; the chart rail refuses it, nothing written', async () => {
    const b = FULL()
    const text = 'add 4 charts for SPY QQQ IWM DIA'
    expect(modelAsk(b, text, reuseGrid(T4))).toBe(null)
    const env = await prepareOps(reuseGrid(T4))
    const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), reuseGrid(T4), env, CTX)
    expect(p.ok).toBe(true)
    expect(chartRailRefusal(p, { words: text, host: b.host, mode: 'apply' })).toMatch(/you asked for more charts, but this would have changed the ones you have/)
  })
  it('the continued 2×2 (agentChartRail): "…a 2-by-2 grid, keeping SPY and NVDA" + "Add AAPL and MSFT…", the model\'s own grid → never asked', () => {
    const b = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N' }, { id: 'c2', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N' }], { 'N:c1': 'SPY', 'N:c2': 'NVDA' })
    const words = 'Change my chart layout to a 2-by-2 grid, keeping SPY and NVDA in the layout. Add AAPL and MSFT as the other two charts'
    expect(modelAsk(b, words, reuseGrid(['SPY', 'NVDA', 'AAPL', 'MSFT']))).toBe(null)
    expect(modelAsk(b, words, reuseGrid(['AAPL', 'MSFT']))).toBe(null)                  // (the KEPT rail refuses this one)
  })
  it('"add 4 charts for …" with the MODEL\'s own NEW-charts grid → no question; it adds beside, the member\'s chart kept', async () => {
    const b = FULL()
    const text = 'add 4 charts for SPY QQQ IWM DIA'
    const plan = [{ ...reuseGrid(T4)[0], args: { ...reuseGrid(T4)[0].args, new_charts: true } }]
    expect(modelAsk(b, text, plan)).toBe(null)
    const env = await prepareOps(plan)
    const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), plan, env, CTX)
    expect(p.ok, JSON.stringify(p.errors || p.lines)).toBe(true)
    expect(chartRailRefusal(p, { words: text, host: b.host, mode: 'apply' })).toBe(null)
    expect((await commitPlan(b.host, p, { env })).ok).toBe(true)
    expect(syms(b)).toEqual(['DIA', 'IWM', 'NVDA', 'QQQ', 'SPY'])
  })
  it('a grid SHAPE said with the add ("add a 2x2 of …") → asked the same way', () => {
    const q = modelAsk(FULL(), 'add a 2x2 of SPY QQQ IWM DIA', addCharts(T4))
    expect(q?.kind).toBe('ask')
    expect(q.choices.map(c => c.ref).sort()).toEqual(['grid:add', 'grid:replace'])
  })
  // ONE grid-shape reader (12-04, the "1x4" finding): asksNew read a shape only from GRID_LAYOUT (2x2 / 3x3 / quad / "in a grid"),
  // the instant reader's question from GRID_SHAPE_WORDS (any 1-4 x 1-4) — so "add a 1x4 of …" was asked instantly but, from the
  // model, read as "new charts" and added without the question. Both paths now read the shape the same way.
  // (the instant reader leaves these wordings to the model — it claims a count, a GRID_LAYOUT shape or "charts for" — so the
  // question the member gets comes from the model path; it must be the instant reader's own question for the same request)
  const reference = multiChartPlan('add a 2x2 of SPY QQQ IWM DIA', { host: FULL().host })
  for (const text of ['add a 1x4 of SPY QQQ IWM DIA', 'add a 4 by 1 of SPY QQQ IWM DIA', 'add SPY QQQ IWM DIA as a 2-by-2']) {
    it(`"${text}" → asked, with the instant reader's own question (never added without it)`, () => {
      const instant = multiChartPlan(text, { host: FULL().host })
      expect(instant === null || instant.kind === 'ask', `"${text}": the instant reader never adds or reuses on its own`).toBe(true)
      const q = modelAsk(FULL(), text, addCharts(T4))
      expect(q?.kind, `"${text}" (model path)`).toBe('ask')
      expect(q.text).toBe(reference.text)
      expect(q.choices).toEqual(reference.choices)
    })
  }
  it('an EMPTY board ("add 4 charts for …") → no question on either path: there is nothing to replace', () => {
    expect(modelAsk(makeBoard([], {}), 'add 4 charts for SPY QQQ IWM DIA', addCharts(T4))).toBe(null)
    expect(multiChartPlan('add four charts for SPY, QQQ, IWM and DIA', { host: makeBoard([], {}).host })?.kind).not.toBe('ask')
  })
  // premutant C1 / C2 / C4 (12-04): the screen asks EXACTLY what the instant reader asks for the same words — also where the grid
  // it builds adds new charts (fewer tickers than the board's charts; no room) — and never for a plan that re-symbols the
  // board's own charts (the rail's), nor with a replace word
  it('more charts than tickers ("add 2 charts for AMD and META" on a full 2×2) → the instant reader\'s own question', () => {
    const instant = multiChartPlan('add 2 charts for AMD and META', { host: QUAD().host })
    expect(instant?.kind).toBe('ask')
    const q = modelAsk(QUAD(), 'add 2 charts for AMD and META', addCharts(['AMD', 'META']))
    expect(q?.kind).toBe('ask')
    expect(q.text).toBe(instant.text)
    expect(q.choices).toEqual(instant.choices)
  })
  it('no room for them (16 widgets) → the instant reader\'s own question (replace, or nothing)', () => {
    const ids = Array.from({ length: 16 }, (_, i) => i)
    const full16 = () => makeBoard(ids.map(i => ({ id: `c${i}`, type: 'chart', x: (i % 4) * 6, y: Math.floor(i / 4) * 5, w: 6, h: 5, color: 'N' })), Object.fromEntries(ids.map(i => [`N:c${i}`, 'NVDA'])))
    const instant = multiChartPlan('add 2 charts for AMD and META', { host: full16().host })
    expect(instant?.kind).toBe('ask')
    const q = modelAsk(full16(), 'add 2 charts for AMD and META', addCharts(['AMD', 'META']))
    expect(q?.kind).toBe('ask')
    expect(q.choices).toEqual(instant.choices)
  })
  it('a plan that RE-SYMBOLS the board\'s own chart (with "add 4 charts for …") → not asked here: the rail refuses it', async () => {
    const b = FULL()
    const text = 'add 4 charts for SPY QQQ IWM DIA'
    const plan = [{ action: 'chart.setSymbol', target: 'c1', args: { symbol: 'SPY' } }, ...['QQQ', 'IWM', 'DIA'].flatMap((s, i) => [
      { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: `n${i}` } }, { action: 'chart.setSymbol', target: `n${i}`, args: { symbol: s } }])]
    const g = screenChartGrid(plan, text, b.host)
    expect(g.corrected).toBe(true)
    expect(g.ask).toBeUndefined()
    expect(gridChoiceFor(g.ops, text, b.host)).toBe(null)
    const env = await prepareOps(g.ops)
    const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), g.ops, env, CTX)
    expect(chartRailRefusal(p, { words: text, host: b.host, mode: 'apply' })).toMatch(/you asked for more charts, but this would have changed the ones you have/)
  })
  it('an ADD word with a REPLACE word ("replace my chart: add 4 charts for …") → no add-or-replace question', () => {
    expect(modelAsk(FULL(), 'replace my chart: add 4 charts for SPY QQQ IWM DIA', addCharts(T4))).toBe(null)
  })
  it('"add 4 NEW charts for …" → no question on either path: the member said new', () => {
    expect(modelAsk(FULL(), 'add 4 new charts for SPY QQQ IWM DIA', addCharts(T4))).toBe(null)
    expect(multiChartPlan('add four new charts for SPY, QQQ, IWM and DIA', { host: FULL().host })?.kind).not.toBe('ask')
  })
  it('a board with no room for more widgets (16) → the add is asked: replace, or nothing (never a silent refusal)', () => {
    const ids = Array.from({ length: 16 }, (_, i) => i)
    const b = makeBoard(ids.map(i => ({ id: `c${i}`, type: 'chart', x: (i % 4) * 6, y: Math.floor(i / 4) * 5, w: 6, h: 5, color: 'N' })), Object.fromEntries(ids.map(i => [`N:c${i}`, 'NVDA'])))
    const q = multiChartPlan('add charts for SPY and QQQ', { host: b.host })
    expect(q?.kind).toBe('ask')
    expect(q.choices.map(c => c.ref)).toEqual(['grid:replace'])
  })
  // the GRID-REUSE ruling without an add word stays the grid (no question); an add with no count stays a plain add
  it('"make 4 charts for SPY QQQ IWM DIA" (no add word) → no question: the grid reuses the chart', () => {
    const b = FULL()
    expect(modelAsk(b, 'make 4 charts for SPY QQQ IWM DIA', addCharts(T4))).toBe(null)
  })
  it('"add SPY QQQ IWM and DIA" (no count) → no question: added beside', () => {
    const b = FULL()
    const r = screenChartGrid(addCharts(T4), 'add SPY QQQ IWM and DIA', b.host)
    expect(r.ops[0].args.new_charts).toBe(true)
    expect(gridChoiceFor(r.ops, 'add SPY QQQ IWM and DIA', b.host)).toBe(null)
  })
  it('"replace my chart with 4 charts for SPY QQQ IWM DIA" → no add question (the member said replace)', () => {
    const b = FULL()
    expect(modelAsk(b, 'replace my chart with 4 charts for SPY QQQ IWM DIA', addCharts(T4))?.choices?.some(c => c.ref === 'grid:add') ?? false).toBe(false)
  })
})

// AUDIT-2 NO-GO (#3882 at 5886e7f158): the 1-ticker re-tile must not turn "just show AMD" into an ADD. A single ticker the model
// planned as an add is re-tiled only when the member's words say add / new / another / more / open (the existing readers:
// ADD_VERB, ASKS_NEW); without that intent it gets the SAME replace-or-add question two tickers get ("just show AMD and MU"), or,
// where that question does not apply (one ticker, one chart), stays refused as on master. Nothing changes until a choice.
describe('2b · ONE ticker with NO add intent ("just show AMD") is asked, never silently added', () => {
  for (const text of ['just show AMD', 'show me AMD']) {
    it(`full 2×2: "${text}" with the model's add plan → the replace-or-add question (as two tickers get); board unchanged`, () => {
      const b = QUAD()
      const before = JSON.stringify(b.state)
      const q = modelAsk(b, text, addCharts(['AMD']))
      expect(q?.kind, `"${text}" must be asked`).toBe('ask')
      expect(q.choices.map(c => c.ref).sort()).toEqual(['grid:add', 'grid:replace'])
      expect(JSON.stringify(b.state)).toBe(before)
    })
  }
  it('the same words with TWO tickers ("just show AMD and MU") were already asked: one question for both', () => {
    const two = modelAsk(QUAD(), 'just show AMD and MU', addCharts(['AMD', 'MU']))
    const one = modelAsk(QUAD(), 'just show AMD', addCharts(['AMD']))
    expect(two.choices.map(c => c.ref)).toEqual(one.choices.map(c => c.ref))
  })
  it('a plan that RE-SYMBOLS the board\'s own chart ("just show AMD": the top-left chart set to AMD + an AMD add) is not asked by this rule — the board-re-symbol plan stays the rail\'s, as on master', () => {
    const plan = [{ action: 'chart.setSymbol', target: 'a', args: { symbol: 'AMD' } }, { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: 'n0' } }, { action: 'chart.setSymbol', target: 'n0', args: { symbol: 'AMD' } }]
    const g = screenChartGrid(plan, 'just show AMD', QUAD().host)
    expect(g.corrected).toBe(true)
    expect(g.ask).toBeUndefined()
    expect(g.ops[0].args.new_charts).toBeFalsy()
  })
  it('one full chart: "just show AMD" with the model\'s add plan → not re-tiled into a 2nd chart (left as planned: refused, as on master)', () => {
    const r = screenChartGrid(addCharts(['AMD']), 'just show AMD', FULL().host)
    expect(r.corrected).toBe(false)
    expect(r.ask).toBeUndefined()
  })
})

describe('2 · ONE chart added to a full board is re-tiled beside the board\'s charts, not refused', () => {
  for (const [bn, mk, kept] of [['one full chart', FULL, ['NVDA']], ['a full 2×2', QUAD, ['NVDA', 'QQQ', 'SPY', 'TSLA']]]) {
    for (const text of ['add a chart with AMD', 'add an AMD chart', 'give me another chart for AMD', 'open AMD on a new chart', 'could you squeeze one more chart in for AMD']) {
      it(`${bn}: "${text}" → every chart kept, AMD added, re-tiled; one Undo restores the board`, async () => {
        const b = mk()
        const before = JSON.stringify(b.state.widgets)
        const r = screenChartGrid(addCharts(['AMD']), text, b.host)
        expect(r.corrected, `"${text}": a single add that does not fit is re-tiled`).toBe(true)
        expect(r.ops[0].action).toBe('chartGrid.set')
        expect(r.ops[0].args.new_charts).toBe(true)
        const env = await prepareOps(r.ops)
        const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), r.ops, env, CTX)
        expect(p.ok, JSON.stringify(p.errors || p.lines)).toBe(true)
        expect(chartRailRefusal(p, { words: text, host: b.host, mode: 'apply' })).toBe(null)
        const res = await commitPlan(b.host, p, { env })
        expect(res.ok).toBe(true)
        expect(syms(b)).toEqual([...kept, 'AMD'].sort())
        expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
        expect(JSON.stringify(b.state.widgets)).toBe(before)
      })
    }
  }
  it('the re-tile moves / resizes chart CELLS only: custom chart settings (indicators, compare, type) and a non-chart widget are untouched; Undo is exact', async () => {
    const custom = { chartType: 'line', comparisonSymbols: [{ sym: 'SPY', enabled: true, color: '#f59e0b', scaleMode: 'same' }], compareHideBase: false,
      indicatorInstances: [{ id: 'i1', defId: 'movingAverage', inputs: { period: 21, maType: 'EMA' }, visible: true }] }
    const b = makeBoard([
      { id: 'c1', type: 'chart', x: 0, y: 0, w: 18, h: 20, color: 'N', opts: { settings: custom, tf: 'W' } },
      { id: 'wl', type: 'watchlist', x: 18, y: 0, w: 6, h: 20, color: 'A', opts: { listId: 'mine', sort: 'chg' } }], { 'N:c1': 'NVDA' })
    const before = JSON.stringify(b.state.widgets)
    const opts0 = JSON.stringify(b.state.widgets.map(w => [w.id, w.opts]))
    const wl0 = JSON.stringify(b.state.widgets.find(w => w.id === 'wl'))
    const r = screenChartGrid(addCharts(['AMD']), 'add a chart with AMD', b.host)
    expect(r.corrected).toBe(true)
    const env = await prepareOps(r.ops)
    const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), r.ops, env, CTX)
    expect(p.ok, JSON.stringify(p.errors || p.lines)).toBe(true)
    const res = await commitPlan(b.host, p, { env })
    expect(res.ok).toBe(true)
    expect(JSON.stringify(b.state.widgets.filter(w => w.id === 'c1' || w.id === 'wl').map(w => [w.id, w.opts]))).toBe(opts0)
    expect(JSON.stringify(b.state.widgets.find(w => w.id === 'wl'))).toBe(wl0)
    expect(syms(b)).toEqual(['AMD', 'NVDA'])
    expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
    expect(JSON.stringify(b.state.widgets)).toBe(before)
  })
  it('a single add that FITS the empty space is left as planned (nothing re-tiled)', () => {
    const b = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N' }], { 'N:c1': 'NVDA' })
    expect(screenChartGrid(addCharts(['AMD']), 'add a chart with AMD', b.host).corrected).toBe(false)
  })
  // premutant C7 (equivalence, pinned): the instant path's screen skips a grid that carries a question (useAgent `!g.ask`). No
  // instant reading produces one today — every add + count / shape wording is claimed by the instant reader (which asks itself)
  // or left to the model (fastParse reads none of them) — so that guard is a fail-safe. A change that lets one through fails here.
  it('no INSTANT reading of an add + count / shape yields ops the screen would ask about (the instant path\'s guard is a fail-safe)', () => {
    const verbs = ['add', 'include', 'ADD', 'please add']
    const shapes = ['4 charts for', 'four charts for', 'a 2x2 of', 'a 1x4 of', 'a 4 by 1 of', 'a quad of', '4 charts:', 'two charts for', 'a grid of']
    const tickers = ['SPY QQQ IWM DIA', 'SPY, QQQ, IWM and DIA', 'AMD and META']
    const seen = { instant: 0, model: 0, fast: [] }
    for (const [bn, mk] of Object.entries({ FULL, QUAD })) for (const v of verbs) for (const s of shapes) for (const t of tickers) {
      const text = `${v} ${s} ${t}`
      const host = mk().host
      if (multiChartPlan(text, { host })) { seen.instant++; continue }  // the instant reader claims it (and asks itself)
      const fp = fastParse(text, { host })
      if (fp?.kind !== 'ops') { seen.model++; continue }                 // left to the model
      seen.fast.push(text)
      expect(screenChartGrid(fp.ops, text, host).ask, `${bn}: "${text}" read instantly as ${JSON.stringify(fp.ops)}`).toBeUndefined()
    }
    expect(seen.instant + seen.model + seen.fast.length).toBe(2 * 4 * 9 * 3)
    expect(seen.instant, 'the instant reader claims some of them (it asks itself)').toBeGreaterThan(0)
  })
  it('an add with no ticker is never turned into a grid (even when the words ask for re-tiling)', () => {
    expect(screenChartGrid(addCharts([]), 'add a chart', FULL().host).corrected).toBe(false)
    expect(screenChartGrid(addCharts([]), 'add a chart, all the same size', FULL().host).corrected).toBe(false)
  })
})
