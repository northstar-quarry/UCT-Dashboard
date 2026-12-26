// app/src/components/chart/engine/runtime/__tests__/requestsInLoops.test.js
//
// ENGINE 154: a request whose symbol or timeframe a loop walks through (`for tf in tfs`) is one request for each text the script can hand it,
// picked by the text (`ast/requestChoices.js`). Read on TradingView on 2026-12-24 (NYSE:RDDT 1D from its listing): `hist-check-596` a list's
// timeframes, `-597` what the passes share, `-598` the kinds of loop, `-599` how a list is filled, `-600` other symbols.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (id) => loadCapture(path.join(DIR, `hist-check-${id}-rddt-1d-2026-12-24.json`)).capture
const DAILY = toProductBars(capture('598'))
const blank = (x) => x === null || x === undefined || Number.isNaN(x)
const near = (a, b) => (blank(b) ? blank(a) : !blank(a) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))
const SCRIPT = (body) => `//@version=6\nindicator("t")\nT = syminfo.tickerid\n${body}\n`
const open = (body, more = {}) => paste(SCRIPT(body), { bars: DAILY, tf: 'D', ...more })
const go = (body, more) => {
  const p = open(body, more)
  if (!p.ok) throw new Error(`${p.guard} ${p.reason} ${JSON.stringify(p.declined)}`)
  if (Object.keys(p.errors).length) throw new Error(JSON.stringify(Object.values(p.errors).map((e) => e.message)))
  return p.plots
}
const WM = 'request.security(T, "W", close) + request.security(T, "M", close)'

describe('the captures, every item on every bar', () => {
  it.each(['596', '597', '598', '599'])('hist-check-%s', (id) => {
    const { verdict } = gradeCapture(capture(id), { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)

  it('hist-check-600: two symbols by two timeframes, through a helper that unpacks two values', () => {
    // its first two items are the closes of the two symbols: the bars the other four are made of
    const cap = capture('600')
    const bars = toProductBars(cap)
    const rows = cap.plotValues.rows
    const of = (k) => bars.map((b, i) => ({ ...b, o: rows[i][k], h: rows[i][k], l: rows[i][k], c: rows[i][k] }))
    const p = paste(cap.source.text, { bars, tf: 'D', supply: { SPY: of(1), QQQ: of(2) }, exchangeOf: (t) => (t === 'QQQ' ? 'NASDAQ' : 'NYSE Arca') })
    expect(p.ok, p.reason).toBe(true)
    expect(p.plots, JSON.stringify([p.errors, p.asked])).toHaveLength(6)
    // (an average of five weeks needs five whole weeks of those closes)
    ;[0, 0, 4, 30, 4, 30].forEach((from, k) => {
      const bad = rows.map((r, i) => (i < from || near(p.plots[k][i], r[k + 1]) ? null : [i, r[k + 1], p.plots[k][i]])).filter(Boolean)
      expect(bad, `A${k + 1}`).toEqual([])
    })
  }, 60000)
})

describe('where the texts come from', () => {
  const sum = (list, before = '') => `${before}z = 0.0\nfor x in ${list}\n    z += request.security(T, x, close)\nplot(z)\nplot(${WM})`
  const same = (body) => {
    const [mine, written] = go(body)
    expect(written.filter((x) => !blank(x)).length).toBeGreaterThan(600)
    expect(mine.map((x, i) => (near(x, written[i]) ? null : i)).filter((i) => i !== null)).toEqual([])
  }
  it.each([
    ['a list written in the loop itself', sum('array.from("W", "M")')],
    ['a list picked by a test of the bar', sum('l', 'var a = array.from("W", "M")\nvar b = array.from("M", "W")\nl = close > open ? a : b\n')],
    ['a list with a second name that is added to', sum('a', 'var a = array.from("W")\nb = a\nif barstate.isfirst\n    b.push("M")\n')],
    ['a list a helper adds to', sum('a', 'add(array<string> l, string x) =>\n    l.push(x)\nvar a = array.new<string>()\nif barstate.isfirst\n    add(a, "W")\n    array.push(a, "M")\n')],
    ['a list copied, joined and cut out of a text', sum('b', 'a = str.split("W", ",")\nb = array.concat(a.copy(), array.slice(str.split("M;3M", ";"), 0, 1))\n')],
    ['a list whose elements are written again', sum('a', 'a = array.new<string>(2, "3M")\na.set(0, "W")\narray.set(a, 1, "M")\n')],
    ['a record\'s field, one of them its default', 'type it\n    float k = 1\n    string tf = "M"\nz = 0.0\nfor x in array.from(it.new(tf = "W"), it.new(1))\n    z += request.security(T, x.tf, close) * x.k\n' + `plot(z)\nplot(${WM})`],
    ['a helper that picks one', 'tf(i) =>\n    switch i\n        0 => "W"\n        => "M"\nz = 0.0\nfor i = 0 to 1\n    z += request.security(T, tf(i), close)\n' + `plot(z)\nplot(${WM})`],
    ['a helper that ends in an `if`', 'tf(i) =>\n    if i == 0\n        "W"\n    else\n        "M"\nz = 0.0\nfor i = 0 to 1\n    z += request.security(T, tf(i), close)\n' + `plot(z)\nplot(${WM})`],
    ['a name written again', 'z = 0.0\nfor i = 0 to 1\n    tf = "W"\n    if i == 1\n        tf := "M"\n    z += request.security(T, tf, close)\n' + `plot(z)\nplot(${WM})`],
    ['texts put together', 'z = 0.0\nfor n in array.from("1", "3")\n    z += request.security(T, n + "M", close)\nplot(z)\nplot(request.security(T, "1M", close) + request.security(T, "3M", close))'],
  ])('%s', (_, body) => same(body), 60000)

  it('a setting picks the list: the other one is never asked for', () => {
    const body = 'm = input.string("Long", "m", options = ["Long", "Short"])\nvar a = array.from("1", "5")\nvar b = array.from("W", "M")\nt = m == "Long" ? b : a\n'
      + `z = 0.0\nfor i = 0 to t.size() - 1\n    tf = array.get(t, i)\n    z += request.security(T, tf, close)\nplot(z)\nplot(${WM})`
    same(body)
  }, 60000)

  it('a helper that goes by the chart\'s own timeframe is one text, wherever its line stands', () => {
    // (the texts it cannot be, "3" and "60", ask for bars inside the day: with them the whole script was refused)
    const NEXT = (kept) => `next() =>\n    ${kept}string t = ""\n    if timeframe.period == "1"\n        t := "3"\n    else if timeframe.period == "15"\n        t := "60"\n`
      + '    else if timeframe.isdaily\n        t := "W"\n    else\n        t := "M"\n    t\n'
    const ASK = 'ask(tf) => request.security(T, tf, close)\n'
    const [want] = go('plot(request.security(T, "W", close))')
    expect(new Set(want).size).toBeGreaterThan(50)
    const ways = ['plot(ask(next()))', 'one = next()\nplot(ask(one))', 'one = input.bool(true) ? next() : "60"\nplot(ask(one))']
    for (const kept of ['', 'var ']) for (const above of [true, false]) for (const use of ways) {
      const [got] = go(`${above ? ASK + NEXT(kept) : NEXT(kept) + ASK}${use}`)
      expect(got.findIndex((v, i) => !near(v, want[i])), `${kept}${above} ${use}`).toBe(-1)
    }
    // CONTROL: one that goes by the bar is each of its texts
    const p = open(`${ASK}${NEXT('').replace('timeframe.isdaily', 'close > open')}plot(ask(next()))`)
    expect(p.ok).toBe(false)
  }, 60000)
  it('a part of a symbol\'s text, in capitals', () => {
    const p = open('z = 0.0\nfor s in array.from("nasdaq:qqq", "amex:spy")\n    z += request.security(str.upper(array.get(str.split(s, ":"), 1)), "D", close)\nplot(z)',
      { supply: { SPY: DAILY, QQQ: DAILY } })
    expect(p.ok, p.reason).toBe(true)
    expect(p.plots[0].slice(5, 40)).toEqual(DAILY.slice(5, 40).map((b) => b.c * 2))
  }, 60000)

  it('and one element is one request', () => {
    const [mine, written] = go('z = 0.0\nfor x in array.from("W")\n    z += request.security(T, x, close)\nplot(z)\nplot(request.security(T, "W", close))')
    expect(mine.map((x, i) => (near(x, written[i]) ? null : i)).filter((i) => i !== null)).toEqual([])
  }, 60000)
})

describe('⛔ a text that is not all written in the script is refused, by name', () => {
  it.each([
    ['a text made from a price', 'a = array.from(str.tostring(math.round(close)))\nz = 0.0\nfor x in a\n    z += request.security(T, x, close)\nplot(z)'],
    ['a list with one such element added below', 'var a = array.from("W", "M")\nz = 0.0\nfor x in a\n    z += request.security(T, x, close)\na.push(str.tostring(bar_index))\nplot(z)'],
    ['a list a helper adds one to', 'add(array<string> l, string x) =>\n    l.push(x)\nvar a = array.from("W", "M")\nadd(a, str.tostring(bar_index))\nz = 0.0\nfor x in a\n    z += request.security(T, x, close)\nplot(z)'],
    ['the same through a second name', 'var a = array.from("W", "M")\nb = a\nb.push(str.tostring(bar_index))\nz = 0.0\nfor x in a\n    z += request.security(T, x, close)\nplot(z)'],
    ['a list kept in a record', 'type r\n    array<string> l\nvar q = r.new(array.from("W", "M"))\nz = 0.0\nfor x in q.l\n    z += request.security(T, x, close)\nplot(z)'],
    ['a record whose field is written again', 'type it\n    string tf\nvar a = array.from(it.new("W"), it.new("M"))\nz = 0.0\nfor x in a\n    x.tf := str.tostring(bar_index)\n    z += request.security(T, x.tf, close)\nplot(z)'],
    ['more of them than a script may ask for', 'z = 0.0\nfor x in str.split("' + Array.from({ length: 65 }, (_, i) => `${i + 1}W`).join(',') + '", ",")\n    z += request.security(T, x, close)\nplot(z)'],
  ])('%s', (_, body) => {
    const p = open(body)
    expect(p.ok).toBe(false)
    expect(p.declined.code).toBe('runtime:request')
    expect(p.reason).toMatch(/which bars this request reads has to be known before the run: its timeframe `(x|x\.tf)` is picked inside a loop/)
  }, 60000)

  it('an element taken out of the list in the request itself is not taken twice', () => {
    const p = open('z = 0.0\na = array.from("W", "M")\nfor i = 0 to 1\n    z += request.security(T, a.shift(), close)\nplot(z)')
    expect(p.ok).toBe(false)
    expect(p.declined.code).toBe('runtime:request')
  }, 60000)
})
