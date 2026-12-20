// ⭐⭐ (2026-12-20, set N N148 x3: "divergence fires once in 1500 daily bars") `bar.ta.divergence(osc, opts)`: price against an
// oscillator from swings confirmed `right` bars later. Hand-built path: price lows at bars 10 (90) and 30 (85), highs at 20
// (110) and 40 (115); the oscillator 20 / 30 at the lows and 80 / 70 at the highs: a regular bull divergence confirmed on bar
// 33 and a regular bear on bar 43 (right = 3), read either from price's swings or from the oscillator's own.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const piece = (a, b, n) => Array.from({ length: n }, (_, k) => a + (b - a) * k / n)
const closes = [...piece(100, 91, 10), ...piece(91, 109, 10), ...piece(109, 86, 10), ...piece(86, 114, 10), ...piece(114, 100, 10), 100]
const bars = closes.map((c, i) => ({ t: 1767225600 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 100 }))
const OSC = (lows, highs) => {
  const o = closes.map(() => 50)
  o[10] = lows[0]; o[30] = lows[1]; o[20] = highs[0]; o[40] = highs[1]
  return o
}
const run = (osc, opts = "{ left: 3 }", path = bars) => {
  const src = `indicator({ name: 'div', pane: 'own', outputs: { o: { type: 'line' }, bu: { type: 'value' }, be: { type: 'value' }, hbu: { type: 'value' }, hbe: { type: 'value' }, from: { type: 'value' }, to: { type: 'value' } },
    compute(bar) { const O = ${JSON.stringify(osc)}; bar.set('osc', O[bar.index]); const d = bar.ta.divergence('osc', ${opts})
      return { o: O[bar.index], bu: d.bull ? 1 : 0, be: d.bear ? 1 : 0, hbu: d.hiddenBull ? 1 : 0, hbe: d.hiddenBear ? 1 : 0,
        from: d.low ? d.low.from.index : d.high ? d.high.from.index : null, to: d.low ? d.low.to.index : d.high ? d.high.to.index : null } } })`
  const r = runScript(Q, src, { bars: path, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const c = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  const on = (k) => c(k).flatMap((v, i) => (v === 1 ? [i] : []))
  return { bull: on('bu'), bear: on('be'), hbull: on('hbu'), hbear: on('hbe'), from: c('from'), to: c('to') }
}

describe('bar.ta.divergence on one hand-built path', () => {
  it('THE CASE: a lower low on a higher oscillator low is bullish on the bar its swing is confirmed; the bearish twin too', () => {
    const d = run(OSC([20, 30], [80, 70]))
    expect(d.bull).toEqual([33])                        // the bar-30 low is known 3 bars later, never sooner (no repaint)
    expect(d.bear).toEqual([43])
    expect([d.from[33], d.to[33]]).toEqual([10, 30])    // the pair to draw
    expect([d.from[43], d.to[43]]).toEqual([20, 40])
    expect(d.hbull).toEqual([]); expect(d.hbear).toEqual([])
  })
  it("on 'osc' the oscillator's own swings find the same pair (TradingView's built-in)", () => {
    const d = run(OSC([20, 30], [80, 70]), "{ left: 3, on: 'osc' }")
    expect(d.bull).toEqual([33]); expect(d.bear).toEqual([43])
  })
  it('hidden: a HIGHER price low on a LOWER oscillator low is hidden bullish; a lower high on a higher one hidden bearish', () => {
    // lows at 10 (90) and 30 (95), highs at 20 (115) and 40 (110)
    const c2 = [...piece(100, 91, 10), ...piece(91, 114, 10), ...piece(114, 96, 10), ...piece(96, 109, 10), ...piece(109, 100, 10), 100]
    const b2 = c2.map((c, i) => ({ t: 1767225600 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 100 }))
    const d = run(OSC([30, 20], [70, 80]), '{ left: 3 }', b2)
    expect(d.hbull).toEqual([33]); expect(d.hbear).toEqual([43])
    expect(d.bull).toEqual([]); expect(d.bear).toEqual([])
  })
  it('CONTROL: an oscillator that agrees with price shows no divergence; swings further apart than maxBars are not compared', () => {
    expect(run(OSC([30, 20], [70, 80])).bull).toEqual([])
    expect(run(OSC([20, 30], [80, 70]), '{ left: 3, maxBars: 15 }').bull).toEqual([])
  })
  it('refuses an oscillator given as a number and an unknown mode, by name', () => {
    expect(() => runScript(Q, "indicator({ outputs: { a: { type: 'value' } }, compute(bar) { bar.ta.divergence(50); return { a: 1 } } })", { bars })).toThrow(/divergence/)
    expect(() => runScript(Q, "indicator({ outputs: { a: { type: 'value' } }, compute(bar) { bar.set('o', 1); bar.ta.divergence('o', { on: 'x' }); return { a: 1 } } })", { bars })).toThrow(/on is 'price' or 'osc'/)
  })
})
