// app/src/components/chart/engine/runtime/__tests__/engine147.test.js
//
// ENGINE 147 — small rules of the per-bar run, one describe each.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { hexToPacked } from '../colours.js'
import { runtimeInputSpecsOf } from '../runtimeInputs.js'

const N = 6
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102 + i, l: 98, c: 100 + i, v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const build = (src) => buildRuntimeIr(`//@version=6\nindicator("t")\n${src}`, { bars: BARS, inputs: {} })
const run = (src) => {
  const built = build(src)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir)
  return Array.from(execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) }).outputs[0])
}

describe('a `for` bound that reads one field of a record while the body writes another', () => {
  // A published session script loops to `zone.boxes.size() - 1` over a record handed to a function, and counts
  // hits in the same record. Only a write to a field the bound reads can move the bound.
  const TYPE = 'type Zone\n    array<float> levels\n    int hits = 0\n    int upTo = 2\n'
  const MAKE = 'var z = Zone.new(array.from(99.0, 101.5, 103.5))\n'

  it('runs in a function over a handed record: hits are counted on every pass', () => {
    // levels below the close: bars 0-1 one (99), bars 2-3 two (101.5), bars 4-5 three (103.5): 1,2,4,6,9,12
    const out = run(`${TYPE}count(Zone k) =>\n    for i = 0 to k.levels.size() - 1\n        if close > k.levels.get(i)\n            k.hits += 1\n    k.hits\n`
      + `${MAKE}plot(count(z))\n`)
    expect(out).toEqual([1, 2, 4, 6, 9, 12])
  })

  // (this round: Pine 6 reads the bound again before each pass, in a function as in the main program, `vw-v6-for-bound-spy-1d`.
  // Two passes on every bar: read once, bar 0 would make three)
  it('a field the bound reads, written in the body, is read again before the next pass', () => {
    expect(run(`${TYPE}count(Zone k) =>\n    for i = 0 to k.upTo\n        k.upTo := 1\n        k.hits += 1\n    k.hits\n${MAKE}plot(count(z))\n`)).toEqual([2, 4, 6, 8, 10, 12])
  })

  it('…and when a function called in the body writes it', () => {
    expect(run(`${TYPE}cut(Zone k) =>\n    k.upTo := 1\n    1\ncount(Zone k) =>\n    for i = 0 to k.upTo\n        k.hits += cut(k)\n    k.hits\n${MAKE}plot(count(z))\n`)).toEqual([2, 4, 6, 8, 10, 12])
  })
})

describe('a `transp =` read from a setting is applied by the run', () => {
  // A published v4 band: `fill(a, b, color=hullColor, transp=transpSwitch)` over `transpSwitch = input(40)`.
  const V4 = (body) => `//@version=4\nstudy("t", overlay=true)\ntp = input(40)\nc = close > open ? color.lime : close < 0 ? na : color.red\n${body}`
  const built = (src, inputs = {}) => {
    const b = buildRuntimeIr(src, { bars: BARS, inputs, plotColours: true })
    expect(b.ok, b.ok ? '' : `${b.refusal.guard}: ${b.refusal.message}`).toBe(true)
    return b
  }
  const outs = (b) => {
    const program = lowerIrProgram(b.ir)
    return execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs
  }
  const LIME = (t) => hexToPacked('#00E676', t)

  it('a band: every bar carries the setting, and the page has nothing left to fade', () => {
    const b = built(V4('p = plot(high)\nq = plot(low)\nfill(p, q, color=c, transp=tp)\n'))
    const i = b.ir.outputs.findIndex((o) => o.call === 'fill')
    expect(b.ir.outputs[i].transp).toBe(0)
    expect(b.ir.outputs[i].fixedColour).toBeUndefined()
    // bar 0 closes at its open: not above, so red
    expect(Array.from(outs(b)[i])).toEqual([hexToPacked('#FF5252', 40), ...Array(N - 1).fill(LIME(40))])
  })

  it('a one-colour band too: its constant is not stored beside the faded one', () => {
    const b = built(V4('p = plot(high)\nq = plot(low)\nfill(p, q, color=color.lime, transp=tp)\n'))
    const i = b.ir.outputs.findIndex((o) => o.call === 'fill')
    expect(b.ir.outputs[i].fixedColour).toBeUndefined()
    expect(Array.from(outs(b)[i])).toEqual(Array(N).fill(LIME(40)))
  })

  it('a plot and a background', () => {
    const b = built(V4('plot(close, color=c, transp=tp)\nbgcolor(c, transp=tp)\n'))
    const o = outs(b)
    const plot = b.ir.outputs.find((x) => x.call === 'plot')
    expect(plot.transp).toBe(0)
    expect(o[plot.colour.output][3]).toBe(LIME(40))
    const bg = b.ir.outputs.findIndex((x) => x.call === 'bgcolor')
    expect(b.ir.outputs[bg].transp).toBe(0)
    expect(o[bg][3]).toBe(LIME(40))
  })

  it('a bar whose colour is `na` stays undrawn, where `color.new` would be black', () => {
    const b = built(V4('d = close > 102 ? color.lime : na\nbgcolor(d, transp=tp)\n'))
    const i = b.ir.outputs.findIndex((x) => x.call === 'bgcolor')
    expect(Array.from(outs(b)[i])).toEqual([NaN, NaN, NaN, LIME(40), LIME(40), LIME(40)])
  })

  it('a colour that may carry its own transparency keeps the named reason, and a written number is untouched', () => {
    const own = built(V4('d = color.new(color.lime, 20)\nbgcolor(d, transp=tp)\n'))
    expect(own.ir.outputs.find((x) => x.call === 'bgcolor').transp).toBe('unread')
    const plain = built(V4('bgcolor(c, transp=60)\n'))
    const i = plain.ir.outputs.findIndex((x) => x.call === 'bgcolor')
    expect(plain.ir.outputs[i].transp).toBe(60)
    expect(outs(plain)[i][3]).toBe(LIME(0))
  })
})

describe('a built-in\'s value on a line of its own', () => {
  it('is computed and dropped, wherever it stands', () => {
    // a published trailing stop writes `x = highest(...), barssince(...)`: the second value is nobody's
    expect(run('x = ta.highest(close, 2), ta.barssince(close > open)\nplot(x)\n')).toEqual([NaN, 101, 102, 103, 104, 105])
    expect(run('s = 0.0\nif close > 102\n    ta.sma(close, 2)\n    s := 1\nplot(s)\n')).toEqual([0, 0, 0, 1, 1, 1])
  })

  it('a name nobody declared keeps its refusal', () => {
    const b = build('nope(close)\nplot(close)\n')
    expect(b.ok).toBe(false)
    expect(b.refusal.guard).toBe('runtime:expression-statement')
  })
})

describe('a source setting written as plain `input(close)`', () => {
  const specs = (version, line) => runtimeInputSpecsOf(`//@version=${version}\n${version >= 5 ? 'indicator' : 'study'}("t")\nsrc = ${line}\nvar float a = 0.0\na := a + src\nplot(a)\n`)
  it('is a source in the settings, as TradingView lists it, in each spelling', () => {
    for (const [v, line] of [[5, 'input(close, "Source")'], [5, 'input(title = "Source", defval = close)'], [4, 'input(close, title = "Source")'],
      [5, 'input.source(close, "Source")'], [4, 'input(close, "Source", input.source)'], [3, 'input(close, title = "Source", type = source)']]) {
      const s = specs(v, line).specs.find((x) => x.key === 'src')
      expect(s && [s.type, s.default, s.source, s.label], line).toEqual(['enum', 'close', true, 'Source'])
    }
    expect(specs(5, 'input(10, "Source")').specs.find((x) => x.key === 'src').type).toBe('int')
  })

  it('gives a run the member\'s series', () => {
    const b = buildRuntimeIr('//@version=5\nindicator("t")\nsrc = input(close, "Source")\nvar float a = 0.0\na := src\nplot(a)\n', { bars: BARS, inputs: {}, inputDefaults: { src: 'high' } })
    expect(b.ok).toBe(true)
    const p = lowerIrProgram(b.ir)
    expect(Array.from(execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs[0])).toEqual(BARS.map((x) => x.h))
  })

  it('is read in the requested bars inside a request', () => {
    const at = (src) => buildRuntimeIr(`//@version=5\nindicator("t")\nsrc = ${src}\nplot(request.security(syminfo.tickerid, "W", src))\n`, { bars: BARS, inputs: {}, tf: 'D', basePeriod: 'D', pane: true })
    const plain = at('input(close, "Source")')
    expect(plain.ok, plain.refusal && plain.refusal.message).toBe(true)
    expect(at('input.source(close, "Source")').ok).toBe(true)
  })
})

describe('read on TradingView, NYSE:RDDT from its first bar, every plot on every bar', () => {
  const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
  const play = (name, tf) => {
    const cap = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))
    const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
    const built = buildRuntimeIr(cap.source.text, { bars, inputs: {}, tf, basePeriod: tf, objectsInRun: true, pane: true, symbolAtBind: true,
      realtimeLedger: true, plotColours: true, newestBarIsForming: false, historyFromListing: true,
      interpretOpts: { tf, newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } },
      symbol: { ticker: 'RDDT', exchange: 'NYSE' } })
    expect(built.ok, built.refusal && built.refusal.message).toBe(true)
    const program = lowerIrProgram(built.ir, { historyFromListing: true })
    const { outputs } = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
      series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
    const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const off = []
    cap.study.plots.filter((p) => p.type === 'line').forEach((p, k) => {
      const at = cap.plotValues.fields.indexOf(p.id)
      const bad = bars.findIndex((b, i) => {
        const [want, got] = [(read.get(b.t) || [])[at] ?? NaN, outputs[k][i]]
        return Number.isNaN(want) !== Number.isNaN(got) || Math.abs(want - got) > 1e-6 * Math.max(1, Math.abs(want))
      })
      if (bad >= 0) off.push(`${p.title} bar ${bad}: ${read.get(bars[bad].t)[at]} not ${outputs[k][bad]}`)
    })
    return off
  }
  it.each([
    ['hist-check-250-rddt-1d-2026-12-23', 'D', 'the totals from the first bar, plotted in a script that also prints them in a label and a cell'],
    ['hist-check-251-rddt-1d-2026-12-23', 'D', '`method` as a name'],
    ['hist-check-252-rddt-1d-2026-12-23', 'D', '`polyline.all`, and what a `for … in` yields'],
    ['hist-check-253-rddt-1d-2026-12-23', 'D', 'sessions and clocks in zones that keep daylight saving'],
    ['hist-check-253-rddt-60-2026-12-23', '60', 'the same on hours, across three years of clock changes'],
    ['hist-check-254-rddt-1d-2026-12-23', 'D', 'a past drawing in brackets, an alert as a function\'s last line, values nobody reads'],
    ['hist-check-255-rddt-1d-2026-12-23', 'D', 'a loop whose passes are skipped or left, and lists of drawings'],
  ])('%s: %s: %s', (name, tf) => { expect(play(name, tf)).toEqual([]) })
})

describe('a clock only the run answers, and its past', () => {
  const IN = 'x = not na(time(timeframe.period, "0800-1700", "Europe/London"))\n'
  const at = (src) => buildRuntimeIr(`//@version=6\nindicator("t")\n${src}`, { bars: BARS, inputs: {}, tf: '60', basePeriod: '60', objectsInRun: true, pane: true })
  it.each([
    ['under a name', `${IN}plot(x and not x[1] ? 1 : 0)`],
    ['in a branch', `${IN}var n = 0\nif close > open\n    if x and not x[1]\n        n += 1\nplot(n)`],
    ['in a function', `${IN}f() => x and not x[1]\nplot(f() ? 1 : 0)`],
    ['asked in a function', 'st(s, z) =>\n    a = not na(time(timeframe.period, s, z))\n    a and not a[1]\nplot(st("0800-1700", "Europe/London") ? 1 : 0)'],
    ['an hour elsewhere', 'h = hour(time, "Europe/London")\nplot(h != h[1] ? 1 : 0)'],
    ['a moment built from the bar\'s day', 't = timestamp("Europe/London", year, month, dayofmonth, 8, 0)\nplot(t - t[1])'],
  ])('%s', (_what, src) => {
    const b = at(src)
    expect(b.ok, b.refusal && b.refusal.message).toBe(true)
  })
  it('a date written out stays one number, so an input may start from it', () => {
    const b = at('from = timestamp("1 Jan 2022 05:00")\nstart = input.time(from, "Start")\nplot(time > start ? 1 : 0)')
    expect(b.ok, b.refusal && b.refusal.message).toBe(true)
  })
})

describe('lists of drawings asked in their member spelling', () => {
  it('reads `label.all.size()` as `array.size(label.all)`, and a member no list has is refused', () => {
    const src = (q) => `l = label.new(bar_index, high, "a")\nplot(${q})\n`
    const at = (q) => buildRuntimeIr(`//@version=6\nindicator("t")\n${src(q)}`, { bars: BARS, inputs: {}, objectsInRun: true })
    for (const q of ['label.all.size()', 'label.all.last().get_x()', 'label.all.get(0).get_x()', 'polyline.all.size()']) {
      const b = at(q)
      expect(b.ok, `${q}: ${b.refusal && b.refusal.message}`).toBe(true)
    }
    expect(at('label.all.tidy()').ok).toBe(false)
  })
})

describe('a name given a text of the chart\'s symbol is that text', () => {
  const sym = { ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' }
  const at = (src, symbol = sym) => buildRuntimeIr(`//@version=6\nindicator("t")\n${src}`, { bars: BARS, inputs: {}, tf: 'D', basePeriod: 'D',
    objectsInRun: true, pane: true, symbol, interpretOpts: { tf: 'D', symbol } })
  const first = (src) => {
    const b = at(src)
    expect(b.ok, b.refusal && b.refusal.message).toBe(true)
    const p = lowerIrProgram(b.ir)
    return execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs[0][0]
  }
  it.each([
    ['compared', 'k = syminfo.ticker\nplot(k == "RDDT" ? 1 : 0)', 1],
    ['compared with another text', 'k = syminfo.type\nplot(k == "forex" ? 1 : 0)', 0],
    ['joined', 'k = syminfo.tickerid\nm = "A " + k\nplot(str.length(m))', 11],
    ['through two names, in a function', 'a = syminfo.ticker\nb = a\nf() => b == "RDDT" ? 1 : 0\nplot(f())', 1],
    ['put in a list', 'k = syminfo.ticker\nxs = array.from(k, "b")\nplot(xs.indexof("RDDT"))', 0],
    ['as a zone', 'z = syminfo.timezone\nvar t = 0\nt := hour(time, z)\nplot(t - hour(time, "America/New_York"))', 0],
    ['or the standard one', 's = chart.is_standard ? syminfo.tickerid : ticker.standard(syminfo.tickerid)\nplot(s == "NYSE:RDDT" ? 1 : 0)', 1],
  ])('%s', (_what, src, want) => { expect(first(src)).toBe(want) })
  it('a field nobody settled is still refused by its name, under any other', () => {
    const b = at('k = syminfo.type\nplot(k == "stock" ? 1 : 0)', { ticker: 'RDDT', exchange: 'NYSE' })
    expect(b.ok).toBe(false)
    expect(b.refusal.message).toMatch(/syminfo\.type/)
  })
  it('a name the script changes is what it was last given', () => {
    expect(first('k = syminfo.ticker\nif close > 0\n    k := "x"\nplot(k == "x" ? 1 : 0)')).toBe(1)
  })
})

describe('the last drawing deleted through brackets', () => {
  it.each(['line', 'polyline'])('a %s made on every bar leaves one', (kind) => {
    const make = kind === 'line' ? 'line.new(bar_index, low, bar_index + 1, high)'
      : 'polyline.new(array.from(chart.point.from_index(bar_index, high), chart.point.from_index(bar_index + 1, low)))'
    expect(build(`${kind} a = na\na := ${make}\n(a[1]).delete()\nplot(close)`).ok).toBe(false) // no drawings on this build
    const b = buildRuntimeIr(`//@version=6\nindicator("t")\n${kind} a = na\na := ${make}\n(a[1]).delete()\nplot(${kind}.all.size())`,
      { bars: BARS, inputs: {}, objectsInRun: true, pane: true })
    expect(b.ok, b.refusal && b.refusal.message).toBe(true)
    const p = lowerIrProgram(b.ir)
    const out = execute(p, { bars: N, series: SERIES, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs[0]
    expect(Array.from(out)).toEqual([1, 1, 1, 1, 1, 1])
  })
})

it('a request of that choice is still a request of the chart\'s own symbol', () => {
  const at = (s) => buildRuntimeIr(`//@version=6\nindicator("t")\nplot(request.security(${s}, "W", close))`, { bars: BARS, inputs: {}, tf: 'D', basePeriod: 'D',
    symbol: { ticker: 'RDDT', exchange: 'NYSE' }, interpretOpts: { tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' } } })
  const [plain, chosen] = ['syminfo.tickerid', 'chart.is_standard ? syminfo.tickerid : ticker.standard(syminfo.tickerid)'].map(at)
  expect([plain.ok, chosen.ok], JSON.stringify(chosen.refusal)).toEqual([true, true])
})
