import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { anchorOptions, drawingsRange, needsScale } from '../drawingAnchor.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { addInstance } from '../instanceControls'
import { mergeChartSettings } from '../../chartDefaults'
import { createFakeChart } from './fakeChart'

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

const none = { lines: [], labels: [], boxes: [], polylines: [], tables: [] }
const toX = (t) => t

describe('the range a pane of drawings is fitted to', () => {
  const line = (x1, y1, x2, y2, more) => ({ x1, y1, x2, y2, ...more })
  it('holds the drawings in view and no other', () => {
    const s = { ...none, lines: [line(10, 40, 20, 53), line(-900, 5, -800, 5), line(700, 99, 800, 99)], boxes: [{ left: 5, right: 30, top: 60, bottom: 55 }], labels: [{ x: 50, y: 38 }] }
    expect(drawingsRange(s, toX, 400)).toEqual({ min: 38, max: 60 })
  })
  it('a line extended into the view is in it, and one that starts outside and crosses it', () => {
    expect(drawingsRange({ ...none, lines: [line(-90, 7, -80, 9, { extend: 'right' })] }, toX, 400)).toEqual({ min: 7, max: 9 })
    expect(drawingsRange({ ...none, lines: [line(-90, 7, 900, 9)] }, toX, 400)).toEqual({ min: 7, max: 9 })
    expect(drawingsRange({ ...none, lines: [line(-90, 7, -80, 9, { extend: 'left' })] }, toX, 400)).toBeNull()
  })
  it('what stands on the price chart, and a label with no price, do not count', () => {
    const s = { ...none, lines: [line(10, 1, 20, 2, { overlay: true })], labels: [{ x: 5, y: null }] }
    expect(drawingsRange(s, toX, 400)).toBeNull(); expect(needsScale(s)).toBe(false)
    expect(needsScale({ ...none, tables: [{}] })).toBe(false); expect(needsScale({ ...none, boxes: [{}] })).toBe(true); expect(needsScale(null)).toBe(false)
  })
  it('one value gets room around it, zero too', () => {
    expect(drawingsRange({ ...none, lines: [line(1, 50, 2, 50)] }, toX, 400)).toEqual({ min: 49.5, max: 50.5 })
    expect(drawingsRange({ ...none, lines: [line(1, 0, 2, 0)] }, toX, 400)).toEqual({ min: -1, max: 1 })
  })
  it('the series draws nothing, says nothing on the axis, and answers with the range alone', () => {
    let r = { min: 1, max: 2 }; const o = anchorOptions(() => r, 'right')
    expect(o).toMatchObject({ lineVisible: false, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, priceScaleId: 'right' })
    expect(o.autoscaleInfoProvider()).toEqual({ priceRange: { minValue: 1, maxValue: 2 } }); r = null; expect(o.autoscaleInfoProvider()).toBeNull()
  })
})

describe('an indicator that only draws keeps a series in its pane', () => {
  const BARS = Array.from({ length: 10 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100, h: 102, l: 98, c: 100 + i, v: 1000 }))
  const SRC = ['//@version=5', 'indicator("t")', 'r = close - open', 'line.new(bar_index - 1, r[1], bar_index, r)'].join('\n')
  const start = (src = SRC, paneIndex = 1) => {
    const fake = createFakeChart(); const added = []; const gone = []; const base = fake.chart.timeScale
    fake.chart.timeScale = () => ({ ...base(), timeToCoordinate: () => 5, width: () => 400 })
    const add = fake.chart.addSeries.bind(fake.chart); fake.chart.addSeries = (type, options, pane) => { const s = add(type, options, pane); const rec = { s, options, pane, guides: [], data: 0 }; added.push(rec); const g = s.createPriceLine.bind(s); s.createPriceLine = (o) => { rec.guides.push(o.price); return g(o) }; const d = s.setData.bind(s); s.setData = (x) => { rec.data += 1; return d(x) }; return s }
    const remove = fake.chart.removeSeries.bind(fake.chart); fake.chart.removeSeries = (s) => { gone.push(s); return remove(s) }
    const door = memberPaneDefinition({ source: src, id: 'u_only-draws', name: 't' }); expect(door.ok, door.guard).toBe(true)
    const def = registry.installUserDefinitions([door.definition]).installed[0]; const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const cs = addInstance(mergeChartSettings({}), def.id, registry); const instances = cs.indicatorInstances.filter((i) => i.defId === def.id)
    let state = { ...none, lines: [{ x1: 1, y1: 3, x2: 2, y2: 4 }] }
    const layer = { set() {}, clear() {}, invalidate() {}, state: () => state }
    const ctx = { enabled: true, cs, instances, registry, bars: BARS, tf: 'D', symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, adjustTime: (t) => t,
      applyData: (s, d) => s.setData(d), plan: { fresh: true }, resolvePlacement: () => ({ paneIndex, scaleId: 'right', scaleOptions: {} }), createObjectLayer: () => layer }
    const id = instances[0].instanceId
    return { binder, ctx, added, gone, id, fake, hold: (s) => { state = s }, end: () => registry.uninstallUserDefinition(def.id) }
  }
  it('in the pane it is placed in, one only, with the chart\'s own times; nothing that reads bindings sees it', () => {
    const t = start(); try {
      t.binder.sync(t.ctx); t.binder.sync(t.ctx)
      const a = t.binder.drawingAnchorOf(t.id); expect(a).toBeTruthy()
      expect(t.added.filter((x) => x.options.autoscaleInfoProvider && x.options.lineVisible === false)).toHaveLength(1); expect(t.added.find((x) => x.s === a).pane).toBe(1)
      expect(t.binder.bindings().some((b) => b.series === a)).toBe(false)
      expect(t.binder.paneBindings().filter((b) => b.series === a)).toEqual([{ instanceId: t.id, plotKey: null, series: a }])
    } finally { t.end() }
  })
  it('it goes with the indicator, with a teardown, and never comes for a table or on the price chart', () => {
    const t = start(); try {
      t.binder.sync(t.ctx); const a = t.binder.drawingAnchorOf(t.id)
      t.binder.sync({ ...t.ctx, instances: [] }); expect(t.gone).toContain(a); expect(t.binder.drawingAnchorOf(t.id)).toBeNull()
      t.binder.sync(t.ctx); const b = t.binder.drawingAnchorOf(t.id); t.binder.teardown(); expect(t.gone).toContain(b)
    } finally { t.end() }
    const only = start(); try { only.hold({ ...none, tables: [{}] }); only.binder.sync(only.ctx); expect(only.binder.drawingAnchorOf(only.id)).toBeNull() } finally { only.end() }
    const price = start(SRC, 0); try { price.binder.sync(price.ctx); expect(price.binder.drawingAnchorOf(price.id)).toBeNull() } finally { price.end() }
  })
  it('an indicator with a plotted series never gets one', () => {
    const t = start(`${SRC}\nplot(r)`); try { t.binder.sync(t.ctx); expect(t.binder.bindings().length).toBeGreaterThan(0); expect(t.binder.drawingAnchorOf(t.id)).toBeNull() } finally { t.end() }
  })
  it('a picture on its way keeps the pane\'s series, and the hide-all toggle hides its guides with it', () => {
    const t = start(); try {
      t.binder.sync(t.ctx); const a = t.binder.drawingAnchorOf(t.id); const seen = []; a.applyOptions = (o) => seen.push(o)
      t.hold(null); t.binder.sync(t.ctx); expect(t.binder.drawingAnchorOf(t.id)).toBe(a)
      t.binder.sync({ ...t.ctx, indicatorsHidden: true }); t.binder.sync(t.ctx); expect(seen).toEqual([{ visible: false }, { visible: true }])
    } finally { t.end() }
  })
  it('its guide levels hang on that series, once each', () => {
    const t = start(`${SRC}\nhline(70)\nhline(30)`); try {
      t.binder.sync(t.ctx); t.binder.sync(t.ctx)
      const a = t.added.find((x) => x.s === t.binder.drawingAnchorOf(t.id)); expect(a.guides.sort()).toEqual([30, 70])
    } finally { t.end() }
  })
  it('a live tick that opens no bar writes it nothing; a new bar does; a symbol with no bars empties it', () => {
    const t = start(); try {
      t.binder.sync(t.ctx); const a = t.added.find((x) => x.s === t.binder.drawingAnchorOf(t.id)); expect(a.data).toBe(1)
      t.binder.sync({ ...t.ctx, bars: BARS.map((b) => ({ ...b })) }); expect(a.data).toBe(1)
      t.binder.sync({ ...t.ctx, bars: [...BARS, { ...BARS[9], t: BARS[9].t + 86400 }] }); expect(a.data).toBe(2)
      t.binder.blankSeries(); expect(a.data).toBe(3); t.binder.sync(t.ctx); expect(a.data).toBe(4)
    } finally { t.end() }
  })
  // ⭐⭐ (2026-12-13, set d style_heavy-D003 "colour the whole pane background by RSI value": an EMPTY pane) a background
  // is drawn on a series, and a pane of its own whose every plot is hidden had none: the anchor is its host
  const PAINT = ['//@version=5', 'indicator("t")', 'bgcolor(close > open ? color.red : color.blue)'].join('\n')
  it('a background in a pane of its own, with no series, is drawn on the pane\'s anchor: with drawings or without', () => {
    for (const src of [PAINT, `${PAINT}\nline.new(bar_index - 1, close[1], bar_index, close)`]) {
      const t = start(src); try {
        t.hold(src === PAINT ? null : { ...none, lines: [{ x1: 1, y1: 3, x2: 2, y2: 4 }] })
        t.binder.sync(t.ctx); t.binder.sync(t.ctx)
        const a = t.binder.drawingAnchorOf(t.id); expect(a, src).toBeTruthy()
        expect(t.added.find((x) => x.s === a).pane).toBe(1)
        expect(t.fake.callsOf('attachPrimitive')).toHaveLength(1)
      } finally { t.end() }
    }
    // a layer that arrives after the anchor was made for the background: its labels set the pane's range
    const late = start(`${PAINT}\nline.new(bar_index - 1, close[1], bar_index, close)`); try {
      const make = late.ctx.createObjectLayer; late.ctx.createObjectLayer = () => null
      late.binder.sync(late.ctx); const a = late.added.find((x) => x.s === late.binder.drawingAnchorOf(late.id))
      expect(a.options.autoscaleInfoProvider()).toBeNull()
      late.ctx.createObjectLayer = make; late.hold({ ...none, labels: [{ x: 1, y: 46.7 }] }); late.binder.sync(late.ctx)
      const r = a.options.autoscaleInfoProvider().priceRange
      expect(r.minValue).toBeCloseTo(46.233, 6); expect(r.maxValue).toBeCloseTo(47.167, 6)
    } finally { late.end() }
    const price = start(PAINT, 0); try {                // CONTROL: on the price chart the candles carry it, never an anchor
      price.hold(null); price.binder.sync(price.ctx); expect(price.binder.drawingAnchorOf(price.id)).toBeNull()
    } finally { price.end() }
  })
})


// ⭐⭐ (2026-12-17, dev asks K019, K020) on the PRICE chart the scale fits what a script draws near price
describe('the price chart makes room for a script\'s drawings near price', () => {
  const BARS = Array.from({ length: 10 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100, h: 102, l: 98, c: 100, v: 1000 }))
  const SRC = ['//@version=5', 'indicator("t", overlay=true)', 'r = close - open', 'line.new(bar_index - 1, r[1], bar_index, r)'].join('\n')
  const start = (src = SRC, asScript = '') => {
    const fake = createFakeChart(); const added = []; const gone = []; const base = fake.chart.timeScale
    fake.chart.timeScale = () => ({ ...base(), timeToCoordinate: () => 5, width: () => 400, getVisibleLogicalRange: () => ({ from: 0, to: 9 }) })
    const add = fake.chart.addSeries.bind(fake.chart); fake.chart.addSeries = (type, options, pane) => { const s = add(type, options, pane); added.push({ s, options, pane }); return s }
    const remove = fake.chart.removeSeries.bind(fake.chart); fake.chart.removeSeries = (s) => { gone.push(s); return remove(s) }
    const door = memberPaneDefinition({ source: src, id: 'u_draws-on-price', name: 't' }); expect(door.ok, door.guard).toBe(true)
    const def = registry.installUserDefinitions([door.definition]).installed[0]; const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const cs = addInstance(mergeChartSettings({}), def.id, registry); const instances = cs.indicatorInstances.filter((i) => i.defId === def.id)
    // candles in view run 98 to 102: a drawing counts between 97.2 and 102.8
    // (the same drawings from a script of the JavaScript lane: only the kind and the text of its compute differ)
    const reg = !asScript ? registry : { ...registry, getDefinition: (k) => { const d = registry.getDefinition(k); return d && d.id === def.id ? { ...d, compute: { ...d.compute, kind: 'script', source: asScript } } : d } }
    let state = { ...none, lines: [{ x1: 1, y1: 100, x2: 2, y2: 102.6, bx1: 2, bx2: 8 }] }
    const layer = { set() {}, clear() {}, invalidate() {}, state: () => state }
    const ctx = { enabled: true, cs, instances, registry: reg, bars: BARS, tf: 'D', symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, adjustTime: (x) => x,
      applyData: (s, d) => s.setData(d), plan: { fresh: true }, resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), createObjectLayer: () => layer }
    const fits = () => added.filter((x) => x.options.autoscaleInfoProvider && x.options.lineVisible === false && !gone.includes(x.s))
    return { binder, ctx, added, gone, fits, id: instances[0].instanceId, hold: (n) => { state = n }, end: () => registry.uninstallUserDefinition(def.id) }
  }
  it('⭐⭐ THE CASE: one invisible series on the price chart answers with the drawings near price', () => {
    const t = start(); try {
      t.binder.sync(t.ctx); t.binder.sync(t.ctx)
      expect(t.fits()).toHaveLength(1)
      expect(t.fits()[0].pane).toBe(0)
      expect(t.fits()[0].options.autoscaleInfoProvider()).toEqual({ priceRange: { minValue: 100, maxValue: 102.6 } })
      // nothing that asks which pane an indicator is in, or for a value, sees it
      expect(t.binder.drawingAnchorOf(t.id)).toBeNull()
      expect(t.binder.bindings().some((b) => b.series === t.fits()[0].s)).toBe(false)
      expect(t.binder.paneBindings().some((b) => b.series === t.fits()[0].s)).toBe(false)
    } finally { t.end() }
  })
  it('⛔ a drawing far from price says nothing to the scale, so the candles keep their room', () => {
    const t = start(); try {
      t.hold({ ...none, lines: [{ x1: 1, y1: 400, x2: 2, y2: 400, bx1: 0, bx2: 9 }] })
      t.binder.sync(t.ctx)
      expect(t.fits()[0].options.autoscaleInfoProvider()).toBeNull()
    } finally { t.end() }
  })
  // ⭐⭐ (2026-12-22, dev ask N757) candles in view run 98 to 102: a script written for this chart has room for 4 more points
  const FAR = { ...none, lines: [{ id: 'far', x1: 1, y1: 105.5, x2: 2, y2: 105.5, bx1: 0, bx2: 9 }] }
  const answer = (t) => t.fits()[0].options.autoscaleInfoProvider()
  it('⭐⭐ THE CASE: a script written for this chart has its far level in the scale; a Pine script and a Deepvue port do not', () => {
    for (const [text, want] of [["indicator({ name: 'x' })", { priceRange: { minValue: 105.5, maxValue: 105.5 } }], ['', null], ['indicator(deepvue(function () { return d }, h));', null]]) {
      const t = start(SRC, text); try { t.hold(FAR); t.binder.sync(t.ctx); expect(answer(t), text).toEqual(want) } finally { t.end() }
    }
  })
  it('⛔ a scale the member set by hand is not widened, and it fits again when they let it go', () => {
    const t = start(SRC, "indicator({ name: 'x' })"); try {
      let held = { minValue: 90, maxValue: 101 }
      const candles = { options: () => ({ autoscaleInfoProvider: (orig) => (held ? { priceRange: held } : orig()) }), priceScale: () => ({ options: () => ({}) }), attachPrimitive() {}, detachPrimitive() {} }
      t.hold(FAR); t.binder.sync({ ...t.ctx, priceSeries: () => candles })
      expect(answer(t)).toBeNull()
      held = null
      expect(answer(t)).toEqual({ priceRange: { minValue: 105.5, maxValue: 105.5 } })
    } finally { t.end() }
  })
  it('the scale\'s own margins are not the candles\' height, and another symbol starts afresh', () => {
    const t = start(SRC, "indicator({ name: 'x' })"); try {
      t.hold(FAR); t.binder.sync(t.ctx)
      const a = t.fits()[0].s; let margins = { top: 0.2, bottom: 0.2 }
      a.priceScale = () => ({ options: () => ({ scaleMargins: margins }), applyOptions() {} })
      expect(answer(t)).toBeNull()                                  // 4 of 7.5 points in three fifths of the pane: a third
      margins = { top: 0.05, bottom: 0 }
      expect(answer(t)).toBeNull()                                  // just over half: not back yet
      t.binder.sync({ ...t.ctx, symbol: { ticker: 'QQQ', exchange: 'NASDAQ' } })
      expect(answer(t)).toEqual({ priceRange: { minValue: 105.5, maxValue: 105.5 } })
    } finally { t.end() }
  })
  it('an indicator with a plotted line has one too, and a table alone gets none', () => {
    const t = start(`${SRC}\nplot(close)`); try { t.binder.sync(t.ctx); expect(t.binder.bindings().length).toBeGreaterThan(0); expect(t.fits()).toHaveLength(1) } finally { t.end() }
    const only = start(); try { only.hold({ ...none, tables: [{}] }); only.binder.sync(only.ctx); expect(only.fits()).toHaveLength(0) } finally { only.end() }
  })
  it('it goes with the indicator and with a teardown', () => {
    const t = start(); try {
      t.binder.sync(t.ctx); const a = t.fits()[0].s
      t.binder.sync({ ...t.ctx, instances: [] }); expect(t.gone).toContain(a)
      t.binder.sync(t.ctx); const b = t.fits()[0].s; t.binder.teardown(); expect(t.gone).toContain(b)
    } finally { t.end() }
  })
})
