// app/src/components/chart/engine/runtime/__tests__/unreadValues.test.js
//
// ⭐⭐ (2026-12-23) FOUR THINGS TRADINGVIEW DOES THAT STOPPED OUR RUN, found by grading 60 community scripts that import
// a library, each then measured alone on RDDT 1D (`hist-check-89` … `hist-check-99`, `hist-check-110`):
//   1. a value nothing reads is never computed (`ast/pineUnread.js`);
//   2. a list read at `na` is `na` in Pine 5 too, and a write there changes nothing (Pine 5 and 6);
//   3. rows that tie in `matrix.sort` keep their order going up and are reversed going down;
//   4. a one-line function that returns nothing (`cut(k) => line.delete(…)`) is a function called for its effect.
// The captures themselves are graded with every other one (`vendorHarness`); here each rule is held to its edges.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { withoutUnread, changesNothing } from '../../ast/pineUnread.js'
import { lexPine, blockStatements } from '../../ast/pine.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { openDoor, closeDoor, paste, walk } from './memberDoorRun.js'

const N = 8
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + (i % 3) * 3.5
  return { t: 1700000000 + i * 86400, o: 101 + (i % 2) * 4, h: c + 9, l: c - 3, c, v: 1000 + i }
})
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const per = (f) => BARS.map((b, i) => f(b, i))
const build = (src, version) => buildRuntimeIr(`//@version=${version}\nindicator("t")\n${src}`, { bars: BARS, inputs: {} })
function run(src, version = 6) {
  const built = build(src, version)
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const { outputs } = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true })
  return outputs.map((o) => Array.from(o))
}
const last = (src, version) => run(src, version)[0][N - 1]
/** the lines left, as `name` of what each binds (or its first word) */
const kept = (src, version = 6) => {
  const lexed = lexPine(src)
  const flat = (list) => list.flatMap((st) => [st.header.map((t) => t.value).join(' '), ...flat(st.sub || [])])
  return flat(withoutUnread(blockStatements(lexed.tokens, lexed.indents, 0), version))
}

// `r` is a series of the script's own; `k` looks one bar AHEAD on every fourth bar, `n` is no length on every third
const HEAD = 'r = high - low\nk = bar_index % 4 == 0 ? -1 : 0\nint n = bar_index % 3 == 0 ? na : 3\n'

describe('a value nothing reads is never computed', () => {
  it.each([5, 6])('version %i: a look-back that is negative, a missing length and a place past the end stop the run only when read', (v) => {
    for (const c of ['u = f(high, k)', 'u = ta.highest(close, n)', 'u = array.get(array.from(1.0, 2.0), 9)']) {
      const src = `${HEAD}f(s, i) => s[i]\n${c}\n`
      expect(() => run(`${src}plot(u)`, v), `${c}, read`).toThrow()
      // (a script's own function is never judged, so a call of it is made, read or not)
      if (!c.includes('f(high')) expect(run(`${src}plot(close)`, v)[0], c).toEqual(per((b) => b.c))
    }
  })
  it('a chain nobody reads the end of goes whole, and one read keeps the whole chain', () => {
    expect(kept('a = close[1]\nb = a + 1\nc = b * 2\nplot(close)')).toEqual(['plot ( close )'])
    expect(kept('a = close[1]\nb = a + 1\nc = b * 2\nplot(b)')).toEqual(['a = close [ 1 ]', 'b = a + 1', 'plot ( b )'])
  })
  it('a line that does not compile there stays, and is refused by name', () => {
    expect(kept('x = nz(x[1]) + 1\nplot(close)')).toHaveLength(2)
    expect(kept('x := close\nplot(close)')).toHaveLength(2)
    expect(kept('x += 1\nplot(close)')).toHaveLength(2)
    expect(build('x := close\nplot(close)', 6).refusal.guard).toBe('runtime:unbound')
  })
  it('a function writing a name of the script stays and is refused; writing its own is dropped', () => {
    const f = (first) => `var g = 0.0\nf(x) =>\n    ${first}\n    x\nplot(f(close))`
    expect(kept(f('g := x'))).toContain('g := x')
    expect(build(f('g := x'), 6).ok).toBe(false)
    expect(kept(f('h = x\n    h := x + 1'))).not.toContain('h := x + 1')
  })
  it('an enum member given to another type stays, and is refused', () => {
    const src = 'enum E\n    a\n    b\nfloat m = E.a\nplot(close)'
    expect(kept(src)).toContain('float m = E.a')
    expect(build(src, 6).ok).toBe(false)
  })
  it('a `varip` is not measured: it stays', () => {
    expect(kept('varip u = close\nvar w = close\nplot(close)')).toEqual(['varip u = close', 'plot ( close )'])
  })
  it('a value that only reads itself is not read', () => {
    expect(kept('var float s = 0.0\ns := s + close\ns += 1\nplot(close)')).toEqual(['plot ( close )'])
  })
  it('reassigned at the top, in a branch, and in a function', () => {
    expect(run(`${HEAD}var float u = 0.0\nu := r[k]\nfloat w = 0.0\nif close > open\n    w := high[k]\nplot(close)`)[0]).toEqual(per((b) => b.c))
    expect(run(`${HEAD}f(s, i) =>\n    var float w = 0.0\n    w := s[i]\n    if s > 1\n        w := s[i] + 1\n        s\n    s + 1\nplot(f(r, k))`, 5)[0])
      .toEqual(per((b) => b.h - b.l + 1))
  })
  it('a branch left empty keeps its place, so its `else` still runs', () => {
    expect(run('float u = 0.0\nvar float s = 0.0\nif close > open\n    u := close[1]\nelse\n    s += 1\nplot(s)')[0])
      .toEqual(per((_, i) => BARS.slice(0, i + 1).filter((b) => !(b.c > b.o)).length))
    expect(kept('if close > open\n    u = close[1]\nplot(close)'), 'a line that does nothing stands there').toEqual(['if close > open', 'na', 'plot ( close )'])
  })
  it('⛔ the last line of a function is its result: kept, and still stops the run (hist-check-95)', () => {
    expect(() => run(`${HEAD}g(s, i) =>\n    a = s[i]\n    b = s + 2\n    [a, b]\n[p, q] = g(high, k)\nplot(q)`, 5)).toThrow()
    expect(kept('f(x) =>\n    y = x[1]\nplot(f(close))')).toContain('y = x [ 1 ]')
  })
  it('⛔ a call that changes something is made, read or not (hist-check-97)', () => {
    const src = 'var a = array.new_float()\nadd(v) =>\n    array.push(a, v)\n    array.size(a)\nu1 = add(close)\n'
      + 'u2 = array.size(a) > 5 ? array.pop(a) : na\nplot(array.size(a))'
    expect(run(src, 5)[0]).toEqual(per((_, i) => Math.min(i + 1, 5)))
  })
  it('⛔ what is not known to change nothing is kept', () => {
    for (const line of ['u = input.int(3)', 'u = request.security("X", "D", close)', 'u = f(close)', 'u = a.pop()',
      'u = line.new(1, 1, 2, 2)', 'u = plot(close)', 'u = array.shift(a)', 'u.x := 3', '[u, w] = ta.macd(close, 1, 2, 3)',
      'u = close > 1 ? array.pop(a) : 1.0', 'u = b.first().pop()']) expect(kept(line), line).toHaveLength(1)
    expect(['ta.sma', 'math.abs', 'array.get', 'nz'].every(changesNothing)).toBe(true)
    expect(['array.pop', 'array.sort', 'array.set', 'matrix.sort', 'log.info', 'alert', 'input', 'f'].some(changesNothing)).toBe(false)
  })
  it('⛔ a name read anywhere keeps every line that writes it, whatever scope the read is in', () => {
    expect(kept('u = close[1]\nf(u) => u + 1\nplot(close)')).toContain('u = close [ 1 ]')
    expect(kept('u = array.new_float()\nu.push(1.0)')).toHaveLength(2)
    expect(kept('x = close\ny = switch\n    close > 1 => x := 2.0\nplot(y)')).toContain('x = close')
  })
  it('⛔ Pine 4 and older is not measured, and keeps every line', () => {
    expect(kept('u = close[1]\nplot(close)', 4)).toHaveLength(2)
    expect(kept('u = close[1]\nplot(close)', null)).toHaveLength(2)
  })
})

describe('a list at a place that is `na`', () => {
  const SRC = 'int i = bar_index % 2 == 0 ? na : 1\nb = array.from(10.0, 20.0, 30.0)\narray.set(b, i, 7.0)\n'
  it.each([5, 6])('version %i: the write changes nothing and the read is `na` (hist-check-90, hist-check-110)', (v) => {
    const [a0, a1, a2, at] = run(`${SRC}plot(array.get(b, 0))\nplot(array.get(b, 1))\nplot(array.get(b, 2))\nplot(array.get(b, i))`, v)
    expect(a0).toEqual(per(() => 10))
    expect(a1).toEqual(per((_, i) => (i % 2 ? 7 : 20)))
    expect(a2).toEqual(per(() => 30))
    expect(at).toEqual(per((_, i) => (i % 2 ? 7 : NaN)))
  })
  it('a write at a fraction is the item below it (engine 149, `hist-check-344`)', () => {
    expect(run('b = array.from(1.0, 2.0, 3.0)\narray.set(b, 0.5, 7.0)\nplot(array.get(b, 0))\nplot(array.get(b, 1))').map((p) => p[3])).toEqual([7, 2])
  })
  it('⛔ a write past the end, or at `na` in Pine 4 still stops', () => {
    expect(() => run('b = array.from(1.0, 2.0, 3.0)\narray.set(b, 3, 7.0)\nplot(array.get(b, 0))')).toThrow(/array\.set: index/)
    expect(() => run('b = array.from(1.0, 2.0)\nfloat none = na\narray.set(b, round(none), 7.0)\nplot(array.get(b, 0))', 4)).toThrow(/array\.set: index NaN/)
  })
})

describe('rows that tie in matrix.sort', () => {
  // the keys of hist-check-92: four values, so every key is shared
  const key = (j) => (j * 7 + 3) % 4
  const SORT = (rows, way) => `m = matrix.new<float>(${rows}, 2, 0)\nfor j = 0 to ${rows - 1}\n    m.set(j, 0, (j * 7 + 3) % 4)\n    m.set(j, 1, j)\n`
    + `m.sort(0, order.${way})\nfloat sum = 0\nfor j = 0 to ${rows - 1}\n    sum := sum * 7 + m.get(j, 1)\nplot(sum)`
  const code = (order) => order.reduce((s, j) => s * 7 + j, 0)
  it('keep their order going up, and are reversed going down', () => {
    const up = [0, 1, 2, 3, 4, 5].sort((a, b) => key(a) - key(b) || a - b)
    expect(last(SORT(6, 'ascending'))).toBe(code(up))
    expect(last(SORT(6, 'descending'))).toBe(code([...up].reverse()))
    expect(up).not.toEqual([0, 1, 2, 3, 4, 5].sort((a, b) => key(a) - key(b) || b - a))
  })
  it('the vendor\'s own hundred rows, both ways', () => {
    const file = resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness/hist-check-92-rddt-1d-2026-12-23.json')
    const cap = JSON.parse(readFileSync(file, 'utf8'))
    const col = (t) => cap.plotValues.fields.indexOf(cap.study.plots.find((p) => p.title === t).id)
    const all = Array.from({ length: 100 }, (_, j) => j)
    const up = [...all].sort((a, b) => key(a) - key(b) || a - b)
    expect(all.map((j) => cap.plotValues.rows[j][col('a5')])).toEqual(up)
    expect(all.map((j) => cap.plotValues.rows[j][col('a6')])).toEqual([...up].reverse())
  })
})

describe('a one-line function that returns nothing', () => {
  beforeAll(openDoor)
  afterAll(closeDoor)
  // the list keeps the script on the bar-by-bar lane
  const LIST = '//@version=5\nindicator("t", overlay = true)\nvar a = array.new_float()\narray.push(a, close)\nif array.size(a) > 5\n    array.shift(a)\n'
    + 'z = array.size(a) > 2 ? array.get(a, 1) : 0.0\n'
  const bars = walk(1, 60)
  it('a delete of the last bar\'s line leaves one line, however often the function is called', () => {
    const r = paste(`${LIST}cut(k) => line.delete(line.new(bar_index - 1, k, bar_index, 2)[1])\ntwo(k) =>\n    cut(k)\n    cut(-k)\nif close > 0\n    two(z)`, { bars })
    const one = paste(`${LIST}cut(k) => line.delete(line.new(bar_index - 1, k, bar_index, 2)[1])\nagain(k) => cut(k)\nagain(z)`, { bars })
    expect(one.objects.live).toHaveLength(1)
    expect(r.ok, JSON.stringify(r.reason)).toBe(true)
    expect(r.errors).toEqual({})
    expect(r.objects.live.map((o) => o.props.y1)).toEqual([bars[56].c, -bars[56].c])
  })
  it('a list write', () => {
    expect(run('var a = array.new_float()\nadd(v) => array.push(a, v)\nadd(close)\nadd(open)\nplot(array.size(a))')[0]).toEqual(per((_, i) => 2 * i + 2))
    expect(run('var a = array.new_float()\nadd(v) => a.push(v)\nadd(close)\nplot(a.size())')[0]).toEqual(per((_, i) => i + 1))
  })
  it('⛔ and its value cannot be read', () => {
    const b = build('var a = array.new_float()\nadd(v) => array.push(a, v)\nplot(add(close))', 6)
    expect(b.ok).toBe(false)
  })
})
