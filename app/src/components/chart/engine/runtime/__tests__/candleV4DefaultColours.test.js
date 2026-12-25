// app/src/components/chart/engine/runtime/__tests__/candleV4DefaultColours.test.js
//
// ⭐⭐ v4 CANDLE / BAR DEFAULT COLOURS, EXACT, ON BOTH LANES (`vw-candle-v4-colours-*`, #4836's capture of
// `study.ohlcPlotState`): body / bar #2962FF, wick #737375, border #000000, opaque. The vendor harness grades that a
// default-colour candle is DRAWN; this file pins WHICH colour, packed 0xTTBBGGRR as both lanes carry it.
import { describe, it, expect } from 'vitest'
import { translatePine, V4_CANDLE_DEFAULT_COLOURS } from '../../ast/pine.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { objectHexToPacked } from '../colours.js'

const N = 6
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102 + i, l: 98, c: 100 + i, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const PACKED = { color: 0xFF6229, wickcolor: 0x757373, bordercolor: 0 }
const CANDLE = '//@version=4\nstudy("c", overlay = true)\nplotcandle(open, high, low, close, "C", color.green)\n'
const BAR = '//@version=4\nstudy("b", overlay = true)\nplotbar(open, high, low, close, "B")\n'

describe('the v4 defaults, packed', () => {
  it('the table packs to the captured hexes', () => {
    for (const [param, hex] of Object.entries(V4_CANDLE_DEFAULT_COLOURS)) expect(objectHexToPacked(hex), param).toBe(PACKED[param])
  })
  it('host lane: an unwritten wick / border / bar colour is the default, a written body is not', () => {
    const c = translatePine(CANDLE, { strict: true }).outputs.find((o) => o.candle).candle.colours
    expect(c.wickcolor.formula).toBe(String(PACKED.wickcolor))
    expect(c.bordercolor.formula).toBe(String(PACKED.bordercolor))
    expect(c.color.formula).not.toBe(String(PACKED.color))
    const b = translatePine(BAR, { strict: true }).outputs.find((o) => o.candle).candle.colours
    expect(b.color.formula).toBe(String(PACKED.color))
  })
  it('⭐ (engine 152) v5 and v6 have the same three (`hist-check-479`, `hist-check-473`)', () => {
    for (const v of [5, 6]) {
      const c = translatePine(CANDLE.replace('@version=4', `@version=${v}`).replace('study(', 'indicator('), { strict: true })
        .outputs.find((o) => o.candle).candle.colours
      expect(c.wickcolor.formula, `v${v}`).toBe(String(PACKED.wickcolor))
      expect(c.bordercolor.formula, `v${v}`).toBe(String(PACKED.bordercolor))
    }
  })
  it('runtime lane: the close descriptor carries wick / border outputs holding the default on every bar', () => {
    for (const [src, want] of [[CANDLE, { wick: PACKED.wickcolor, border: PACKED.bordercolor }], [BAR, { colour: PACKED.color }]]) {
      const b = buildRuntimeIr(src, { bars: BARS, inputs: {}, plotColours: true })
      expect(b.ok, b.ok ? '' : `${b.refusal.guard}: ${b.refusal.message}`).toBe(true)
      const p = lowerIrProgram(b.ir)
      const res = execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) })
      const close = b.ir.outputs.find((o) => o.role === 'close')
      for (const [field, v] of Object.entries(want)) {
        expect(close[field] && Number.isInteger(close[field].output), field).toBe(true)
        expect(Array.from(res.outputs[close[field].output]), field).toEqual(Array(N).fill(v))
      }
    }
  })
})
