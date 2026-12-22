// A SCRIPT RUN FROM TRADINGVIEW'S FIRST BAR (`tvRunWindow.js`, `runtimeColumns.js::computeRuntimeColumns`): what is
// drawn, what stays blank, what stays refused, and that without a stamp nothing changed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  computeRuntimeColumns, runtimeColumnsFor, resetRuntimeSessions, setRuntimeRunner, runtimeIncrementalOf,
  HISTORY_START_REFUSAL, RUNTIME_HISTORY_GUARD,
} from '../runtime/runtimeColumns'
import { workerRunner, resetRuntimeAsync } from '../runtime/runtimeAsync'
import { runtimeObjectsOf, runtimeWarmupOf } from '../runtime/runtimeObjects'
import { tvRunStartOf, tvRunStartNote, tvRunStartSignature, TV_RUN_START_CODE, TV_RUN_DATA_LATER } from '../tvRunWindow'
import { tvRunStartStampOf } from '../tvRunStartStamp'
import * as nativeRegistry from '../nativeRegistry'
import { createBinder } from '../binder'
import { createFakeChart } from './fakeChart'
import { registerOrdinaryFormBuilder, registryForChart, definitionOfInstance } from '../ordinaryForm'
import { sessionBars, at } from './tvFirstBarChart'

const ROWS = sessionBars('2026-06-08', '2026-11-20', 5, true)
const START = at('2026-06-22T08:00:00Z')
const CUT = ROWS.findIndex((b) => b.t === START)
const STAMP = tvRunStartStampOf({ bars: ROWS, tf: '5', extended: true, sym: 'SPY', exchange: 'NYSE Arca' })
const CTX = { tf: '5', newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'NYSE Arca' } }
const ON = { ...CTX, tvRunStart: STAMP }

const COUNT = ['//@version=6', 'indicator("count")', 'var float held = na', 'if na(held)', '    held := close', 'var int n = 0', 'n += 1',
  'plot(n, "n")', 'plot(bar_index, "bi")', 'plot(held, "held")', 'plot(ta.ema(close, 9), "ema")'].join('\n')
const DRAW = ['//@version=6', 'indicator("draw", overlay = true)', 'plot(close)', 'if bar_index == 10',
  '    label.new(bar_index, high, "ten")', '    line.new(bar_index - 5, low, bar_index, high)', '    box.new(bar_index - 3, high, bar_index, low)',
  '    label.new(time, high, "by time", xloc = xloc.bar_time)',
  '    polyline.new(array.from(chart.point.from_index(2, 1.0), chart.point.from_index(6, 2.0), chart.point.from_index(9, 1.0)))'].join('\n')
const doc = (source, more = {}) => ({ id: 'u_tv', plots: [], meta: { runtimeHistory: 'listing' }, ...more,
  compute: { kind: 'runtime', fn: 'runtime:u_tv', source, outputs: { n: 0, bi: 1, held: 2, ema: 3 }, ...(more.compute || {}) } })
const DRAWN = doc(DRAW, { compute: { outputs: { p: 0 }, objects: true } })
const go = (def, ctx, rows = ROWS, opts = {}) => computeRuntimeColumns(def, rows, ctx, opts)
const refusal = (fn) => { try { fn() } catch (e) { return e } return null }

beforeEach(() => resetRuntimeSessions())
afterEach(() => { setRuntimeRunner(null); resetRuntimeAsync(); registerOrdinaryFormBuilder(null) })

describe('drawn from the start bar on, blank before it', () => {
  it('that bar is bar 0 for the script, and every value is the one a chart begun there holds', () => {
    expect(STAMP.t).toBe(START)
    const cols = go(doc(COUNT), ON)
    const own = go(doc(COUNT), { ...CTX, historyFromListing: true }, ROWS.slice(CUT))
    expect(cols.bi[CUT]).toBe(0)
    expect(cols.n[ROWS.length - 1]).toBe(ROWS.length - CUT)
    expect(cols.held[ROWS.length - 1]).toBe(ROWS[CUT].c)
    for (const k of ['n', 'bi', 'held', 'ema']) {
      expect(cols[k]).toHaveLength(ROWS.length)
      expect(cols[k].slice(0, CUT).every(Number.isNaN), k).toBe(true)
      expect(cols[k].slice(CUT), k).toEqual(own[k])
    }
  })
  it('one block early or one late gives other values: a wrong start cannot pass for the right one', () => {
    const right = go(doc(COUNT), ON)
    for (const iso of ['2026-06-15T08:00:00Z', '2026-06-29T08:00:00Z']) {
      const cols = go(doc(COUNT), { ...CTX, tvRunStart: { ...STAMP, t: at(iso) } })
      expect(cols.n[ROWS.length - 1]).not.toBe(right.n[ROWS.length - 1])
      expect(cols.held[ROWS.length - 1]).not.toBe(right.held[ROWS.length - 1])
    }
  })
  it('its drawings stand on the chart\'s own bars', () => {
    const live = runtimeObjectsOf(go(DRAWN, ON)).live
    const one = (family, i = 0) => live.filter((o) => o.family === family)[i]
    expect(one('label').props.x).toBe(CUT + 10)
    expect([one('line').props.x1, one('line').props.x2]).toEqual([CUT + 5, CUT + 10])
    expect([one('box').props.left, one('box').props.right]).toEqual([CUT + 7, CUT + 10])
    expect(one('label', 1).props.x).toBe(ROWS[CUT + 10].t * 1000)          // placed by time: not moved
    expect(one('polyline').props.points.map((p) => p.x)).toEqual([CUT + 2, CUT + 6, CUT + 9])
  })
  it('one note says so, with the real date, under the indicator', () => {
    const cols = go(doc(COUNT), ON)
    expect(tvRunStartOf(cols)).toEqual({ t: START, cut: CUT })
    expect(nativeRegistry.externalReadNotices(doc(COUNT), cols)).toEqual([
      { code: TV_RUN_START_CODE, reason: 'Calculated from Jun 22, 2026, the first bar TradingView uses on this chart.' }])
    expect(tvRunStartNote(at('2026-01-02T09:00:00Z'))).toContain('from Jan 2, 2026,')
  })
  it('a live tick and a new bar resume the run and answer as a whole run does', () => {
    const forming = { ...ON, newestBarIsForming: true }
    go(doc(COUNT), forming)
    const last = ROWS[ROWS.length - 1]
    const ticked = [...ROWS.slice(0, -1), { ...last, c: last.c + 0.5, h: last.h + 1 }]
    const grown = [...ticked, { ...last, t: last.t + 300 }]
    for (const rows of [ticked, grown]) {
      const resumed = go(doc(COUNT), forming, rows)
      expect(runtimeIncrementalOf(resumed).resumedFrom).not.toBeNull()
      const whole = go(doc(COUNT), forming, rows, { incremental: false })
      for (const k of ['n', 'bi', 'held', 'ema']) expect(resumed[k]).toEqual(whole[k])
    }
  })
})

describe('without a certain start nothing is drawn', () => {
  it('⛔ no stamp (the switch is off): the refusal, word for word', () => {
    const e = refusal(() => go(doc(COUNT), CTX))
    expect(e.guard).toBe(RUNTIME_HISTORY_GUARD)
    expect(e.message).toBe(HISTORY_START_REFUSAL)
    expect(tvRunStartSignature(undefined)).toBe('')
  })
  it('an uncertain start says why, in the stamp\'s own words', () => {
    const short = ROWS.slice(-9000)
    const s = tvRunStartStampOf({ bars: short, tf: '5', extended: true, sym: 'SPY', exchange: 'NYSE Arca' })
    const e = refusal(() => go(doc(COUNT), { ...CTX, tvRunStart: s }, short))
    expect(e.guard).toBe(RUNTIME_HISTORY_GUARD)
    expect(e.message).toBe(s.why)
  })
  it('a stamp whose bar the run is not handed is no start', () => {
    expect(refusal(() => go(doc(COUNT), ON, ROWS.slice(CUT + 1))).message).toBe(HISTORY_START_REFUSAL)
    expect(refusal(() => go(doc(COUNT), { ...ON, tvRunStart: { ...STAMP, proven: false } })).guard).toBe(RUNTIME_HISTORY_GUARD)
  })
  it('a run that has to begin later than TradingView\'s bar (longer than the bar ceiling) is refused, not drawn late', () => {
    const e = refusal(() => go(doc(COUNT), ON, ROWS, { limits: { HISTORY: 5000 } }))
    expect(e.guard).toBe(RUNTIME_HISTORY_GUARD)
    expect(e.message).toBe(TV_RUN_DATA_LATER)
  })
})

describe('only the script that needs it, only on the chart that has it', () => {
  it('a script that needs no first bar, and a chart from the listing, answer as they did', () => {
    const free = doc(COUNT, { meta: {} })
    expect(go(free, ON).n).toEqual(go(free, CTX).n)
    const listed = { ...CTX, historyFromListing: true }
    const cols = go(doc(COUNT), { ...listed, tvRunStart: STAMP })
    expect(cols.n[0]).toBe(1)
    expect(tvRunStartOf(cols)).toBeNull()
  })
  it('`calc_bars_count` keeps its own window, and says nothing of TradingView\'s first bar', () => {
    const own = doc(COUNT, { meta: { runtimeHistory: 'listing', calcBarsCount: 500 } })
    const cols = go(own, ON)
    expect(cols).toEqual(go(own, CTX))
    expect(tvRunStartOf(cols)).toBeNull()
  })
  it('a host drawing program beside the run stays undrawn: it would start on an older bar', () => {
    const def = doc(COUNT, { objects: { ops: [{ k: 'create', family: 'line' }] } })
    expect(nativeRegistry.runtimeObjectsWithheld(def, go(def, ON)).message).toMatch(/older bar than TradingView uses/)
  })
})

describe('the start is part of what a run is', () => {
  it('another start over the same bars is another answer', () => {
    const a = runtimeColumnsFor(doc(COUNT), ROWS, {}, ON)
    const b = runtimeColumnsFor(doc(COUNT), ROWS, {}, { ...CTX, tvRunStart: { ...STAMP, t: at('2026-06-29T08:00:00Z') } })
    expect(a.n[ROWS.length - 1]).not.toBe(b.n[ROWS.length - 1])
    expect(runtimeColumnsFor(doc(COUNT), ROWS, {}, ON)).toBe(a)
  })
  it('it crosses to the background worker, and the record crosses back', () => {
    const sent = []
    resetRuntimeAsync()
    setRuntimeRunner(workerRunner(() => ({ postMessage: (m) => sent.push(structuredClone(m)), terminate() {} })))
    runtimeColumnsFor(doc(COUNT), ROWS.slice(), {}, ON)
    const job = sent.find((m) => m.def)
    expect(job.ctx.tvRunStart).toEqual({ ...STAMP })
    const cols = go(job.def, job.ctx, job.rows)
    expect(structuredClone(runtimeWarmupOf(cols)).tvRunStart).toEqual({ t: START, cut: CUT })
  })
})

describe('the chart hands it on (`binder.js`)', () => {
  it('a compute carries the stamp, and another stamp over the same bars computes again', () => {
    const asked = []
    const shown = doc(COUNT, { plots: [{ key: 'n', style: 'line', color: '#fff', width: 1 }], placement: { target: 'pane' } })
    const registry = { ...nativeRegistry, getDefinition: () => shown,
      computeFor: (d, b, i, ctx) => { asked.push(ctx); return { n: ROWS.map(() => 1) } } }
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const sync = (more) => binder.sync({ enabled: true, registry, instances: [{ instanceId: 'a', defId: 'u_tv', inputs: {} }], bars: ROWS, sym: 'SPY', tf: '5',
      adjustTime: (t) => t, plan: { fresh: true }, applyData: () => {}, resolvePlacement: () => ({ paneIndex: 1, scaleId: 'u_tv' }), ...more })
    sync({}); expect('tvRunStart' in asked.at(-1)).toBe(false)
    const n = asked.length
    sync({ tvRunStart: STAMP }); expect(asked.at(-1).tvRunStart).toBe(STAMP)
    expect(asked.length).toBeGreaterThan(n)
    const m = asked.length
    sync({ tvRunStart: STAMP }); expect(asked).toHaveLength(m)
    sync({ tvRunStart: { ...STAMP, t: STAMP.t + 300 } }); expect(asked.length).toBeGreaterThan(m)
  })
})

describe('beside the ordinary form (`ordinaryForm.js`)', () => {
  const settle = () => new Promise((r) => { setTimeout(r, 0) })
  const saved = doc(COUNT, { plots: [{ key: 'n', style: 'line' }] })
  const form = { id: 'x', plots: [{ key: 'n', style: 'line' }], compute: { kind: 'ast' }, meta: {} }
  const registry = (stop) => ({ getDefinition: () => saved, computeFor: vi.fn(() => ({})), runtimeRunStopOf: () => stop })
  const asked = { sym: 'SPY', tf: '5', bars: ROWS }
  const inst = { defId: 'u_tv', inputs: {} }

  it('the run draws where TradingView\'s bar is held; anywhere else the ordinary form does, as today', async () => {
    registerOrdinaryFormBuilder(() => Promise.resolve({ ok: true, definition: form }), () => {})
    const page = registry(null)
    const today = registryForChart(page, asked)
    definitionOfInstance(today, inst); await settle()
    expect(definitionOfInstance(registryForChart(page, asked), inst).compute.kind).toBe('ast')
    expect(definitionOfInstance(registryForChart(page, { ...asked, tvRunStart: { ...STAMP, proven: false } }), inst).compute.kind).toBe('ast')
    expect(definitionOfInstance(registryForChart(page, { ...asked, tvRunStart: STAMP }), inst)).toBe(saved)
  })
  it('a run that stops there gives way to the ordinary form, once', async () => {
    const landed = vi.fn()
    registerOrdinaryFormBuilder(() => Promise.resolve({ ok: true, definition: form }), landed)
    const page = registry({ guard: 'runtime:limit', sentence: 'x' })
    const own = { ...saved }                                  // (a stop is remembered per document)
    page.getDefinition = () => own
    const view = registryForChart(page, { ...asked, tvRunStart: STAMP })
    expect(registryForChart(page, { ...asked, tvRunStart: STAMP })).toBe(view)
    view.computeFor(own, ROWS, {}, {}); view.computeFor(own, ROWS, {}, {}); await settle()
    expect(definitionOfInstance(view, inst).compute.kind).toBe('ast')
    expect(landed).toHaveBeenCalledTimes(2)                   // asked to look again, and the form landing
  })
  it('a run still waiting does not', async () => {
    registerOrdinaryFormBuilder(() => Promise.resolve({ ok: true, definition: form }), () => {})
    const own = { ...saved }
    const page = { ...registry({ guard: 'x', sentence: 'x', waiting: true }), getDefinition: () => own }
    const view = registryForChart(page, { ...asked, tvRunStart: STAMP })
    view.computeFor(own, ROWS, {}, {})
    definitionOfInstance(view, inst); await settle()
    expect(definitionOfInstance(view, inst)).toBe(own)
  })
})
