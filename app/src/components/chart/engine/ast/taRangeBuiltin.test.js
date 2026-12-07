// COVERAGE C (2026-12-06, audit item 8): `ta.range(source, length)` = ta.highest - ta.lowest over the window
// (TradingView reference: "the difference between the min and max values in a series"). Each bar of the runtime
// lane is checked against the window's own max - min, computed here from the bars; the member door serves it.
// Mutant (by hand): `range` built as highest(src, n) - lowest(src, n - 1) (an off-by-one window) turns this red.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from './pineRuntimeFrontend.js'
import { lowerIrProgram } from '../runtime/lowerIr.js'
import { execute } from '../runtime/vm.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition.js'

const N = 40
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 104 + ((i * 7) % 5), l: 96 - ((i * 3) % 4), c: 100 + ((i * 13) % 9) - 4, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const SRC = '//@version=6\nindicator("r")\nplot(ta.range(close, 5))\n'

describe('ta.range (coverage C, item 8)', () => {
  it('the runtime lane draws max - min of the last 5 closes on every bar, na through the warm-up', () => {
    const b = buildRuntimeIr(SRC, { bars: BARS, inputs: {} })
    expect(b.ok, b.ok ? '' : `${b.refusal.guard}: ${b.refusal.message}`).toBe(true)
    const p = lowerIrProgram(b.ir)
    const out = Array.from(execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs[0])
    for (let i = 0; i < N; i += 1) {
      if (i < 4) { expect(Number.isNaN(out[i]), `bar ${i}`).toBe(true); continue }
      const w = BARS.slice(i - 4, i + 1).map((x) => x.c)
      expect(out[i], `bar ${i}`).toBe(Math.max(...w) - Math.min(...w))
    }
  })
  it('the member door serves it (was refused `pine:function` naming `ta.range`)', () => {
    const m = memberPaneDefinition({ id: 'u_ta_range', name: 'r', source: SRC })
    expect(m.ok, m.reason).toBe(true)
  })
})
