// app/src/components/chart/engine/runtime/__tests__/intradayLists.test.js
//
// ─── LISTS OF INTRADAY BARS (`request.security_lower_tf`) ON THE PER-BAR RUN ────────────────────────────────────────
//
// Three parts: the gate closed (every refusal as it was, letter for letter), each rule on made-up bars with a control,
// and the three TradingView readings the rules were written from, replayed on committed captures of NYSE:RDDT.
// ⛔ The rules are graded on TradingView's own bars, so what holds of OUR bars (closes only, which timeframes) is set
// aside there, as `vendorHarness.lowerTf130.test.js` does; the tests of that scope switch it back on (`scope.ours`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'

const scope = vi.hoisted(() => ({ ours: false }))
vi.mock('../../lowerTfProven.js', async (orig) => {
  const m = await orig()
  return { ...m, lowerTfSeriesUnproven: (t) => (scope.ours ? m.lowerTfSeriesUnproven(t) : null) }
})
vi.mock('../../lowerTfServing.js', async (orig) => {
  const m = await orig()
  return { ...m, lowerTfCodeUnproven: (c) => (scope.ours ? m.lowerTfCodeUnproven(c) : null) }
})
vi.setConfig({ testTimeout: 120000 })
beforeEach(() => {
  scope.ours = false
  vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1')
  resetRuntimeSessions()
  resetRuntimeLedgers()
})
afterEach(() => vi.unstubAllEnvs())

const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const pine = (body, v = 6) => `//@version=${v}\nindicator("t")\n${body}`
const LTF = (tf, expr, more = '') => `request.security_lower_tf(syminfo.tickerid, "${tf}", ${expr}${more})`
const build = (src, basePeriod = 'D') => buildRuntimeIr(src, { bars: [], inputs: {}, objectsInRun: true, pane: true, basePeriod, symbol: SYMBOL })
const refusal = (src, basePeriod) => { const b = build(src, basePeriod); return b.ok ? null : b.refusal }

describe('the gate closed: refused as before, letter for letter', () => {
  const WHY = 'this request could not be resolved to one symbol and one servable timeframe. The engine reads another symbol as `sym` '
    + '(limited to the benchmark roster) and another timeframe as `tf` (weekly and monthly from daily bars); what stops this one is that '
    + 'its arguments do not fold to those — `request.security_lower_tf`: lower-tf:intrabar-array: an intrabar ARRAY (one value per '
    + '`60` bar inside each chart bar) has no column here. TradingView\'s array is the regular session\'s intrabars in time order '
    + '(its size, first, last and sum are captured, `vw-lower-tf-spy-1d-2026-09-30` L09–L12); a plain `request.security` at that '
    + 'timeframe reads the last of them and is served'
  // (every line below was run through this branch's parent, `pine/next-150`, and refused with exactly these)
  const CASES = {
    [`a = ${LTF('60', 'close')}\nplot(array.size(a))`]: ['pine:request', WHY],
    [`plot(array.sum(${LTF('60', 'close')}))`]: ['pine:request', WHY],
    [`a = ${LTF('60', 'volume')}\nplot(array.sum(a))`]: ['pine:request', WHY],
    [`a = ${LTF('60', 'close')}\nplot(a.size())`]: ['pine:type', 'a user-defined type is outside the node shapes this engine stores — `a.size`'],
    [`a = ${LTF('D', 'close')}\nplot(array.size(a))`]: ['pine:request', WHY.replace('`60` bar', '`D` bar')],
    [`a = ${LTF('W', 'close', ', ignore_invalid_timeframe = true')}\nplot(na(a) ? 1 : 0)`]: ['pine:request', WHY.replace('`60` bar', '`W` bar')],
  }
  it.each(Object.entries(CASES))('%s', (body, [guard, message]) => {
    vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '')
    for (const tf of ['D', '60']) expect(refusal(pine(body), tf)).toMatchObject({ guard, message })
  })
  it('CONTROL: the gate open, the same lines are served', () => {
    expect(Object.keys(CASES).map((b) => refusal(pine(b))?.guard ?? null)).toEqual([null, null, null, null, null, null])
  })
})

// ─── MADE-UP BARS: listed Monday 2024-07-01 at 13:15, a half day on Wednesday the 3rd, closed on the 4th ───────────────
const DAYS = [['2024-07-01', '13:15', 16], ['2024-07-02', '09:30', 16], ['2024-07-03', '09:30', 13], ['2024-07-05', '09:30', 16], ['2024-07-08', '09:30', 16]]
const utc = (day, hm) => Date.parse(`${day}T${hm}:00-04:00`) / 1000
let tick = 0
/** The store's bars of `m` minutes, extended hours included (their prices are wild: a list that took one would show it). */
const STORE = Object.fromEntries([5, 15].map((m) => [m, DAYS.flatMap(([day, open, close], d) => {
  const from = utc(day, open)
  const to = utc(day, `${close}:00`.slice(0, 5))
  const out = d ? [{ t: utc(day, '08:00'), o: 1e6, h: 1e6, l: 1e6, c: 1e6, v: 1 }] : []
  for (let t = from; t < to; t += m * 60) { tick += 1; const c = 100 + ((tick * 37) % 23) + tick / 100; out.push({ t, o: c - 1, h: c + 2, l: c - 2, c, v: 10 }) }
  out.push({ t: to, o: 1e6, h: 1e6, l: 1e6, c: 1e6, v: 1 })
  return out
})]))
/** Those bars grouped into `m` minutes from the open, by hand. */
const grouped = (m, day, src = 15) => {
  const by = new Map()
  const end = utc(day, `${DAYS.find((d) => d[0] === day)[2]}:00`)
  for (const b of STORE[src]) {
    if (b.t < utc(day, '09:30') || b.t >= end) continue
    const k = Math.floor((b.t - utc(day, '09:30')) / (m * 60))
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(b)
  }
  return [...by].map(([k, bs]) => ({ t: utc(day, '09:30') + k * m * 60, o: bs[0].o, h: Math.max(...bs.map((b) => b.h)), l: Math.min(...bs.map((b) => b.l)), c: bs.at(-1).c, v: 9 }))
}
// (the chart's daily close is its own, never the last intraday one)
const DAILY = DAYS.map(([day], i) => ({ ...grouped(390, day)[0], t: utc(day, '09:30'), c: 500 + i, v: 1000 }))
const HOURLY = DAYS.flatMap(([day]) => grouped(60, day))
const HOUR_DAYS = DAYS.map(([day]) => grouped(60, day))
const SUPPLY = new Map(Object.entries(STORE).map(([m, bars]) => [m, { bars, status: 'available' }]))
const ctxOf = (tf, more = {}) => ({ tf, newestBarIsForming: false, historyFromListing: true, symbol: SYMBOL, secondary: new Map(), exchangeOf: () => null, lowerTf: SUPPLY, ...more })
/** ⛔ `anyStart`: without the member door's stamp that the run must begin at the listing (`runtimeHistory`), whose own refusal
 *  would answer before the supply does. */
const doc = (source, n, anyStart = false) => ({ id: 'lists', meta: anyStart ? {} : { runtimeHistory: 'listing' },
  compute: { kind: 'runtime', fn: 'runtime:lists', source, outputs: Object.fromEntries(Array.from({ length: n }, (_, k) => [`p${k}`, k])) } })
/** Every plotted column of `body`. */
const run = (body, { tf = 'D', rows = tf === 'D' ? DAILY : HOURLY, v = 6, anyStart = false, ...ctx } = {}) => {
  const n = (body.match(/^plot\(/gm) || []).length
  const out = computeRuntimeColumns(doc(pine(body, v), n, anyStart), rows, ctxOf(tf, ctx))
  return Array.from({ length: n }, (_, k) => Array.from(out[`p${k}`]))
}
const stopOf = (f) => { try { f(); return null } catch (e) { return e } }
const NA = NaN

describe('1. which bars, in order, regular hours only', () => {
  it('on a daily chart: 7, 26 and 78 of them, 4, 14 and 42 on a half day, and from the first trade on the listing day', () => {
    expect(run(['60', '15', '5'].map((tf) => `plot(array.size(${LTF(tf, 'close')}))`).join('\n')))
      .toEqual([[4, 7, 4, 7, 7], [11, 26, 14, 26, 26], [33, 78, 42, 78, 78]])
  })
  it('on an hourly chart: 4 and 12 of them, 2 and 6 in the 15:30 bar', () => {
    const [a, b] = run(`plot(array.size(${LTF('15', 'close')}))\nplot(array.size(${LTF('5', 'close')}))`, { tf: '60' })
    expect(a.slice(0, 11)).toEqual([1, 4, 4, 2, 4, 4, 4, 4, 4, 4, 2])
    expect(b.slice(0, 11)).toEqual([3, 12, 12, 6, 12, 12, 12, 12, 12, 12, 6])
  })
  it('oldest first, every price its own bar\'s', () => {
    const [first, last, high, low] = run(`a = ${LTF('60', 'close')}\n[h, l] = ${LTF('60', '[high, low]')}\nplot(a.first())\nplot(a.last())\nplot(h.max())\nplot(l.min())`)
    expect(first).toEqual(HOUR_DAYS.map((d) => d[0].c))
    expect(last).toEqual(HOUR_DAYS.map((d) => d.at(-1).c))
    expect(high).toEqual(HOUR_DAYS.map((d) => Math.max(...d.map((b) => b.h))))
    expect(low).toEqual(HOUR_DAYS.map((d) => Math.min(...d.map((b) => b.l))))
  })
})

describe('2. the expression runs on the intraday bars, with their own past', () => {
  const all = HOURLY.map((b) => b.c)
  const lastAt = HOUR_DAYS.map((_, i) => HOUR_DAYS.slice(0, i + 1).flat().length - 1)
  it('an average, the bar before, a counter kept in a `var`, `bar_index` and `time`, carried on across days', () => {
    const [sma, move, first, n, at, t] = run(`f() =>\n    var int n = 0\n    n += 1\n    n\n`
      + `s = ${LTF('60', 'ta.sma(close, 5)')}\nd = ${LTF('60', 'close - close[1]')}\nc = ${LTF('60', 'f()')}\nb = ${LTF('60', 'bar_index')}\nt = ${LTF('60', 'time')}\n`
      + 'plot(s.last())\nplot(d.last())\nplot(d.first())\nplot(c.last())\nplot(b.last())\nplot(t.first())')
    lastAt.forEach((j, i) => {
      if (j < 4) expect(sma[i]).toBeNaN()
      else expect(sma[i]).toBeCloseTo(all.slice(j - 4, j + 1).reduce((a, b) => a + b) / 5, 9)
      expect(move[i]).toBeCloseTo(all[j] - all[j - 1], 9)
    })
    expect(first[0]).toBeNaN()                               // the listing day's first bar has none before it
    expect(first[1]).toBeCloseTo(all[4] - all[3], 9)         // …and the next day's first reads across the night
    expect(n).toEqual(lastAt.map((j) => j + 1))
    expect(at).toEqual(lastAt)
    expect(t).toEqual(HOUR_DAYS.map((d) => d[0].t * 1000))
  })
  it('CONTROL: the chart\'s own `bar_index` counts days', () => {
    expect(run('plot(bar_index)')[0]).toEqual([0, 1, 2, 3, 4])
  })
})

describe('3. several values, and true / false', () => {
  it('one list a value, all of one length, from a bracket list and from a function that hands back two', () => {
    const [a, b, c, d] = run('g(x) =>\n    y = x - x[1]\n    [y, ta.sma(x, 3)]\n'
      + `[o, k] = ${LTF('60', '[open, close]')}\n[p, q] = ${LTF('60', 'g(close)')}\nplot(o.size())\nplot(k.size())\nplot(p.size())\nplot(q.last())`)
    expect([a, b, c]).toEqual([[4, 7, 4, 7, 7], [4, 7, 4, 7, 7], [4, 7, 4, 7, 7]])
    HOUR_DAYS.forEach((_, i) => {
      const upTo = HOUR_DAYS.slice(0, i + 1).flat().map((x) => x.c)
      expect(d[i]).toBeCloseTo(upTo.slice(-3).reduce((x, y) => x + y) / 3, 9)
    })
  })
  it('a comparison gives a list of true / false', () => {
    const [up, every, some, count] = run(`u = ${LTF('60', 'close > close[1]')}\ng = ${LTF('60', 'close > open')}\nint n = 0\nfor x in g\n    if x\n        n += 1\n`
      + 'plot(u.last() ? 1 : 0)\nplot(g.every() ? 1 : 0)\nplot(g.some() ? 1 : 0)\nplot(n)')
    const ups = HOUR_DAYS.map((d) => d.filter((b) => b.c > b.o).length)
    expect(up).toEqual(HOUR_DAYS.map((_, i) => { const u = HOUR_DAYS.slice(0, i + 1).flat(); return u.at(-1).c > u.at(-2).c ? 1 : 0 }))
    expect(every).toEqual(ups.map((n, i) => (n === HOUR_DAYS[i].length ? 1 : 0)))
    expect(some).toEqual(ups.map((n) => (n ? 1 : 0)))
    expect(count).toEqual(ups)
    expect(new Set(ups).size).toBeGreaterThan(1)
  })
  it('CONTROL: names and values that do not match in number are refused', () => {
    expect(refusal(pine(`[a, b] = ${LTF('60', '[open, high, low]')}\nplot(a.size())`)).guard).toBe('runtime:statement')
  })
  it('texts and records (engine 155, `hist-check-636`); ⛔ a list of lists is refused by name: Pine has none', () => {
    const last = run(`a = ${LTF('60', 'close')}\nplot(a.last())`)
    expect(run(`a = ${LTF('60', 'str.tostring(close)')}\nplot(str.tonumber(a.last()))`)).toEqual(last)
    expect(run(`type P\n    float x\na = ${LTF('60', 'P.new(close)')}\nplot(a.last().x)`)).toEqual(last)
    expect(refusal(pine(`a = ${LTF('60', 'array.from(close, open)')}\nplot(a.size())`)).guard).toBe('lower-tf:expression')
  })
})

describe('4. the chart\'s own timeframe', () => {
  it('one item, the chart bar\'s own value, however the timeframe is written', () => {
    for (const tf of ['"D"', '"1D"', 'timeframe.period', '""']) {
      expect(run(`d = request.security_lower_tf(syminfo.tickerid, ${tf}, close)\nplot(d.size())\nplot(d.first())`), tf).toEqual([[1, 1, 1, 1, 1], [500, 501, 502, 503, 504]])
    }
    expect(run(`d = ${LTF('60', 'close')}\nplot(d.size())\nplot(d.first() - close)`, { tf: '60' })).toEqual([HOURLY.map(() => 1), HOURLY.map(() => 0)])
  })
  it('CONTROL: the last of the intraday closes is another number', () => {
    expect(run(`a = ${LTF('60', 'close')}\nplot(a.last() == close ? 1 : 0)`)[0]).toEqual([0, 0, 0, 0, 0])
  })
})

describe('5. a timeframe above the chart\'s', () => {
  it('is `na`, not an empty list, with `ignore_invalid_timeframe = true`', () => {
    const opt = ', ignore_invalid_timeframe = true'
    expect(run(`w = ${LTF('W', 'close', opt)}\nplot(na(w) ? -1 : w.size())`)[0]).toEqual([-1, -1, -1, -1, -1])
    expect(run(`w = ${LTF('D', 'close', opt)}\nplot(na(w) ? -1 : w.size())`, { tf: '60' })[0]).toEqual(HOURLY.map(() => -1))
  })
  it('without it, or with false, the script is refused by name', () => {
    for (const opt of ['', ', ignore_invalid_timeframe = false']) expect(refusal(pine(`w = ${LTF('W', 'close', opt)}\nplot(w.size())`)).guard).toBe('lower-tf:above-chart')
    expect(refusal(pine(`w = ${LTF('D', 'close')}\nplot(w.size())`), '60').guard).toBe('lower-tf:above-chart')
  })
  it('CONTROL: the option changes nothing below the chart, and one that changes from bar to bar is refused', () => {
    expect(run(`plot(array.size(${LTF('60', 'close', ', ignore_invalid_timeframe = true')}))`)[0]).toEqual([4, 7, 4, 7, 7])
    expect(refusal(pine(`plot(array.size(${LTF('60', 'close', ', ignore_invalid_timeframe = close > open')}))`)).guard).toBe('lower-tf:list-argument')
  })
})

describe('6. the list of the bar before, and lists as ordinary arrays', () => {
  it('`a[1]` is the list of the chart bar before', () => {
    const [size, last] = run(`a = ${LTF('60', 'close')}\nplot(bar_index > 0 ? array.size(a[1]) : na)\nplot(bar_index > 0 ? array.last(a[1]) : na)`)
    expect(size).toEqual([NA, 4, 7, 4, 7])
    expect(last).toEqual([NA, ...HOUR_DAYS.slice(0, -1).map((d) => d.at(-1).c)])
  })
  it('loops, functions, methods, and a kept array they are pushed into', () => {
    const [sum, viaFn, kept, sorted, joined] = run('total(float[] xs) =>\n    float t = 0\n    for x in xs\n        t += x\n    t\nvar float[] all = array.new<float>()\n'
      + `a = ${LTF('60', 'close')}\nfloat s = 0\nfor [i, x] in a\n    s += x\n    all.push(x)\nc = a.copy()\nc.sort(order.descending)\n`
      + `plot(s)\nplot(total(${LTF('60', 'close')}))\nplot(all.size())\nplot(c.first())\nplot(a.concat(array.from(1.0)).size())`)
    const want = HOUR_DAYS.map((d) => d.reduce((t, b) => t + b.c, 0))
    want.forEach((w, i) => { expect(sum[i]).toBeCloseTo(w, 9); expect(viaFn[i]).toBeCloseTo(w, 9) })
    expect(kept).toEqual([4, 11, 15, 22, 29])
    expect(sorted).toEqual(HOUR_DAYS.map((d) => Math.max(...d.map((b) => b.c))))
    expect(joined).toEqual([5, 8, 5, 8, 8])
  })
  it('CONTROL: changing the list a line got changes no other call\'s', () => {
    expect(run(`f() => ${LTF('60', 'close')}\na = f()\na.clear()\nb = f()\nplot(a.size())\nplot(b.size())`)).toEqual([[0, 0, 0, 0, 0], [4, 7, 4, 7, 7]])
  })
})

describe('7. a call in an arm of `?:` or in a block', () => {
  it('has every intraday bar behind it, whichever bars the arm is taken on', () => {
    const body = (pick) => `f() =>\n    var int n = 0\n    n += 1\n    n\n${pick}\nplot(x.last())`
    const always = run(body(`x = ${LTF('60', 'f()')}`))
    expect(run(body(`x = bar_index % 2 == 0 ? ${LTF('60', 'f()')} : ${LTF('60', 'f()')}`))).toEqual(always)
    const [some] = run(`f() =>\n    var int n = 0\n    n += 1\n    n\nfloat y = na\nif bar_index % 2 == 0\n    z = ${LTF('60', 'f()')}\n    y := z.last()\nplot(y)`)
    expect(some).toEqual(always[0].map((v, i) => (i % 2 ? NA : v)))
  })
})

describe('8. where our intraday bars begin and end: empty before the first, waited for after the newest', () => {
  const since = (day) => new Map([['15', { bars: STORE[15].filter((b) => b.t >= utc(day, '04:00')), status: 'available' }]])
  const SIZE = `a = ${LTF('60', 'close')}\nplot(a.size())`
  it('before the first bar held: an empty list and `na`, and the run starts at the chart\'s first bar (`hist-check-647`)', () => {
    const o = run(`a = ${LTF('60', 'close')}\nvar float n = 0\nn += a.size()\nplot(a.size())\nplot(n)\nplot(na(a) ? 1 : 0)\nplot(request.security(syminfo.tickerid, "60", close))\nplot(nz(request.security(syminfo.tickerid, "60", close), -1))`, { lowerTf: since('2024-07-03') })
    expect(o[0]).toEqual([0, 0, 4, 7, 7])
    expect(o[1]).toEqual([0, 0, 4, 11, 18])
    expect(o[2]).toEqual([0, 0, 0, 0, 0])
    expect(o[3].map(Number.isNaN)).toEqual([true, true, false, false, false])
    expect(o[4].slice(0, 2)).toEqual([-1, -1])
  })
  it('an expression that looks back, counts or averages starts with the first bar held', () => {
    const o = run(`a = ${LTF('60', 'close - close[4]')}\nb = ${LTF('60', 'bar_index')}\nc = 0\nfor x in a\n    c += na(x) ? 1 : 0\nplot(a.size())\nplot(c)\nplot(b.size() > 0 ? b.last() : -1)`, { lowerTf: since('2024-07-03') })
    expect(o).toEqual([[0, 0, 4, 7, 7], [0, 0, 4, 0, 0], [-1, -1, 3, 10, 17]])
  })
  it('a missing bar in the middle is a minute in which nothing traded', () => {
    const but = (f) => new Map([['15', { bars: STORE[15].filter(f), status: 'available' }]])
    expect(run(SIZE, { lowerTf: but((b) => b.t !== utc('2024-07-03', '11:00')) })[0]).toEqual([4, 7, 4, 7, 7])
    expect(run(SIZE, { lowerTf: but((b) => b.t < utc('2024-07-03', '10:30') || b.t >= utc('2024-07-03', '11:30')) })[0]).toEqual([4, 7, 3, 7, 7])
  })
  it('the newest day has the bars so far; one whose first has not arrived is waited for', () => {
    const until = (hm) => new Map([['15', { bars: STORE[15].filter((b) => b.t < utc('2024-07-08', hm)), status: 'available' }]])
    expect(run(SIZE, { lowerTf: until('12:00'), newestBarIsForming: true })[0]).toEqual([4, 7, 4, 7, 3])
    expect(run(SIZE, { lowerTf: until('09:30'), newestBarIsForming: true })[0]).toEqual([4, 7, 4, 7, NA])
  })
  it('no bars in hand: waited for while they load, refused by name when there are none', () => {
    expect(stopOf(() => run(SIZE, { lowerTf: new Map([['15', { bars: [], status: 'loading' }]]) })).pending).toBe(true)
    expect(stopOf(() => run(SIZE, { lowerTf: null })).guard).toBe('lower-tf:no-bars')
  })
})

describe('9. OUR bars: every price, the volume and every length (the owner\'s ruling of 2026-12-25)', () => {
  const guardOf = (tf, expr) => refusal(pine(`g(x) => x * 2\nh() => volume + 1\na = ${LTF(tf, expr)}\nplot(a.size())`))?.guard ?? null
  it('are read', () => {
    scope.ours = true
    for (const expr of ['close', 'high', 'open', 'hl2', 'time', 'close > open', 'g(low)', '[close, high]', 'volume', 'ta.sma(volume, 3)', 'h()', '[close, volume]']) {
      for (const tf of ['1', '5', '60']) expect(guardOf(tf, expr), `${expr} at ${tf}`).toBe(null)
    }
  })
  it('CONTROL: the chart\'s own bars are the chart\'s: its high is read', () => {
    scope.ours = true
    expect(guardOf('D', 'high')).toBe(null)
  })
})

describe('what no reading shows is refused by name', () => {
  const g = (call, tf = 'D', before = '') => refusal(pine(`${before}a = ${call}\nplot(array.size(a))`), tf)?.guard ?? null
  it('other timeframes, charts, symbols, sessions and options', () => {
    for (const tf of ['30S', '1441', '1.5']) expect(g(LTF(tf, 'close')), tf).toMatch(/^(lower-tf:not-served|lower-tf:above-chart|pine:request|runtime:request)$/)
    for (const [tf, on] of [['60', 'W'], ['5', '15'], ['30', '60']]) expect(g(LTF(tf, 'close'), on), `${tf} on ${on}`).toBe('lower-tf:unwitnessed')
    expect(g(LTF('D', 'close'), 'W')).toBe('lower-tf:not-served')
    // (engine 155: another symbol's are read, `hist-check-658`; one this chart holds nothing of is not)
    expect(g('request.security_lower_tf("AMEX:SPY", "60", close)')).toBe(null)
    expect(g('request.security_lower_tf("BINANCE:BTCUSDT", "60", close)')).toBe('lower-tf:other-symbol')
    // ⛔ nor is an index, a breadth or economic series or a coin: UCT holds the bars inside a day of US listings alone (a coin's hours: `hist-check-918`)
    for (const s of ['BTCUSD', 'COINBASE:BTCUSD', 'SPX', 'SP:SPX', 'VIX', 'USI:ADD', 'ADD', 'USI:PCCE', 'FRED:DGS10', 'INDEX:ADDN', 'BINANCE:BTCUSDT.P']) expect(g(`request.security_lower_tf("${s}", "60", close)`), s).toBe('lower-tf:other-symbol')
    for (const s of ['SPY', 'NASDAQ:QQQ', 'NYSE:GE']) expect(g(`request.security_lower_tf("${s}", "60", close)`), s).toBe(null)
    // (this symbol's extended hours are read too, `hist-check-659`; another symbol's are not)
    expect(g('request.security_lower_tf(ticker.new(syminfo.prefix, syminfo.ticker, session.extended), "60", close)')).toBe(null)
    expect(g('request.security_lower_tf(ticker.new("AMEX", "SPY", session.extended), "60", close)')).toMatch(/^lower-tf:(session|other-symbol)$/)
    expect(g(LTF('60', 'close', ', currency = currency.EUR'))).toBe('lower-tf:list-argument')
    expect(g('request.security_lower_tf("BINANCE:BTCUSDT", "60", close, ignore_invalid_symbol = true)')).toBe('lower-tf:other-symbol')
    expect(g(LTF('60', 'close', ', true'))).toBe('lower-tf:list-argument')
  })
  it('a timeframe worked out while the bars run', () => {
    // (engine 155: v6 picks among periods written out, `hist-check-640`; one that is worked out stays refused)
    expect(g('request.security_lower_tf(syminfo.tickerid, close > open ? "60" : "15", close)')).toBe(null)
    expect(g('request.security_lower_tf(syminfo.tickerid, str.tostring(close > open ? 60 : 15), close)')).toBe('runtime:request')
  })
  it('CONTROL: an option that changes nothing for the chart\'s own symbol is read (`hist-check-576` A1-A6)', () => {
    for (const more of [', ignore_invalid_symbol = true', ', currency = currency.USD', ', currency = syminfo.currency', ', currency = currency.NONE', ', currency = "USD"']) expect(g(LTF('60', 'close', more)), more).toBe(null)
  })
  it('an expression that reads the bar\'s state, another request or a clock field', () => {
    for (const expr of ['timenow', 'last_bar_time', 'syminfo.session == session.regular ? 1 : 0', 'session.islastbar ? 1 : 0']) expect(g(LTF('60', expr)), expr).toBe('lower-tf:expression')
    // (another request of this symbol's bars: `hist-check-642`, read since, `requestInsideRequest.test.js`)
    expect(g(LTF('60', 'request.security(syminfo.tickerid, "D", close)'))).toBe(null)
    expect(g(LTF('60', 'k()'), 'D', 'k() => request.security(syminfo.tickerid, "D", close)\n')).toBe(null)
    expect(g(LTF('60', 't'), 'D', 'var float t = 0.0\nt := t + close\n')).toBe(null)   // (`hist-check-575`, read since)
  })
  it('CONTROL: a timeframe from a setting, a choice between settings, or a parameter each call fixes is read', () => {
    const before = 'tf = input.timeframe("60")\nfine = input.bool(true)\nf(t) => request.security_lower_tf(syminfo.tickerid, t, close)\n'
    const [a, b, c, d] = run(`${before}plot(array.size(request.security_lower_tf(syminfo.tickerid, tf, close)))\nplot(array.size(request.security_lower_tf(syminfo.tickerid, fine ? "15" : "60", close)))\nplot(array.size(f("15")))\nplot(array.size(f("60")))`)
    expect([a, b, c, d]).toEqual([[4, 7, 4, 7, 7], [11, 26, 14, 26, 26], [11, 26, 14, 26, 26], [4, 7, 4, 7, 7]])
  })
})

// ─── THE READINGS ───────────────────────────────────────────────────────────────────────────────────────────────────────
const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (id) => JSON.parse(readFileSync(resolve(DIR, `${id}.json`), 'utf8'))
/** The bars of these captures as one series; where two hold the same bar the later capture's stands. */
const barsOf = (...ids) => {
  const at = new Map()
  for (const id of ids) for (const [t, o, h, l, c, v] of load(id).bars.rows) at.set(t, { t, o, h, l, c, v })
  return [...at.values()].sort((a, b) => a.t - b.t)
}
const M60 = () => barsOf('hist-check-253-rddt-60-2026-12-23')                                     // from the listing
const M15 = () => barsOf('vw-bar-counters-rddt-15-2026-09-30', 'hist-check-304-rddt-15-2026-12-23') // from the listing
const M5 = () => barsOf('vw-bar-counters-rddt-5-2026-09-30', 'vw-bar-origin-rddt-5-2026-10-02')     // 2025-09-22 to 2026-10-02

/** The capture's own script without the lines `drop` names, replayed over `rows`: `{column: [compared, not reached]}`. */
const replay = (id, { tf, rows, supply, drop, anyStart = false }) => {
  const d = load(id)
  const source = d.source.text.split('\n').filter((l) => !drop.test(l)).join('\n')
  const titles = [...source.matchAll(/^plot\(.*"([^"]+)"\)$/gm)].map((m) => m[1])
  const lowerTf = new Map(Object.entries(supply).flatMap(([code, bars]) => [[`code:${code}`, { bars, status: 'available', sourceCode: code }], [code, { bars, status: 'available' }]]))
  const out = computeRuntimeColumns(doc(source, titles.length, anyStart), rows, ctxOf(tf, { lowerTf }))
  const at = new Map(rows.map((b, i) => [b.t, i]))
  // (only chart bars the committed intraday bars reach: before them TradingView's own list has items)
  const from = !anyStart ? -Infinity : Math.max(...Object.values(supply).map((b) => rows.find((r) => r.t >= b[0].t).t))
  const wrong = []
  const counts = {}
  titles.forEach((title, k) => {
    const col = d.study.plots.findIndex((p) => p.title === title) + 1
    expect(col, title).toBeGreaterThan(0)
    counts[title] = [0, 0]
    for (const row of d.plotValues.rows) {
      const i = row[0] < from ? undefined : at.get(row[0])
      const ours = i === undefined ? undefined : out[`p${k}`][i]
      const theirs = row[col]
      if (ours === undefined || (Number.isNaN(ours) && theirs !== null)) { counts[title][1] += 1; continue }
      counts[title][0] += 1
      if (theirs === null ? !Number.isNaN(ours) : !(Math.abs(ours - theirs) <= 1e-9 * Math.max(1, Math.abs(theirs)))) wrong.push([title, i, theirs, ours])
    }
  })
  expect(wrong.slice(0, 5)).toEqual([])
  return counts
}
const each = (names, n) => Object.fromEntries(names.map((t) => [t, n]))

describe('TradingView readings, replayed on its own intraday bars', () => {
  it('hist-check-407, "60" on a daily chart: 18 columns on all 693 bars (volume is refused)', () => {
    const counts = replay('hist-check-407-rddt-1d-2026-12-24', { tf: 'D', rows: barsOf('hist-check-407-rddt-1d-2026-12-24'), supply: { 60: M60() }, drop: /^v =|"e1 volume"/ })
    expect(counts).toEqual(each(['a1 size', 'a2 first', 'a3 last', 'a4 avg', 'b1 open', 'b2 high', 'b3 low', 'c1 sma', 'c2 sma first', 'c3 count',
      'd1 time', 'd2 time last', 'd3 index', 'f1 same size', 'f2 same', 'f3 above', 'g1 up', 'h1 past'], [693, 0]))
  })
  const FIVE = /^b =|"a2 size"|"a4 last"/
  const FIFTEEN = ['a1 size', 'a3 first', 'b1 moves', 'b2 ema', 'b3 first move', 'c1 arm', 'c2 arm', 'd1 kept', 'e1 stdev']
  it('hist-check-398, "15" on a daily chart: 9 columns on all 693 bars', () => {
    expect(replay('hist-check-398-rddt-1d-2026-12-24', { tf: 'D', rows: barsOf('hist-check-398-rddt-1d-2026-12-24'), supply: { 15: M15() }, drop: FIVE })).toEqual(each(FIFTEEN, [693, 0]))
  })
  it('hist-check-398, "15" on an hourly chart: 9 columns on all 1,630 bars', () => {
    expect(replay('hist-check-398-rddt-60-2026-12-24', { tf: '60', rows: M60(), supply: { 15: M15() }, drop: FIVE })).toEqual(each(FIFTEEN, [1630, 0]))
  })
  const REST = /^(?!\/\/|indicator|b =|plot\(.*"(a2 size|a4 last)")/
  it('hist-check-398, "5" on a daily and on an hourly chart: every bar the committed 5-minute bars reach', () => {
    const five = M5()
    const upTo = (rows) => rows.filter((b) => b.t <= five.at(-1).t)
    expect(replay('hist-check-398-rddt-1d-2026-12-24', { tf: 'D', rows: upTo(barsOf('hist-check-398-rddt-1d-2026-12-24')), supply: { 5: five }, drop: REST, anyStart: true }))
      .toEqual(each(['a2 size', 'a4 last'], [260, 433]))
    expect(replay('hist-check-398-rddt-60-2026-12-24', { tf: '60', rows: upTo(M60()), supply: { 5: five }, drop: REST, anyStart: true }))
      .toEqual(each(['a2 size', 'a4 last'], [1234, 396]))
  })
  // ⭐⭐⭐ ENGINE 155: TradingView's one-minute bars begin on day 435, at 12:57. Ours are made up from that minute on; what is compared is
  // where there is something and where there is not, and the totals of the days that have any.
  it('hist-check-647, where the intraday history begins inside the chart: empty and `na` before it, and the script runs from the first bar', () => {
    const d = load('hist-check-647-rddt-1d-2026-12-25')
    const rows = barsOf('hist-check-647-rddt-1d-2026-12-25')
    const column = (t) => d.plotValues.rows.map((r) => r[d.study.plots.findIndex((p) => p.title === t) + 1])
    const begins = column('a1').findIndex((v) => v > 0)
    expect([begins, rows.length, column('a2')[begins]]).toEqual([435, 694, 207])
    const opens = column('a2').slice(begins)
    const minutes = rows.slice(begins).flatMap((r, i) => [0, 1, 2].map((m) => ({ t: r.t + (opens[i] + m) * 60, o: 1, h: 1, l: 1, c: 1, v: 1 })))
    const source = [...d.source.text.split('\n').filter((l) => /^\/\/@|^indicator|^(t1|s1) =|^missing|^ {4}|"(a[1-4]|c1)"/.test(l) && !/days|v5/.test(l)),
      'var int days = 0', 'days += t1.size() > 0 ? 1 : 0', 'plot(days, "days")'].join('\n')
    const out = computeRuntimeColumns(doc(source, 6), rows, ctxOf('D', { lowerTf: new Map([['1', { bars: minutes, status: 'available' }]]) }))
    const has = (vs) => vs.map((v) => !(v === null || Number.isNaN(v) || v === 0))
    expect(has(Array.from(out.p0))).toEqual(has(column('a1')))
    expect(Array.from(out.p1)).toEqual(column('a2'))
    expect(Array.from(out.p2).slice(0, begins)).toEqual(column('a3').slice(0, begins))
    expect(Array.from(out.p3)).toEqual(column('a4'))   // an empty list is not `na`
    expect(has(Array.from(out.p4))).toEqual(has(column('c1')))
    expect(out.p5[693]).toBe(259)
  })
  // ⭐⭐⭐ ENGINE 153: any whole number of minutes, and one value of the bars inside (`request.security` below the chart)
  const A = (...ns) => ns.map((n) => `A${n}`)
  const to = (from, end) => Array.from({ length: end - from + 1 }, (_, i) => from + i)
  const held = (id, bars) => barsOf(id).filter((b) => b.t <= bars.at(-1).t)
  it('hist-check-568, 30 to 720 minutes on a daily chart: how many, when the first, second and last open, and the first close', () => {
    const id = 'hist-check-568-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15() }, drop: /^$/ })).toEqual(each(A(...to(1, 45)), [693, 1]))
  })
  it('hist-check-569, 540 and 1440 minutes from the listing, and 10 and 20 where the committed 5-minute bars reach', () => {
    const id = 'hist-check-569-rddt-1d-2026-12-24'
    const only = (...ns) => new RegExp(`^(?!//|indicator|t =|[xy][${ns.join('')}] =|plot\\([xy][${ns.join('')}]\\.)`)
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15() }, drop: only(8, 9) })).toEqual(each(A(...to(36, 45)), [693, 1]))
    const five = replay(id, { tf: 'D', rows: held(id, M5()), supply: { 5: M5() }, drop: only(5, 6), anyStart: true })
    expect(five).toEqual(each(A(...to(21, 30)), [260, 434]))
  })
  it('hist-check-567, one value against the list: the last inside, the first with look-ahead on, `gaps_on` too, 15 columns', () => {
    const id = 'hist-check-567-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15(), 60: M60() }, drop: /^v15|"A10"/ })).toEqual(each(A(...to(1, 9), ...to(11, 17)), [693, 1]))
  })
  it('hist-check-570: running values of the script, when a bar ends, the clock, true / false, several at once, the bar count', () => {
    const id = 'hist-check-570-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15(), 60: M60() }, drop: /^t[12] =|"A([1-5]|17|18|20)"/ })).toEqual(each(A(...to(6, 16), 19), [693, 1]))
  })
  it('hist-check-571: the timeframe, the state and the session an expression reads there are the intraday bar\'s own', () => {
    const id = 'hist-check-571-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15(), 60: M60() }, drop: /"A(5|10|14|16|24)"/ })).toEqual(each(A(1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 15, ...to(17, 23), 25), [693, 1]))
  })
  it('hist-check-574: a window holds the bars that open in it and counts them from its own start; periods are cut from 09:30', () => {
    const id = 'hist-check-574-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15(), 60: M60() }, drop: /"A(1[1-9]|2[678])"/ })).toEqual(each(A(...to(1, 10), ...to(20, 25)), [693, 1]))
  })
  it('hist-check-574, weeks and months: every one is in the regular hours, from its Monday or the first of the month', () => {
    const id = 'hist-check-574-rddt-1d-2026-12-24'
    const rows = barsOf(id)
    const counts = replay(id, { tf: 'D', rows, supply: {}, drop: /^(?!\/\/|indicator|t =|in1|off|plot\(.*"A(11|12|13|15|17)")/ })
    expect(counts).toEqual(each(A(11, 12, 13, 15, 17), [694, 0]))
    expect(refusal(pine('plot(request.security(syminfo.tickerid, "W", na(time(timeframe.period, "1000-1100")) ? 0 : 1))')).message).toContain('only the regular hours')
  })
  it('hist-check-575: what the script builds up is built up on the intraday bars: a sum kept in a `var`, a value an `if` writes, a record\'s fields', () => {
    const id = 'hist-check-575-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 60: M60() }, drop: /^l(9|10|11) =|"A1[2-6]"/ })).toEqual(each(A(...to(1, 11), 17, 18), [693, 1]))
  })
  it('hist-check-577: and one value of it, look-ahead on and off, three timeframes', () => {
    const id = 'hist-check-577-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15(), 60: M60() }, drop: /"A(9|10)"/ })).toEqual(each(A(...to(1, 8), 11, 12), [693, 1]))
    expect(replay(id, { tf: 'D', rows: barsOf(id), supply: {}, drop: /"A([1-8]|1[12])"|^\[p, q\]/ })).toEqual(each(A(9, 10), [694, 0]))
  })
  it('hist-check-576: the symbol and currency options, and what a period is inside a week', () => {
    const id = 'hist-check-576-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 60: M60() }, drop: /^l[678] =|"A([7-9]|1[0-8])"/ })).toEqual(each(A(...to(1, 6)), [693, 1]))
    expect(replay(id, { tf: 'D', rows: barsOf(id), supply: {}, drop: /^l|"A([1-9]|10|14|17)"/ })).toEqual(each(A(11, 12, 13, 15, 16, 18), [694, 0]))
  })
  it('hist-check-572: `calc_bars_count` changes nothing', () => {
    const id = 'hist-check-572-rddt-1d-2026-12-24'
    expect(replay(id, { tf: 'D', rows: held(id, M15()), supply: { 15: M15(), 60: M60() }, drop: /"A([7-9]|1[0-7])"/ })).toEqual(each(A(...to(1, 6)), [693, 1]))
  })
})
