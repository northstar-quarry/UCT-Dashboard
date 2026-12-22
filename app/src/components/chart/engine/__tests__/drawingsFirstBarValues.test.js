// app/src/components/chart/engine/__tests__/drawingsFirstBarValues.test.js
//
// ⭐⭐ (engine 131) ONE VALUE, FOUR PLACES: a plot, a label's text, a table's cell and a line's coordinate show the same
// number, or none of them shows one and the member is told why.
//
// ⚰️ The drawing lane read the document's `var` declaration and never handed it to the evaluation, so on a chart that
// does not start at the listing `var float f = close` read the close 250 bars back: a label said "since start 0.90"
// where TradingView says 1.51, with no word, while the plot of the same value was withheld by name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { toGraphDocument } from '../ast/graphDocument'
import { hostObjectRun } from '../hostObjects'
import { toRenderState } from '../objectRenderState'
import { chartClockNotesFor, resetChartClockNotes } from '../chartClockNotice'
import { objectRenderDropsFor, resetObjectRenderDrops } from '../objectRenderNotice'
import { createFakeChart } from './fakeChart'

const DAY = 86400
const iso = (s) => new Date(s * 1000).toISOString().slice(0, 10)
/** 900 bars whose close drifts, with a burst (close > open * 1.1) on bar 100 alone. */
const barsOf = (tf) => {
  const out = []
  let t = Date.UTC(2021, 0, 4, 14, 30) / 1000
  while (out.length < 900) {
    const i = out.length
    const d = new Date(t * 1000)
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes()
    const weekday = d.getUTCDay() !== 0 && d.getUTCDay() !== 6
    if (weekday && (tf === 'D' || (minutes >= 870 && minutes < 1260))) {
      const o = 100 + i * 0.05 + 6 * Math.sin(i / 17)
      const c = i === 100 ? o * 1.2 : o + Math.cos(i / 5)
      out.push({ t: tf === 'D' ? iso(t) : t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 + i })
    }
    t += tf === 'D' ? DAY : Number(tf) * 60
  }
  return out
}

const script = (setup, value) => `//@version=5
indicator("own", overlay=true)
${setup}
v = ${value}
plot(v, "v")
plot(open, "o")
var table t = table.new(position.top_right, 1, 1)
if barstate.islast
    label.new(bar_index, high, str.tostring(v, "#.########"))
    line.new(bar_index - 5, v, bar_index, v)
    t.cell(0, 0, str.tostring(v, "#.########"))`

/** What each of the four places shows on the newest bar (null: nothing), and what the member is told. */
function shown(source, bars, tf, fromListing) {
  const pane = memberPaneDefinition({ source, id: 'u_first_bar', name: 'T' })
  expect(pane.ok, pane.reason || '').toBe(true)
  const def = registry.installUserDefinitions([pane.definition]).installed[0]
  expect(def.compute.kind).toBe('ast')                 // the formula lane: the run bar by bar has its own rule
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC, scope: 's' })
  const ctx = { tf, symbol: { ticker: 'PYPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: fromListing }
  let state = null
  let cols = null
  try {
    binder.sync({ enabled: true, instances: [{ instanceId: 'i:1', defId: def.id, inputs: {} }],
      registry: { ...registry, getDefinition: () => def, computeFor: (d, b, inputs) => (cols = registry.computeFor(def, bars, inputs, ctx)) },
      bars, tf, adjustTime: (x) => x, plan: { fresh: true }, applyData: (s, x) => s.setData(x),
      resolvePlacement: () => ({ paneIndex: 0, scaleId: 's', scaleOptions: {} }),
      createObjectLayer: () => ({ set: (s) => { state = s }, clear: () => {} }),
      computeCtx: ctx, historyFromListing: fromListing, symbol: ctx.symbol, newestBarIsForming: false })
    const num = (x) => (x === undefined || x === null ? null : x === 'NaN' ? 'NaN' : Number(x))
    const plot = cols[def.plots[0].key][bars.length - 1]
    const notes = chartClockNotesFor(['i:1'], 's').map((n) => n.code)
    const drops = objectRenderDropsFor('i:1', 's')
    return { plot: Number.isFinite(plot) ? plot : null, label: num(((state && state.labels) || [])[0]?.text),
      line: num(((state && state.lines) || [])[0]?.y2),
      cell: num((((state && state.tables) || [])[0]?.cells || [])[0]?.text), notes, said: notes.length > 0 || !!(drops && drops.why) }
  } finally {
    binder.teardown()
    registry.uninstallUserDefinition('u_first_bar')
  }
}

/** The drawings of the same script saved as a graph (a document over the byte budget): the drawing lane's other form. */
function drawnAsGraph(source, bars, tf, fromListing) {
  const pane = memberPaneDefinition({ source, id: 'u_first_bar', name: 'T' })
  const graph = toGraphDocument(pane.definition)
  expect(graph.ok, graph.reason).toBe(true)
  const { reader, run } = hostObjectRun(graph.definition, bars, { tf, symbol: { ticker: 'PYPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
    ...(fromListing ? { historyFromListing: true } : {}) })
  expect(reader.form).toBe('graph')
  const state = toRenderState(run.live, { bars, tf, pineVersion: reader.program.pineVersion })
  const num = (x) => (x === undefined || x === null ? null : Number(x))
  return { label: num(state.labels[0]?.text), line: num(state.lines[0]?.y2), cell: num(((state.tables[0] || {}).cells || [])[0]?.text),
    said: (reader.chartClock || []).length > 0 }
}

const FIRST = [
  ['the first close', 'var float f = close', 'f', (b) => b[0].c],
  ['the move since the first close', 'var float f = close', 'close / f', (b) => b[b.length - 1].c / b[0].c],
  ['the first high', 'var float f = high', 'f', (b) => b[0].h],
  ['a value set on barstate.isfirst', 'var float f = na\nif barstate.isfirst\n    f := close', 'f', (b) => b[0].c],
  ['a running total', 'f = ta.cum(volume)', 'f', (b) => b.reduce((s, x) => s + x.v, 0)],
  ['the bar count', 'f = bar_index', 'f + 0.5', (b) => b.length - 0.5],
]
const KNOWN = [
  ['the bar before', 'f = close[1]', 'f', (b) => b[b.length - 2].c],
  ['an average', 'f = ta.sma(close, 20)', 'f', (b) => b.slice(-20).reduce((s, x) => s + x.c, 0) / 20],
  ['the last high of the last 50 bars', 'f = ta.highest(high, 50)', 'f', (b) => Math.max(...b.slice(-50).map((x) => x.h))],
]

describe('a plot, a label, a cell and a line show one value, or none does', () => {
  beforeEach(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1'); resetChartClockNotes(); resetObjectRenderDrops() })
  afterEach(() => vi.unstubAllEnvs())
  const agree = (got, want) => { for (const k of ['plot', 'label', 'line', 'cell']) if (k in got) expect(got[k], k).toBeCloseTo(want, 6) }
  const NONE = { label: null, line: null, cell: null, said: true }

  for (const [name, setup, value, truth] of FIRST) {
    it(`${name}: right from the listing; anywhere else withheld in all four, and said`, () => {
      const source = script(setup, value)
      agree(shown(source, barsOf('D'), 'D', true), truth(barsOf('D')))
      agree(drawnAsGraph(source, barsOf('D'), 'D', true), truth(barsOf('D')))
      for (const tf of ['D', '60', '5']) {
        for (const bars of [barsOf(tf), barsOf(tf).slice(-400)]) {
          expect(shown(source, bars, tf, false), `${tf}, ${bars.length} bars`).toMatchObject({ plot: null, ...NONE })
        }
      }
      expect(drawnAsGraph(source, barsOf('D').slice(-400), 'D', false), 'saved as a graph').toEqual(NONE)
    })
  }

  for (const [name, setup, value, truth] of KNOWN) {
    it(`⛔ CONTROL ${name}: drawn in all four wherever the chart starts, and no note joins it`, () => {
      const source = script(setup, value)
      for (const tf of ['D', '60', '5']) {
        const bars = barsOf(tf).slice(-400)
        const got = shown(source, bars, tf, false)
        agree(got, truth(bars))
      }
    })
  }

  it('⭐ a drawing made on the newest bar is not told about the chart\'s first bars', () => {
    const last = `//@version=5
indicator("own", overlay=true)
var g = array.new_float()
if close > open * 1.001
    g.push(close)
if g.size() > 5
    g.shift()
if barstate.islast
    label.new(bar_index, high, str.tostring(g.avg(), "#.########"))`
    const bars = barsOf('D')
    const five = bars.filter((b) => b.c > b.o * 1.001).slice(-5)
    const got = shown(last, bars, 'D', false)
    expect(got.label).toBeCloseTo(five.reduce((x, b) => x + b.c, 0) / 5, 6)
    expect({ notes: got.notes, said: got.said }).toEqual({ notes: [], said: false })
    // …nor where the value was unknown on earlier bars (250 to 499, before the burst on bar 500) that nothing drawn reads
    const set = `//@version=5
indicator("own", overlay=true)
var float f = close
if close > open * 1.1
    f := close
if barstate.islast
    label.new(bar_index, high, str.tostring(f, "#.########"))`
    const late = bars.map((b, i) => (i === 100 ? { ...b, c: b.o } : i === 500 ? { ...b, c: b.o * 1.2, h: b.o * 1.2 + 1 } : b))
    const quiet = shown(set, late, 'D', false)
    expect(quiet.label).toBeCloseTo(late[500].c, 6)
    expect({ notes: quiet.notes, said: quiet.said }).toEqual({ notes: [], said: false })
  })

  it('⭐⭐ a value one rare event set, 799 bars ago: known in all four where that bar is loaded, withheld and said where not', () => {
    const source = script('var float f = close\nif close > open * 1.1\n    f := close', 'f')
    for (const tf of ['D', '60', '5']) {
      const bars = barsOf(tf)
      for (const listing of [true, false]) {
        agree(shown(source, bars, tf, listing), bars[100].c)
        agree(drawnAsGraph(source, bars, tf, listing), bars[100].c)
      }
      expect(shown(source, bars.slice(-400), tf, false)).toMatchObject({ plot: null, ...NONE })
      expect(drawnAsGraph(source, bars.slice(-400), tf, false)).toEqual(NONE)
    }
  })

  it('⭐ a drawing made before the first event this chart holds is left out by name, the later ones are drawn', () => {
    const each = `//@version=5
indicator("own", overlay=true, max_labels_count=500)
var float f = close
if close > open * 1.1
    f := close
if close > open * 1.005
    label.new(bar_index, high, str.tostring(f, "#.####"))`
    // the burst on bar 500, not bar 100: from bar 250 to 499 the value is one set before the chart
    const bars = barsOf('D').map((b, i) => (i === 100 ? { ...b, c: b.o } : i === 500 ? { ...b, c: b.o * 1.2, h: b.o * 1.2 + 1 } : b))
    const got = shown(each, bars, 'D', false)
    expect(got.label).toBeCloseTo(bars[500].c, 3)          // the oldest label drawn is the event's own
    expect(got.notes).toContain('var-origin:bars')
  })

  it('⭐⭐ a table whose every cell hangs on a list begun before the chart says so, never an empty frame in silence', () => {
    const cell = `//@version=5
indicator("own", overlay=true)
var g = array.new_float()
if close > open * 1.001
    g.push(close)
var table t = table.new(position.top_right, 1, 1)
if barstate.islast and g.size() > 0
    int n = 0
    for i = 0 to g.size() - 1
        if g.get(i) > 100
            n += 1
    t.cell(0, 0, str.tostring(n))`
    const bars = barsOf('D')
    expect(shown(cell, bars, 'D', true)).toMatchObject({ cell: bars.filter((b) => b.c > b.o * 1.001 && b.c > 100).length, said: false })
    expect(shown(cell, bars.slice(-400), 'D', false)).toMatchObject({ cell: null, said: true })
  })
})
