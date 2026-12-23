// app/src/components/chart/engine/runtime/__tests__/openHistoryOffset.test.js
//
// ─── ⭐⭐⭐ ENGINE 135: `x[n]` WITH AN `n` NOTHING CAN BOUND BEFORE THE FIRST BAR ─────
//
// TradingView answers with the real value however far back the offset reaches, with a declared buffer or none (WS-C M2 / M3 /
// M4 / Q-MBB: `docs/pine/capture-queue-2026-10-31-wsc-history.md`). The ring is Pine's 5,000 bars, read strictly: an offset
// that is negative or no whole number on some bar stops the run by name, and so does one past 5,000. ⚰️ Refused until here
// (`runtime:history-dynamic-offset`) unless a range was proved or a buffer declared, at the root and in a function's body.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 300
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + Math.sin(i), h: 104 + Math.sin(i * 1.7),
  l: 96 - Math.cos(i * 1.3), c: 100 + Math.cos(i * 0.9) * 2 + i * 0.01, v: 1000 + i }))
const S = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const up = (i) => S[3][i] > S[0][i]
const X = []; const K = []
for (let i = 0; i < N; i += 1) { X.push((i ? X[i - 1] : 0) + S[3][i]); K.push(up(i) ? 0 : (i ? K[i - 1] : 0) + 1) }
const at = (a, i, n) => (i - n >= 0 ? a[i - n] : NaN)
const HEAD = '//@version=5\nindicator("t", overlay=true)\nvar float x = 0.0\nx := x + close\nvar int k = 0\nk := close > open ? 0 : k + 1\n'

const build = (body, opts = {}) => buildRuntimeIr(`${HEAD}${body}\n`, { bars: BARS, inputs: {}, ...opts })
function run(body, opts) {
  const r = build(body, opts)
  expect(r.ok, r.ok ? '' : `${r.refusal.guard}: ${r.refusal.message}`).toBe(true)
  const program = lowerIrProgram(r.ir)
  return Array.from(execute(program, { bars: N, series: S, columns: program.columns, confirmed: true }).outputs[0])
}

const SERVED = [
  ['at the root', 'plot(x[k])', (i) => at(X, i, K[i])],
  ['of an expression', 'plot((x + 1)[k])', (i) => at(X, i, K[i]) + 1],
  ['read in a block', 'float y = na\nif close > open\n    y := x[k + 1]\nplot(y)', (i) => (up(i) ? at(X, i, 1) : NaN)],
  ['a loop up to it', 'float t = 0.0\nfor i = 0 to k\n    t := t + nz(x[i])\nplot(t)',
    (i) => { let t = 0; for (let q = 0; q <= K[i]; q += 1) t += at(X, i, q) || 0; return t }],
  ['a function\'s own reassigned name', 'f(s) =>\n    int j = 0\n    for q = 0 to 5\n        if close > open\n            j := q\n    z = s * 2\n    z[j]\nplot(f(x))',
    (i) => 2 * at(X, i, up(i) ? 5 : 0)],
  ['a function\'s parameter', 'f(s, n) =>\n    z = s * 2\n    z[n]\nplot(f(x, k))', (i) => 2 * at(X, i, K[i])],
  ['a `while` in a function that walks back', 'f(s) =>\n    int j = 0\n    while j < 4 and s[j] > 500\n        j += 1\n    s[j]\nplot(f(x))',
    (i) => { let j = 0; while (j < 4 && at(X, i, j) > 500) j += 1; return at(X, i, j) }],
]
const STOPPED = [
  ['negative on some bar', 'plot(x[k - 1])', /negative or not a whole number/],
  ['no whole number on some bar', 'plot(x[close - open])', /negative or not a whole number/],
]

describe.each([['the plot build', {}], ['the drawing build', { pane: true }]])('%s', (_n, opts) => {
  it.each(SERVED)('⭐ %s', (_t, body, want) => {
    const got = run(body, opts)
    let numbers = 0
    for (let i = 0; i < N; i += 1) {
      const w = want(i)
      if (Number.isNaN(w)) { expect(got[i], `bar ${i}`).toBeNaN(); continue }
      expect(got[i], `bar ${i}`).toBeCloseTo(w, 7)
      numbers += 1
    }
    expect(numbers).toBeGreaterThan(80)
  })
  it.each(STOPPED)('⛔ %s: the run stops by name, never a guessed number', (_t, body, say) => {
    expect(() => run(body, opts)).toThrow(say)
  })
})

describe('its limits', () => {
  it('⛔ past Pine\'s 5,000 bars the run stops, on a chart long enough to hold them', () => {
    const r = build('plot(x[bar_index > 5100 ? 5001 : 1])')
    expect(r.ok).toBe(true)
    const program = lowerIrProgram(r.ir)
    const long = 5200
    const series = S.map((s) => Float64Array.from({ length: long }, (_, i) => s[i % N]))
    expect(() => execute(program, { bars: long, series, columns: program.columns.map(() => new Float64Array(long).map((_, i) => i)), confirmed: true }))
      .toThrow(/5000 bars/)
  })
  it('⛔ an expression in a block that skips bars keeps its refusal: no reading shows its past at a changing offset', () => {
    const r = build('float y = na\nif close > open\n    y := (x + 1)[k + 1]\nplot(y)')
    expect(r.ok).toBe(false)
    expect(r.refusal.guard).toBe('runtime:conditional-history')
  })
  it('CONTROL: a negative offset is what stops it, not the shape: the same read, never negative, answers', () => {
    expect(run('plot(x[math.max(k - 1, 0)])').filter(Number.isFinite).length).toBeGreaterThan(290)
  })
})
