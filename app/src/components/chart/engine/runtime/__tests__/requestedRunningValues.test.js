// ENGINE 159 — each script below is held to the same thing written another way that already ran.
//   a method named as a built-in reads the built-in in its own body; Pine's own running values under a length each bar gives;
//   the past of a record's field in a block a setting chooses; a text helper with a default argument in a loop;
//   a requested value built in a block that also keeps drawings; a length that moves inside a requested value.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'
import { fixtureLibrary } from '../../ast/__tests__/libraryFixture.js'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { clearPineLibraries, registerPineLibrary } from '../../ast/pineLibraryStore.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(openDoor)
afterEach(closeDoor)

const BARS = walk(7, 260)
const run = (body, version = 6) => paste(`//@version=${version}\nindicator("a")\n${body}\n`, { bars: BARS })
const plotsOf = (body, version) => {
  const r = run(body, version)
  expect(r.ok, r.reason).toBe(true)
  return r.plots.map((p) => Array.from(p))
}
const close = (got, want) => {
  expect(got.length).toBe(want.length)
  got.forEach((v, k) => (Number.isFinite(want[k]) ? expect(v).toBeCloseTo(want[k], 8) : expect(Number.isFinite(v)).toBe(false)))
}
const sameAs = (one, other, version) => {
  const [a, b] = [plotsOf(one, version), plotsOf(other, version)]
  expect(a.length).toBe(b.length)
  a.forEach((p, i) => close(p, b[i]))
  expect(a.some((p) => new Set(p.filter(Number.isFinite)).size > 1), 'a plot that moves').toBe(true)
}

describe('a method named as a built-in', () => {
  const LIST = 'var array<float> L = array.new<float>()\nL.push(close)\n'
  it.each([
    ['get', 'method get(array<float> l, int i) => l.size() > i ? l.get(i) * 2 : 0.0', 'L.get(L.size() - 1)', 'close * 2'],
    ['last, which has no other number of arguments', 'method last(array<float> l) => l.size() > 1 ? l.last() * 2 : 0.0', 'L.last()', 'bar_index > 0 ? close * 2 : 0.0'],
    ['max', 'method max(array<float> l) => l.max() * 2', 'L.max()', 'ta.max(close) * 2'],
  ])('reads the built-in in its own body: %s', (_, def, call, plain) => {
    sameAs(`${def}\n${LIST}plot(${call})`, `plot(${plain})`)
  })
  it('and of a record', () => {
    sameAs(`type T\n    float p = 0.0\nmethod get(array<T> l, int i) => l.size() > i ? l.get(i) : T.new()\nvar array<T> L = array.new<T>()\nL.unshift(T.new(close))\nplot(L.get(3).p)`,
      'plot(bar_index > 2 ? close[3] : 0.0)')
  })
})

describe("Pine's own running values under a length each bar gives", () => {
  const N = 'n = bar_index % 3 + 2\n'
  it.each(['math.sum(X, n)', 'ta.sma(X, n)', 'ta.highest(X, n)', 'ta.wma(X, n)', 'ta.stdev(X, n)'])('%s', (e) => {
    sameAs(`${N}plot(${e.replace('X', 'ta.tr')})\nplot(${e.replace('X', 'ta.obv')})`, `${N}t = ta.tr\no = ta.obv\nplot(${e.replace('X', 't')})\nplot(${e.replace('X', 'o')})`)
  })
  it('in a helper and in a block', () => {
    sameAs(`${N}f(int k) => math.sum(ta.tr, k)\nx = 0.0\nif close > open\n    x := ta.highest(ta.tr, 3)\nplot(f(n))\nplot(x)`,
      `${N}t = ta.tr\nx = 0.0\nif close > open\n    u = ta.tr\n    x := ta.highest(u, 3)\nplot(math.sum(t, n))\nplot(x)`)
  })
})

describe("the past of a record's field in a block a setting chooses", () => {
  const HEAD = 'type B\n    float o\n    float c\nvar B b = B.new(na, na)\nvar float x = na\nvar float y = na\n'
  const lines = (pad) => ['x := b.o[1]', 'b.o := na(b.o[1]) ? close : (nz(b.o[1]) + nz(b.c[1])) / 2', 'b.c := close', 'y := b.o[1]'].map((l) => pad + l).join('\n')
  it('is what a line of the top level reads, before the write and after it', () => {
    sameAs(`${HEAD}if input.bool(true)\n${lines('    ')}\nplot(x)\nplot(y)\nplot(b.o)`, `${HEAD}${lines('')}\nplot(x)\nplot(y)\nplot(b.o)`)
  })
  it('stays refused in a block some bars skip', () => {
    expect(run(`${HEAD}if close > open\n${lines('    ')}\nplot(b.o)`).ok).toBe(false)
  })
})

describe('a text helper with a default argument', () => {
  it('is read in one arm of a choice, in a loop', () => {
    const loop = (call) => `s = ""\nfor i = 0 to 1\n    s := s + (bar_index % 2 == 0 ? "-NA-" : ${call})\nplot(str.length(s))`
    sameAs(`dt(val, format = "dd-MM-yy") => str.format_time(val, format, "UTC")\n${loop('dt(time)')}`, loop('str.format_time(time, "dd-MM-yy", "UTC")'))
  })
})

describe('a requested value built in a block that also keeps drawings', () => {
  const HEAD = 'var array<line> F = array.new<line>()\nvar float s = na\n'
  const PLAIN = 'var float s = na\nif close > open\n    s := close - open\nplot(request.security(syminfo.tickerid, "W", s[1]))'
  const Z = 'line z = line.new(bar_index, close, bar_index - 1, open)'
  it.each([
    ['by itself', '', `    ${Z}\n    F.push(z)\n    if F.size() > 5\n        line o = F.shift()\n        line.delete(o)\n`],
    ['through a function', 'keep(line l) =>\n    array.push(F, l)\n    if array.size(F) > 5\n        line o = array.shift(F)\n        if not na(o)\n            line.delete(o)\n',
      `    if bar_index > 0\n        ${Z}\n        keep(z)\n`],
  ])('is the number alone: %s', (_, def, lines) => {
    sameAs(`${HEAD}${def}if close > open\n${lines}    s := close - open\nplot(request.security(syminfo.tickerid, "W", s[1]))`, PLAIN)
    sameAs(`${HEAD}${def}if close > open\n${lines}    s := close - open\nf(string tf) => request.security(syminfo.tickerid, tf, s[1])\nplot(f("W"))`, PLAIN)
  })
  it('keeps the list of numbers pushed beside the drawing', () => {
    const body = (extra) => `${extra ? HEAD : 'var float s = na\n'}var array<float> P = array.new<float>()\nif close > open\n${extra ? `    ${Z}\n    F.push(z)\n` : ''}    P.push(close)\n    s := P.sum()\nplot(request.security(syminfo.tickerid, "W", s))`
    sameAs(body(true), body(false))
  })
  it.each([
    ['asks how many drawings there are', '', '    F.push(line.new(bar_index, close, bar_index - 1, open))\n    s := F.size()\n'],
    ['asks through a function', 'n() => F.size()\n', '    F.push(line.new(bar_index, close, bar_index - 1, open))\n    s := n()\n'],
    ['keeps a drawing with a function that keeps a number too', 'var array<float> P = array.new<float>()\nkeep(line l) =>\n    F.push(l)\n    P.push(close)\n',
      '    keep(line.new(bar_index, close, bar_index - 1, open))\n    s := P.size()\n'],
  ])('is refused where it %s', (_, def, lines) => {
    const r = run(`${HEAD}${def}if close > open\n${lines}plot(request.security(syminfo.tickerid, "W", s))`)
    expect(r.ok).toBe(false)
  })
})

describe('a length that moves, inside a requested value', () => {
  const CALLS = ['ta.pivothigh(high, n, n)', 'ta.pivotlow(low, n, n)', 'ta.stoch(close, high, low, n)', 'ta.cci(close, n)', 'ta.percentrank(close, n)',
    'ta.vwma(close, n)', 'ta.linreg(close, n, 0)', 'ta.change(close, n)', 'ta.mom(close, n)', 'ta.roc(close, n)', 'ta.percentile_linear_interpolation(close, n, 40)',
    'ta.percentile_nearest_rank(close, n, 40)', 'ta.cog(close, n)', 'ta.range(close, n)', 'ta.alma(close, n, 0.85, 6)', 'ta.rising(close, n) ? 1 : 0', 'ta.falling(close, n) ? 1 : 0']
  const W = (e) => `plot(request.security(syminfo.tickerid, "W", ${e}))`
  it.each(CALLS)('%s', (call) => {
    // the chart's own bars asked for by name, a length each bar gives; then the week's, a length no bar changes though nothing says so
    const own = `n = close > open ? 3 : 2\nplot(request.security(syminfo.tickerid, timeframe.period, ${call}))`
    const [a, b] = [plotsOf(own)[0], plotsOf(`n = close > open ? 3 : 2\nplot(${call})`)[0]]
    close(a, b)
    close(plotsOf(`n = close > 0 ? 2 : 5\n${W(call)}`)[0], plotsOf(W(call.replace(/\bn\b/g, '2')))[0])
  })
  it('of a value the script keeps itself', () => {
    sameAs('int n = math.max(int(close / 100000), 1)\nn := math.min(n, 1)\np = ta.pivothigh(high, n, n)\nvar float s = na\nif not na(p)\n    s := p\n' + W('s'),
      'p = ta.pivothigh(high, 1, 1)\nvar float s = na\nif not na(p)\n    s := p\n' + W('s'))
  })
})

describe("a library's function written twice, by its number of parameters", () => {
  const ONE = 'export g(float[] p, int len, int hl, int trend) =>\n    x = array.get(p, 0) * len + hl + trend\n    x\nexport g(float[] p, int first, int last) =>\n    x = array.get(p, 0) + first + last\n    x\n'
  const put = (name, source) => registerPineLibrary(fixtureLibrary({ path: `tester/${name}/1`, author: 'tester', name, version: 1, licence: 'MPL-2.0',
    source: `// This Pine Script code is subject to the terms of the Mozilla Public License 2.0 at https://mozilla.org/MPL/2.0/\n//@version=6\nlibrary("${name}")\n${source}` }))
  beforeEach(() => {
    clearPineLibraries()
    put('two', ONE)
    put('over', 'import tester/two/1 as t\nexport h(float[] p, int n) => t.g(p, n, 2) * 10 + t.g(p, n, 2, 3)\n')
  })
  afterEach(clearPineLibraries)
  const A = 'array<float> a = array.from(close, open)\n'
  it('is the one a call of the script hands as many arguments', () => {
    sameAs(`import tester/two/1 as t\n${A}plot(t.g(a, 1, 2))\nplot(t.g(a, 4, 2, 3))\nf(float[] p, int k) =>\n    n = p.size()\n    z = t.g(p, k, n)\n    z\nplot(f(a, 7))`,
      'plot(close + 3)\nplot(close * 4 + 5)\nplot(close + 9)')
  })
  it('and a call of another library', () => {
    sameAs(`import tester/over/1 as o\n${A}plot(o.h(a, 3))`, 'plot((close + 5) * 10 + close * 3 + 5)')
  })
})

describe('written another way', () => {
  it('a line that goes on with a member of what stands above it', () => {
    const T = 'type T\n    float p = 1.0\nmethod up(T t, float k) =>\n    t.p := t.p * k\n    t\n'
    sameAs(`${T}x = T.new(close)\n     .up(4)\n     .up(0.5)\ny = x\n     .up(3)\nz = (x\n    .p) + 1\nplot(z)`, 'plot(close * 6 + 1)')
  })
  it.each([['at the margin', 'x = close\n.foo\nplot(x)'], ['at the edge of a block', 'type T\n    float p = 1.0\nq = T.new(close)\nx = 0.0\nif close > open\n    x := q\n    .p\nplot(x)']])('is refused %s', (_, body) => {
    expect(run(body).ok).toBe(false)
  })
  it('an offset put together of numbers, and the whole day as a session', () => {
    sameAs('plot(ta.linreg(close, 5, 0 + 1))', 'plot(ta.linreg(close, 5, 1))')
    sameAs('plot(na(time(timeframe.period, "24x7")) ? 0 : close)', 'plot(close)')
  })
  it('the factor of a Supertrend, worked out from a setting', () => {
    const of = (f) => `[a, b] = ta.supertrend(${f}, 10)\nplot(a)\nplot(b)`
    sameAs(`k = input.float(3.0)\n${of('k + 0.5')}`, of('3.5'))
  })
  it('a percentile over a thousand bars', () => {
    const LONG = walk(11, 1100)
    const [r, w] = ['ta.percentile_nearest_rank(d, 1000, 100)', 'ta.highest(d, 1000)'].map((e) => paste(`//@version=6\nindicator("a")\nd = close - open\nplot(${e})\n`, { bars: LONG }))
    expect(r.ok, r.reason).toBe(true)
    close(Array.from(r.plots[0]).slice(-100), Array.from(w.plots[0]).slice(-100))
    expect(Number.isFinite(r.plots[0][1099])).toBe(true)
  })
})

describe('a block that hands on a record, a list or a field', () => {
  const C = 'type C\n    float d\n    float o = 1.0\n'
  it.each([
    ['a switch into a field', `${C}var c = C.new(0)\nc.d := switch\n    close > open => high\n    => low\nplot(c.d)`, 'plot(close > open ? high : low)'],
    ['an if chain into a field', `${C}f(C c) =>\n    c.d := if close > open\n        high\n    else if close < open\n        low\n    else\n        open\n    c\nx = f(C.new(0))\nplot(x.d)`, 'plot(close > open ? high : close < open ? low : open)'],
    ['arms that write fields under a name nothing reads', `${C}var c = C.new(0)\nf(i) =>\n    r = switch i\n        0 => c.d := high, c.o := low\n        1 => c.d := low, c.o := high\nf(close > open ? 1 : 0)\nplot(c.d * 1000 + c.o)`, 'plot(close > open ? low * 1000 + high : high * 1000 + low)'],
    ['two records out of a switch', `${C}[a, b] = switch\n    close > open => [C.new(high), C.new(low)]\n    => [C.new(low), C.new(high)]\nif volume > 0\n    a := C.new(a.d + 1)\nplot(a.d * 1000 + b.d)`, 'plot((close > open ? high + 1 : low + 1) * 1000 + (close > open ? low : high))'],
    ['a list out of an if', '[a, n] = if close > open\n    [array.from(close), 1]\nelse\n    [array.from(open, high), 2]\nplot(a.size() * 1000 + a.get(0))', 'plot(close > open ? 1000 + close : 2000 + open)'],
    ['a list of a type not made yet', `${C}C[] s = na\nif close > open\n    s := array.from(C.new(close), C.new(open))\nfloat k = low\nif close > open\n    if s.size() > 1\n        k := high\nplot(k)`, 'plot(close > open ? high : low)'],
    ['nz of a colour compared', 'g = #2DD204\nr = #D2042D\nc = close > open ? g : r\nplot(c == g and nz(c[1]) == r ? high : low)', 'u = close > open\nplot(bar_index > 0 and u and not u[1] ? high : low)'],
  ])('%s', (_, body, twin) => sameAs(body, twin))
  it('a loop whose bound asks a plain helper goes on while the body draws', () => {
    sameAs('row(float p, float b) =>\n    int(math.round(math.max(math.sign(p - b) + 1, 1)))\nvar ks = array.new_float()\nvar l = label.new(0, 1)\nfor i = 0 to row(close, open)\n    label.set_y(l, i)\n    ks.push(i)\nplot(ks.size())', 'plot(ta.cum(close > open ? 3 : 2))')
  })
  it('a loop whose bound asks a helper that reads a drawing is refused', () => {
    expect(run('var l = label.new(0, 1)\nn() => int(label.get_y(l))\nk = 0\nfor i = 0 to n()\n    label.set_y(l, 2)\n    k += 1\nplot(k)').ok).toBe(false)
  })
})

describe('helpers and names a request goes through', () => {
  it('a length a helper works out, under a name', () => {
    const g = (inside) => `g() =>\n    float p = na\n    p := na(p[1]) ? 5 : 0.4 * 9 + 0.6 * p[1]\n    int(math.round(p))\nst() =>\n${inside}\nplot(request.security(syminfo.tickerid, "W", st()))`
    sameAs(g('    n = g()\n    ta.sma(close, n)'), g('    int n = 1\n    n := g()\n    ta.sma(close, n)'))
  })
  it('a past counted by a list of a record the script holds, read in a function', () => {
    const T = 'type Z\n    int[] x\nvar z = Z.new(array.new_int(5, 2))\nm = math.max(close, open)\n'
    sameAs(`${T}f() =>\n    float r = 0\n    if close > open\n        D = z.x.get(1)\n        r := m[D]\n    r\ng = f()\nplot(bar_index < 5 ? 0 : g)`, 'plot(bar_index < 5 ? 0 : close > open ? math.max(close, open)[2] : 0)')
  })
  it('the chart\'s own symbol kept in a `var`, asked in a request and in a function\'s', () => {
    const at = (t) => `${t} = syminfo.tickerid\nf(s, r, x) => request.security(s, r, x[barstate.isrealtime ? 1 : 0])\no = request.security(t, "W", open)\nplot(o + f(t, "W", high))`
    sameAs(at('var string t'), at('t'))
  })
  it('an `if` with no `else` that hands on another helper\'s values, a request each call has its own of', () => {
    const G = 'g(simple string t, simple int n) =>\n    [c, d] = request.security(syminfo.tickerid, t, [ta.sma(close, n), open])\n    [c, d]\n'
    const uses = '[c, d] = w(close > open, "W", 3)\n[e, h] = w(close < open, "M", 2)\nplot(nz(c) + nz(e))\nplot(nz(d) + nz(h))'
    sameAs(`${G}w(b, t, n) =>\n    if b\n        g(t, n)\n${uses}`, `${G}w(b, t, n) =>\n    [x, y] = g(t, n)\n    [b ? x : na, b ? y : na]\n${uses}`)
  })
  it('a parameter called what the script calls the value it is handed', () => {
    const at = (n) => `gs(x) => x == "a" ? hlc3 : close\nf(sym, src) =>\n    r = request.security(sym, "W", src)\n    r + 1\n${n} = gs("a")\nplot(f(syminfo.tickerid, ${n}) + ${n})`
    sameAs(at('src'), at('q'))
  })
  it('the past of a field of a record made on each bar', () => {
    const B = 'type B\n    float c = close\n    float v = volume\n'
    sameAs(`${B}B b = B.new()\nn = nz(b.v)\nf() =>\n    u = 0.\n    if b.c > nz(b.c[1])\n        u += n\n    u\nplot(request.security(syminfo.tickerid, "W", f()))`,
      'f() =>\n    u = 0.\n    if close > nz(close[1])\n        u += volume\n    u\nplot(request.security(syminfo.tickerid, "W", f()))')
    expect(run(`${B}var b = B.new()\nplot(request.security(syminfo.tickerid, "W", b.c[1]))`).ok).toBe(false)
  })
  it('a percent rank under a name that one arm of a choice reads', () => {
    const at = (v) => `f() =>\n    p = ta.percentrank(close, 5)\n    q = ${v}\n    int n = 0\n    n := q >= 40 ? nz(n[1]) + 1 : 0\n    n * 100 + nz(q)\nplot(request.security(syminfo.tickerid, "W", f()))`
    sameAs(at('close > 0 ? p : na'), at('p'))
  })
  it('⛔ a parameter named like a setting is never the setting, for the timeframe it picks', () => {
    const at = (n) => run(`u = input.bool(false)\nh(bool ${n}) =>\n    tf = ${n} ? "M" : "W"\n    request.security(syminfo.tickerid, tf, close)\nplot(h(close > open))`)
    expect(at('k').ok).toBe(true)
    const r = at('u')
    if (r.ok) expect(Array.from(r.plots[0])).toEqual(Array.from(at('k').plots[0]))
    else expect(r.reason).toMatch(/timeframe argument `tf`|timeframe `tf` is not settled/)
  })
  it('a line inside an open bracket goes on at the margin, in a block too', () => {
    sameAs('f() =>\n    x = math.max(close,\nopen)\n    x + 1\nplot(f())', 'plot(math.max(close, open) + 1)')
  })
  it('a list of values that nothing reads is left out: a guard at the top of a function', () => {
    const at = (g) => `f(a, b) =>\n${g}    d = b - a\n    [d, d * 2]\n[p, q] = f(close[1], close)\nif close > open\n    [close, open]\nplot(p + q)`
    expect(plotsOf(`array<int> n = array.new<int>()\nn.push(1)\n${at('    if na(a)\n        [na, na]\n')}\nplot(n.size())`, 5)[0]).toEqual(plotsOf('d = close - close[1]\nplot(d + d * 2)', 5)[0])
  })
  it('the first bar of another symbol is the first one its request reads, where a `var` of its lines starts', () => {
    const at = (v) => {
      const src = `//@version=6\nindicator("a")\nplot(request.security("MSFT", "W", ${v} ? 1 : 0))`
      expect(buildRuntimeIr(src, { bars: BARS, inputs: {}, symbolAtBind: true }).refusal || null).toBe(null)
      const r = paste(src, { bars: BARS, supply: { MSFT: walk(3, 260) } })
      expect(r.ok, r.reason).toBe(true)
      return Array.from(r.plots[0])
    }
    // (which bar was that symbol's first is not known from the bars held here, so both are left blank alike)
    expect(at('barstate.isfirst')).toEqual(at('ta.cum(1) == 1'))
  })
  it.each([['vwma', 'vwma(close, 3)'], ['mom', 'mom(close, 3)'], ['roc', 'roc(close, 3)'], ['change', 'change(close, 3)']])(
    'a v3 window chosen by the chart\'s kind is read once: %s', (_, call) => {
      expect(plotsOf(`n = isintraday ? 5 : 3\nplot(${call.replace('3', 'n')})`, 3)[0]).toEqual(plotsOf(`plot(${call})`, 3)[0])
    })
  it('an empty timeframe is the chart\'s own, and may choose which bars a request reads', () => {
    sameAs('var n = 0\nn += 1\ntf = str.tostring(math.ceil(timeframe.in_seconds("") / 86400)) + "W"\nplot(request.security(syminfo.tickerid, tf, close) + n)',
      'var n = 0\nn += 1\nplot(request.security(syminfo.tickerid, "W", close) + n)', 5)
    expect(plotsOf('n = 0\nn := nz(n[1]) + 1\nplot(timeframe.in_seconds("") + n)', 5)[0].slice(-1)).toEqual([86400 + 260])
  })
  describe('which bars a request reads, worked out by the script', () => {
    const W = 'plot(request.security(syminfo.tickerid, "W", close))'
    it.each([
      ['a name of the function that asks, given from what it is handed', 'g(simple int n) =>\n    tf = str.tostring(n) + "W"\n    request.security(syminfo.tickerid, tf, close)\nplot(g(1))'],
      ['kept there, by a helper, through `timeframe.from_seconds`', 'ts(simple int n) =>\n    var int s = math.max(60, timeframe.in_seconds(timeframe.period) * n)\n    timeframe.from_seconds(s)\ng(simple int n) =>\n    var string tf = ts(n)\n    request.security(syminfo.tickerid, tf, close)\nplot(g(7))'],
      ['a kept name, given on the first bar', 'rl = input.bool(false)\ng(t) =>\n    request.security(syminfo.tickerid, t, close)\nvar string tf = na\nif barstate.isfirst or rl\n    tf := "W"\nplot(g(tf))'],
      ['a loop over lengths, two hours among them', 'f(n) =>\n    r = "M"\n    for t in array.from("30", "120", "D")\n        if timeframe.in_seconds(t) / 3600 == n\n            r := "W"\n            break\n    r\nplot(request.security(syminfo.tickerid, f(2), close))'],
    ])('%s', (_, src) => {
      sameAs(src, W)
      // (and a LIST at a timeframe worked out so, an hour as no list is read above the chart: the bar-by-bar run has to know it before the first bar)
      const list = src.replace('request.security(', 'request.security_lower_tf(').replace(/plot\((.*)\)$/, 'v = $1\nplot(v.size())').replaceAll('"W"', '"60"').replace('timeframe.in_seconds(timeframe.period) * n', '3600')
      vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1')
      const built = buildRuntimeIr(`//@version=6\nindicator("a")\n${list}`, { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' } })
      expect(built.ok, JSON.stringify(built.refusal || null)).toBe(true)
    })
    it('a kept name the bars go on changing is not one', () => {
      const src = 'var string tf = na\nif barstate.isfirst\n    tf := "W"\nif close > open\n    tf := "M"\nplot(request.security_lower_tf(syminfo.tickerid, tf, close).size())'
      expect(buildRuntimeIr(`//@version=5\nindicator("a")\n${src}`, { bars: BARS, inputs: {} }).ok).toBe(false)
    })
  })
  it.each([
    ['a `switch`', '    switch p\n        "V" => volume\n        => close'],
    ['an `if` chain, under lines of its own', '    x = high * 2\n    if p == "V"\n        volume\n    else if close > open\n        x\n    else\n        close'],
  ])('a helper that ends in %s is run on the requested bars through another function', (_, body) => {
    const at = (p) => `pick(string p) =>\n${body}\ntick(simple string p) =>\n    request.security(syminfo.tickerid, "W", pick(p))\npt = input.string("${p}")\nplot(tick(pt))`
    sameAs(at('V'), 'plot(request.security(syminfo.tickerid, "W", volume))')
    // ⛔ the page reaches those numbers by a road of its own: the bar-by-bar run, which a script that keeps anything needs, is asked too
    const built = buildRuntimeIr(`//@version=6\nindicator("a")\n${at('V')}`, { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' } })
    expect(built.ok, JSON.stringify(built.refusal || null)).toBe(true)
    sameAs(at('C'), body.includes('high') ? 'plot(request.security(syminfo.tickerid, "W", close > open ? high * 2 : close))' : 'plot(request.security(syminfo.tickerid, "W", close))')
  })
  it('an enum\'s member is fixed for a call, in the value of a list too', () => {
    const src = (v) => `enum PT\n    V = "V"\n    T = "T"\npick(PT p) =>\n    p == PT.V ? volume : close\ntick(simple PT p) =>\n    request.security_lower_tf(syminfo.tickerid, "60", pick(p))\n${v}\nplot(v.size())`
    vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1')
    for (const v of ['pt = input.enum(PT.V, "x")\nv = tick(pt)', 'v = tick(PT.T)']) {
      // (the hourly bars themselves are not in this harness: what is asked is that the call builds)
      const built = buildRuntimeIr(`//@version=6\nindicator("a")\n${src(v)}`, { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' } })
      expect(built.ok, JSON.stringify(built.refusal || null)).toBe(true)
    }
  })
  it('`while` is a name before Pine 4, and the statement from Pine 4 on', () => {
    expect(plotsOf('f(x, while) => while ? x : na\nplot(f(close, close > open))', 3)[0]).toEqual(plotsOf('plot(close > open ? close : na)', 3)[0])
    expect(plotsOf('s = 0\nwhile s < 3\n    s := s + 1\nplot(s)', 5)[0].slice(-1)).toEqual([3])
  })
  it('the `else` of `[a, b] = if …` is read as the line it belongs to is: at the top, in a function, in a chain', () => {
    const want = 'plot(close > open ? close : open)\nplot(close > open ? 1 : low > low[1] ? 2 : 3)'
    const arms = (i) => `if close > open\n${i}    [close, 1]\n${i}else if low > low[1]\n${i}    [open, 2]\n${i}else\n${i}    [open, 3]`
    sameAs(`[a, b] = ${arms('')}\nplot(a)\nplot(b)`, want)
    sameAs(`f() =>\n    [a, b] = ${arms('    ')}\n    [a, b]\n[p, q] = f()\nplot(p)\nplot(q)`, want)
    sameAs(`f() =>\n    ${arms('    ')}\n[p, q] = f()\nplot(p)\nplot(q)`, want)
  })
  it.each([
    ['its last finished pass', 'for i = 0 to 5\n        if i == 3\n            break\n        s += close[i]\n        [s, i]', 's := close + close[1] + close[2]', '2'],
    ['under an `if` with no `else`', 'if close > open\n        for i = 0 to 1\n            s += close[i]\n            [s, i]', 's := close > open ? close + close[1] : na', 'close > open ? 1 : na'],
    ['a pass that ends in an `if` not taken', 'for i = 0 to 1\n        s += close[i]\n        if i == 0 or close > open\n            [s, i]', 's := close > open ? close + close[1] : na', 'close > open ? 1 : na'],
  ])('a function that ends in a loop handing back two values: %s', (_, loop, s1, i1) => {
    sameAs(`f() =>\n    s = 0.0\n    ${loop}\n[p, q] = f()\nplot(p)\nplot(q)`, `f() =>\n    s = 0.0\n    ${s1}\n    s\nplot(f())\nplot(${i1})`)
  })
  it('and one of the two a record', () => {
    sameAs('type R\n    float a\nf() =>\n    s = 0.0\n    r = R.new(high)\n    for i = 0 to 1\n        s += close[i]\n        [s, r]\n[p, q] = f()\nplot(p)\nplot(q.a)', 'plot(close + close[1])\nplot(high)')
  })
  it('a parameter whose default is one of the script\'s own choices, or a session', () => {
    sameAs('enum E\n    one\n    two\nf(float a, E k = E.two) =>\n    k == E.two ? a : a * 2\nplot(f(close))\nplot(f(close, E.one))', 'plot(close)\nplot(close * 2)')
    sameAs('f(float a, string s = session.regular) =>\n    na(time(timeframe.period, s)) ? 0 : a\nplot(f(close))', 'plot(na(time(timeframe.period, session.regular)) ? 0 : close)')
  })
  const O = 'type O\n    line l\n    float t = na\n'
  const MADE = 'O.new(l = line.new(bar_index, high, bar_index + 1, high), t = high)'
  it('a record chosen by `?:` that makes its own drawing, written over a name', () => {
    sameAs(`${O}var O o = O.new()\no := close > open ? ${MADE} : o\nplot(o.t)`, 'plot(ta.valuewhen(close > open, high, 0))')
  })
  it('the same, the choice of a new name', () => {
    sameAs(`${O}x = close > open ? ${MADE} : O.new(t = low)\nplot(x.t)`, 'plot(close > open ? high : low)')
    // ⛔ and it is a build of its own, not only the page's
    expect(buildRuntimeIr(`//@version=6\nindicator("a")\n${O}x = close > open ? ${MADE} : O.new(t = low)\nplot(x.t)`, { objectsInRun: true, symbolAtBind: true, pane: true, bars: [] }).ok).toBe(true)
  })
  it('a message pattern the run chooses, or puts together', () => {
    const len = (e) => `plot(str.length(${e}) + close)`
    sameAs(len('str.format(close > open ? "{0}--" : "-{0}", "x")'), 'plot((close > open ? 3 : 2) + close)')
    sameAs(`fmt(float v, int d = 2) => str.format("{0,number,0." + str.tostring(d) + "}x", v)\n${len('fmt(close)')}`, len('str.format("{0,number,0.2}x", close)'))
  })
  it('a colour setting compared with a colour', () => {
    sameAs('c = input.color(#D1D4DC, "t")\nplot(c == #D1D4DC ? close : open, color = c)', 'plot(close)')
  })
  it('an old study names its symbol by a setting', () => {
    for (const head of ['', '//@version=2\n', '//@version=3\n']) {
      const src = `${head}study("a")\ns = input(defval="SPY", title="Symbol", type=symbol)\nplot(security(s, period, close))`
      const r = buildRuntimeIr(src, { symbolAtBind: true, pane: true, bars: [] })
      expect(r.ok, r.refusal && r.refusal.message).toBe(true)
    }
  })
  it('an arm the symbol\'s type leaves out keeps nothing', () => {
    const src = '//@version=6\nindicator("a")\ns = syminfo.type == "futures" ? close > open and na(close)[1] : open > close\nplot(s ? 1 : 0)'
    const r = buildRuntimeIr(src, { symbolAtBind: true, pane: true, bars: [] })
    expect(r.ok, r.refusal && r.refusal.message).toBe(true)
  })
  // ENGINE 160 — a built-in kept under a name, its past asked of another timeframe: versions 1 to 3 step it as version 4 does
  it.each([['cci', 'close, 5'], ['tsi', 'close, 5, 10'], ['cmo', 'close, 5'], ['swma', 'close'], ['mfi', 'hlc3, 5'], ['cog', 'close, 5'],
    ['bbw', 'close, 5, 2'], ['percentrank', 'close, 5']])('an old study asks the past of a named `%s`', (name, args) => {
    const body = (id, ahead, k) => `t = ${name}(${args})\nplot(security(${id}, "W", t${k}${ahead}))`
    const of = (version, text) => {
      const src = `${version > 1 ? `//@version=${version}\n` : ''}study("a")\n${text}\n`
      // (the build itself: the page's own road answers some of these too)
      const ir = buildRuntimeIr(src, { symbolAtBind: true, pane: true, bars: [] })
      expect(ir.ok, `version ${version}: ${ir.refusal && ir.refusal.message}`).toBe(true)
      const cols = computeRuntimeColumns({ id: 'old', compute: { fn: 'old', source: src, outputs: { v: 0 } } }, BARS,
        { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'AAPL', exchange: 'NASDAQ', tickerid: 'NASDAQ:AAPL' } }, { now: () => 0 })
      return Array.from(cols.v)
    }
    for (const k of ['[1]', '']) {
      for (const way of ['on', 'off']) {
        const ahead = `, lookahead=barmerge.lookahead_${way}`
        const want = of(4, body('syminfo.tickerid', ahead, k))
        expect(new Set(want.filter(Number.isFinite)).size, 'a plot that moves').toBeGreaterThan(5)
        // (the page's own arithmetic, another implementation of the same line)
        const page = paste(`//@version=4\nstudy("a")\n${body('syminfo.tickerid', ahead, k)}\n`, { bars: BARS })
        expect(page.ok, page.reason).toBe(true)
        close(want, Array.from(page.plots[0]))
        for (const v of [2, 3]) close(of(v, body('tickerid', ahead, k)), want)
        if (way === 'on') close(of(1, body('tickerid', '', k)), want)
      }
    }
  })
  // ENGINE 160 — a function whose request reads a line built from what the call handed in: the same as the function written out
  const engineOf = (src, n = 1) => {
    const ir = buildRuntimeIr(src, { symbolAtBind: true, pane: true, bars: [] })
    expect(ir.ok, ir.refusal && ir.refusal.message).toBe(true)
    const outputs = Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${i}`, i]))
    const cols = computeRuntimeColumns({ id: 'own', compute: { fn: 'own', source: src, outputs } }, BARS,
      { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'AAPL', exchange: 'NASDAQ', tickerid: 'NASDAQ:AAPL' } }, { now: () => 0 })
    return Object.keys(outputs).map((k) => Array.from(cols[k]))
  }
  const HANDED = [
    ['a source setting', 's = input(high)', 's'],
    ['a choice made on each bar', 's = close > open ? high : close', 's'],
    ['a sum', 's = 0', 'high + low'],
    ['an average', 's = ta.sma(close, 3)', 's'],
    ['a value the script changes', 's = close\ns := close > open ? high : nz(s[1])', 's'],
    ['a value kept in a `var`, written in a block', 'var s = 0.0\nif close > open\n    s := high', 's + 1'],
  ]
  it.each(HANDED)('a helper\'s requested value built from %s', (_, lines, arg) => {
    const ask = (h, ahead) => `request.security(syminfo.tickerid, "W", ${h}[1]${ahead})`
    for (const ahead of ['', ', lookahead=barmerge.lookahead_on']) {
      const head = `//@version=5\nindicator("a")\n${lines}\n`
      const got = engineOf(`${head}f(x, n) =>\n    h = ta.highest(x, n)\n    ${ask('h', ahead)}\nplot(f(${arg}, 5))\nplot(f(close, 3))\n`, 2)
      const out = `${head}a = ta.highest(${arg}, 5)\nb = ta.highest(close, 3)\nplot(${ask('a', ahead)})\nplot(${ask('b', ahead)})\n`
      const want = engineOf(out, 2)
      got.forEach((g, i) => close(g, want[i]))
      expect(new Set(want[0].filter(Number.isFinite)).size, 'a plot that moves').toBeGreaterThan(10)
      const page = paste(out, { bars: BARS })
      if (page.ok) page.plots.forEach((q, i) => close(got[i], q))
    }
  })
  it('⛔ a name of the script\'s and of the function\'s, and one the function reads by itself, stay refused', () => {
    const S = '//@version=5\nindicator("a")\nh = close\nh := close > open ? high : nz(h[1])\n'
    const refused = (src) => buildRuntimeIr(src, { symbolAtBind: true, pane: true, bars: [] })
    for (const src of [`${S}f(x, n) =>\n    h = ta.highest(x, n)\n    request.security(syminfo.tickerid, "W", h[1])\nplot(f(h, 5))`,
      `${S}f(n) =>\n    k = ta.highest(h, n)\n    request.security(syminfo.tickerid, "W", k[1])\nplot(f(5))`]) {
      const r = refused(src)
      expect(r.ok).toBe(false)
      expect(r.refusal.message).toMatch(/data request whose argument is a mutable value/)
    }
  })
  // ENGINE 160 — a helper that asks another timeframe for a list the script built, and changes others beside it
  const KEPT = `type B
    float h
    int t
type R
    float p
    int at
var L = array.new<B>()
var K = array.new<R>()
var M = array.new<R>()
L.unshift(B.new(high, bar_index))
if close > open
    K.unshift(R.new(L.get(0).h, L.get(0).t))
look(B[] l, v) =>
    int t = na
    for b in l
        if b.h >= v
            t := b.t
            break
    t
`
  it('a helper asks for the script\'s list, and only looks up in another it was handed', () => {
    const asks = (tf) => `request.security(syminfo.tickerid, ${tf}, K)`
    const src = (body) => `//@version=6\nindicator("a")\n${KEPT}${body}\nplot(M.size() > 0 ? M.get(0).p : na)\nplot(M.size() > 0 ? M.get(0).at : na)\n`
    const steps = (pad) => ['if not na(x) and x.size() > 0', '    n = R.new(x.get(0).p, 0)', '    g(n)', '    M.unshift(n)'].map((l) => pad + l).join('\n')
    const g = 'g(R r) =>\n    r.at := look(L, r.p)\n    true\n'
    const got = engineOf(src(`${g}f(tf) =>\n    x = ${asks('tf')}\n${steps('    ')}\n    true\nf("W")`), 2)
    const want = engineOf(src(`${g}x = ${asks('"W"')}\n${steps('')}`), 2)
    got.forEach((v, i) => close(v, want[i]))
    expect(new Set(got[0].filter(Number.isFinite)).size, 'a plot that moves').toBeGreaterThan(10)
    // the newest record of the week's own run: the high of the last week that rose, once it had begun
    const plain = engineOf('//@version=6\nindicator("a")\nw = request.security(syminfo.tickerid, "W", ta.valuewhen(close > open, high, 0))\nplot(w)\n')
    close(got[0], plain[0])
  })
  it('a helper that looks back at nothing may be called in a loop that builds the value', () => {
    const body = (m) => `//@version=6\nindicator("a")\n${m}s = 0.0\nfor i = 0 to 2\n    s += ${m ? 'mid(close, i)' : '(close + i) / 2'}\nplot(request.security(syminfo.tickerid, "W", s))\n`
    close(engineOf(body('mid(a, b) => (a + b) / 2\n'))[0], engineOf(body(''))[0])
    const r = buildRuntimeIr(body('mid(a, b) => ta.sma(a, 3) + b\n'), { symbolAtBind: true, pane: true, bars: [] })
    expect(r.ok).toBe(false)
    expect(r.refusal.message).toMatch(/looks back inside a loop/)
  })
  it('⛔ a function that changes the list, or hands one of its records out, keeps the refusal', () => {
    const ask = 'f(tf) =>\n    x = request.security(syminfo.tickerid, tf, L)\n    x\ny = f("W")\nplot(y.size() > 0 ? y.get(0).h : na)\n'
    for (const lines of ['g(v) =>\n    L.unshift(B.new(v, 0))\n    true\ng(high)\n', 'pick(B[] l) =>\n    b = l.get(0)\n    b\ng(v) =>\n    b = pick(L)\n    b.h := v\n    true\ng(1)\n']) {
      const r = buildRuntimeIr(`//@version=6\nindicator("a")\n${KEPT}${lines}${ask}`, { symbolAtBind: true, pane: true, bars: [] })
      expect(r.ok).toBe(false)
    }
  })
  it('and one of them that may be a yes or no keeps the refusal', () => {
    const r = run('g(simple string t) =>\n    [c, d] = request.security(syminfo.tickerid, t, [close, close > open])\n    [c, d]\nw(b) =>\n    if b\n        g("W")\n[c, d] = w(close > open)\nplot(c)\nplot(d == false ? 1 : 0)')
    expect(r.ok && r.plots[1].some((x) => x === 1)).not.toBe(null)
  })
})
