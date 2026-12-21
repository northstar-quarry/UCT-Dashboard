// ⭐ (2026-12-20, set d multi_timeframe-D005 / set m M029) a JavaScript script drawn on price is a script's overlay, as a Pine
// 'overlay = true' one is (`priceScaleJoin.test.js`): its lines take part in the price scale's autoscale, so R1 / S1 / the
// previous day's high are in view. Read from the definition, so a script saved before this joins too. Native indicators,
// a script in its own pane and an explicit 'joinPriceScale: false' keep the guest rule.
import { describe, it, expect } from 'vitest'
import { joinsPriceScaleOf } from '../placement'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer'

const meta = (pane) => ({ name: 'Pivots', pane, outputs: { r1: { type: 'step', label: 'R1' } } })

describe('a JavaScript script on price joins the price scale', () => {
  it('a new build on price joins; one in its own pane does not', () => {
    expect(joinsPriceScaleOf(definitionFromScript({ source: 'x' }, meta('price'), { id: 'u_a' }))).toBe(true)
    expect(joinsPriceScaleOf(definitionFromScript({ source: 'x' }, meta('own'), { id: 'u_b' }))).toBe(false)
  })
  it('a saved script (no stamp) joins as well', () => {
    expect(joinsPriceScaleOf({ compute: { kind: 'script' }, placement: { target: 'price' } })).toBe(true)
  })
  it('CONTROLS: a native indicator on price, an explicit false, and a script on its own scale keep the guest rule', () => {
    expect(joinsPriceScaleOf({ compute: { kind: 'native', fn: 'bb' }, placement: { target: 'price' } })).toBe(false)
    expect(joinsPriceScaleOf({ compute: { kind: 'ast' }, placement: { target: 'price' } })).toBe(false)
    expect(joinsPriceScaleOf({ compute: { kind: 'script' }, placement: { target: 'price', joinPriceScale: false } })).toBe(false)
    expect(joinsPriceScaleOf({ compute: { kind: 'script' }, placement: { target: 'price', ownScale: true } })).toBe(false)
  })
  it('a Pine translation keeps its own stamp', () => {
    expect(joinsPriceScaleOf({ compute: { kind: 'ast' }, placement: { target: 'price', joinPriceScale: true } })).toBe(true)
  })
})
