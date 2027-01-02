// ⭐⭐ (2027-01-01, a blind ask for an ink-on-paper chart, its up days hollow) A candle a program draws may be an outline: its body open,
// its border and wick in the candle's own colour.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { loadSandbox, runScript } from '../jsLane/jsSandbox.js'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer.js'
import { computeFor } from '../nativeRegistry'
import { computedOhlcPayload } from '../binder'
import { validateDefinition } from '../defSchema'
import { resetScriptColumns, warmScriptLane } from '../scriptColumns'
import '../jsLane/install.js'

const BARS = Array.from({ length: 12 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 103, l: 97, c: i % 2 ? 99 : 101, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const src = (decl, row) => `indicator({ pane: 'price', outputs: { c: { type: 'candles', colorUp: '#111111', colorDown: '#111111'${decl} } }, compute(bar) {
  return { c: { open: bar.open, high: bar.high, low: bar.low, close: bar.close${row} } } } })`
const drawn = (decl, row = '') => {
  const source = src(decl, row)
  const def = definitionFromScript({ source }, runScript(Q, source, { bars: BARS }).meta, { id: 'u_hollow001' })
  const plot = def.plots.find((p) => p.style === 'candles')
  return { def, points: computedOhlcPayload(plot, computeFor(def, BARS, {}, { newestBarIsForming: false }), BARS) }
}
const colours = (payload) => JSON.parse(JSON.stringify(payload.points || payload.bars || payload))

describe('hollow candles', () => {
  it('⭐ an up candle is open and its outline keeps the colour; a down one is filled', () => {
    const { def, points } = drawn(', hollow: true')
    expect(validateDefinition(def).errors || []).toEqual([])
    const [up, down] = colours(points)
    expect(up).toMatchObject({ o: 100, c: 101 })
    expect(JSON.stringify(up)).toMatch(/111111/i)
    expect(up).not.toEqual({ ...up, color: down.color })
    expect(down.color).toBe(down.borderColor)
    expect(up.borderColor).toBe(down.borderColor)
    expect(up.wickColor).toBe(down.wickColor)
  })
  it('the program chooses which', () => {
    const [up, down] = colours(drawn(', hollow: true', ', hollow: bar.close < bar.open').points)
    expect(up.color).toBe(up.borderColor)
    expect(down.color).not.toBe(down.borderColor)
  })
  it('CONTROL: without it every body is filled, and nothing new is declared', () => {
    const { def, points } = drawn('')
    for (const p of colours(points)) expect(p.color).toBe(p.borderColor)
    expect(JSON.stringify(def)).not.toContain('__body')
  })
  it('⛔ refused by name where it cannot be drawn', () => {
    expect(() => runScript(Q, src('', ', hollow: true'), { bars: BARS })).toThrow(/declare hollow: true/)
    expect(() => runScript(Q, `indicator({ outputs: { c: { type: 'line', hollow: true } }, compute(bar) { return { c: 1 } } })`, { bars: BARS })).toThrow(/is for candles/)
  })
})
