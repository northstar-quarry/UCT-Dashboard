// ⭐⭐ ENGINE 154 — A SCRIPT THAT IMPORTS A LIBRARY HANDS A REQUEST A RUNNING VALUE, and the true range is read on the requested bars.
//
// ⚰️ Every such script was refused: the lines that build the value are run on the requested bars (`requestSlice`), and each line was asked
// for a whole-numbered place in the script. A library's lines stand between two of the script's own tokens (418.02). TradingView's own
// Volatility Stop MTF is one. `ta.tr(true)` was refused in any request, a call the name `ta.tr` was not.
// Each pair below is one value written two ways, or by hand: one number on every bar.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixtureLibrary } from '../../ast/__tests__/libraryFixture.js'
import { clearPineLibraries, registerPineLibrary } from '../../ast/pineLibraryStore.js'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

const LIB = `// This Pine Script code is subject to the terms of the Mozilla Public License 2.0 at https://mozilla.org/MPL/2.0/
//@version=5
library("keeplib")
export unasked(float x) =>
    var float a = 0.0
    a := math.max(a, x)
    a
export trail(float src, simple int len) =>
    float back = nz(ta.atr(len) * 0.4, ta.tr(true))
    var bool up = true
    var float top = src
    var float stop = 0.0
    top := math.max(top, src)
    stop := nz(up ? math.max(stop, top - back) : math.min(stop, top + back), src)
    up := src - stop >= 0.0
    if up != up[1]
        top := src
        stop := up ? top - back : top + back
    [stop, up]
`
const PASTED = LIB.split('\n').slice(3).join('\n').replace(/^export /gm, '')
const ROWS = (() => {
  let seed = 5
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const out = []
  let p = 100
  for (let d = new Date(Date.UTC(2024, 0, 1, 14, 30)); out.length < 320; d = new Date(+d + 86400000)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const o = p + (rnd() - 0.5) * 3, c = o + (rnd() - 0.5) * 6
    out.push({ t: +d / 1000, o, h: Math.max(o, c) + rnd() * 2, l: Math.min(o, c) - rnd() * 2, c, v: 1000 })
    p = c
  }
  return out
})()
const cols = (body, n) => {
  const out = computeRuntimeColumns({ id: 'h', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:h', source: `//@version=5\nindicator("t")\n${body}`,
    outputs: Object.fromEntries(Array.from({ length: n }, (_, k) => [`p${k}`, k])) } }, ROWS, { tf: 'D', newestBarIsForming: false, historyFromListing: true,
    symbol: { ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' }, secondary: new Map(), exchangeOf: () => null })
  return Array.from({ length: n }, (_, k) => Array.from(out[`p${k}`]))
}
const W = (x) => `request.security(syminfo.tickerid, "W", ${x})`

beforeEach(() => { expect(registerPineLibrary(fixtureLibrary({ path: 'tester/keeplib/1', source: LIB, licence: 'MPL-2.0' }))).not.toBe(null) })
afterEach(clearPineLibraries)

describe('a running value handed to a request, in a script with an import', () => {
  const ASK = (call) => `[s, u] = ${call}(close, 5)\n[p, q] = ${W('[s[1], u[1]]')}\nplot(p)\nplot(q ? 1 : 0)\nplot(s)`
  it('⭐ the library\'s function is the same function pasted in, on every requested bar', () => {
    const lib = cols(`import tester/keeplib/1 as k\n${ASK('k.trail')}`, 3)
    const own = cols(`${PASTED}${ASK('trail')}`, 3)
    expect(lib).toEqual(own)
    expect(new Set(lib[0].filter(Number.isFinite)).size, 'NON-VACUITY: it moves').toBeGreaterThan(4)
    expect(new Set(lib[1]).size, 'and turns').toBe(2)
    expect(lib[0], 'CONTROL: not the chart\'s own bars').not.toEqual(lib[2])
  })
  it('⭐ a value of the script\'s own, beside an import it does not even use there', () => {
    const body = `var float t = 0.0\nt := t + close - open\nplot(${W('t')})`
    expect(cols(`import tester/keeplib/1 as k\nx = k.unasked(close)\n${body}`, 1)).toEqual(cols(body, 1))
  })
  it('⛔ only the lines above the request, the import\'s among them', () => {
    const body = (after) => `import tester/keeplib/1 as k\nvar float t = 0.0\nt := t + close\nplot(${W('t')})\n${after}`
    expect(cols(body('t := t + 1000.0'), 1)).toEqual(cols(body(''), 1))
  })
})

describe('the true range on the requested bars', () => {
  // the week's own bars, by hand
  const weeks = []
  for (const b of ROWS) {
    const w = Math.floor((b.t / 86400 + 3) / 7)
    const last = weeks[weeks.length - 1]
    if (last && last.w === w) Object.assign(last, { h: Math.max(last.h, b.h), l: Math.min(last.l, b.l), c: b.c, end: b.t })
    else weeks.push({ w, h: b.h, l: b.l, c: b.c, end: b.t })
  }
  const range = (first) => ROWS.map((b) => {
    const k = weeks.filter((x) => x.end <= b.t).length - 1
    if (k < 0) return NaN
    if (k === 0) return first ? weeks[0].h - weeks[0].l : NaN
    return Math.max(weeks[k].h - weeks[k].l, Math.abs(weeks[k].h - weeks[k - 1].c), Math.abs(weeks[k].l - weeks[k - 1].c))
  })
  const near = (got, want) => expect(got.map((x, i) => [i, x, want[i]]).filter(([, x, y]) => (Number.isNaN(y) ? !Number.isNaN(x) : !(Math.abs(x - y) < 1e-9))).slice(0, 3)).toEqual([])
  it.each([['ta.tr(true)', true], ['ta.tr(handle_na = true)', true], ['ta.tr(false)', false], ['ta.tr', false]])('⭐ `%s`', (x, first) => {
    const [direct, helper] = cols(`f() =>\n    a = ${x}\n    var float n = 0.0\n    n += 1\n    a\nplot(${W(x)})\nplot(${W('f()')})`, 2)
    near(direct, range(first))
    near(helper, range(first))
  })
  it('⛔ a test of each bar in its place is refused', () => {
    const b = buildRuntimeIr(`//@version=5\nindicator("t")\nplot(${W('ta.tr(close > open)')})`, { bars: ROWS, inputs: {}, tf: 'D', basePeriod: 'D', objectsInRun: true })
    expect(b.ok).toBe(false)
  })
})
