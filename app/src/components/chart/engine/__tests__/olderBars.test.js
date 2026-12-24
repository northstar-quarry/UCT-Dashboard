// app/src/components/chart/engine/__tests__/olderBars.test.js
//
// ⭐⭐ (2026-12-22, `olderBars.js`) WHEN A RUN SAYS "THIS NEEDS OLDER BARS", and when a chart may say it has no more to ask
// for. The chart's half, over the real bar store: `components/StockChart.olderBars.test.jsx`.
import { afterEach, describe, expect, it } from 'vitest'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { createFakeChart } from './fakeChart'
import { HISTORY_BEFORE_CHART_CODE, LISTING_LATER_NOTES } from '../ast/interpret'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import {
  NOT_FROM_LISTING, OLDER_BARS_CODES, drawingsWantOlderBars, olderBarsAreSpent, olderBarsAt, olderBarsWanted,
  onOlderBarsChange, plotsWantOlderBars, resetOlderBars, setOlderBarsSpent, setWantsOlderBars, shortOfOlderBars,
} from '../olderBars'

const N = 10
const col = (f) => Float64Array.from({ length: N }, (_, i) => f(i))
const BLANK = col(() => NaN)
const FULL = col((i) => i)
const EARLY = col((i) => (i < 4 ? NaN : i))
const NO_LAST = col((i) => (i === N - 1 ? NaN : i))
/** A real document drawing one average of `p` bars. */
const sma = (p) => {
  const got = memberPaneDefinition({ id: `u_older_${p}`, name: 'T', source: `//@version=5\nindicator("T", overlay=true)\nplot(ta.sma(close, ${p}), "a")` })
  expect(got.ok, got.reason || '').toBe(true)
  return got.definition
}
/** The key of its one plot. */
const keyOf = (d) => Object.keys(d.compute.trees || { value: 1 })[0]
const LATER = [...LISTING_LATER_NOTES][0]

describe('a plot', () => {
  it('⭐ every listed reason counts where the plot has no value on the last bar, and only there', () => {
    expect(LISTING_LATER_NOTES.size ?? LISTING_LATER_NOTES.length, 'NON-VACUITY').toBeGreaterThan(3)
    for (const code of LISTING_LATER_NOTES) {
      const rows = [{ code, plots: ['v'] }]
      expect(plotsWantOlderBars({}, { v: NO_LAST }, rows), code).toBe(true)
      expect(plotsWantOlderBars({}, { v: EARLY }, rows), `${code}: only the first bars are blank`).toBe(false)
    }
  })
  it('⛔ a reason kept bar by bar must name the last bar', () => {
    const rows = [{ code: HISTORY_BEFORE_CHART_CODE, plots: ['v'] }]
    const at = (k) => ({ v: { [HISTORY_BEFORE_CHART_CODE]: Uint8Array.from({ length: N }, (_, i) => (i === k ? 1 : 0)) } })
    expect(plotsWantOlderBars({}, { v: NO_LAST }, rows, at(N - 1))).toBe(true)
    expect(plotsWantOlderBars({}, { v: NO_LAST }, rows, at(2))).toBe(false)
    expect(plotsWantOlderBars({}, { v: NO_LAST }, rows), 'which bars is not known: nothing is claimed').toBe(false)
  })
  const LONG = sma(50)
  const SHORT = sma(3)
  const K = keyOf(LONG)
  it('⛔ no other name is a reason, and a plot withheld under one is not read as short', () => {
    for (const code of ['objects:not-carried', 'request:symbol-unavailable', 'anything']) {
      expect(plotsWantOlderBars(LONG, { [K]: BLANK }, [{ code, plots: [K] }]), code).toBe(false)
    }
  })
  it('⭐ blank on every bar, with a formula that reaches back past the first one', () => {
    expect(plotsWantOlderBars(LONG, { [K]: BLANK }, [])).toBe(true)
    expect(plotsWantOlderBars(SHORT, { [keyOf(SHORT)]: BLANK }, []), 'its reach is loaded: blank for another cause').toBe(false)
    expect(plotsWantOlderBars(LONG, { [K]: NO_LAST }, []), 'it has values').toBe(false)
    expect(plotsWantOlderBars(LONG, { [K]: FULL }, [])).toBe(false)
    expect(plotsWantOlderBars({ compute: { kind: 'runtime' } }, { value: BLANK }, []), 'no formula to read').toBe(false)
  })
})

describe('a drawing', () => {
  const host = (withheldBy, reader = {}) => ({ run: { withheldBy }, reader })
  it('⭐ off the listing; or not computable where the run also names history', () => {
    expect(drawingsWantOlderBars(host({ 'objects:off-listing': ['label'] }))).toBe(true)
    expect(drawingsWantOlderBars(host({ 'objects:not-computable': ['label'] }, { chartClock: [{ code: LATER }] }))).toBe(true)
    expect(drawingsWantOlderBars(host({ 'objects:not-computable': ['label'] }, { runtime: { served: false, reason: NOT_FROM_LISTING } }))).toBe(true)
  })
  it('⛔ not computable alone, a feature not drawn yet, a collector cut, or history named with nothing missing: quiet', () => {
    expect(drawingsWantOlderBars(host({ 'objects:not-computable': ['label'] }))).toBe(false)
    expect(drawingsWantOlderBars(host({ 'objects:not-computable': ['label'] }, { chartClock: [{ code: 'anything' }], runtime: { served: false, reason: 'runtime:time-budget' } }))).toBe(false)
    for (const code of ['objects:not-carried', 'objects:collector-all']) expect(drawingsWantOlderBars(host({ [code]: ['label'] }, { chartClock: [{ code: LATER }] })), code).toBe(false)
    expect(drawingsWantOlderBars(host({}, { chartClock: [{ code: LATER }] }))).toBe(false)
    expect(drawingsWantOlderBars(null)).toBe(false)
    // a create withheld on some bar, with a drawing on the chart: it is partly drawn, and older bars are not asked for
    expect(drawingsWantOlderBars({ run: { stats: { withheldUnknown: 3 }, live: [{ family: 'label' }] }, reader: { chartClock: [{ code: LATER }] } })).toBe(false)
    expect(drawingsWantOlderBars({ run: { stats: { withheldUnknown: 3 }, live: [] }, reader: {} }), 'no history reason').toBe(false)
  })
  it('the names are the engine\'s own', () => { for (const c of [...LISTING_LATER_NOTES, HISTORY_BEFORE_CHART_CODE]) expect(OLDER_BARS_CODES.has(c)).toBe(true) })
})

describe('the store between the binder and its chart', () => {
  afterEach(resetOlderBars)
  const A = olderBarsAt('AAA', 'D', [{ t: '2024-01-02' }])
  it('⛔ an answer is about ITS bars: another symbol, timeframe or first bar is another answer', () => {
    setWantsOlderBars('i1', 'plots', A, 'c0')
    expect(olderBarsWanted('c0', A)).toBe(true)
    for (const at of [olderBarsAt('BBB', 'D', [{ t: '2024-01-02' }]), olderBarsAt('AAA', 'W', [{ t: '2024-01-02' }]), olderBarsAt('AAA', 'D', [{ t: '2010-01-04' }])]) expect(olderBarsWanted('c0', at)).toBe(false)
    expect(olderBarsWanted('c1', A), 'another chart').toBe(false)
  })
  it('the sentence: only the short instances, only on this chart, only once its bars are all it will ask for', () => {
    setWantsOlderBars('i1', 'objects', A, 'c0')
    expect(shortOfOlderBars(['i1', 'i2'], 'c0')).toEqual([])
    setOlderBarsSpent(A, 'c0')
    expect(shortOfOlderBars(['i1', 'i2'], 'c0')).toEqual(['i1'])
    expect(shortOfOlderBars(['i1'], 'c1')).toEqual([])
    setWantsOlderBars('i1', 'objects', null, 'c0')
    expect(shortOfOlderBars(['i1'], 'c0')).toEqual([])
  })
  it('⛔ it emits on a change only (a chart re-renders on every emit)', () => {
    let n = 0
    onOlderBarsChange(() => { n++ })
    setWantsOlderBars('i1', 'plots', null, 'c0'); setOlderBarsSpent(null, 'c0')
    expect(n).toBe(0)
    setWantsOlderBars('i1', 'plots', A, 'c0'); setWantsOlderBars('i1', 'plots', A, 'c0')
    setOlderBarsSpent(A, 'c0'); setOlderBarsSpent(A, 'c0')
    expect(n).toBe(2)
  })
})

describe('the binder says it, lane by lane, about the bars it drew', () => {
  afterEach(resetOlderBars)
  const bars = Array.from({ length: 400 }, (_, i) => {
    const c = 100 + i * 0.05 + Math.cos(i / 5)
    return { t: new Date(Date.UTC(2023, 0, 2) + i * 86400000).toISOString().slice(0, 10), o: c - 0.2, h: c + 1, l: c - 1, c, v: 1000 + i }
  })
  /** Does a chart of `source` say it is short? */
  function said(source, fromListing = false) {
    const pane = memberPaneDefinition({ source, id: 'u_older_b', name: 'T' })
    expect(pane.ok, pane.reason || '').toBe(true)
    const def = registry.installUserDefinitions([pane.definition]).installed[0]
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC, scope: 's' })
    const symbol = { ticker: 'PYPL', exchange: 'NASDAQ' }
    const ctx = { tf: 'D', symbol, newestBarIsForming: false, historyFromListing: fromListing }
    const at = olderBarsAt('PYPL', 'D', bars)
    let told = null
    try {
      binder.sync({ enabled: true, sym: 'PYPL', instances: [{ instanceId: 'i:1', defId: def.id, inputs: {} }],
        registry: { ...registry, getDefinition: () => def, computeFor: (d, b, inputs) => registry.computeFor(def, bars, inputs, ctx) },
        bars, tf: 'D', adjustTime: (x) => x, plan: { fresh: true }, applyData: (s, x) => s.setData(x),
        resolvePlacement: () => ({ paneIndex: 0, scaleId: 's', scaleOptions: {} }),
        createObjectLayer: () => ({ set: () => {}, clear: () => {} }),
        computeCtx: ctx, historyFromListing: fromListing, symbol, newestBarIsForming: false })
      told = olderBarsWanted('s', at)
    } finally { binder.teardown(); registry.uninstallUserDefinition('u_older_b') }
    expect(olderBarsWanted('s', at), 'the chart is gone, and so is what it said').toBe(false)
    return told
  }
  const head = '//@version=5\nindicator("T", overlay=true)\n'
  const label = 'if barstate.islast\n    label.new(bar_index, high, str.tostring(f))'
  it('⭐ a plot, and a drawing alone, of a value set on the first bar', () => {
    expect(said(`${head}var float f = close\nplot(f, "f")`)).toBe(true)
    expect(said(`${head}var float f = close\nplot(close, "c")\n${label}`), 'only the drawing is missing').toBe(true)
  })
  it('⛔ CONTROL from the first trading day, or of a value the bars hold: quiet', () => {
    expect(said(`${head}var float f = close\nplot(f, "f")\n${label}`, true)).toBe(false)
    expect(said(`${head}f = ta.sma(close, 20)\nplot(f, "f")\n${label}`)).toBe(false)
  })
})

describe('are the bars all this chart will ask for?', () => {
  const at = (o) => olderBarsAreSpent({ tf: 'D', pending: false, asks: true, depth: 600, target: 12500, held: 600, ...o })
  it('not while it may still ask, nor while rows are on their way', () => {
    expect(at({})).toBe(false)
    expect(at({ depth: 12500, pending: true })).toBe(false)
    expect(at({ asks: false, pending: true })).toBe(false)
  })
  it('yes once it asked for all, once the answer was shorter than asked, or where it cannot ask', () => {
    expect(at({ depth: 12500 })).toBe(true)
    expect(at({ held: 420 })).toBe(true)
    expect(at({ asks: false })).toBe(true)
  })
  it('⛔ never without bars, nor off the daily chart', () => {
    expect(at({ depth: 12500, held: 0 })).toBe(false)
    expect(at({ depth: 12500, tf: '60' })).toBe(false)
  })
})
