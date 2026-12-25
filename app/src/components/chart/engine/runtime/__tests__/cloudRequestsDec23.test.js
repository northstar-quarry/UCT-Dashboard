// app/src/components/chart/engine/runtime/__tests__/cloudRequestsDec23.test.js
//
// ⭐⭐ REQUEST SHAPES OF PUBLISHED SCRIPTS THE PER-BAR RUN NOW SERVES (2026-12-23), each against a TradingView capture or
// values worked out here from the chart's bars, and each next to the nearest shape that stays refused by name:
//   1. `barstate.isconfirmed` on a requested week or month, `lookahead = barmerge.gaps_on` in v4, an offset that changes there;
//   2. a value a FUNCTION builds in names of its own, requested inside that function;
//   3. small spellings: a list of one, a helper that ends in `x := …`, `math.pi`, a size and a `show_last` taken from an input.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { runtimeRequestSupply } from '../requestSupply.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (id) => loadCapture(path.join(DIR, `${id}.json`)).capture

// US market holidays, taken out of the bars, so a week may start on a Tuesday or end on a Thursday
const HOLIDAYS = ['2023-01-16', '2023-02-20', '2023-04-07', '2023-05-29', '2023-06-19', '2023-07-04', '2023-09-04', '2023-11-23',
  '2023-12-25', '2024-01-01', '2024-01-15', '2024-02-19', '2024-03-29', '2024-05-27', '2024-06-19', '2024-07-04']
const ALL = walk(7, 420).filter((b) => !HOLIDAYS.includes(b.t))
const src = (body, v = 5) => `//@version=${v}\n${v === 4 ? 'study' : 'indicator'}("t")\n${body}`
// a value the script changes: nothing but the run can draw the script
const RUN = 'var n = 0\nif close > open\n    n := n + 1\n'
const go = (body, o = {}) => {
  const p = paste(src(body, o.v), { bars: ALL, supply: { SPY: walk(9, 420) }, ...o })
  if (!p.ok) throw new Error(`${p.guard} ${p.reason} ${JSON.stringify(p.declined)}`)
  if (Object.keys(p.errors).length) throw new Error(JSON.stringify(Object.values(p.errors).map((e) => e.message)))
  return p.plots
}
const why = (body, o = {}) => {
  const p = paste(src(body, o.v), { bars: ALL, supply: { SPY: walk(9, 420) }, ...o })
  if (!p.ok) return `${p.guard} ${p.reason} ${JSON.stringify(p.declined)}`
  return Object.values(p.errors).map((e) => `${e.guard} ${e.message}`).join()
}
/** the day a bar's week started (Monday), and its month */
const weekOf = (t) => { const d = new Date(`${t}T00:00:00Z`); return new Date(d - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10) }
const monthOf = (t) => t.slice(0, 7)
/** the weeks (or months) of `bars`, and the one each bar stands in */
const periods = (bars, of) => {
  const list = []
  const at = bars.map((b) => {
    const k = of(b.t)
    const p = list[list.length - 1]
    if (!p || p.k !== k) list.push({ k, o: b.o, h: b.h, l: b.l, c: b.c })
    else { p.h = Math.max(p.h, b.h); p.l = Math.min(p.l, b.l); p.c = b.c }
    return list.length - 1
  })
  return { list, at }
}
const same = (got, want, tol = 1e-9) => got.flatMap((x, i) => (Number.isNaN(x) && Number.isNaN(want[i])) || Math.abs(x - want[i]) <= tol ? [] : [`bar ${i}: ${x}, not ${want[i]}`]).slice(0, 5)

describe('is the requested week or month over?', () => {
  it.each(['rddt', 'spy'])('the published script, every item on every bar (%s)', (s) => {
    const { verdict } = gradeCapture(capture(`previous-n-daysweeksmonths-high-low-${s}-1d-2026-11-14`), { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)

  const BODY = (tf, off = 'barstate.isconfirmed ? 0 : 1') => `${RUN}plot(n)\nplot(request.security(syminfo.tickerid, "${tf}", ta.sma(high, 3)[${off}], lookahead = barmerge.lookahead_on))`
  /** the mean high of three periods, the one a bar is inside included when it is over */
  const expected = (rows, of, over) => {
    const { list, at } = periods(rows, of)
    const h3 = (k) => (k < 2 ? NaN : (list[k].h + list[k - 1].h + list[k - 2].h) / 3)
    return at.map((k) => (k === list.length - 1 && !over ? h3(k - 1) : h3(k)))
  }
  const upTo = (t) => ALL.slice(0, ALL.findIndex((b) => b.t === t) + 1)
  it.each([
    ['W', '2024-03-13', false, false, 'a Wednesday: the week is open'],
    ['W', '2024-03-15', false, true, 'a finished Friday: it is over'],
    ['W', '2024-03-15', true, false, 'the same Friday while its bar still moves'],
    ['W', '2024-03-18', false, false, 'the first bar of a new week'],
    ['W', '2024-01-02', false, false, 'a Tuesday that opens a holiday week'],
    ['M', '2024-03-13', false, false, 'the middle of a month'],
    ['M', '2024-05-01', false, false, 'the first bar of a new month'],
    ['M', '2024-04-30', false, true, 'the last day of a month'],
    ['W', '2024-03-28', false, true, 'a Thursday that ends a holiday week'],
    ['M', '2024-03-28', false, true, 'the last session of a month whose last weekday is a holiday'],
  ])('%s up to %s, forming %s → over %s: %s', (tf, t, forming, over) => {
    const rows = upTo(t)
    expect(rows[rows.length - 1].t).toBe(t)
    const got = go(BODY(tf), { bars: rows, forming })[1]
    const [yes, not] = [true, false].map((x) => expected(rows, tf === 'W' ? weekOf : monthOf, x))
    // (a bar that still moves shows no value of its own here, as for every request)
    const upTo2 = forming ? rows.length - 1 : rows.length
    expect(same(got.slice(0, upTo2), over ? yes : not)).toEqual([])
    expect(same(yes, not).length).toBeGreaterThan(0)
  })

  it('a script nothing else sends to the run is sent there for this question', () => {
    const rows = upTo('2024-03-13')
    const { list, at } = periods(rows, weekOf)
    const got = go('plot(request.security(syminfo.tickerid, "W", barstate.isconfirmed ? high : low, lookahead = barmerge.lookahead_on))', { bars: rows })[0]
    expect(same(got, at.map((k) => (k === list.length - 1 ? list[k].l : list[k].h)))).toEqual([])
  })

  it('says nothing when the chart cannot say its newest bar is finished', () => {
    const days = ALL.slice(0, 60)
    const friday = days.findLastIndex((b) => new Date(`${b.t}T00:00:00Z`).getUTCDay() === 5)
    const chartBars = days.slice(0, friday + 1)
    const target = { sym: null, code: 'W', live: true, barState: true }
    const ask = (f) => runtimeRequestSupply([{ target }], chartBars, { tf: 'D', newestBarIsForming: f, historyFromListing: true })
    expect(ask(undefined).refusal.message).toMatch(/asks whether the bars it reads are finished/)
    expect(ask(false).refusal).toBe(null)
    expect(ask(false).supply[0].state).toEqual({ realtime: false, unconfirmed: false })
    expect(ask(true).supply[0].state).toEqual({ realtime: true, unconfirmed: true })
  })

  it('v4: `lookahead = barmerge.gaps_on` reads the period the bar is inside', () => {
    const { list, at } = periods(ALL, weekOf)
    const got = go(`${RUN}plot(n)\nplot(security(syminfo.tickerid, "W", high, lookahead = barmerge.gaps_on))`, { v: 4 })[1]
    expect(same(got, at.map((k) => list[k].h))).toEqual([])
  })

  it('refused by name: the spellings and the requested bars no capture answers', () => {
    expect(why(`${RUN}plot(n)\nplot(security(syminfo.tickerid, "W", high, lookahead = barmerge.gaps_off))`, { v: 4 })).toMatch(/request/)
    expect(why(`${RUN}plot(n)\nplot(request.security(syminfo.tickerid, "W", high, lookahead = barmerge.gaps_on))`)).toMatch(/request/)
  })

  it('refused by name on an hourly chart', () => {
    // seven hourly bars a day, from 9:30 New York (14:30 UTC in January)
    const hours = ALL.slice(0, 40).flatMap((b) => [0, 1, 2, 3, 4, 5, 6].map((h) => ({ ...b, t: Date.parse(`${b.t}T14:30:00Z`) / 1000 + h * 3600 })))
    const ask = (v) => why(`${RUN}plot(n)\nplot(request.security(syminfo.tickerid, "W", ${v}, lookahead = barmerge.lookahead_on))`, { bars: hours, tf: '60' })
    expect(ask('barstate.isconfirmed ? high : low')).toMatch(/isconfirmed|is over|finished/)
    expect(ask('high')).not.toMatch(/isconfirmed|is over|finished/)
  })
})

describe('a value a function builds in names of its own', () => {
  const FN = (body, val = 'v') => `${RUN}plot(n)\nf(src, len, tf, kind) =>\n    float v = na\n${body}\n    request.security(syminfo.tickerid, tf, ${val})\n`
  const IFS = '    if kind == "A"\n        v := ta.sma(src, len)\n    else\n        v := ta.highest(src, len)'
  const { list, at } = periods(ALL, weekOf)
  /** what a request without look-ahead reads: the last week that is over, a bar's own week on the last day of it */
  const closed = (val) => ALL.slice(0, -1).map((b, i) => {
    const k = at[i + 1] !== at[i] ? at[i] : at[i] - 1
    return k < 0 ? NaN : val(k)
  })
  const over = (n, get, how) => (k) => (k < n - 1 ? NaN : how(list.slice(k - n + 1, k + 1).map(get)))
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length

  it('is built on the requested weeks, for each call its own source, length and branch', () => {
    const got = go(`${FN(IFS)}plot(f(close, 4, "W", "A"))\nplot(f(high, 6, "W", "B"))`)
    expect(same(got[1].slice(0, -1), closed(over(4, (p) => p.c, mean)))).toEqual([])
    expect(same(got[2].slice(0, -1), closed(over(6, (p) => p.h, (xs) => Math.max(...xs))))).toEqual([])
  })

  it('and where the lines that build it alone read what the call hands in', () => {
    const got = go(`${RUN}plot(n)\ng(k) =>\n    float v = na\n    if k > 0\n        v := close * k\n    request.security(syminfo.tickerid, "W", v, lookahead = barmerge.lookahead_on)\nplot(g(2))\nplot(g(3))`)
    expect(same(got[1], at.map((k) => list[k].c * 2))).toEqual([])
    expect(same(got[2], at.map((k) => list[k].c * 3))).toEqual([])
  })

  it('the weekly averages of a published script, on every bar TradingView drew them', () => {
    // its function, as its capture runs it: a source, a length, a timeframe and a kind, and the average named in an `if`
    const body = `${RUN}plot(n)\nf(s, len, tf, kind) =>\n    float v = na\n    if kind == "EMA"\n        v := ta.ema(s, len)\n    else if kind == "SMA"\n        v := ta.sma(s, len)\n`
      + '    request.security(syminfo.tickerid, tf, v, gaps = barmerge.gaps_off, lookahead = barmerge.lookahead_off)\nplot(f(close, 50, "W", "EMA"))\nplot(f(close, 100, "W", "EMA"))'
    for (const s of ['rddt', 'spy']) {
      const cap = capture(`advanced-custom-multi-ma-signals-emasmavwmavwap-${s}-1d-2026-11-15`)
      const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
      const got = go(body, { bars })
      const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
      for (const [k, id] of [[1, 'plot_6'], [2, 'plot_8']]) {
        const f = cap.plotValues.fields.indexOf(id)
        const want = cap.bars.rows.map((b) => (read.has(b[0]) ? read.get(b[0])[f] ?? NaN : NaN))
        expect(want.filter(Number.isFinite).length).toBeGreaterThan(150)
        expect(same(got[k], want, 1e-6), `${s} ${id}`).toEqual([])
      }
    }
  }, 60000)

  it('refused by name: a name two blocks declare, one the script changes, a list, a loop', () => {
    const cases = {
      block: `${RUN}plot(n)\nf(tf) =>\n    float r = na\n    float v = open\n    if close > 0\n        float v = na\n        v := ta.sma(close, 3)\n        r := request.security(syminfo.tickerid, tf, v)\n    r\nplot(f("W"))`,
      global: `${RUN}plot(n)\nf(tf) =>\n    float v = na\n    if close > open\n        v := close + n\n    request.security(syminfo.tickerid, tf, v)\nplot(f("W"))`,
      list: `${RUN}plot(n)\nf(tf) =>\n    v = array.new_float(0)\n    v.push(close)\n    request.security(syminfo.tickerid, tf, v.get(0))\nplot(f("W"))`,
      loop: `${RUN}plot(n)\nf(tf) =>\n    float v = na\n    v := ta.sma(close, 3)\n    float s = 0\n    for i = 0 to 1\n        s += request.security(syminfo.tickerid, tf, v)\n    s\nplot(f("W"))`,
    }
    const said = Object.fromEntries(Object.entries(cases).map(([k, b]) => [k, why(b)]))
    for (const [k, w] of Object.entries(said)) expect(w, k).toMatch(/^pine:state .*(request|v\.get)/)
    expect(said.block).toContain('`v`')
    expect(said.global).toContain("a value of this chart's run")
  })
})

describe('small spellings', () => {
  const { list, at } = periods(ALL, weekOf)
  const LIVE = 'lookahead = barmerge.lookahead_on'
  it('a list of one, a helper that ends in `x := …`, and `math.pi`', () => {
    const got = go(`${RUN}plot(n)\ng() =>\n    x = 0.0\n    x := nz(x[1]) + close\n`
      + `[a] = request.security(syminfo.tickerid, "W", [high], ${LIVE})\n`
      + `plot(a)\nplot(request.security(syminfo.tickerid, "W", g(), ${LIVE}))\nplot(request.security(syminfo.tickerid, "W", low * math.pi, ${LIVE}))`)
    const sums = []
    list.forEach((p, k) => sums.push((k ? sums[k - 1] : 0) + p.c))
    expect(same(got[1], at.map((k) => list[k].h))).toEqual([])
    expect(same(got[2], at.map((k) => sums[k]), 1e-6)).toEqual([])
    expect(same(got[3], at.map((k) => list[k].l * Math.PI))).toEqual([])
  })
  it.each(['', RUN])('a timeframe in a record that the bars choose between two is the one chosen, as each written out (`hist-check-596`) %#', (run) => {
    const at = (tf) => `request.security(syminfo.tickerid, ${tf}, close)`
    const TWO = `w = ${at('"W"')}\nm = ${at('"M"')}\n`
    const REC = `${run}type conf\n    string tf = "W"\n    float top\n`
    const by = run ? ' + 0 * n' : ''
    const alike = (body, want) => {
      const [a, b] = go(`${REC}${body}${TWO}plot(${at('r.tf')}${by})\nplot((${want})${by})`, { v: 6 })
      expect(new Set(a).size).toBeGreaterThan(20)
      expect(same(a, b)).toEqual([])
    }
    alike('r = conf.new(close > open ? "W" : "M", 0.0)\n', 'close > open ? w : m')
    alike('conf r = conf.new("W", 0.0)\nif close > open\n    r := conf.new("M", 0.0)\n', 'close > open ? m : w')
    alike('var conf r = conf.new("W", 0.0)\nif close > open\n    r := conf.new("M", 0.0)\nif close < open * 0.99\n    r := conf.new("W", 0.0)\n'
      + 'var t = "W"\nif close > open\n    t := "M"\nif close < open * 0.99\n    t := "W"\n', 't == "M" ? m : w')
    // (v5 fixes what a request reads before the first bar)
    expect(why(`${REC}r = conf.new(close > open ? "W" : "M", 0.0)\nplot(${at('r.tf')}${by})`)).toMatch(/pine:request|runtime:request/)
  })
  it('in a request `syminfo.ticker` is the symbol asked for, and the chart\'s own beside it (`hist-check-606`)', () => {
    const G = 'g() => syminfo.ticker == "SPY" ? close : open\n'
    const [a, b, c, d] = go(`${RUN}${G}plot(request.security("SPY", "D", g()) + 0 * n)\nplot(request.security("SPY", "D", close) + 0 * n)\nplot(g() + 0 * n)\nplot(open + 0 * n)`)
    expect(a.some((v) => !Number.isNaN(v))).toBe(true)
    expect([same(a, b), same(c, d)]).toEqual([[], []])
  })
  it('a label size taken from a v4 input, and `show_last` from an input', () => {
    const p = paste(src(`${RUN}s = input(size.normal, options = [size.large, size.normal])\nk = input(50)\nif barstate.islast\n    label.new(bar_index, high, "x", size = s)\nplot(n, show_last = k)`, 4), { bars: ALL })
    expect(p.ok, p.reason).toBe(true)
    expect(JSON.stringify(p.objects).match(/"size":"\w+"/g)).toEqual(['"size":"normal"'])
    expect(p.def.plots.map((x) => x.showLast)).toEqual([50])
  })
})
