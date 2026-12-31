// ⭐ (2026-12-21) A pane read on 0 to 100 shows 0 to 100, in the Pine and the JavaScript lanes as in the formula lane.
// A Williams %R shifted to 0-100 with guides at 20, 50 and 80 printed an axis that ran to 120; a Pine RSI was framed on
// what its line did in view. The positives pin the range; every control keeps the pane's autoscale as it was.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { guideRange, boundedPaneRange } from './boundedPane'
import { resolvePlacement, PANE_BAND } from './placement'
import { __setPaneModeForTest } from './paneLayout'
import { boundedRangeProvider, fixedRangeProvider, AUTOSCALE_DEFAULT, nearLevelsProvider, seriesOptionsForPlot } from './pool'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition.js'
import { partDefinition } from './paneParts'
import './jsLane/install.js'

describe('guideRange: the guide lines that say a pane is read on a bounded range', () => {
  it('⭐ 0 and 100, 20 and 80, 30 and 70: 0 to 100, with a middle line or not', () => {
    expect(guideRange([0, 100])).toEqual({ min: 0, max: 100 })
    expect(guideRange([80, 20])).toEqual({ min: 0, max: 100 })
    expect(guideRange([80, 50, 20])).toEqual({ min: 0, max: 100 })
    expect(guideRange([70, 30])).toEqual({ min: 0, max: 100 })
    expect(guideRange([70, 50, 30])).toEqual({ min: 0, max: 100 })
  })
  it('⭐ a %R below zero: 0 and -100, -20 and -80', () => {
    expect(guideRange([-20, -80])).toEqual({ min: -100, max: 0 })
    expect(guideRange([0, -100])).toEqual({ min: -100, max: 0 })
    expect(guideRange([-20, -50, -80])).toEqual({ min: -100, max: 0 })
  })
  it('⛔ CONTROL: one guide, a pair that is not one of them, or a guide outside the range says nothing', () => {
    expect(guideRange([])).toBeNull()
    expect(guideRange([50])).toBeNull()                 // a lone middle line
    expect(guideRange([0])).toBeNull()                  // a zero line (MACD, momentum)
    expect(guideRange([100, 0, -100])).toBeNull()       // a CCI's
    expect(guideRange([2, -2])).toBeNull()              // a z-score's
    expect(guideRange([25, 75])).toBeNull()
    expect(guideRange([-90, -20])).toBeNull()
    expect(guideRange([20, 80, 120])).toBeNull()        // a level above 100: the reading goes there
    expect(guideRange([20, 80, -10])).toBeNull()
    expect(guideRange([20, 80, NaN])).toBeNull()
    expect(guideRange(null)).toBeNull()
  })
})

const CTX = (key) => ({ paneLayout: { priceIndex: 0, panes: [{ key: 'price', index: 0 }, { key, index: 1 }] },
  volOverlaySet: new Set(), volSeparatePane: false, VOL_PANE_INDEX: 1 })
const placed = (def, inputs = {}, extra = {}) => {
  const inst = { instanceId: `${def.id}:1`, defId: def.id, inputs, hidden: false, ...extra }
  return resolvePlacement(inst, def, CTX(inst.instanceId))
}
const PINNED = { min: 0, max: 100, within: true }
const RANGE_BAND = { top: 0.08, bottom: 0.05 }

const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102, l: 98, c: 100 + Math.sin(i / 5), v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
beforeEach(() => __setPaneModeForTest('panes'))
afterEach(() => __setPaneModeForTest(null))

const js = (src, id) => definitionFromScript({ source: src }, runScript(Q, src, { bars: BARS }).meta, { id })
/** A stochastic-style reading, 0 to 100, with the guides and extras a case names. */
const OSC = ({ guides = '', head = '', pane = 'own' } = {}) => `indicator({ name: 'Range position', pane: '${pane}', ${head}
  inputs: { len: { type: 'int', default: 14, min: 1, max: 200, label: 'Length' },
    hi: { type: 'float', default: 80, min: 0, max: 200, label: 'Upper level' }, lo: { type: 'float', default: 20, min: 0, max: 100, label: 'Lower level' } },
  outputs: { pos: { type: 'line', label: 'Position', color: '#7e57c2' }${guides} },
  compute(bar) { const h = bar.ta.highest('high', bar.input.len), l = bar.ta.lowest('low', bar.input.len)
    return { pos: h === null || l === null || h === l ? null : (bar.close - l) / (h - l) * 100 } } })`
const LEVELS = `, up: { type: 'hline', price: 'hi', color: '#787b86' }, mid: { type: 'hline', price: 50, color: '#787b86' }, dn: { type: 'hline', price: 'lo', color: '#787b86' }`

describe('the JavaScript lane: a pane whose guides say 0 to 100', () => {
  it('⭐ THE CASE: guides at the settings\' 80 and 20 and a fixed 50: the pane is 0 to 100, on the narrow band', () => {
    const def = js(OSC({ guides: LEVELS }), 'u_bound00001')
    expect(def.placement.scale).toBeUndefined()         // (nothing is stored: the range is read off the document)
    const p = placed(def)
    expect(p.autoscaleRange).toEqual(PINNED)
    expect(p.scaleOptions).toEqual({ borderVisible: false, mode: 0, scaleMargins: RANGE_BAND, autoScale: true, minimum: 0, maximum: 100 })
  })
  it('⭐ fixed guides at 30 and 70', () => {
    const def = js(OSC({ guides: `, a: { type: 'hline', price: 70 }, b: { type: 'hline', price: 30 }` }), 'u_bound00002')
    expect(placed(def).autoscaleRange).toEqual(PINNED)
  })
  it('⛔ CONTROL: the member moves a level above 100: the pin ends, the pane autoscales', () => {
    const def = js(OSC({ guides: LEVELS }), 'u_bound00003')
    const p = placed(def, { hi: 120 })
    expect(p.autoscaleRange).toBeUndefined()
    expect(p.scaleOptions).toEqual({ borderVisible: false, mode: 0, scaleMargins: { ...PANE_BAND }, autoScale: true })
  })
  it('⛔ CONTROL: no guide, a lone 50, a zero line, a CCI\'s ±100: autoscale, the wide band, as before', () => {
    const cases = ['', `, m: { type: 'hline', price: 50 }`, `, z: { type: 'hline', price: 0 }`,
      `, a: { type: 'hline', price: 100 }, z: { type: 'hline', price: 0 }, b: { type: 'hline', price: -100 }`]
    cases.forEach((guides, n) => {
      const p = placed(js(OSC({ guides }), `u_bound0001${n}`))
      expect(p.autoscaleRange, guides).toBeUndefined()
      expect(p.scaleOptions, guides).toEqual({ borderVisible: false, mode: 0, scaleMargins: { ...PANE_BAND }, autoScale: true })
    })
  })
  it('⛔ CONTROL: a range the script declares is the script\'s: kept whole, never marked as inferred', () => {
    const def = js(OSC({ guides: LEVELS, head: 'scale: { min: 0, max: 150 },' }), 'u_bound00004')
    expect(placed(def).autoscaleRange).toEqual({ min: 0, max: 150 })
  })
  it('⛔ CONTROL: on the price pane, and moved there by the member, nothing is pinned', () => {
    expect(boundedPaneRange(js(OSC({ guides: LEVELS, pane: 'price' }), 'u_bound00005'), null)).toBeNull()
    const def = js(OSC({ guides: LEVELS }), 'u_bound00006')
    expect(boundedPaneRange(def, { inputs: {}, placement: { target: 'price' } })).toBeNull()
    expect(boundedPaneRange(def, { inputs: {} })).toEqual(PINNED)
  })
  it('⭐ an indicator of several panes: only the pane whose own guides say so', () => {
    const src = `indicator({ name: 'Two panes', pane: 'own',
  outputs: { eq: { type: 'line', label: 'Equity', pane: 'own' }, base: { type: 'hline', price: 100, pane: 'own' },
    osc: { type: 'line', label: 'Oscillator', pane: 'own2' }, a: { type: 'hline', price: 80, pane: 'own2' }, b: { type: 'hline', price: 20, pane: 'own2' } },
  compute(bar) { return { eq: 100 + bar.index, osc: 50 } } })`
    const def = js(src, 'u_bound00007')
    expect(boundedPaneRange(partDefinition(def, 'own'), null)).toBeNull()
    expect(boundedPaneRange(partDefinition(def, 'own2'), null)).toEqual(PINNED)
  })
})

const pine = (body, id = 'u_boundp001') => {
  const r = memberPaneDefinition({ source: `//@version=5\nindicator("Probe")\n${body}\n`, id, name: 'Probe' })
  expect(r.ok, r.reason).toBe(true)
  return r.definition
}

describe('the Pine lane: guides, or the script\'s own maths', () => {
  it('⭐ THE CASE: an RSI with no guide at all is read on 0 to 100 (its tree says so)', () => {
    const p = placed(pine('plot(ta.rsi(close, 14))'))
    expect(p.autoscaleRange).toEqual(PINNED)
    expect(p.scaleOptions.scaleMargins).toEqual(RANGE_BAND)
  })
  it('⭐ an RSI and its average, guides at 70 and 30; an MFI; a smoothed stochastic with 80 and 20', () => {
    expect(placed(pine('r = ta.rsi(close, 14)\nplot(r)\nplot(ta.sma(r, 9))\nhline(70)\nhline(30)')).autoscaleRange).toEqual(PINNED)
    expect(placed(pine('plot(ta.mfi(hlc3, 14))')).autoscaleRange).toEqual(PINNED)
    expect(placed(pine('k = ta.sma(ta.stoch(close, high, low, 14), 3)\nplot(k)\nplot(ta.sma(k, 3))\nhline(80)\nhline(20)')).autoscaleRange).toEqual(PINNED)
  })
  it('⭐ a Williams %R is read on -100 to 0', () => {
    expect(placed(pine('plot(ta.wpr(14))\nhline(-20)\nhline(-80)')).autoscaleRange).toEqual({ min: -100, max: 0, within: true })
  })
  it('⛔ CONTROL: an unbounded oscillator keeps autoscale: MACD with a zero line, momentum, a rate of change', () => {
    for (const body of ['[m, s, h] = ta.macd(close, 12, 26, 9)\nplot(m)\nplot(s)\nhline(0)', 'plot(ta.mom(close, 10))\nhline(0)',
      'plot(ta.roc(close, 10))', 'plot(ta.cci(hlc3, 20))\nhline(100)\nhline(-100)']) {
      const p = placed(pine(body))
      expect(p.autoscaleRange, body).toBeUndefined()
      expect(p.scaleOptions, body).toEqual({ borderVisible: false, mode: 0, scaleMargins: { ...PANE_BAND }, autoScale: true })
    }
  })
  it('⛔ CONTROL: an RSI drawn beside a line that is not bounded, or with a guide above 100, keeps autoscale', () => {
    expect(placed(pine('plot(ta.rsi(close, 14))\nplot(ta.atr(14))')).autoscaleRange).toBeUndefined()
    expect(placed(pine('plot(ta.rsi(close, 14))\nhline(150)')).autoscaleRange).toBeUndefined()
  })
  it('⛔ CONTROL: a formula built here and one of UCT\'s own are not read: they state their own range', () => {
    const def = pine('plot(ta.rsi(close, 14))\nhline(70)\nhline(30)')
    expect(boundedPaneRange(def, null)).toEqual(PINNED)
    expect(boundedPaneRange({ ...def, meta: { ...def.meta, recurrenceOrigin: undefined } }, null)).toBeNull()
  })
})

describe('boundedRangeProvider: the inferred range holds only while the values in view are inside it', () => {
  const base = (lo, hi) => () => (lo === null ? null : { priceRange: { minValue: lo, maxValue: hi }, margins: { above: 2, below: 2 } })
  const provider = boundedRangeProvider(0, 100, AUTOSCALE_DEFAULT)
  it('⭐ values inside 0 to 100: the whole range', () => {
    expect(provider(base(38, 62))).toEqual({ priceRange: { minValue: 0, maxValue: 100 }, margins: { above: 2, below: 2 } })
    expect(provider(base(0, 100)).priceRange).toEqual({ minValue: 0, maxValue: 100 })
  })
  it('⛔ CONTROL: a value above 100, or below 0, in view: the series autoscales exactly as it would have', () => {
    expect(provider(base(40, 150))).toEqual(base(40, 150)())
    expect(provider(base(-5, 60))).toEqual(base(-5, 60)())
    // ...where the fixed provider of a DECLARED range would have widened to hold both
    expect(fixedRangeProvider(0, 100)(base(40, 150)).priceRange).toEqual({ minValue: 0, maxValue: 150 })
  })
  it('⛔ CONTROL: nothing in view says nothing of its own', () => {
    expect(provider(base(null))).toBeNull()
  })
  it('outside the range, the levels the series would have held are still held (the provider it would have had)', () => {
    const near = nearLevelsProvider([200], 2)
    expect(boundedRangeProvider(0, 100, near)(base(120, 180)).priceRange).toEqual({ minValue: 120, maxValue: 200 })
  })
  it('one provider per range and fallback, so equal option sets stay equal', () => {
    expect(boundedRangeProvider(0, 100, AUTOSCALE_DEFAULT)).toBe(provider)
    expect(boundedRangeProvider(-100, 0, AUTOSCALE_DEFAULT)).not.toBe(provider)
  })
  it('⭐ a series is handed it for an inferred range, and the fixed one for a declared range', () => {
    const plot = { key: 'pos', style: 'line', color: '#7e57c2' }
    const inferred = seriesOptionsForPlot(plot, { scaleId: 'right', autoscale: 'default', autoscaleRange: { min: 0, max: 100, within: true } })
    expect(inferred.autoscaleInfoProvider).toBe(provider)
    const declared = seriesOptionsForPlot(plot, { scaleId: 'right', autoscale: 'default', autoscaleRange: { min: 0, max: 100 } })
    expect(declared.autoscaleInfoProvider).toBe(fixedRangeProvider(0, 100))
  })
})
