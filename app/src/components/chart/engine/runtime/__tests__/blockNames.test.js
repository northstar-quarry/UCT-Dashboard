// app/src/components/chart/engine/runtime/__tests__/blockNames.test.js
//
// ─── ⭐⭐⭐ ENGINE 138 — A NAME DECLARED IN A BLOCK, OR IN A FUNCTION, ENDS THERE ──────────────────────────────────────
//
// Pine's manual, "Script structure" / "Local blocks": a variable declared in a local block exists in that block, and one
// with a name the outer scope already holds is another variable (the compiler warns, and compiles). ⚰️ Where the outer
// name was a plain expression, the run kept the inner meaning for every line below the block: `x = close`, then `x = high`
// inside a helper, drew `high` as `x`. Each script here is held to its twin, whose inner name is spelled differently.
import { describe, it, expect, beforeEach } from 'vitest'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })
const CHART = Array.from({ length: 40 }, (_, i) => {
  const c = 50 + i + (i % 4) * 1.5
  return { t: new Date(Date.UTC(2026, 0, 5 + Math.floor(i / 5) * 7 + (i % 5))).toISOString().slice(0, 10), o: c + (i % 2 ? 1 : -1), h: c + 2, l: c - 2, c, v: 100 }
})
const ctx = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } }
const run = (lines) => {
  resetRuntimeSessions()
  const source = ['//@version=5', 'indicator("names", overlay=true)', ...lines].join(String.fromCharCode(10))
  const out = computeRuntimeColumns({ id: 'n', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:n', outputs: { a: 0, b: 1 }, source } }, CHART, ctx)
  return { a: Array.from(out.a), b: Array.from(out.b) }
}
const INNER = {
  'an `if`': (n) => ['var k = 0.0', 'if close > open', `    ${n} = high`, `    k := k + ${n}`],
  'an `else`': (n) => ['var k = 0.0', 'if close > open', '    k := k + 1', 'else', `    ${n} = high`, `    k := k + ${n}`],
  'a loop': (n) => ['var k = 0.0', 'for i = 0 to 2', `    ${n} = high`, `    k := k + ${n}`],
  'an arm of a `switch`': (n) => ['m = input.int(1)', 'k = switch m', '    1 =>', `        ${n} = high`, `        ${n} + 1`, '    => 0'],
  'an `if` that gives a value': (n) => ['k = if close > open', `    ${n} = high`, `    ${n} + 1`, 'else', '    0'],
  'a function': (n) => ['f(a) =>', `    ${n} = high`, `    b = ${n} + a`, '    b', 'k = f(1)'],
}
describe('a name declared again in a block is the block\'s own', () => {
  for (const [where, inner] of Object.entries(INNER)) {
    it(`${where}: below it the outer name is what it was, and the block reads its own`, () => {
      const same = run(['x = close', ...inner('x'), 'plot(x)', 'plot(k)'])
      expect(same).toEqual(run(['x = close', ...inner('other'), 'plot(x)', 'plot(k)']))
      expect(same.a).toEqual(CHART.map((b) => b.c))
      expect(same.b).not.toEqual(same.a)
    })
  }
  it('and one that bears the name of a built-in gives the built-in back', () => {
    const out = run(['f() =>', '    volume = high * 2', '    volume + 1', 'k = f()', 'plot(volume)', 'plot(k)'])
    expect(out.a).toEqual(CHART.map((b) => b.v))
    expect(out.b).toEqual(CHART.map((b) => b.h * 2 + 1))
  })
})
