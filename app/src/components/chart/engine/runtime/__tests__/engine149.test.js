// app/src/components/chart/engine/runtime/__tests__/engine149.test.js
//
// ENGINE 149 — two shapes a published trendline library writes (`SimpleTrendlines/4`), one describe each.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 6
// closes rise on the even bars and fall on the odd ones
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 110, l: 90, c: i % 2 ? 95 : 105, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const build = (src) => buildRuntimeIr(`//@version=5\nindicator("t", overlay=true)\n${src}`, { bars: BARS, inputs: {}, objectsInRun: true })
const run = (src) => {
  const built = build(src)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir)
  const out = execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) })
  return { out: Array.from(out.outputs[0]), live: out.objects ? out.objects.finish().live : [] }
}

describe('a price read off a line held in a record, inside one arm of `?:`', () => {
  const TYPES = 'type L\n    line a\n    line b\ntype T\n    L lines\n'
  const MADE = 'var T t = T.new(L.new(line.new(bar_index, 7.5, bar_index, 8.5), na))\n'

  it('reads the line on the bars that take the arm, and the other arm elsewhere', () => {
    expect(run(`${TYPES}${MADE}plot(close > open ? t.lines.a.get_y2() : -1)\n`).out).toEqual([8.5, -1, 8.5, -1, 8.5, -1])
  })

  it('a line that was never made reads as missing', () => {
    expect(run(`${TYPES}${MADE}plot(close > open ? t.lines.b.get_y2() : -1)\n`).out).toEqual([NaN, -1, NaN, -1, NaN, -1])
  })

  it('a record that does not exist yet does not stop the run', () => {
    const src = `${TYPES}var T t = na\nif bar_index == 3\n    t := T.new(L.new(line.new(0, 7.5, 1, 8.5), na))\nplot(na(t) ? -1 : t.lines.a.get_y2())\n`
    expect(run(src).out).toEqual([-1, -1, -1, 8.5, 8.5, 8.5])
  })

  it('CONTROL: a call that changes the line is still refused in an arm', () => {
    const built = build(`${TYPES}${MADE}plot(close > open ? t.lines.a.set_y2(4) : -1)\n`)
    expect(built.ok).toBe(false)
    expect(built.refusal.guard).toBe('runtime:object-op')
  })
})

describe('a function whose last line is two drawing calls joined by a comma', () => {
  const LINE = 'var line t = line.new(bar_index, close, bar_index, close)\n'

  it('runs both, and hands nothing back', () => {
    const r = run(`${LINE}st(line this, color c) =>\n    this.set_color(c), this.set_width(3)\nst(t, color.red)\nplot(close)\n`)
    expect(r.out).toEqual([105, 95, 105, 95, 105, 95])
    expect(r.live).toHaveLength(1)
    expect(r.live[0].props).toMatchObject({ color: '#FF5252', width: 3 })
  })

  it('does the same at the end of each arm of an `if`', () => {
    const r = run(`${LINE}st(line this) =>\n    if close > open\n        this.set_color(color.red), this.set_width(3)\n    else\n        this.set_color(color.blue), this.set_width(4)\nst(t)\nplot(close)\n`)
    expect(r.live[0].props).toMatchObject({ color: '#2962FF', width: 4 })
  })

  it('CONTROL: a last part that has a value still hands it back', () => {
    expect(run(`${LINE}q(line this) =>\n    this.set_width(4), this.get_y2()\nplot(q(t))\n`).out).toEqual([105, 105, 105, 105, 105, 105])
  })
})

// one New York session of 15 minute bars, 09:30 to 16:00 on 2026-12-23
const DAY = Array.from({ length: 26 }, (_, i) => ({ t: Date.parse('2026-12-23T14:30:00Z') / 1000 + i * 900, o: 100, h: 110, l: 90, c: 105, v: 1000 }))
const intraday = (src, { inputs = {}, version = 6, symbol = { ticker: 'RDDT', exchange: 'NYSE' } } = {}) => {
  const interpretOpts = { tf: '15', newestBarIsForming: false }
  const built = buildRuntimeIr(`//@version=${version}\nindicator("t", overlay=true)\n${src}`, { bars: DAY, inputs, symbol, objectsInRun: true, pane: true, basePeriod: '15', newestBarIsForming: false, interpretOpts })
  if (!built.ok) return built.refusal
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(DAY, (b) => b[k]))
  const out = execute(program, { bars: DAY.length, series, columns: program.columns, confirmed: true, barTimes: DAY.map((b) => b.t) })
  return Array.from(out.outputs[0], (v) => (Number.isNaN(v) ? null : v))
}
const inWindow = (from, to) => DAY.map((_, i) => (i >= from && i < to ? 1 : 0))

describe('a zone or a session handed to a function, or held in a record', () => {
  // 10:00 to 11:00 in New York is 15:00 to 16:00 in London: bars 2 to 5
  const HELD = 'type S\n    string sess\n    string tz\nmethod on(S this) => na(time(timeframe.period, this.sess, this.tz)) ? 0 : 1\n'

  it('reads both off the record, each in its own zone', () => {
    expect(intraday(`${HELD}var a = S.new("1500-1600", "Europe/London")\nplot(a.on())\n`)).toEqual(inWindow(2, 6))
    expect(intraday(`${HELD}var a = S.new("1000-1100", "America/New_York")\nplot(a.on())\n`)).toEqual(inWindow(2, 6))
  })

  it('a zone it does not know stops the run and names it', () => {
    expect(() => intraday(`${HELD}var a = S.new("1000-1100", "Nowhere/Town")\nplot(a.on())\n`)).toThrow(/Nowhere\/Town/)
  })

  it('a pattern and a zone passed to a helper print as if written at the call', () => {
    const src = 'f(int t, string p, string z) => str.tonumber(str.format_time(t, p, z))\nplot(f(time, "HHmm", "Europe/London"))\n'
    expect(intraday(src).slice(0, 3)).toEqual([1430, 1445, 1500])
  })

  it('a helper that picks a zone from a setting is that zone', () => {
    const src = 'z(string s) =>\n    switch s\n        "Exchange" => syminfo.timezone\n        "London" => "Europe/London"\n        => "UTC"\n'
      + 'who = input.string("London", "Zone", options = ["Exchange", "London", "UTC"])\nplot(hour(time, z(who)))\n'
    expect(intraday(src).slice(0, 3)).toEqual([14, 14, 15])
  })
})

describe('a zone no line chose', () => {
  it('is the exchange\'s, and is refused where that is not known to be New York', () => {
    const src = 'string z = na\nif bar_index == 3\n    z := "America/New_York"\nplot(na(time(timeframe.period, "0930-1600", z)) ? 0 : 1)\n'
    expect(intraday(src)).toEqual(DAY.map(() => 1))
    expect(() => intraday(src, { symbol: { ticker: 'BTCUSD', exchange: 'BITSTAMP' } })).toThrow(/no line chose/)
  })
})

describe('a window as long as a script\'s own method says', () => {
  it('reads the length the method answers', () => {
    const src = 'type L\n    int n\nmethod len(L this) => this.n + 1\nvar x = L.new(2)\nplot(ta.highest(bar_index, x.len()))\n'
    expect(run(src).out).toEqual([NaN, NaN, 2, 3, 4, 5])
  })
})

describe('of two equal extremes, a length read per bar', () => {
  it('counts back to the one a fixed length does', () => {
    for (const f of ['highestbars', 'lowestbars']) {
      const [fixed, moving] = ['3', 'bar_index < 0 ? 1 : 3'].map((n) => run(`f(x, n) =>\n    if bar_index >= 0\n        ta.${f}(x, n)\nplot(f(math.floor(bar_index / 9), ${n}))\n`).out)
      expect(moving.slice(2), f).toEqual(fixed.slice(2))
    }
  })
})

describe('the clock some bars back or ahead, through a helper', () => {
  const NEXT = 'nb(simple int off = 1) =>\n    int o = time(timeframe.period, -1 * off)\n    [o, time_close(timeframe.period, -1 * off)]\n[a, b] = nb(3)\n'

  it('answers the bars to come from the calendar, past the last bar too', () => {
    const opens = intraday(`${NEXT}plot(a)\n`)
    expect(opens.slice(0, 2)).toEqual([DAY[3].t * 1000, DAY[4].t * 1000])
    expect(opens[25]).toBe(Date.parse('2026-12-24T10:00:00-05:00'))
    expect(intraday(`${NEXT}plot(b)\n`)[25]).toBe(Date.parse('2026-12-24T10:15:00-05:00'))
  })

  it('does not count the days to come of a symbol whose exchange keeps another calendar', () => {
    expect(intraday(`${NEXT}plot(a)\n`, { symbol: { ticker: 'BTCUSD', exchange: 'BITSTAMP' } }).guard).toBe('runtime:clock-zone')
  })

  it('answers bars back from the chart\'s own bars', () => {
    expect(intraday('f(int k) => time_close(timeframe.period, k)\nplot(f(2))\n').slice(0, 4)).toEqual([null, null, DAY[1].t * 1000, DAY[2].t * 1000])
  })

  it('a number of bars that moves is read on each bar (`runBarsBack.test.js`)', () => {
    expect(intraday('plot(time(timeframe.period, -1 * (bar_index % 3 + 1)))\n').slice(0, 5)).toEqual([1, 3, 5, 4, 6].map((k) => DAY[k].t * 1000))
  })
})

describe('a parameter without a type, handed a record, in a copy made for another reason', () => {
  const S = 'type S\n    array<line> fib\n    float k = 2\nvar S d = S.new(array.new<line>())\nvar S e = S.new(array.new<line>(), 5)\n'

  it('beside a colour', () => {
    const r = run(`${S}f(data, c) =>\n    data.fib.push(line.new(bar_index, low, bar_index, high, color=color.new(c, 30)))\n    data.k\n`
      + 'x = f(d, color.red)\ny = f(e, color.blue)\nplot(x * 10 + y + d.fib.size())\n')
    expect(r.out).toEqual([26, 27, 28, 29, 30, 31])
    expect(r.live).toHaveLength(12)
  })

  it('beside a colour the body reads first', () => {
    const r = run(`${S}f(data, c) =>\n    var line m = na\n    m := line.new(bar_index, low, bar_index, high, color=color.new(c, 30))\n    array.push(data.fib, m)\n    data.k\n`
      + 'x = f(d, color.red)\nplot(x + d.fib.size())\n')
    expect(r.out).toEqual([3, 4, 5, 6, 7, 8])
  })

  it('beside a length, and beside both', () => {
    expect(run(`${S}f(data, n) => ta.highest(close, n) + data.k\nplot(f(d, 2) + f(e, 3))\n`).out.slice(2)).toEqual([217, 217, 217, 217])
    const both = run(`${S}f(data, c, n) =>\n    if close > open\n        data.fib.push(line.new(bar_index, low, bar_index, high, color=color.new(c, 30)))\n    ta.highest(close, n) + data.k\n`
      + 'plot(f(d, color.red, 2) + f(e, color.blue, 3))\n')
    expect(both.out.slice(2)).toEqual([217, 217, 217, 217])
    expect(both.live).toHaveLength(6)
  })
})

describe('a long helper read as one expression', () => {
  // ⚰️ a published scanner (`harmonic-patterns-all-in-one`): each `if` reads what the ones above left twice, so 14 of them written
  // out are millions of nodes. The build never ended (8 GB); one that long is not written out at all.
  it('is left as the function it is, and the script builds and runs', () => {
    const steps = Array.from({ length: 14 }, (_, i) => `    if close > ${90 + i}\n        k += 1\n        if e == 0\n            e := ${i + 1}\n            d := 1\n`).join('')
    const src = `engine() =>\n    int e = 0\n    int d = 0\n    int k = 0\n${steps}    [e, d, k]\nscan() =>\n    [e, d, k] = engine()\n    [e, k]\n[a, c] = scan()\n`
      + 'f(id) => id == 1 ? "D" : "W"\ntf = f(a)\nplot(c + (tf == "D" ? 100 : 0))\n'
    expect(run(src).out).toEqual([114, 105, 114, 105, 114, 105])
  }, 20000)
})
