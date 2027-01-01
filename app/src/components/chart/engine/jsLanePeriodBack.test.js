// ⭐⭐ (2026-12-22, set x X051 "Monthly returns heatmap as a table", asked on a WEEKLY chart) A PERIOD'S RETURN, COUNTED BACK, IS THE
// TRUE PERIOD ON EVERY CHART: bar.ta.periodReturn(unit, k). ⚰️ The heatmap's January ran from the weekly bar of Friday 27
// December to the one of Friday 31 January (+6.80%), not from December's last close: a week does not end when its month
// does. On a weekly or monthly chart the closes are now the days inside each bar (what bar.intrabars('D') reads).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { dailyReadSupplyFor, scriptIntrabarSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
// every weekday of Mon 2018-10-01 to Wed 2020-06-10 but New Year's Day and Christmas; closes that move every day
const DAYS = []
for (let d = Date.UTC(2018, 9, 1); d <= Date.UTC(2020, 5, 10); d += 86400000) {
  const wd = new Date(d).getUTCDay(), t = iso(d)
  if (wd !== 0 && wd !== 6 && !/-(01-01|12-25)$/.test(t)) DAYS.push(t)
}
const CLOSE = Object.fromEntries(DAYS.map((t, j) => [t, Math.round(1e4 * (100 + j * 0.13 + 9 * Math.sin(j / 7) + (j % 5))) / 1e4]))
const bar = (t, days) => { const c = days.map((d) => CLOSE[d]); return { t, o: c[0], h: Math.max(...c) + 1, l: Math.min(...c) - 1, c: c[c.length - 1], v: 100 } }
const DAILY = DAYS.map((t) => bar(t, [t]))
const mondayOf = (t) => { let d = Date.parse(t); while (new Date(d).getUTCDay() !== 1) d -= 86400000; return iso(d) }
const grouped = (keyOf, stamp) => [...new Set(DAYS.map(keyOf))].map((k) => { const g = DAYS.filter((t) => keyOf(t) === k); return bar(stamp === 'first' ? g[0] : g[g.length - 1], g) })
// BY HAND, none of the engine: a period's key by its words, its last close the last day's that has the key
const KEY = { M: (t) => t.slice(0, 7), Q: (t) => `${t.slice(0, 4)}-${Math.ceil(+t.slice(5, 7) / 3)}`, Y: (t) => t.slice(0, 4), W: mondayOf }
const endOf = (unit, key, upTo) => { const g = DAYS.filter((t) => KEY[unit](t) === key && t <= upTo); return g.length ? CLOSE[g[g.length - 1]] : null }
function byHand(unit, day, upTo, k) {
  const keys = [...new Set(DAYS.map(KEY[unit]))], at = keys.indexOf(KEY[unit](day)) - k
  if (at < 1) return null
  const a = endOf(unit, keys[at - 1], upTo), b = endOf(unit, keys[at], upTo)
  return a === null || b === null ? null : (b / a - 1) * 100
}
const CALLS = [['M', 0], ['M', 1], ['M', 2], ['M', 13], ['Q', 1], ['Y', 0], ['Y', 1], ['W', 1]]
const name = ([u, k]) => `${u.toLowerCase()}${k}`
const SRC = `indicator({ timeframes: ['D'], outputs: { ${CALLS.map((c) => `${name(c)}: {}`).join(', ')} },
  compute(bar) { return { ${CALLS.map((c) => `${name(c)}: bar.ta.periodReturn('${c[0]}', ${c[1]})`).join(', ')} } } })`
const def = (source, keys, timeframes = ['D']) => ({ id: 'u_pb', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_pb', rev: 1, source, timeframes }, outputs: keys.map((key) => ({ key, type: 'line' })) })
const FRAMES = (days) => new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: days, newestBarIsForming: false }]])
function run(source, keys, bars, tf, days = DAILY, timeframes) {
  const d = def(source, keys, timeframes), intra = scriptIntrabarSupplyFor(d, FRAMES(days), 'AAPL', tf)
  return computeFor(d, bars, {}, { tf, sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    ...(intra ? { intrabarDays: intra.bars } : {}) })
}
const read = (...a) => { const c = run(...a); expect(columnErrors(c)).toEqual({}); return Object.fromEntries(a[1].map((k) => [k, vals(c[k])])) }

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const CHARTS = [
  ['a weekly chart whose bars are dated their last day', 'W', grouped(mondayOf, 'last')],
  ['a weekly chart whose bars are dated their first day', 'W', grouped(mondayOf, 'first')],
  ['a monthly chart', 'M', grouped((t) => t.slice(0, 7), 'first')],
  ['a daily chart', 'D', DAILY],
]
const groupEnd = (tf, t) => { const k = tf === 'W' ? mondayOf : tf === 'M' ? KEY.M : (x) => x; return DAYS.filter((d) => k(d) === k(t)).pop() }

describe('bar.ta.periodReturn(unit, k): the true period on every chart', () => {
  for (const [title, tf, bars] of CHARTS) {
    it(`⭐⭐ THE CASE on ${title}: every period, on every bar, is the one the days give by hand`, () => {
      const r = read(SRC, CALLS.map(name), bars, tf)
      let counted = 0
      bars.forEach((b, i) => {
        for (const c of CALLS) {
          const want = byHand(c[0], b.t, groupEnd(tf, b.t), c[1]), got = r[name(c)][i]
          if (want === null) expect(got, `${b.t} ${c}`).toBeNull()
          else { expect(got, `${b.t} ${c}`).toBeCloseTo(want, 6); counted += 1 }
        }
      })
      expect(counted).toBeGreaterThan(bars.length * 3)
    })
  }
  it('CONTROL: the weekly chart\'s own closes give another January, and the daily and weekly charts agree on the true one', () => {
    const [, , weekly] = CHARTS[0], inJan = weekly.filter((b) => b.t.startsWith('2020-01')), before = weekly.filter((b) => b.t < '2020-01').pop()
    const friday = (inJan[inJan.length - 1].c / before.c - 1) * 100, feb = weekly.findIndex((b) => b.t.startsWith('2020-02')), dfeb = DAYS.findIndex((t) => t.startsWith('2020-02'))
    const w = read(SRC, CALLS.map(name), weekly, 'W').m1[feb]
    resetScriptColumns()
    const d = read(SRC, CALLS.map(name), DAILY, 'D').m1[dfeb]
    expect(w).toBeCloseTo(d, 9)
    expect(Math.abs(w - friday)).toBeGreaterThan(0.5)
  })
  it('a whole table read on the last bar alone is the same, and no bar reads ahead', () => {
    const [, , weekly] = CHARTS[0], src = `indicator({ timeframes: ['D'], outputs: { a: {}, b: {} }, compute(bar) {
      return { a: bar.isLast ? bar.ta.periodReturn('M', 5) : null, b: bar.ta.periodReturn('M', 1) } } })`
    const whole = read(src, ['a', 'b'], weekly, 'W')
    expect(whole.a[weekly.length - 1]).toBeCloseTo(byHand('M', '2020-06-10', '2020-06-10', 5), 6)
    for (const n of [20, 40, 61, 62, 63]) {
      resetScriptColumns()
      expect(read(src, ['a', 'b'], weekly.slice(0, n), 'W').b).toEqual(whole.b.slice(0, n))
    }
  })
  it('⛔ a period with a week whose days are not held has no value, never a Friday-to-Friday guess', () => {
    const [, , weekly] = CHARTS[0], held = DAILY.filter((b) => b.t < '2020-01-27' || b.t > '2020-01-31')
    const r = read(SRC, CALLS.map(name), weekly, 'W', held)
    const at = (t) => weekly.findIndex((b) => b.t.startsWith(t))
    expect(r.m1[at('2020-02')]).toBeNull()                       // January's end is not held
    expect(r.m1[at('2020-03')]).toBeNull()                       // nor, so, February's start
    expect(r.m1[at('2020-04')]).toBeCloseTo(byHand('M', '2020-04-03', '2020-04-03', 1), 6)
  })
  it('it is refused by name without \'D\' declared, on every chart, and for a count that is no whole number', () => {
    const one = (arg) => `indicator({ outputs: { x: {} }, compute(bar) { return { x: bar.ta.periodReturn('M', ${arg}) } } })`
    for (const [, tf, bars] of CHARTS) {
      resetScriptColumns()
      expect(JSON.stringify(columnErrors(run(one(1), ['x'], bars, tf, DAILY, [])))).toContain("'D', which is not declared")
    }
    for (const bad of ['-1', '1.5', '"1"']) {
      resetScriptColumns()
      expect(JSON.stringify(columnErrors(run(one(bad), ['x'], DAILY, 'D')))).toContain('counts periods back')
    }
  })
  it('without k it answers as it did, on a weekly chart too', () => {
    const [, , weekly] = CHARTS[0], src = `indicator({ outputs: { x: {} }, compute(bar) { return { x: bar.ta.periodReturn('M') } } })`
    const x = read(src, ['x'], weekly, 'W', DAILY, []).x
    weekly.forEach((b, i) => {
      const prior = weekly.filter((p) => KEY.M(p.t) < KEY.M(b.t)).pop()
      if (prior) expect(x[i], b.t).toBeCloseTo((b.c / prior.c - 1) * 100, 6)
      else expect(x[i]).toBeNull()
    })
  })
})

describe('bar.ta.periodReturn on an intraday chart that opens with a few weeks', () => {
  // (2026-12-31) three bars a session (New York 10:00, 13:00, 15:55) over the last 15 sessions; the daily bars hold the year
  const SESSIONS = DAYS.slice(-15), at = (t, hhmm) => Date.parse(`${t}T${hhmm}:00-04:00`) / 1000
  const INTRA = SESSIONS.flatMap((t, j) => ['10:00', '13:00', '15:55'].map((h, q) => { const c = 100 + j + q / 10; return { t: at(t, h), o: c, h: c + 1, l: c - 1, c, v: 10 } }))
  const day = (i) => SESSIONS[Math.floor(i / 3)]
  const go = (source, keys, timeframes = ['D'], bars = INTRA) => {
    const d = def(source, keys, timeframes)
    const c = computeFor(d, bars, {}, { tf: '5', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
      extended: true, ...(timeframes.length ? { dailyFrame: dailyReadSupplyFor(d, FRAMES(DAILY), 'AAPL', '5', {}).frame } : {}) })
    expect(columnErrors(c)).toEqual({})
    return Object.fromEntries(keys.map((k) => [k, vals(c[k])]))
  }
  it('⭐⭐ THE CASE: every period is measured from the daily closes before the bar, by hand, on every bar', () => {
    const r = go(SRC, CALLS.map(name))
    let counted = 0
    INTRA.forEach((b, i) => {
      for (const [u, k] of CALLS) {
        const before = DAYS.filter((t) => t < day(i)), keys = [...new Set([...before, day(i)].map(KEY[u]))], n = keys.indexOf(KEY[u](day(i))) - k
        const end = (key) => { const g = before.filter((t) => KEY[u](t) === key); return g.length ? CLOSE[g[g.length - 1]] : null }
        const a = n >= 1 ? end(keys[n - 1]) : null, z = n < 1 ? null : k === 0 ? b.c : end(keys[n])
        const got = r[name([u, k])][i]
        if (a === null || z === null) expect(got, `${i} ${u}${k}`).toBeNull()
        else { expect(got, `${i} ${u}${k}`).toBeCloseTo((z / a - 1) * 100, 6); counted += 1 }
      }
    })
    expect(counted).toBeGreaterThan(INTRA.length * 5)
  })
  it('without k, a year the chart does not hold is read off the days when they are declared, and is blank when they are not', () => {
    const src = (tfs) => `indicator({ timeframes: ${tfs}, outputs: { y: {}, w: {} }, compute(bar) { return { y: bar.ta.periodReturn('Y'), w: bar.ta.periodReturn('W') } } })`
    const last = INTRA.length - 1, with_ = go(src("['D']"), ['y', 'w'])
    resetScriptColumns()
    const without = go(src('[]'), ['y', 'w'], [])
    const lastOf2019 = CLOSE[DAYS.filter((t) => t < '2020').pop()]
    expect(with_.y[last]).toBeCloseTo((INTRA[last].c / lastOf2019 - 1) * 100, 6)
    expect(without.y[last]).toBeNull()
    expect(with_.w[last]).toBe(without.w[last])          // a week the chart holds is answered as it was
  })
  it('no bar reads ahead: a shorter chart gives the same values', () => {
    const keys = CALLS.map(name), whole = go(SRC, keys)
    resetScriptColumns()
    const part = go(SRC, keys, ['D'], INTRA.slice(0, 20))
    for (const k of keys) expect(part[k]).toEqual(whole[k].slice(0, 20))
  })
})

describe('bar.ta.seasonality on a weekly chart', () => {
  const src = (tfs) => `indicator({ timeframes: ${tfs}, outputs: { jan: {}, n: {} }, compute(bar) { const r = bar.ta.seasonality('month').rows[0]
    return { jan: r.avgPct, n: r.count } } })`
  it('⭐ with \'D\' declared its months are the true ones, the same as a daily chart\'s; without it, as before', () => {
    const [, , weekly] = CHARTS[0], last = (r, k) => r[k][r[k].length - 1]
    const true2 = [byHand('M', '2019-02-01', '2019-02-01', 1), byHand('M', '2020-02-03', '2020-02-03', 1)], want = (true2[0] + true2[1]) / 2
    const w = read(src("['D']"), ['jan', 'n'], weekly, 'W')
    expect(last(w, 'n')).toBe(2)
    expect(last(w, 'jan')).toBeCloseTo(want, 6)
    resetScriptColumns()
    expect(last(read(src("['D']"), ['jan', 'n'], DAILY, 'D'), 'jan')).toBeCloseTo(want, 6)
    resetScriptColumns()
    expect(Math.abs(last(read(src('[]'), ['jan', 'n'], weekly, 'W', DAILY, []), 'jan') - want)).toBeGreaterThan(0.1)
  })
})

describe('a VWAP from the start of a year, quarter or month the intraday chart does not hold', () => {
  // (2027-01-01, multi_part-013) the same 15 sessions: 21 May to 10 June 2020, so June begins on the chart; May, the quarter and the year do not
  const SESSIONS = DAYS.slice(-15), at = (t, hhmm) => Date.parse(`${t}T${hhmm}:00-04:00`) / 1000
  const INTRA = SESSIONS.flatMap((t, j) => ['10:00', '13:00', '15:55'].map((h, q) => { const c = 100 + j + q / 10; return { t: at(t, h), o: c, h: c + 1, l: c - 2, c, v: 10 + q } }))
  const day = (i) => SESSIONS[Math.floor(i / 3)], KEYS = ['m', 'q', 'y', 'w', 'up']
  const src = (tfs) => `indicator({ timeframes: ${tfs}, outputs: { m: {}, q: {}, y: {}, w: {}, up: {} }, compute(bar) { const b = bar.ta.vwapBands('hlc3', 'Y', 1)
    return { m: bar.ta.vwap('hlc3', 'M'), q: bar.ta.vwap('close', 'Q'), y: bar.ta.vwap('hlc3', 'Y'), w: bar.ta.vwap('hlc3', 'W'), up: b.upper } } })`
  const go = (timeframes, bars = INTRA) => {
    resetScriptColumns()
    const d = def(src(JSON.stringify(timeframes)), KEYS, timeframes)
    const c = computeFor(d, bars, {}, { tf: '5', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
      extended: true, ...(timeframes.length ? { dailyFrame: dailyReadSupplyFor(d, FRAMES(DAILY), 'AAPL', '5', {}).frame } : {}) })
    expect(columnErrors(c)).toEqual({})
    return Object.fromEntries(KEYS.map((k) => [k, vals(c[k])]))
  }
  // BY HAND: the period's daily bars before the chart's first whole day, then the chart's own bars
  const byHandVwap = (unit, price, i) => {
    const key = KEY[unit](day(i)), onChart = KEY[unit](SESSIONS[0]) !== key
    if (!onChart && day(i) === SESSIONS[0]) return null
    const own = INTRA.slice(0, i + 1).filter((_, j) => KEY[unit](day(j)) === key && (onChart || day(j) !== SESSIONS[0]))
    const all = [...(onChart ? [] : DAILY.filter((b) => KEY[unit](b.t) === key && b.t <= SESSIONS[0])), ...own]
    return all.reduce((n, b) => n + price(b) * b.v, 0) / all.reduce((n, b) => n + b.v, 0)
  }
  const hlc3 = (b) => (b.h + b.l + b.c) / 3
  it('⭐⭐ THE CASE: with the daily bars declared, every bar is the sum from the period\'s own first day, by hand', () => {
    const r = go(['D'])
    INTRA.forEach((_, i) => {
      for (const [k, unit, price] of [['m', 'M', hlc3], ['q', 'Q', (b) => b.c], ['y', 'Y', hlc3]]) {
        const want = byHandVwap(unit, price, i)
        if (want === null) expect(r[k][i], `${i} ${k}`).toBeNull()
        else expect(r[k][i], `${i} ${k}`).toBeCloseTo(want, 6)
      }
    })
    expect(r.y.filter((v) => v !== null)).toHaveLength(INTRA.length - 3)
    expect(r.up[INTRA.length - 1]).toBeGreaterThan(r.y[INTRA.length - 1])
  })
  it('⛔ without them the line is blank until a period begins on the chart, never summed from the first bar', () => {
    const r = go([]), june = INTRA.findIndex((_, i) => day(i) >= '2020-06')
    expect(june).toBeGreaterThan(3)
    expect(r.y.every((v) => v === null) && r.q.every((v) => v === null) && r.up.every((v) => v === null)).toBe(true)
    expect(r.m.slice(0, june).every((v) => v === null)).toBe(true)
    expect(r.m[INTRA.length - 1]).toBeCloseTo(byHandVwap('M', hlc3, INTRA.length - 1), 6)
    expect(r.w[0]).not.toBeNull()                       // a week is answered as it was
  })
  it('daily bars that do not reach back to the period\'s start leave it blank: half a year is not the year', () => {
    const keys = ['y', 'm'], d = { ...def(src("['D']"), KEYS, ['D']) }, short = DAILY.filter((b) => b.t >= '2020-04-20')
    const c = computeFor(d, INTRA, {}, { tf: '5', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
      extended: true, dailyFrame: dailyReadSupplyFor(d, FRAMES(short), 'AAPL', '5', {}).frame })
    expect(vals(c[keys[0]]).every((v) => v === null)).toBe(true)
    expect(vals(c[keys[1]])[INTRA.length - 1]).toBeCloseTo(byHandVwap('M', hlc3, INTRA.length - 1), 6)
    expect(vals(c[keys[1]])[4]).toBeCloseTo(byHandVwap('M', hlc3, 4), 6)
  })
  it('a chart that begins on the period\'s first trading day is whole, a holiday before it included', () => {
    const jan = ['2020-01-02', '2020-01-03'].flatMap((t, j) => ['10:00', '13:00', '15:55'].map((h) => ({ t: Date.parse(`${t}T${h}:00-05:00`) / 1000, o: 5, h: 6, l: 4, c: 5 + j, v: 10 })))
    const r = go([], jan)
    expect(r.y[0]).toBe(5); expect(r.q[0]).toBe(5); expect(r.m.every((v) => v !== null)).toBe(true)
  })
  it('no bar reads ahead: a shorter chart gives the same values', () => {
    const whole = go(['D']), part = go(['D'], INTRA.slice(0, 20))
    for (const k of KEYS) expect(part[k]).toEqual(whole[k].slice(0, 20))
  })
})
