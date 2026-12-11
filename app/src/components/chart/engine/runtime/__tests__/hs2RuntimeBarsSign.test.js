// app/src/components/chart/engine/runtime/__tests__/hs2RuntimeBarsSign.test.js
//
// ⭐⭐ #4860's RUNTIME HALF — the runtime lane's `windowTarget` asks `pine.js::barsSignVersion`, as the translator's
// Resolver does. Coordinator ruling (2026-12-11): a versionless source that declares itself Pine (`study(` /
// `strategy(`) is Pine v1, so a bare `highestbars` / `lowestbars` takes the v1 sign Q-HS2 captured
// (`vw-hs2-v1-highestbars-spy-1d-2026-12-11`: 0 on the extreme bar, then -1, -2, …). UCT's formula box is never v1.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 12
const BARS = Array.from({ length: N }, (_, i) => {
  const h = 100 + 5 * Math.sin(i / 2)
  return { t: 1700000000 + i * 86400, o: h - 1, h, l: h - 3, c: h - 1.5, v: 1000 }
})
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const run = (src) => {
  const b = buildRuntimeIr(src, { bars: BARS, inputs: {} })
  expect(b.ok, b.ok ? '' : `${b.refusal.guard}: ${b.refusal.message}`).toBe(true)
  const p = lowerIrProgram(b.ir)
  return Array.from(execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true,
    barTimes: BARS.map((x) => x.t) }).outputs[0])
}

describe('#4860 runtime half: a versionless Pine source is v1 for the bars sign', () => {
  for (const decl of ['study("t")', 'strategy("t")']) {
    for (const name of ['highestbars', 'lowestbars']) {
      it(`${decl} ${name}: the v1 (= v4) non-positive sign, equal to the //@version=4 run`, () => {
        // ⭐ A RUNTIME-PRODUCED series (v1's self-reference; v4's `:=`), so the call reaches `windowTarget` rather
        // than the translator's column.
        const px = name === 'highestbars' ? 'high' : 'low'
        const v1 = run(`${decl}\nx = nz(x[1]) * 0 + ${px}\nplot(${name}(x, 5))\n`)
        const v4 = run(`//@version=4\n${decl}\nx = 0.0\nx := nz(x[1]) * 0 + ${px}\nplot(${name}(x, 5))\n`)
        expect(v1).toEqual(v4)
        const known = v1.filter((x) => Number.isFinite(x))
        expect(known.length).toBeGreaterThan(5)
        expect(known.every((x) => x <= 0), JSON.stringify(v1)).toBe(true)
        expect(known.some((x) => x < 0)).toBe(true)
      })
    }
  }
})
