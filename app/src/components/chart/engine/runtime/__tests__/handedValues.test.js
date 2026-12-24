// app/src/components/chart/engine/runtime/__tests__/handedValues.test.js
//
// ─── ⭐⭐ ENGINE 135: ENUMS, COLOURS AND OVERLOADS HANDED AROUND A SCRIPT ─────
//
// The rules are `hist-check-35` and `hist-check-36` (NYSE:RDDT 1D), graded whole in `vendorHarness.printedValues.test.js`. Here: each
// rule alone, in the plain build and in the one that draws, and what stays refused.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 40
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + Math.sin(i), h: 103, l: 98, c: 100 + Math.cos(i * 0.9) * 2, v: 1000 + i }))
const S = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const UP = BARS.map((b) => (b.c > b.o ? 1 : 0))
const HEAD = '//@version=6\nindicator("t")\n'
const BUILDS = [['plain', {}], ['drawing', { objectsInRun: true }]]
const build = (body, opts) => buildRuntimeIr(`${HEAD}${body}\n`, { pane: true, bars: BARS, inputs: {}, ...opts })
function run(body, opts) {
  const r = build(body, opts)
  expect(r.ok, r.ok ? '' : `${body}\n${r.refusal.guard}: ${r.refusal.message}`).toBe(true)
  const program = lowerIrProgram(r.ir, { historyFromListing: true })
  return execute(program, { bars: N, series: S, columns: program.columns, confirmed: true }).outputs.map((o) => Array.from(o))
}
const SIDE = 'enum Side\n    up = "Up bar"\n    down\nSide now = close > open ? Side.up : Side.down\n'

for (const [name, opts] of BUILDS) {
  describe(`${name} build: an enum value`, () => {
    it('is itself through a function, a record, a list, a map and a bar back', () => {
      const [fn, rec, list, map, back, first] = run(`${SIDE}isUp(s) => s == Side.up
type Pick
    Side side
p = Pick.new(now)
a = array.from(now)
m = map.new<Side, int>()
m.put(now, 7)
plot(isUp(now) ? 1 : 0)
plot(p.side == Side.up ? 1 : 0)
plot(a.get(0) == Side.up ? 1 : 0)
plot(nz(m.get(Side.up)))
plot(now[1] == Side.up ? 1 : 0)
plot(na(now[1]) ? 1 : 0)`, opts)
      expect(fn).toEqual(UP)
      expect(rec).toEqual(UP)
      expect(list).toEqual(UP)
      expect(map).toEqual(UP.map((u) => u * 7))
      expect(back).toEqual(UP.map((_, i) => (i ? UP[i - 1] : 0)))
      expect(first).toEqual(UP.map((_, i) => (i ? 0 : 1)))
    })
    it('a text is read a bar back too, named once or changed', () => {
      const [once, changed] = run(`s = close > open ? "u" : "d"
var v = "d"
v := close > open ? "u" : "d"
plot(s[1] == "u" ? 1 : 0)
plot(v[1] == "u" ? 1 : 0)`, opts)
      const want = UP.map((_, i) => (i ? UP[i - 1] : 0))
      expect([once, changed]).toEqual([want, want])
    })
    it('prints its title, its own name without one, and nothing for a blank', () => {
      const [a, b, c] = run(`${SIDE}Side none = na
plot(str.tostring(Side.up) == "Up bar" ? 1 : 0)
plot(str.tostring(Side.down) == "down" ? 1 : 0)
plot(str.length(str.tostring(none)))`, opts)
      expect([a[5], b[5], c[5]]).toEqual([1, 1, 0])
    })
    it('prints its title inside a function that takes anything', () => {
      const [u, d] = run(`${SIDE}say(x) => str.tostring(x)
plot(say(Side.up) == "Up bar" ? 1 : 0)
plot(say(now) == "down" or say(now) == "Up bar" ? 1 : 0)`, opts)
      expect([u[5], d[5]]).toEqual([1, 1])
    })
    it('⛔ is no text and no number: the engine\'s own key is never shown', () => {
      for (const use of ['plot(str.length(now))', 'plot(str.contains(now, "x") ? 1 : 0)', 'plot(now > Side.up ? 1 : 0)', ...(name === 'drawing' ? ['label.new(bar_index, 1, now)\nplot(close)'] : [])]) {
        const r = build(SIDE + use, opts)
        expect(r.ok, use).toBe(false)
        expect(r.refusal.guard).toBe('runtime:enum')
      }
    })
  })

  describe(`${name} build: colours, overloads, choices`, () => {
    it('reads the parts of a colour that changes; a blank colour is 0, 0, 0 and fully see-through', () => {
      const [r, t, nr, nt] = run(`color c = color.new(close > open ? #102030 : #405060, bar_index)
color none = na
plot(color.r(c) + color.g(c) + color.b(c))
plot(color.t(c))
plot(color.r(none) + color.g(none) + color.b(none))
plot(color.t(none))`, opts)
      expect(r).toEqual(UP.map((u) => (u ? 96 : 240)))
      expect(t).toEqual(UP.map((_, i) => i))
      expect(nr.every((x) => x === 0)).toBe(true)
      expect(nt.every((x) => x === 100)).toBe(true)
    })
    it('picks a method by int or float as the number is written', () => {
      const [a] = run(`method kind(float x) => x * 0 + 1
method kind(int x) => x * 0 + 2
int whole = bar_index
float part = bar_index
plot(whole.kind() * 100000 + part.kind() * 10000 + (whole / 2).kind() * 1000 + (whole * 1.5).kind() * 100 + math.round(close).kind() * 10 + close.kind())`, opts)
      expect(a.every((x) => x === 212121)).toBe(true)
    })
    it('⛔ stops where the number cannot be told', () => {
      const r = build('method kind(float x) => 1\nmethod kind(int x) => 2\nplot(ta.linreg(close, 5, 0).kind())', opts)
      expect(r.ok).toBe(false)
      expect(r.refusal.guard).toBe('runtime:udt-method')
    })
    it('runs its own function in a choice only on the bars it is chosen', () => {
      const [n] = run(`var a = array.new<float>()
a.push(close)
wipe(l) =>
    l.clear()
    1
x = bar_index % 5 == 0 ? wipe(a) : 0
plot(a.size() + x * 0)`, opts)
      expect(n).toEqual(UP.map((_, i) => i % 5))
    })
    it('builds a long chain of lines that each read the one before twice, in a moment', () => {
      const chain = Array.from({ length: 26 }, (_, i) => `n${i + 1} = ${i + 1} <= len ? n${i} + ${i + 1} * close[${i % 4}] : n${i}`).join('\n')
      const t0 = performance.now()
      const [a] = run(`len = input.int(8)\nn0 = close * 0\n${chain}\nplot(n26)`, opts)
      expect(performance.now() - t0).toBeLessThan(5000)     // written out in place it is 67 million copies of the first line
      const want = BARS.map((_, i) => { let s = 0; for (let k = 1; k <= 8; k += 1) s += k * (i >= (k - 1) % 4 ? BARS[i - ((k - 1) % 4)].c : NaN); return s })
      a.forEach((x, i) => (Number.isFinite(want[i]) ? expect(x).toBeCloseTo(want[i], 8) : expect(Number.isNaN(x)).toBe(true)))
    })
    it('reads a name that spells a namespace, set from that namespace, once', () => {
      const t0 = performance.now()
      const [a] = run('math = math.max(high - low, math.abs(high - close[1]), math.abs(low - close[1]))\nf(x) =>\n    x * 2\nplot(f(math))', opts)
      expect(performance.now() - t0).toBeLessThan(5000)
      expect(a[5]).toBeCloseTo(2 * Math.max(5, Math.abs(103 - BARS[4].c), Math.abs(98 - BARS[4].c)), 8)
    })
    it('joins `str.format` parts, and calls a method on written text', () => {
      const [a, b] = run(`method twice(string s) => s + s
plot(str.format("{0}|{1}", bar_index + 0.5, close > open ? "u" : "d") == str.tostring(bar_index + 0.5) + "|" + (close > open ? "u" : "d") ? 1 : 0)
plot(str.length("ab".twice()))`, opts)
      expect(a.every((x) => x === 1)).toBe(true)
      expect(b.every((x) => x === 4)).toBe(true)
    })
  })
}
