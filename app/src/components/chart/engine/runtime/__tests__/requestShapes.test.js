// Shapes people write inside `request.security`, against TradingView (`hist-check-942`, Pine 6, and `-943`, Pine 5: NYSE:RDDT, 1D, 694 days; `-945`, the
// first of them on requested hours; `-946`, the clock there; `-947`, the ways a helper can end; `-948`, records,
// maps, matrices and lists it keeps), and
// readings whose two roads, a formula column and the run, have to give one answer. (2026-12-27)
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import '../../lowerTfGate.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'

beforeAll(() => { openDoor(); vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1') })
afterAll(() => { closeDoor(); vi.unstubAllEnvs() })
const HERE = path.resolve(process.cwd(), '..')
const read = (f) => JSON.parse(fs.readFileSync(path.join(HERE, 'tests', 'fixtures', 'vendor', 'harness', f), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
const hours = barsOf(read('hist-check-253-rddt-60-2026-12-23.json'))
const ask = (src, bars) => paste(src, { bars, lowerTf: new Map([['code:60', { bars: hours, status: 'available', sourceCode: '60' }]]), symbol: RDDT, exchangeOf: () => 'NYSE' })

describe.each([942, 943, 945, 946, 947, 948])('hist-check-%i, as TradingView drew it', (no) => {
  const drawn = read(`hist-check-${no}-rddt-1d-2026-12-27.json`)
  const days = barsOf(drawn)
  const at = new Map(days.map((b, i) => [b.t, i]))
  const lines = fs.readFileSync(path.join(HERE, 'tools', 'visual_conformance', 'probes', `hist-check-${no}.pine`), 'utf8').split(/\r?\n/)
  const head = lines.filter((l) => !l.startsWith('plot(')).join('\n')
  const asked = lines.filter((l) => l.startsWith('plot(')).map((l, k) => [`b${k + 1}`, l, k])
  // (943 b1 is refused by name: an average whose length is a loop's counter. ⛔ 946 b16, `barstate.islastconfirmedhistory` in a monthly request, is 1 from
  // the 1st of a month still running: these bars do not say it is, so November is never the last confirmed one here)
  // (947 b14, a helper that hands back 3 whatever the bar: TradingView draws it before the first week has closed too, one bar of 692)
  const LEFT = { 943: ['b1'], 946: ['b16'], 947: ['b14'] }
  it.each(asked.filter(([n]) => !(LEFT[no] || []).includes(n)))('%s: %s', (name, line, k) => {
    const p = ask(`${head}\n${line}\n`, days)
    expect(p.ok, p.reason).toBe(true)
    expect(p.errors).toEqual({})
    const off = drawn.plotValues.rows.slice(0, 692).map((r) => [r[0], r[k + 1], p.plots[0][at.get(r[0])]])
      .filter(([, w, g]) => (w === null ? Number.isFinite(g) : !Number.isFinite(g) || Math.abs(g - w) > 1e-6 * Math.max(1, Math.abs(w))))
    expect(off).toEqual([])
  })
})

describe('one answer, whichever road reads it', () => {
  const days = barsOf(read('hist-check-942-rddt-1d-2026-12-27.json')).slice(0, 690)
  const seen = (p) => { expect(p.ok, p.reason).toBe(true); expect(p.errors).toEqual({}); return [...p.plots[0]].map((v) => (Number.isFinite(v) ? Number(v.toPrecision(12)) : null)) }
  const HEAD = '//@version=6\nindicator("t", max_bars_back=500)\n'
  const COUNT = '\nvar int seen = 0\nif close > open\n    seen += 1\nplot(seen)\n'
  const three = (tf, e) => {
    const plain = `${HEAD}plot(request.security(syminfo.tickerid, "${tf}", ${e}))`
    return [seen(ask(plain, days)), seen(ask(plain + COUNT, days)),
      seen(ask(`${HEAD}f() =>\n    var int k = 0\n    k += 1\n    v = ${e}\n    v\nplot(request.security(syminfo.tickerid, "${tf}", f()))`, days))]
  }
  it.each([['60', 'ta.vwap'], ['60', 'ta.vwap(close)'], ['W', 'ta.change(month)'], ['60', 'close * ta.change(dayofweek - hour)'], ['W', 'ta.valuewhen(ta.change(month) != 0, open, 0)'],
    ['W', 'ta.vwap(hlc3, ta.change(month) != 0)'], ['W', 'close * ta.change(bar_index)'], ['W', 'time("M")'], ['60', 'time("D")'], ['W', 'ta.stdev(close, 5, false)'],
    ['W', '(close - ta.max(high)) / ta.max(high)']])('%s: %s', (tf, e) => {
    const [a, b, c] = three(tf, e)
    expect(new Set(a.filter((v) => v !== null)).size).toBeGreaterThan(1)
    expect(b).toEqual(a)
    expect(c).toEqual(a)
  })
  it.each([['D', '"0930-1000", timezone = "America/New_York"'], ['D', 'session = "0930-1000", timezone = "America/New_York"'], ['60', '"0930-1000", timezone = "America/New_York"']])(
    '`time("%s", %s)` reads as its arguments in their places', (tf, more) => {
      const src = (args) => `${HEAD}f(sess) =>\n    t = time("${tf}", ${args.replace('"0930-1000"', 'sess')})\n    not na(t)\nvar int seen = 0\nif f("0930-1000")\n    seen += 1\nplot(seen)`
      const got = seen(ask(src(more), hours.slice(0, 200)))
      expect(new Set(got).size).toBeGreaterThan(5)
      expect(got).toEqual(seen(ask(src('"0930-1000", "America/New_York"'), hours.slice(0, 200))))
    })
  it('a helper may leave out a value it names, and still hand it on', () => {
    const src = (left) => `${HEAD}M(n) =>\n    [${left}, b, ${left === '_' ? '_' : 'c'}] = ta.macd(close, n, 26, 9)\n[x, y, z] = M(12)\nplot(request.security(syminfo.tickerid, "W", x + z))`
    const got = seen(ask(src('_'), days))
    expect(new Set(got).size).toBeGreaterThan(50)
    expect(got).toEqual(seen(ask(src('a'), days)))
  })
  it('an hourly average price runs through the day', () => {
    const day = (t) => new Date(t * 1000).toISOString().slice(0, 10)
    const want = days.map((d) => { let pv = 0; let v = 0; for (const h of hours) if (day(h.t) === day(d.t)) { pv += h.v * (h.h + h.l + h.c) / 3; v += h.v } return Number((pv / v).toPrecision(9)) })
    const got = seen(ask(`${HEAD}plot(request.security(syminfo.tickerid, "60", ta.vwap))${COUNT}`, days)).map((v) => Number(v.toPrecision(9)))
    expect(got.map((v, i) => [i, v, want[i]]).filter(([, v, w]) => !(Math.abs(v - w) < 1e-5))).toEqual([])
  })
  it.each([['W', 'time("W", "0930-1200")'], ['60', 'time_close("W", "0930-1200")']])('⛔ %s: %s is refused by name, never a blank line', (tf, e) => {
    expect(ask(`${HEAD}plot(request.security(syminfo.tickerid, "${tf}", ${e}))`, days).ok).toBe(false)
  })
  it.each(['barsAgo', 'change', 'highest', 'max', 'atr'])('a script may call its own number `%s` and look back by it', (name) => {
    const src = `${HEAD}var int p = 0\nif close > open\n    p := bar_index\n${name} = bar_index - p\nq = ta.atr(14)\nplot(${name} < 300 ? nz(q[${name}], q) : na)`
    // (the build a script that draws takes)
    const made = buildRuntimeIr(src, { symbolAtBind: true, pane: true, realtimeLedger: true, plotColours: true, newestBarIsForming: false, bars: [], objectsInRun: true })
    expect(made.ok, made.refusal && made.refusal.message).toBe(true)
  })
})

describe('a loop whose limit a helper of the script counts', () => {
  const bars = barsOf(read('hist-check-942-rddt-1d-2026-12-27.json')).slice(0, 60)
  const HEAD = '//@version=6\nindicator("t")\nvar xs = array.new<float>()\nvar ys = array.new<float>(3, 0)\nn() =>\n    array.size(xs)\nm() => math.min(n(), 4)\n'
  const last = (body) => { const p = ask(HEAD + body, bars); expect(p.ok, p.reason).toBe(true); expect(p.errors).toEqual({}); return p.plots[0][59] }
  it('runs, in the main lines, in a function, through two helpers and beside another list being changed', () => {
    const sum = 'xs.push(1)\nfloat s = 0\n'
    expect(last(`${sum}for j = 0 to n() - 1\n    s += xs.get(j)\nplot(s)`)).toBe(60)
    expect(last(`xs.push(1)\nf() =>\n    float s = 0\n    for j = 0 to n() - 1 by 1\n        s += j\n    s\nplot(f())`)).toBe(1770)
    expect(last(`${sum}for j = 0 to m() - 1\n    s += xs.get(j)\nplot(s)`)).toBe(4)
    expect(last(`xs.push(2)\nfor j = 0 to math.min(n() - 1, 2)\n    ys.set(j, xs.get(j))\nplot(ys.sum())`)).toBe(6)
  })
  it.each([['the pass changes the list it counts', 'if n() < 6\n    for j = 0 to n()\n        xs.push(j)\n        if j > 3\n            break\nplot(xs.size())'],
    ['the helper changes a list itself', 'xs.push(3)\nk() => xs.size() > 2 ? int(xs.pop()) : 2\nfloat s = 0\nfor j = 0 to k() - 1\n    s += 1\nplot(s)']])('⛔ %s: refused, since Pine counts again before each pass', (_, body) => {
    const p = ask(HEAD + body, bars)
    expect(p.ok).toBe(false)
    expect(p.reason).toMatch(/before every pass/)
  })
})
