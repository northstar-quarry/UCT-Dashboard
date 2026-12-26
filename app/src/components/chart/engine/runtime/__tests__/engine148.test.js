// app/src/components/chart/engine/runtime/__tests__/engine148.test.js
//
// ENGINE 148: the shapes the readings of 2026-12-23 settle (NYSE:RDDT, 1D and 15 minutes, from TradingView). Each capture is asked whole at
// the member's door and compared on every bar; `-258` without its list lines (a symbol taken from a list in a loop stays refused) and
// `-351`, `-352` on the bars NASDAQ:AAPL is held for. Below each, the nearest shape that is refused by name, or the longhand it stands for.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { showsExtendedHours, bindConstsFor, foldBound } from '../../ast/bind.js'
import { sessionInstantFrom, timestampMs } from '../clockFns.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (id) => loadCapture(path.join(DIR, `hist-check-${id}-2026-12-23.json`)).capture
const blank = (x) => x === null || x === undefined || Number.isNaN(x)
const near = (a, b) => (blank(b) ? blank(a) : Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)))
const wrongBars = (mine, theirs, to = theirs.length) => theirs.slice(0, to).map((v, i) => (near(mine[i], v) ? null : [i, v, mine[i]])).filter(Boolean).slice(0, 5)
const theirsOf = (cap) => new Map(cap.study.plots.map((p, k) => [p.title, cap.plotValues.rows.map((r) => r[k + 1])]))
const whole = (id) => gradeCapture(capture(id), { objectColour: true, paints: true }).verdict

const BARS = toProductBars(capture('257-rddt-1d'))
const V6 = (body) => `//@version=6\nindicator("t", overlay = true)\n${body}\n`
const go = (body, o = {}) => {
  const p = paste(V6(body), { bars: BARS, ...o })
  if (!p.ok) throw new Error(`${p.guard} ${p.reason} ${JSON.stringify(p.declined)}`)
  if (Object.keys(p.errors).length) throw new Error(JSON.stringify(Object.values(p.errors).map((e) => e.message)))
  return p.plots
}
const why = (body, o = {}) => { try { go(body, o) } catch (e) { return e.message } return null }

describe('the captures, every item on every bar', () => {
  it.each(['257-rddt-1d', '300-rddt-1d', '302-rddt-1d', '303-rddt-1d', '304-rddt-1d', '305-rddt-1d',
    '306-rddt-1d', '307-rddt-1d'])('%s', (id) => {
    const verdict = whole(id)
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
  // ⛔ (engine 152) these two say they start at the listing, and a 15-minute chart of a 2024 listing does not: the claim is refused, and the
  // script is not answered on a chart whose start is unknown. (`engine148`'s own `one chart after the other` reads the session on them.)
  it.each(['304-rddt-15', '304-rddt-15-ext'])('%s: not answered, and nothing compared differs', (id) => {
    const verdict = whole(id)
    expect(verdict.verdict, verdict.reason).toBe('INCONCLUSIVE')
    expect(verdict.plots.filter((x) => x.verdict === 'DIVERGE')).toEqual([])
  }, 60000)
})

describe('the past of what a loop works out', () => {
  it('in an `if` it is what the block\'s last run left, in a function each call has its own', () => {
    const [a, b] = go(`f(k) =>
    s = 0.0
    for i = 1 to 3
        x = close * i + k
        s += nz(x[1])
    s
plot(f(0) + f(10))
s = 0.0
s := (nz(close[1]) * 3) * 6 + (bar_index > 0 ? 30 : 0)
plot(s)`)
    expect(wrongBars(a, b)).toEqual([])
  })
  it.each(['for i = 0 to 3\n    s += nz((close + i)[1])', 'for i = 0 to 3\n    s += nz(i[1])', 'for x in array.from(1.0, 2.0)\n    s += nz(x[1])',
    'for [i, x] in array.from(1.0, 2.0)\n    s += nz(i[1])'])('a name a loop counts or walks with has none: %s', (x) => {
    expect(why(`float s = 0.0\n${x}\nplot(s)`)).toContain('CE10070')
  })
  it('a name of a loop called as a namespace, a function or an outer name reads none of its own past', () => {
    const [a, b, c] = go(`loss(y) =>\n    y * 2\nfloat s = 0.0\nfloat q = 0.0\nx = close\nint n = 0\nfor i = 0 to 1\n    loss = loss(close)\n    s += loss\n    x = x * 3\n    q += x\n    color = close > open ? color.red : color.blue\n    n += color == color.red ? 1 : 0\nplot(s)\nplot(q)\nplot(n)`)
    expect(wrongBars(a, BARS.map((r) => r.c * 4))).toEqual([])
    expect(wrongBars(b, BARS.map((r) => r.c * 6))).toEqual([])
    expect(wrongBars(c, BARS.map((r) => (r.c > r.o ? 2 : 0)))).toEqual([])
  })
})

describe('names, offsets and zones the published scripts write', () => {
  it('a field that shares its name with the loop\'s own name is not that name\'s past', () => {
    const [a, b] = go(`type P
    int n
f(p) =>
    s = 0
    for i = 0 to 2
        n = p.n + i
        s += n
    s
plot(f(P.new(bar_index)))
plot(3 * bar_index + 3)`)
    expect(wrongBars(a, b)).toEqual([])
  })
  it('an offset a list\'s own method answers (`m.indexof(x)`) is read on the bar', () => {
    const [a, b] = go(`f(n) =>
    var m = array.new<float>(n)
    float r = na
    if bar_index > 20
        for i = 0 to n - 1
            m.set(i, high[i])
        k = m.indexof(m.max())
        m.set(0, bar_index[k])
        r := m.get(0)
    r
plot(f(5))
top = ta.highestbars(high, 5)
plot(bar_index > 20 ? bar_index + top : na)`)
    expect(b.filter((x, i) => !blank(x) && x !== i).length).toBeGreaterThan(100)
    // (of two equal highs the list answers the nearer bar, as `highestbars` does)
    expect(wrongBars(a, b)).toEqual([])
  })
  it('before the open and after the close: never on a daily chart, and not answered on an intraday one', () => {
    const [a, b] = go('plot(session.ispremarket ? 1 : 0)\nplot(session.ispostmarket ? 1 : 0)\nvar n = 0\nif close > open\n    n += 1\nplot(n)')
    expect([...a, ...b].every((x) => x === 0)).toBe(true)
    expect(why('plot(session.ispremarket ? 1 : 0)', { bars: toProductBars(capture('304-rddt-15')), tf: '15' })).toContain('session.ispremarket')
  })
  it('the exchange\'s zone, handed to a function or its default, and the fields of a daily bar\'s date in it', () => {
    const [a, b, c, d, h] = go(`f(int t, z = syminfo.timezone) => dayofmonth(t, z)
g(int t, z) =>
    m = month(t, z)
    d = switch m
        2 => 28
        => year(t, z)
    d
plot(f(time))
plot(g(time, syminfo.timezone))
plot(dayofmonth(time, syminfo.timezone))
plot(dayofmonth(time, "America/New_York"))
plot(hour(time, "America/New_York") * 100 + minute(time, "America/New_York"))`)
    const day = BARS.map((x) => String(x.t).slice(0, 10).split('-').map(Number))
    expect(a).toEqual(day.map((x) => x[2]))
    expect(b).toEqual(day.map((x) => (x[1] === 2 ? 28 : x[0])))
    expect([c, d]).toEqual([a, a])
    expect(new Set(h)).toEqual(new Set([930]))
  })
})

describe('timeframes', () => {
  it('a missing one is the chart\'s own in a function too, and turns on every bar but the first of a daily chart', () => {
    const [a, b] = go('string none = na\nplot(timeframe.change(none) ? 1 : 0)\nplot(timeframe.change(timeframe.period) ? 1 : 0)')
    expect(a).toEqual(BARS.map((_, i) => (i ? 1 : 0)))
    expect(b).toEqual(a)
  })
  it('one that turns from "D" to "M" asks this bar\'s month against the bar before\'s day', () => {
    const [got, m, d, up] = go(`string tf = "D"
if close > open
    tf := "M"
plot(timeframe.change(tf) ? 1 : 0)
plot(time("M"))
plot(time("D"))
plot(close > open ? 1 : 0)`)
    const at = (i) => (up[i] ? m[i] : d[i])
    expect(wrongBars(got, got.map((_, i) => (i && at(i) !== at(i - 1) ? 1 : 0)))).toEqual([])
    expect(got.filter((x, i) => i && x !== (up[i] ? Number(m[i] !== m[i - 1]) : 1)).length).toBeGreaterThan(20)
  })
  it('`time` of a missing one is not known', () => {
    expect(why('tf = if close > open\n    "W"\nplot(time(tf))')).toContain('a timeframe no line chose')
  })
})

describe('the sessions either side of a bar', () => {
  const at = (y, m, d, h = 9, mi = 30) => timestampMs('exchange', y, m, d, h, mi, 0)
  it('steps over a weekend and a holiday, and closes a half day at 13:00', () => {
    expect(sessionInstantFrom(at(2026, 11, 25), at(2026, 11, 24), 1, false)).toBe(at(2026, 11, 27))
    expect(sessionInstantFrom(at(2026, 11, 25), at(2026, 11, 24), 1, true)).toBe(at(2026, 11, 27, 13, 0))
    expect(sessionInstantFrom(at(2026, 11, 30), at(2026, 11, 27), -1, true)).toBe(at(2026, 11, 27, 13, 0))
    expect(sessionInstantFrom(NaN, NaN, -1, false)).toBeNaN()
  })
  it('stops where the chart skips a day the calendar holds', () => {
    expect(() => sessionInstantFrom(at(2026, 11, 25), at(2026, 11, 23), -1, false)).toThrow('skip a day')
  })
  // (a bar ahead of this one is `barAhead`'s, on any chart: `engine149.vendor.test.js`)
  // (two of the timeframe's, and a week's, were read since: `hist-check-582`)
  it.each(['time("2W", 0, 1)', 'time("D", -1, 1)', 'time_close("60", -1)'])('%s was not read', (x) => {
    expect(why(`plot(${x})`)).toMatch(/as far as it was read|for a day|^pine:function/)
  })
  it('a bar ahead with a day back says so', () => {
    expect(why('plot(time("D", -1, 1))')).toContain('from this bar or one before it')
  })
  it('nor on a chart that is not daily', () => {
    expect(why('plot(time("D", 0, 1))', { bars: toProductBars(capture('304-rddt-15')), tf: '15' })).toContain('on a daily chart')
  })
})

describe('the hours the chart shows', () => {
  const bar = (iso) => ({ t: Date.parse(iso) / 1000 })
  it('are extended where a bar lies wholly outside 09:30 to 16:00', () => {
    expect(showsExtendedHours([bar('2026-12-23T14:30:00Z'), bar('2026-12-23T20:45:00Z')], '15')).toBe(false)
    expect(showsExtendedHours([bar('2026-12-23T14:15:00Z')], '15')).toBe(true)
    expect(showsExtendedHours([bar('2026-12-23T21:00:00Z')], '15')).toBe(true)
    expect(showsExtendedHours([bar('2026-12-23T14:00:00Z')], '60')).toBe(false) // 09:00 to 10:00 holds the open
    expect(showsExtendedHours([bar('2026-12-23T05:00:00Z')], 'D')).toBe(false)
  })
  it('one chart after the other keeps its own answer', () => {
    const src = 'plot(syminfo.session == session.extended ? 1 : 0)\nvar n = 0\nif close > open\n    n += 1\nplot(n)'
    const p = (id) => go(src, { bars: toProductBars(capture(id)), tf: '15' })[0]
    expect([p('304-rddt-15')[5], p('304-rddt-15-ext')[5], p('304-rddt-15')[5]]).toEqual([0, 1, 0])
  })
  it('a zone no line chose is the exchange\'s (`hist-check-134` a3); one not read here stops by name', () => {
    const src = (z) => `string z = na\nif close > open\n    z := ${z}\nplot(na(time(timeframe.period, "0930-1600", z)) ? 0 : 1)`
    const o = { bars: toProductBars(capture('304-rddt-15')), tf: '15' }
    expect(go(src('"America/New_York"'), o)[0].every((x) => x === 1)).toBe(true)
    expect(why(src('"Mars/Base"').replace('= na', '= "Mars/Base"'), o)).toContain('not read here')
  })
})

describe('formats and dates', () => {
  it.each([['three() =>\n    if bar_index >= 0\n        [close, open, high]\n[a] = three()\nplot(a)', 'unpacks 1 names'],
    ['[m, s] = ta.macd(close, 12, 26, 9)\nplot(m)', 'unpacks 2 names']])('fewer names than values, which TradingView does not compile: %s', (body, said) => {
    expect(why(body)).toContain(said)
  })
  it('a list with an empty format handed on, and a list of bools, stay refused', () => {
    expect(why('s(float[] q, string f) => str.tostring(q, f)\nplot(str.length(s(array.from(1.0), "")))')).toContain('was not asked')
    expect(why('s(bool[] q, string f) => str.tostring(q, f)\nplot(str.length(s(array.from(true), "#")))')).not.toBe(null)
  })
})

describe('requests', () => {
  const HELD = 'var zz = 0\nif close > open\n    zz := zz + 1\nplot(zz)'
  it('350: `barstate.*` there is the requested bar\'s: day, week, month and quarter, look-ahead on and off', () => {
    const cap = capture('350-rddt-1d')
    const lines = cap.source.text.split('\n').filter((l) => !/^(\/\/|indicator)/.test(l))
    const asked = lines.filter((l) => l.startsWith('plot('))
    const theirs = [...theirsOf(cap)]
    expect([asked.length, theirs.length]).toEqual([32, 32])
    for (let from = 0; from < 32; from += 8) { // (a run asks for sixteen series at most)
      const p = paste(V6(`${lines.filter((l) => !l.startsWith('plot(')).join('\n')}\n${asked.slice(from, from + 8).join('\n')}\n${HELD}`), { bars: toProductBars(cap) })
      expect(p.ok, p.reason).toBe(true)
      expect(p.errors).toEqual({})
      // (with look-ahead off the newest bar of a week still running is left empty here, as it was before)
      const eight = theirs.slice(from, from + 8)
      expect(eight.map(([t, v], k) => [t, wrongBars(p.plots[k], v, / off$/.test(t) && !/^D/.test(t) ? 692 : 693)])).toEqual(eight.map(([t]) => [t, []]))
    }
  })
  it('350: while the newest day still trades, `isrealtime` is 1 there and `isconfirmed` 0', () => {
    const ask = (x, s = 'syminfo.tickerid') => `plot(request.security(${s}, "W", barstate.${x} ? 1 : 0, lookahead = barmerge.lookahead_on))\n${HELD}`
    // (this chart's own newest bar is left empty while it trades, as every look-ahead read is: the running week is asked the day before)
    const last = (x) => go(ask(x), { forming: true })[0].at(-2)
    expect(['isrealtime', 'ishistory', 'isconfirmed', 'islast'].map(last)).toEqual([1, 0, 0, 1])
  })
  it('351: `syminfo` in a value asked of another symbol is that symbol\'s', () => {
    const cap = capture('351-rddt-1d')
    const g = gradeCapture(cap, { objectColour: true, paints: true })
    const said = new Map(g.verdict.plots.map((p) => [p.title, p]))
    for (const t of ['sameName D', 'sameId D', 'tick D', 'branch D', 'name direct', 'other close', 'other open']) expect(said.get(t).reason, t).toBe('693 steady-state bars agree')
    for (const t of ['sameName W', 'sameId W', 'tick W', 'branch W']) expect(said.get(t).reason, t).toMatch(/^693 (steady-state|compared) bars agree/)
    expect(said.get('chart name').verdict).toBe('MATCH')
    for (const t of ['sameKind D', 'sameKind W']) expect(said.get(t).reason, t).toContain('bind-time-text')
    for (const t of ['number D', 'newest D', 'number W', 'newest W']) expect(said.get(t).reason, t).toContain('bar-index:window')
  }, 60000)
  it('351: what is not known of the other symbol is left unsettled, never the chart\'s', () => {
    const ask = (name, others, value = 'AAPL') => foldBound({ type: 'sym', value, args: [{ type: 'textop', name: 'eq', args: [{ type: 'symtext', name }, { type: 'str', value: 'NYSE' }] }] },
      bindConstsFor({ tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' }, others })).args[0].type
    expect(ask('prefix', [{ ticker: 'AAPL', spellings: ['NASDAQ'] }])).toBe('num')
    expect(ask('prefix', [{ ticker: 'AAPL', spellings: [''] }])).toBe('textop')
    expect(ask('prefix', undefined)).toBe('textop')
    expect(ask('ticker', undefined)).toBe('num')
    expect(ask('ticker', undefined, 'BRK-B')).toBe('textop')
    expect(ask('prefix', undefined, 'RDDT')).toBe('num')
  })
  it('352: a requested function reads the script\'s own changing values, worked out on the requested bars', () => {
    const cap = capture('352-rddt-1d')
    const g = gradeCapture(cap, { objectColour: true, paints: true })
    expect(g.verdict.plots.length).toBeGreaterThanOrEqual(22)
    for (const p of g.verdict.plots) expect(p.verdict, `${p.title}: ${p.reason}`).toBe('MATCH')
    expect(g.verdict.verdict).toBe('MATCH')
  }, 60000)
  it('352: a name two functions both use is refused, not mixed up', () => {
    expect(why(`var float kept = 0.0
kept := kept * 0.5 + close
inner() =>
    kept
outer() =>
    kept = open
    inner() + kept
plot(request.security(syminfo.tickerid, "W", outer()))`)).toContain('of its own')
  })
  const LIST = /fromList|names = array|for n in|s \+=|^ {4}s$|float s = 0\.0/
  it('258: a request in a block of a function, on every requested bar', () => {
    const cap = capture('258-rddt-1d')
    const text = cap.source.text.split('\n').filter((l) => !LIST.test(l) && !/NASDAQ/.test(l)).join('\n')
    const titles = [...text.matchAll(/^plot\(.*?, "([^"]+)", display/gm)].map((m) => m[1])
    expect(titles).toEqual(['inBlock D', 'inBranch D', 'inBlock W', 'inBranch W', 'mean W', 'close W'])
    const p = paste(text, { bars: toProductBars(cap) })
    expect(p.ok, p.reason).toBe(true)
    expect(p.errors).toEqual({})
    const theirs = theirsOf(cap)
    // (the newest bar of a run that reads a week shows nothing until its week is over)
    expect(titles.map((t, k) => [t, wrongBars(p.plots[k], theirs.get(t), 692)])).toEqual(titles.map((t) => [t, []]))
  })
  it('258: written in the request itself it counts every bar too', () => {
    const [a, b] = go(`var float r = na
if bar_index % 2 == 0
    r := request.security(syminfo.tickerid, timeframe.period, ta.sma(close, 3))
plot(r)
m = ta.sma(close, 3)
var float q = na
if bar_index % 2 == 0
    q := m
plot(q)`)
    expect(wrongBars(a, b)).toEqual([])
  })
  it('258: a request in an arm the settings never take does not stop the script', () => {
    const [a, b] = go(`string tf = input.timeframe("")
ent() =>
    ta.sma(close - close[1], 10)
var float cur = na
cur := tf != "" ? request.security(syminfo.tickerid, tf, ent()) : ent()
both() =>
    var float[] q = array.new<float>()
    q.push(cur)
    [q, cur]
var float r = na
if close > open
    if tf != ""
        [x, y] = request.security(syminfo.tickerid, tf, both(), lookahead = barmerge.lookahead_on)
        r := x.last() + y
    else
        [x, y] = both()
        r := x.last() + y
plot(r)
up = ta.sma(close - close[1], 10)
plot(ta.valuewhen(close > open, 2 * up, 0))`)
    expect(wrongBars(a, b)).toEqual([])
  })
  it('353: a name of a loop, and one two blocks declare, stay refused', () => {
    expect(why('f() =>\n    float s = 0.0\n    for i = 1 to 2\n        v = close * i\n        s += request.security(syminfo.tickerid, "W", v)\n    s\nplot(f())')).toContain('stands in a loop')
    expect(why('f() =>\n    float r = na\n    v = close\n    if open > close\n        float v = na\n        v := ta.sma(close, 3)\n        r := request.security(syminfo.tickerid, "W", v)\n    r + v\nplot(f())')).not.toBe(null)
  })
})
