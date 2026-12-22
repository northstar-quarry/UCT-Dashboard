// ⭐⭐ (2026-12-22, dev ask N757: a ladder of levels at 399 to 443 over a price axis that ended at 375) what a script written
// for this chart draws on the price chart joins its scale, and the candles keep half of the pane's height
import { describe, it, expect } from 'vitest'
import { drawingsRangeWithRoom, fitsFarDrawings, priceRangeHeld, CANDLES_KEEP, CANDLES_KEEP_TO_REJOIN } from './drawingAnchor.js'

const candles = { min: 100, max: 200 }          // with the whole pane to fill, the scale may hold 200 points in all
const level = (id, y, more) => ({ id, bx1: 0, bx2: 100, y1: y, y2: y, ...more })
const fit = (state, { from = 0, to = 100, c = candles, base = c, inner = 1, was } = {}) =>
  drawingsRangeWithRoom([{ id: 'i1', state }], from, to, c, base, inner, was)

describe('the room a script\'s drawings get beside the candles', () => {
  it('⭐⭐ THE CASE: a level well above the candles is in the scale', () => {
    expect(fit({ lines: [level('a', 280)] })).toEqual({ min: 280, max: 280 })
  })
  it('the nearest come first, and one that would leave the candles less than half is left out whole', () => {
    const ladder = { lines: [level('d', 310), level('b', 260), level('c', 290), level('a', 230)] }
    expect(fit(ladder)).toEqual({ min: 230, max: 290 })
    // a box that starts near and ends too far is not cut: it does not count
    expect(fit({ boxes: [{ id: 'x', bleft: 0, bright: 90, top: 400, bottom: 210 }] })).toBeNull()
    expect(fit({ boxes: [{ id: 'x', bleft: 0, bright: 90, top: 300, bottom: 210 }] })).toEqual({ min: 210, max: 300 })
  })
  it('half of the PANE: what the scale\'s margins take is not the candles\' height', () => {
    // margins take a fifth of the pane: the scale may hold 160 points, so 260 is the last level that fits
    expect(fit({ lines: [level('a', 260)] }, { inner: 0.8 })).toEqual({ min: 260, max: 260 })
    expect(fit({ lines: [level('a', 261)] }, { inner: 0.8 })).toBeNull()
    expect(fit({ lines: [level('a', 230)] }, { inner: 0.4 })).toBeNull()
  })
  it('above and below share one room, with what the scale holds already', () => {
    expect(fit({ lines: [level('up', 260), level('dn', 30)] })).toEqual({ min: 260, max: 260 })
    expect(fit({ lines: [level('up', 260)] }, { base: { min: 20, max: 200 } })).toBeNull()
    // two scripts share it too
    const two = drawingsRangeWithRoom([{ id: 'i1', state: { lines: [level('a', 260)] } }, { id: 'i2', state: { lines: [level('a', 30)] } }], 0, 100, candles, candles, 1)
    expect(two).toEqual({ min: 260, max: 260 })
  })
  it('only the part on the screen counts; a label counts at its point', () => {
    expect(fit({ lines: [level('a', 260, { bx1: 200, bx2: 300 })] })).toBeNull()
    expect(fit({ lines: [level('a', 260, { bx1: -50, bx2: -10, extend: 'right' })] })).toEqual({ min: 260, max: 260 })
    expect(fit({ lines: [{ id: 'a', bx1: -100, y1: 0, bx2: 100, y2: 240 }] }).min).toBeCloseTo(120, 6)
    expect(fit({ labels: [{ id: 'a', bx: 50, y: 250 }, { id: 'b', bx: 500, y: 270 }, { id: 'c', bx: 50, y: null }] })).toEqual({ min: 250, max: 250 })
  })
  it('nothing without candles, and nothing for a picture that has not arrived', () => {
    expect(fit({ lines: [level('a', 260)] }, { c: null, base: candles })).toBeNull()
    expect(fit(null)).toBeNull()
    expect(fit({ lines: [level('a', NaN)] })).toBeNull()
  })
})

describe('the scale does not jump at the limit', () => {
  // a level at the limit, and a newest candle whose high trembles a point either side of it
  const run = (highs, state = { lines: [level('a', 300)] }) => {
    const was = new Map()
    return highs.map((h) => fit(state, { c: { min: 100, max: h }, was }) !== null)
  }
  it('⭐⭐ a tick a point up and a point down does not bring the level in and out', () => {
    expect(run([200, 199, 200, 199, 200])).toEqual([true, false, false, false, false])
  })
  it('one left out comes back once the candles would keep a little more', () => {
    expect([CANDLES_KEEP, CANDLES_KEEP_TO_REJOIN]).toEqual([0.5, 0.55])
    expect(run([199, 205, 209, 211])).toEqual([false, false, false, true])
  })
  it('one that left the screen is judged afresh', () => {
    const was = new Map(); const c = { min: 100, max: 199 }; const s = { lines: [level('a', 300)] }
    expect(fit(s, { c, was })).toBeNull()
    expect(fit(s, { from: 400, to: 500, c, was })).toBeNull()
    expect(fit(s, { was })).toEqual({ min: 300, max: 300 })
  })
  it('of two about as far away, the one in the scale stays when the other comes a hair nearer', () => {
    const was = new Map(); const s = (up, dn) => ({ lines: [level('up', up), level('dn', dn)] })
    expect(fit(s(280, 19), { was })).toEqual({ min: 280, max: 280 })
    expect(fit(s(281, 20), { was })).toEqual({ min: 281, max: 281 })
    expect(fit(s(281, 20))).toEqual({ min: 20, max: 20 })          // CONTROL: judged afresh, the nearer one
  })
})

describe('which scripts, and a scale held by hand', () => {
  const def = (kind, source = "indicator({ name: 'x' })") => ({ compute: { kind, source } })
  it('a script written for this chart; never a Deepvue port, a Pine script or a built-in', () => {
    expect(fitsFarDrawings(def('script'))).toBe(true)
    expect(fitsFarDrawings(def('script', 'indicator(deepvue(function () { return d }, h));'))).toBe(false)
    for (const kind of ['runtime', 'native', 'ast']) expect(fitsFarDrawings(def(kind)), kind).toBe(false)
    expect(fitsFarDrawings(null)).toBe(false)
  })
  const candlesOf = (provider) => ({ options: () => ({ autoscaleInfoProvider: provider }) })
  it('the candles\' provider answers with the member\'s own range: held', () => {
    expect(priceRangeHeld(candlesOf(() => ({ priceRange: { minValue: 200, maxValue: 400 } })))).toBe(true)
  })
  it('the chart\'s own fit, one widened to hold a level, and no provider: not held', () => {
    expect(priceRangeHeld(candlesOf((orig) => orig()))).toBe(false)
    expect(priceRangeHeld(candlesOf((orig) => { const r = orig().priceRange; return { priceRange: { minValue: Math.min(r.minValue, 150), maxValue: Math.max(r.maxValue, 150) } } }))).toBe(false)
    expect(priceRangeHeld({ options: () => ({}) })).toBe(false)
    expect(priceRangeHeld(null)).toBe(false)
  })
})
