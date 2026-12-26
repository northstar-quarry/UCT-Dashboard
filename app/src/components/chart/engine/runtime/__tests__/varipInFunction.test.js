// ⭐⭐ ENGINE 154 — `varip` IN A FUNCTION'S BODY: one value for each place that calls it, kept from tick to tick.
//
// ⚰️ It was refused by name, and with it every script that imports PineCoders/Time and asks `secondsSince(...)`, TradingView's own Volatility
// Stop MTF among them. Pine: "varip" behaves as `var` on history, and is not rolled back between updates of the newest bar; a
// function's own is one per call written in the script. Each counter below is set beside the same counter at the top level.
import { beforeEach, describe, expect, it } from 'vitest'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers, runtimeRealtimeOf } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

const KEYS = ['a', 'b', 'c', 'd']
const doc = (body) => ({ id: 'rt-varip-fn', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:rt-varip-fn',
  outputs: Object.fromEntries(KEYS.slice(0, (body.match(/^plot\(/gm) || []).length).map((k, i) => [k, i])), source: `//@version=5\nindicator("t")\n${body}` } })
const mk = (n) => Array.from({ length: n }, (_, i) => { const c = 100 + 3 * Math.sin(i / 4) + i * 0.05; return { t: 1700000000 + i * 86400, o: c - 0.3, h: c + 1, l: c - 1, c, v: 1000 + i } })
const LIVE = { tf: 'D', newestBarIsForming: true, historyFromListing: true }
const run = (body, rows) => computeRuntimeColumns(doc(body), rows, LIVE, {})
const tick = (rows, dc) => { const l = rows[rows.length - 1]; const c = l.c + dc; return [...rows.slice(0, -1), { ...l, c, h: Math.max(l.h, c), l: Math.min(l.l, c) }] }
const open = (rows) => { const p = rows[rows.length - 1]; return [...rows, { t: p.t + 86400, o: p.c, h: p.c + 0.5, l: p.c - 0.5, c: p.c + 0.1, v: 500 }] }
/** A load, three ticks, the next bar, a tick: every column of every run. */
const life = (body) => {
  let rows = mk(40)
  const seen = [run(body, rows)]
  for (const step of [(r) => tick(r, 0.1), (r) => tick(r, 0.2), (r) => tick(r, 0.4), open, (r) => tick(r, 0.3)]) { rows = step(rows); seen.push(run(body, rows)) }
  return seen
}
const last = (o, k) => o[k][o[k].length - 1]
const why = (body, more = {}) => { const b = buildRuntimeIr(`//@version=5\nindicator("t")\n${body}`, { bars: mk(40), inputs: {}, tf: 'D', basePeriod: 'D', objectsInRun: true, realtimeLedger: true, ...more }); return b.ok ? null : b.refusal.message }

beforeEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

describe('`varip` holding a grid or a map that says what it holds (engine 155)', () => {
  it('counts every update, as a plain counter does', () => {
    const seen = life('varip m = matrix.new<float>(1, 2, 0.0)\nvarip p = map.new<string, int>()\nvarip int t = 0\nt += 1\nm.set(0, 1, m.get(0, 1) + 1)\np.put("n", nz(p.get("n")) + 1)\nplot(m.get(0, 1))\nplot(p.get("n"))\nplot(t)\n')
    expect(seen.map((o) => last(o, 'c'))).toEqual([40, 41, 42, 43, 45, 46])
    for (const o of seen) { expect(o.a).toEqual(o.c); expect(o.b).toEqual(o.c) }
  })
  it('⛔ of drawings, or saying nothing: refused by name', () => {
    expect(why('varip m = matrix.new<line>(1, 2)\nplot(m.rows())')).toMatch(/holding drawings/)
    expect(why('var n = matrix.new<float>(1, 2)\nvarip m = matrix.copy(n)\nplot(m.rows())')).toMatch(/does not check for drawings/)
  })
})

describe('`varip` in a function', () => {
  const COUNT = 'f(by) =>\n    varip int n = 0\n    n += by\n    n\n'
  it('counts every update, as the same line at the top level does, while `var` rolls back', () => {
    const seen = life(`${COUNT}g() =>\n    var int m = 0\n    m += 1\n    m\nvarip int t = 0\nt += 1\nplot(f(1))\nplot(t)\nplot(g())\n`)
    expect(seen.map((o) => last(o, 'b'))).toEqual([40, 41, 42, 43, 45, 46])
    for (const o of seen) expect(o.a).toEqual(o.b)
    expect(seen.map((o) => last(o, 'c'))).toEqual([40, 40, 40, 40, 41, 41])
  })
  it('one for each call, and for each path of calls through another function', () => {
    const seen = life(`${COUNT}h(k) => f(k) + f(k * 10)\nplot(f(1))\nplot(f(2))\nplot(h(1))\nplot(h(3))\n`)
    expect(runtimeRealtimeOf(seen[0]).varip, 'two calls of `f`, and two through each call of `h`').toHaveLength(6)
    for (const o of seen) {
      const n = last(o, 'a')
      expect([last(o, 'b'), last(o, 'c'), last(o, 'd')]).toEqual([n * 2, n * 11, n * 33])
    }
    expect(last(seen[3], 'a')).toBe(43)
  })
  it('a call an `if` leaves out on a tick keeps what it held', () => {
    const seen = life(`${COUNT}r = 0\nif close > 0\n    r := f(1)\nvarip int t = 0\nif close > 0\n    t += 1\nplot(r)\nplot(t)\n`)
    for (const o of seen) expect(o.a).toEqual(o.b)
  })
  it('a list kept there is this run\'s own, never the one a later tick changed', () => {
    const seen = life('f() =>\n    varip array<float> a = array.new_float()\n    a.push(close)\n    a.size()\nplot(f())\n')
    expect(seen.map((o) => last(o, 'a'))).toEqual([40, 41, 42, 43, 45, 46])
  })
  it('PineCoders/Time `secondsSince`, as it is written there', () => {
    const src = 'secondsSince(series bool cond, series bool resetCond = barstate.isnew) =>\n    varip int timeBegin = na\n    varip bool lastCond = false\n    if resetCond\n        timeBegin := cond ? timenow : na\n    else if cond\n        if not lastCond\n            timeBegin := timenow\n    else\n        timeBegin := na\n    lastCond := cond\n    int result = (timenow - timeBegin) / 1000\n'
    const [o] = life(`${src}x = secondsSince(close > open, false)\nplot(na(x) ? -1 : x >= 0 ? 1 : 0)\nplot(close > open ? 1 : -1)\n`)
    expect(o.a).toEqual(o.b)
  })
  it('⛔ a drawing, or what may be one, is still refused by name', () => {
    expect(why('f() =>\n    varip line l = na\n    close\nplot(f())')).toContain('holding a drawing')
    expect(why('f(p) =>\n    varip k = p\n    close\nplot(f(line.new(0, 1, 1, 2)))')).toContain('with no type written')
    expect(why('f(p) =>\n    varip float k = p\n    k\nplot(f(close))')).toBe(null)
  })
  it('⛔ and on a door that keeps no ledger, or inside a request', () => {
    expect(why(`${COUNT}plot(f(1))`, { realtimeLedger: false })).toContain('no realtime ledger')
    const W = (x) => `plot(request.security(syminfo.tickerid, "W", ${x}))`
    for (const body of [`${COUNT}${W('f(1)')}`, `${COUNT}h(k) => f(k) + 1\n${W('h(1)')}`, `${COUNT}x = f(1)\n${W('x')}`]) expect(why(body), body).toContain('`f` keeps a `varip`')
  })
})
