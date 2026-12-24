// app/src/components/chart/engine/runtime/__tests__/engine145.test.js
//
// ⭐⭐ ENGINE 145 — LISTS, AND WHAT A BUILT-IN IS HANDED, as read on TradingView (NYSE:RDDT 1D, 2026-12-23):
//   1. a slice is a window on its list, live both ways (`hist-check-218`, `-219`, `-222` … `-225`; `runtime/slices.js`);
//   2. a change to a list that closes an `if` in a loop and that no later line reads is not made (`-226` to `-228`, `-231`
//      to `-236`; `ast/pineUnseenChange.js`);
//   3. what a sized list starts as, and where `na` and text sort (`-217`);
//   4. `ta.change` compares the value it was handed (`-229`, `-230`);
//   5. enum choices, fields of records and helpers in loops (`-216`), and four spellings community scripts use.
// The captures are graded whole with every other one (`vendorHarness`); here each rule is held to its edges.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { withoutUnseenChanges } from '../../ast/pineUnseenChange.js'
import { lexPine, blockStatements } from '../../ast/pine.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 12
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + (i % 3) * 3.5
  return { t: 1700000000 + i * 86400, o: 101 + (i % 2) * 4, h: c + 9, l: c - 3, c, v: 1000 + i }
})
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const RUN = { objectsInRun: true, pane: true, symbolAtBind: true, realtimeLedger: true, plotColours: true }
const build = (src, version = 6, more = {}) => buildRuntimeIr(`//@version=${version}\nindicator("t")\n${src}`, { bars: BARS, inputs: {}, ...RUN, ...more })
function run(src, version = 6) {
  const built = build(src, version)
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const { outputs } = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true })
  return outputs.map((o) => Array.from(o))
}
const last = (src, version) => run(src, version).map((o) => o[N - 1])
const why = (src, version) => { const b = build(src, version); return b.ok ? null : `${b.refusal.guard} ${b.refusal.message}` }
/** a list's items as one number (`[1, 7, 3]` → 173) */
const DIGITS = 'dg(float[] q) =>\n    float s = 0\n    for i = 0 to q.size() - 1\n        s := s * 10 + q.get(i)\n    s\n'
const LIST = `${DIGITS}a = array.from(1.0, 2.0, 3.0, 4.0, 5.0)\n`

describe('a slice is a window on its list', () => {
  it('a write goes through both ways, and a copy shares nothing', () => {
    expect(last(`${LIST}s = a.slice(1, 4)\nc = s.copy()\ns.set(0, 9)\na.set(2, 8)\nplot(dg(a))\nplot(dg(s))\nplot(dg(c))`)).toEqual([19845, 984, 234])
  })
  it('a push, insert, pop, remove and clear on it change the list there, and the window follows', () => {
    expect(last(`${LIST}s = a.slice(1, 3)\ns.push(9)\nplot(dg(a))\nplot(dg(s))`)).toEqual([123945, 239])
    expect(last(`${LIST}s = a.slice(1, 3)\ns.insert(0, 9)\nplot(dg(a))\nplot(dg(s))`)).toEqual([192345, 923])
    expect(last(`${LIST}s = a.slice(1, 4)\nx = s.pop()\ny = s.remove(0)\nplot(x * 10 + y)\nplot(dg(a))\nplot(dg(s))`)).toEqual([42, 135, 3])
    expect(last(`${LIST}s = a.slice(1, 3)\ns.clear()\nplot(dg(a))\nplot(s.size())`)).toEqual([145, 0])
  })
  it('a slice of a slice resizes with it; a slice beside it keeps its own window', () => {
    expect(last(`${LIST}s = a.slice(0, 4)\nt = s.slice(1, 3)\nt.push(9)\nplot(dg(a))\nplot(dg(s))\nplot(dg(t))`)).toEqual([123945, 12394, 239])
    expect(last(`${LIST}s = a.slice(0, 2)\nt = a.slice(2, 4)\ns.push(9)\nplot(dg(s))\nplot(dg(t))`)).toEqual([129, 93])
  })
  it('a slice that grew keeps its new width when its list changes next', () => {
    expect(last(`${LIST}s = a.slice(1, 3)\ns.push(9)\na.set(1, 8)\nplot(dg(s))`)).toEqual([839])
  })
  it('a list grown shorter than the window cuts it, and grown again fills it', () => {
    expect(last(`${LIST}s = a.slice(2, 5)\na.pop()\nn = s.size()\na.push(7)\nplot(n)\nplot(dg(s))`)).toEqual([2, 347])
    expect(last(`${LIST}s = a.slice(2, 5)\na.clear()\nplot(s.size())`)).toEqual([0])
  })
  it('kept from bar to bar with its list', () => {
    expect(run('var a = array.from(0.0, 0.0, 0.0)\nvar s = a.slice(1, 3)\ns.set(0, s.get(0) + 1)\nplot(a.get(1))')[0]).toEqual(BARS.map((_, i) => i + 1))
  })
})

describe('a change no later line reads is not made', () => {
  /** Two numbers apart, or one of them missing. */
  const apart = (a, b) => (a === null || a === undefined || Number.isNaN(a) ? !Number.isNaN(b) : !(Math.abs(a - b) <= 1e-9))
  const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
  it.each([226, 227, 228, 231, 232, 233, 234, 235, 236])('hist-check-%i: every plot on every bar, as read', (n) => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-23.json`), 'utf8'))
    const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
    const built = buildRuntimeIr(cap.source.text, { bars, inputs: {}, ...RUN })
    expect(built.ok, built.refusal && built.refusal.message).toBe(true)
    const program = lowerIrProgram(built.ir, { historyFromListing: true })
    const { outputs } = execute(program, { bars: bars.length, columns: program.columns, confirmed: true,
      series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
    const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const off = []
    cap.study.plots.forEach((p, k) => {
      const at = cap.plotValues.fields.indexOf(p.id)
      const bad = bars.findIndex((b, i) => read.has(b.t) && apart(read.get(b.t)[at], outputs[k][i]))
      if (bad >= 0) off.push(`${p.title} bar ${bad}: ${read.get(bars[bad].t)[at]} not ${outputs[k][bad]}`)
    })
    expect(cap.study.plots.length).toBeGreaterThan(10)
    expect(off).toEqual([])
  })
  // the one cell the run does not build (`math.random`, whose numbers are TradingView's own); every other is played alone, on every bar
  const NOT_BUILT = { a15: [242, 243] }
  it.each([238, 239, 240, 241, 242, 243, 244, 245, 246, 247])('hist-check-%i: what the loop is for, and a drawing read on the way, cell by cell', (n) => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-23.json`), 'utf8'))
    const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
    const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const lines = cap.source.text.split(/\r?\n/)
    const first = lines.findIndex((l) => /^(\w+\[\] )?a1 = /.test(l))
    const isPlot = (l) => /^plot\(/.test(l || '')
    const cells = [[]]
    lines.slice(first).forEach((l, i, all) => {
      cells[cells.length - 1].push(l)
      if (isPlot(l) && !isPlot(all[i + 1])) cells.push([])
    })
    const off = []
    const notBuilt = []
    let played = 0
    for (const cell of cells.filter((c) => c.some(isPlot))) {
      const titles = cell.filter(isPlot).map((l) => /"(\w+)"\)$/.exec(l)[1])
      const built = buildRuntimeIr([...lines.slice(0, first), ...cell].join('\n'), { bars, inputs: {}, ...RUN })
      if (!built.ok) { notBuilt.push(titles[titles.length - 1]); continue }
      const program = lowerIrProgram(built.ir, { historyFromListing: true })
      const { outputs } = execute(program, { bars: bars.length, columns: program.columns, confirmed: true,
        series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
      titles.forEach((title, k) => {
        played += 1
        const at = cap.plotValues.fields.indexOf(cap.study.plots.find((p) => p.title === title).id)
        const bad = bars.findIndex((b, i) => read.has(b.t) && apart(read.get(b.t)[at], outputs[k][i]))
        if (bad >= 0) off.push(`${title} bar ${bad}: ${read.get(bars[bad].t)[at]} not ${outputs[k][bad]}`)
      })
    }
    expect(off).toEqual([])
    expect(notBuilt.sort()).toEqual(Object.keys(NOT_BUILT).filter((t) => NOT_BUILT[t].includes(n)).sort())
    expect(played).toBeGreaterThan(12)
  })
  const walk = (body, after = '', make = 'a = array.from(1.0, 2.0, 3.0)') => `${make}\nfloat r = 0\nfor v in a\n${body}\n${after}\nplot(r)`
  const SET = '    r := r * 10 + v\n    if v == 1\n        a.set(1, 7)'
  it.each([5, 6])('version %i: a `set` and a `push` in the walk, read afterwards or not', (v) => {
    expect(last(walk(SET), v)).toEqual([123])
    expect(last(walk(SET, 'plot(a.size())'), v)).toEqual([3, 173])
    const push = '    r := r * 10 + v\n    if v == 1\n        a.push(4)'
    expect(last(walk(push), v)).toEqual([123])
    expect(last(walk(push, 'n = a.size()\nplot(n)'), v).at(-1)).toBe(1234)
  })
  it('`array.set(a, …)` is the same change', () => {
    expect(last(walk(SET.replace('a.set(1, 7)', 'array.set(a, 1, 7)')))).toEqual([123])
  })
  it('a read above it in the body does not count, one below it does', () => {
    expect(last(walk('    r := r * 10 + v + (a.size() - 3)\n    if v == 1\n        a.set(1, 7)'))).toEqual([123])
    expect(last(walk(`${SET}\n    r := r + (a.size() - 3)`))).toEqual([173])
  })
  it('a `while` reads its condition again', () => {
    const src = 'a = array.from(1.0, 2.0, 3.0)\nfloat r = 0\nint i = 0\nwhile i < a.size()\n    r := r * 10 + a.get(i)\n    if i == 0\n        a.push(7)\n    i += 1\nplot(r)'
    expect(last(src)).toEqual([1237])
  })
  const IF = (what) => `    r := r * 10 + v\n    if v == 1\n        ${what}`
  it('its place decides, not which change it is', () => {
    for (const what of ['a.clear()', 'a.pop()', 'a.shift()', 'a.insert(1, 7)', 'a.reverse()', 'a.fill(7)']) expect(last(walk(IF(what))), what).toEqual([123])
    expect(last(walk('    r := r * 10 + v\n    a.set(1, 7)'))).toEqual([173])
    expect(last(walk(IF('a.set(1, 7)\n        r += 0')))).toEqual([173])
    expect(last(walk(IF('a.set(1, 7), a.set(2, 8)')))).toEqual([173])
    expect(last(walk(IF('if close > 0\n            a.set(1, 7)')))).toEqual([123])
    expect(last(walk('    r := r * 10 + v\n    switch\n        v == 1 => a.set(1, 7)'))).toEqual([123])
    expect(last(walk(IF('for j = 0 to 0\n            a.set(1, 7)')))).toEqual([173])
  })
  it('a map and a matrix too; a list the function was handed never', () => {
    const three = (make, read, write) => `m = ${make}\nfloat r = 0\nfor i = 0 to 2\n    r := r * 10 + ${read}\n    if i == 0\n        ${write}\nplot(r)`
    expect(last(three('map.new<int, float>()', 'nz(m.get(i))', 'm.put(1, 7)'))).toEqual([0])
    expect(last(three('matrix.new<float>(1, 3, 1)', 'm.get(0, i)', 'm.set(0, 1, 7)'))).toEqual([111])
    const f = (first) => `f(float[] p) =>\n    ${first}\n    float r = 0\n    for v in q\n        r := r * 10 + v\n        if v == 1\n            q.set(1, 7)\n    r\nplot(f(array.from(1.0, 2.0, 3.0)))`
    expect(last(f('q = array.copy(p)'))).toEqual([173])
    expect(last(f('q = array.from(1.0, 2.0, 3.0)'))).toEqual([123])
  })
  it('always made: written straight in the loop, and a push of a new drawing', () => {
    expect(last(walk('    r += 1\n    a.clear()'))).toEqual([1])
    expect(last(walk('    r += 1\n    a.shift()'))).toEqual([2])
    expect(last(walk('    r += 1\n    if r == 1\n        a.push(label.new(bar_index, close))', '', 'a = array.new<label>(3)'))).toEqual([4])
  })
  it('a `var` list is read by the next bar', () => {
    expect(run(walk(SET, '', 'var a = array.from(1.0, 2.0, 3.0)'))[0].slice(0, 2)).toEqual([173, 173])
  })
  it('a function whose only effect is such a change goes with it, unless its value is used', () => {
    const f = 'g(float[] q) =>\n    q.set(1, 7)\n    0\n'
    expect(last(f + walk('    r := r * 10 + v\n    if v == 1\n        g(a)'))).toEqual([123])
    expect(last(f + walk('    r := r * 10 + v\n    if v == 1\n        r += g(a)'))).toEqual([173])
  })
  it('a slice of the list, or a second name for it, is the list', () => {
    expect(last(walk(SET, 'plot(s.size())', 'a = array.from(1.0, 2.0, 3.0)\ns = a.slice(0, 3)')).at(-1)).toBe(173)
    // a second name is not followed: the change is made as it is written
    expect(last(walk(SET, 'plot(b.size())', 'a = array.from(1.0, 2.0, 3.0)\nb = a')).at(-1)).toBe(173)
  })
  it('nothing outside a loop, before Pine 5, or on a list handed elsewhere is touched', () => {
    const same = (src, v = 6) => { const x = lexPine(src); const st = blockStatements(x.tokens, x.indents, 0); return withoutUnseenChanges(st, v) === st }
    expect(same('a = array.from(1.0)\na.set(0, 7)\nplot(close)')).toBe(true)
    expect(same(walk(SET), 4)).toBe(true)
    expect(same(walk(SET))).toBe(false)
    expect(same(`f(q) =>\n    q.size()\n${walk(SET.replace('    r :=', '    k = f(a)\n    r :='))}`)).toBe(true)
  })
})

describe('what a sized list starts as, and how it sorts', () => {
  it('a number is `na`, a v6 bool is false, a text is `na` and adds nothing', () => {
    expect(last('n = array.new<float>(2)\nb = array.new<bool>(2)\nplot(na(n.get(0)) ? 1 : 0)\nplot(b.get(0) ? 1 : 0)')).toEqual([1, 0])
    expect(last('t = array.new<string>(2)\nplot(na(t.get(0)) ? 1 : 0)\nplot(str.length("ab" + t.get(0)))')).toEqual([1, 2])
  })
  const NA = 'float[] a = array.from(3.0, na, 1.0, na, 2.0)\n'
  const ORDER = 'o(int[] q) =>\n    float s = 0\n    for i = 0 to q.size() - 1\n        s := s * 10 + q.get(i)\n    s\n'
  it('`na` is the largest: last going up, first going down', () => {
    expect(last(`${NA}a.sort()\nplot(a.get(0))\nplot(a.get(2))\nplot(na(a.get(4)) ? 1 : 0)`)).toEqual([1, 3, 1])
    expect(last(`${NA}a.sort(order.descending)\nplot(na(a.get(0)) ? 1 : 0)\nplot(a.get(2))\nplot(a.get(4))`)).toEqual([1, 3, 1])
  })
  it('`sort_indices` agrees with it, ties in their order going up and reversed going down', () => {
    expect(last(`${ORDER}${NA}plot(o(a.sort_indices()))\nplot(o(a.sort_indices(order.descending)))`)).toEqual([24013, 31042])
  })
  it('text sorts by character', () => {
    expect(last('a = array.from("b", "_", "10", "A", "9", "a")\na.sort()\nplot(a.join("") == "109A_ab" ? 1 : 0)\na.sort(order.descending)\nplot(a.join("") == "ba_A910" ? 1 : 0)')).toEqual([1, 1])
  })
})

describe('`ta.change` compares the value it was handed', () => {
  const M = (call) => `m = 1.0\nm := nz(m[1], 1)\n${call}\nm := bar_index % 5 == 0 ? m + 1 : m`
  const flips = BARS.map((_, i) => (i > 0 && (i - 1) % 5 === 0 ? 1 : 0))
  it.each([5, 6])('version %i: a name written again further down is read as it stood at the call', (v) => {
    expect(run(M('plot(ta.change(m))'), v)[0].slice(1)).toEqual(flips.slice(1))
    expect(run(M('plot(ta.mom(m, 1))'), v)[0].slice(1)).toEqual(flips.slice(1))
    expect(run(M('plot(ta.change(m, 2))'), v)[0].slice(2)).toEqual(BARS.map((_, i) => ([1, 2].includes(i % 5) ? 1 : 0)).slice(2))
  })
  it('written above only, it is the bar\'s own value', () => {
    expect(run('m = 1.0\nm := nz(m[1], 1)\nm := bar_index % 5 == 0 ? m + 1 : m\nplot(ta.change(m))')[0].slice(1)).toEqual(BARS.map((_, i) => (i % 5 === 0 ? 1 : 0)).slice(1))
  })
  it('`+=` further down counts as a write', () => {
    expect(run('var p = 0.0\nplot(ta.change(p))\np += 2')[0].slice(1)).toEqual(Array(N - 1).fill(2))
  })
})

describe('spellings community scripts use', () => {
  it('`line[] x` is a list, as a field of a type', () => {
    const src = (ty) => `type S\n    ${ty} q\nvar S b = S.new(q = array.new<float>())\nb.q.push(close)\nplot(b.q.size())`
    for (const ty of ['float[]', 'float []', 'array<float>']) expect(run(src(ty))[0], ty).toEqual(BARS.map((_, i) => i + 1))
  })
  it('an input\'s `active =` greys its setting and never stops the run', () => {
    const src = (arg) => `enum M\n    A = "a"\n    B = "b"\nM p = input.enum(M.A, "P")\nfloat f = input.float(2.0, "F"${arg}, minval = 0.5)\nvar x = 0.0\nx += f\nplot(x)`
    expect(last(src(', active = p == M.B'))).toEqual([2 * N])
    expect(last(src(', active = (p == M.B and close[1] > 0)'))).toEqual([2 * N])
    expect(last(src(''))).toEqual([2 * N])
  })
  it('a session\'s time zone may be the title of an enum setting', () => {
    const src = (z) => `enum tz\n    ex = "Exchange"\n    ny = "America/New_York"\n    uk = "Europe/London"\ntz z = input.enum(tz.${z}, "Z")\nbool s = not na(time(timeframe.period, "0930-1600", str.tostring(z)))\nvar n = 0\nif s\n    n += 1\nplot(n)`
    expect(why(src('ny'))).toBeNull()
    expect(last(src('ny'))).toEqual(last(src('ny').replace('str.tostring(z)', '"America/New_York"')))
    // a choice that takes the enum's title or a text beside it
    const pick = (z) => src(z).replace('bool s =', 'string t = z == tz.ex ? "America/New_York" : str.tostring(z)\nbool s =').replace('str.tostring(z)))', 't))')
    for (const z of ['ny', 'ex']) expect(last(pick(z)), z).toEqual(last(src('ny')))
    // written in the call, and taking the exchange's own zone: settled, so the script builds
    const inline = src('ex').replace('str.tostring(z)', 'z == tz.ex ? syminfo.timezone : str.tostring(z)')
    expect(build(inline, 6, { symbol: { ticker: 'RDDT', exchange: 'NYSE' } }).ok).toBe(true)
  })
  it('a write after a comma on the line is a write', () => {
    expect(last('q = array.new<float>()\nfloat b = 0.0\nfor i = 0 to 2\n    array.push(q, i), b += i\nplot(b + q.size())')).toEqual([6])
  })
  it('a length with a settled choice inside it', () => {
    const src = (read) => `n = input.int(4, "L")\nm = n % 2 == 0 ? n + 1 : n\np = int(m / 2)\nvar x = 0\nx += 1\nplot(${read} + x)`
    expect(last(src('close[p]'))).toEqual([BARS[N - 3].c + N])
  })
  it('`int` of a place read off a drawing', () => {
    const src = 'var box b = na\nif bar_index == 2\n    b := box.new(bar_index, high, bar_index + 5, low)\nplot(bar_index > 2 ? int(math.avg(box.get_left(b), box.get_right(b))) : 0)'
    expect(last(src)).toEqual([4])
  })
  it('a look-back held in a record, and an enum choice inside a built-in', () => {
    expect(last('type C\n    int k\nc = C.new(2)\nplot(close[c.k])')).toEqual([BARS[N - 3].c])
    const e = (m) => `enum E\n    a\n    b\nE z = input.enum(E.${m}, "Z")\nplot(ta.sma(z == E.a ? close : open, 1))`
    expect(last(e('a'))).toEqual([BARS[N - 1].c])
    expect(last(e('b'))).toEqual([BARS[N - 1].o])
  })
  it('a point worked out by a function is refused by name, not guessed', () => {
    expect(why('f() => chart.point.now(high)\nif barstate.islast\n    label.new(f(), "x")')).toMatch(/chart\.point/)
  })
})
