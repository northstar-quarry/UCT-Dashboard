// app/src/components/chart/engine/runtime/__tests__/cloudShapes2.test.js
//
// COMMON SHAPES, SECOND ROUND (2026-12-23). Values a script changes given to the windowed built-ins, against TradingView's own columns;
// lengths, sessions and timeframes a block, a tuple, a function or a record chose, beside the script written plainly; and five published
// scripts, against the captures TradingView gave of them.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { readStrategyDeclaration } from '../../ast/strategyBroker.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (name) => {
  const cap = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
  const [exchange, ticker] = cap.symbol.pro_name.split(':')
  const tf = cap.timeframe === '1D' ? 'D' : cap.timeframe
  const symbol = { ticker, exchange: exchange === 'AMEX' ? 'NYSE Arca' : exchange, securityType: cap.symbol.type === 'fund' ? 'ETF' : 'Stock' }
  const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  /** what TradingView drew for the plot of this title (or id), bar by bar (`undefined`: a bar the capture holds no row of) */
  const drew = (title) => {
    const p = cap.study.plots.find((x) => x.title === title || x.id === title)
    const at = cap.plotValues.fields.indexOf(p.id)
    return bars.map((b) => (read.has(b.t) ? read.get(b.t)[at] ?? NaN : undefined))
  }
  return { cap, bars, opts: optsOf(tf, symbol), drew }
}
const optsOf = (tf, symbol) => ({ tf, basePeriod: tf, objectsInRun: true, pane: true, symbolAtBind: true, realtimeLedger: true,
  plotColours: true, newestBarIsForming: false, interpretOpts: { newestBarIsForming: false, tf, basePeriod: tf }, symbol })
const play = (built, bars) => {
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t), historyWindowBars: 5000,
    minContract: 1, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
  return { outputs: r.outputs.map((o) => Array.from(o)), live: r.objects ? r.objects.finish().live : [] }
}
const same = (a, b, eps = 1e-7) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= eps * Math.max(1, Math.abs(b))
const offBars = (us, tv, eps) => tv.map((v, i) => (v === undefined || same(us[i], v, eps) ? null : i)).filter((i) => i !== null)

const DAY = capture('hist-check-121-rddt-1d-2026-12-23')
const HOUR = capture('3-level-zigzag-semafor-spy-60-2026-11-14')
const build = (src, on = DAY, version = 6) => buildRuntimeIr(/^(strategy|indicator)\(/.test(src) ? `//@version=${version}\n${src}`
  : `//@version=${version}\nindicator("t", overlay = true)\n${src}`, { bars: on.bars, inputs: {}, ...on.opts })
const cols = (src, on, version) => {
  const b = build(src, on, version)
  if (!b.ok) throw new Error(`refused: ${b.refusal.guard}: ${b.refusal.message}`)
  return play(b, (on || DAY).bars).outputs
}
const why = (src, on, version) => { const b = build(src, on, version); return b.ok ? null : `${b.refusal.guard} ${b.refusal.message}` }
/** the first plot of `src` is the second one, which is written plainly, and is no blank column */
const alike = (src, on, version) => {
  const [a, b] = cols(src, on, version)
  expect(offBars(a, b, 1e-12)).toEqual([])
  expect(new Set(a).size).toBeGreaterThan(1)
}

describe('a value the script changes, into a built-in with a window: TradingView\'s own columns (`hist-check-121`)', () => {
  const FEEDS = {
    'a name written with `:=`': 'x = open\nh = open\nf = 1\nif high > 0\n    x := close\n    h := hlc3\n    f := 3\n',
    'a block': 'x = if high > 0\n    close\nelse\n    open\nh = switch\n    high > 0 => hlc3\n    => open\nf = if high > 0\n    3\nelse\n    1\n',
    'a loop': 'x = 0.0\nh = 0.0\nf = 0\nfor i = 0 to 2\n    x := i == 2 ? close : open\n    h := i == 2 ? hlc3 : open\n    f := i + 1\n',
  }
  const MACD = '[ml, sl, hl] = ta.macd(x, 12, 26, 9)\n'
  const READ = { b1: 'ta.cci(x, 20)', b2: 'ta.mfi(h, 14)', b5: 'ta.swma(x)', b6: 'ta.percentile_linear_interpolation(x, 20, 37)',
    b7: 'ta.percentrank(x, 20)', b8: 'ta.stoch(x, high, low, 14)', c8: 'ml', c9: 'sl', d1: 'hl', e2: 'st', e6: 'ta.median(x, 20)' }
  for (const [feed, pre] of Object.entries(FEEDS)) {
    it(`${feed}: every column on every bar`, () => {
      const outs = cols(`${pre}${MACD}[st, dir] = ta.supertrend(f, 10)\n${Object.values(READ).map((e) => `plot(${e})`).join('\n')}`)
      expect(Object.keys(READ).filter((k, i) => offBars(outs[i], DAY.drew(k)).length)).toEqual([])
    })
  }
  it('a pivot and a nearest rank of one are the ones of the value written out', () => {
    const src = (f) => `x = close\nif close > open\n    x := close * 1.01\ny = close > open ? close * 1.01 : close\nplot(${f('x')})\nplot(${f('y')})`
    for (const f of [(s) => `ta.pivothigh(${s}, 3, 3)`, (s) => `ta.pivotlow(${s}, 5, 2)`, (s) => `ta.percentile_nearest_rank(${s}, 10, 50)`]) alike(src(f))
  })
})

describe('a loop bounded by one list that fills another', () => {
  it('in a function too, one pass for each item', () => {
    alike('keep(float[] from) =>\n    out = array.new<float>()\n    for i = 0 to array.size(from) - 1\n        if array.get(from, i) > 1\n'
      + '            array.push(out, array.get(from, i) * close)\n    out\nplot(array.sum(keep(array.from(1.0, 2.0, 3.0))))\nplot(5 * close)')
  })
  it('… and one that grows the list it walks reads the bound again before each pass', () => {
    const [n] = cols('f(float[] a) =>\n    for i = 0 to array.size(a) - 1\n        if array.size(a) < 6\n            array.push(a, i)\n    array.size(a)\nplot(f(array.from(1.0, 2.0)))')
    expect(new Set(n)).toEqual(new Set([6]))
  })
  it('… and so does a bound on a view of another list, which grows with it', () => {
    const [passes, source] = cols('a = array.from(1.0, 2.0, 3.0, 4.0)\ns = array.slice(a, 0, 2)\nn = 0\nfor i = 0 to array.size(s) - 1\n    n += 1\n'
      + '    if array.size(s) < 5\n        array.push(s, i)\nplot(n)\nplot(array.size(a))')
    expect(new Set(passes)).toEqual(new Set([5]))
    expect(new Set(source)).toEqual(new Set([7]))
  })
})

describe('a length a block chose', () => {
  const PICK = (pick) => `k = input.string("${pick}", "k", options = ["a", "b"])\n`
  it('out of a tuple of a function', () => {
    alike(`g(k, m) =>\n    if k == "a"\n        [m, m * 2]\n    else\n        [7, 14]\n${PICK('a')}[a, b] = g(k, input.int(6))\nplot(ta.ema(close, a) + ta.rsi(close, b))\nplot(ta.ema(close, 6) + ta.rsi(close, 12))`)
  })
  it('inside a function, by its parameter: each call its own length', () => {
    alike('f(k) =>\n    [a, b] = switch k\n        "a" => [5, 10]\n        => [7, 14]\n    ta.ema(close, a) + ta.sma(close, b)\nplot(f("a") - f("b"))\n'
      + 'p = ta.ema(close, 5) + ta.sma(close, 10)\nq = ta.ema(close, 7) + ta.sma(close, 14)\nplot(p - q)')
    alike('f(k) =>\n    n = switch k\n        "a" => 5\n        => 7\n    ta.ema(close, n * 2)\nplot(f("b"))\nplot(ta.ema(close, 14))')
    alike('g(k) =>\n    switch k\n        "a" => [5, 10]\n        => [7, 14]\nf(k) =>\n    [a, b] = g(k)\n    ta.ema(close, b)\nplot(f("a"))\nplot(ta.ema(close, 10))')
  })
  it('… not one that moves with the bars, nor one written again', () => {
    expect(why('[a, b] = switch\n    close > open => [5, 10]\n    => [7, 14]\nplot(ta.ema(close, a))')).toMatch(/runtime:history-dynamic-offset/)
    expect(why(`${PICK('a')}[a, b] = switch k\n    "a" => [5, 10]\n    => [7, 14]\nif close > open\n    a := 9\nplot(ta.ema(close, a))`)).toMatch(/runtime:history-dynamic-offset/)
  })
  it('a function called with a name of its own keeps the script\'s value apart', () => {
    // `n` is the script's in `g` and the function's in `f`: the length is 5
    alike('n = 5\ng(k) =>\n    if k == "a"\n        [n, 1]\n    else\n        [7, 1]\nf(k) =>\n    n = 9\n    [a, b] = g(k)\n    ta.sma(close, a) + 0 * n\nplot(f("a"))\nplot(ta.sma(close, 5))')
  })
})

describe('a session text that is chosen or handed on', () => {
  const IN = (s) => `plot(na(time(timeframe.period, ${s})) ? 0 : 1)`
  const AM = IN('"0930-1130"')
  it.each([
    ['a tuple of a `switch`', '[on, s] = switch input.string("ny", "x", options = ["ny", "ldn"])\n    "ny" => [true, "0930-1130"]\n    "ldn" => [false, "0300-0500"]\n'],
    ['a `switch`', 's = switch input.string("ny", "x", options = ["ny", "ldn"])\n    "ny" => "0930-1130"\n    "ldn" => "0300-0500"\n'],
    ['a function\'s tuple', 'g(k) =>\n    switch k\n        "a" => [true, "0930-1130"]\n        => [false, "1300-1500"]\n[on, s] = g(input.string("a"))\n'],
  ])('%s', (_, pre) => alike(`${pre}${IN('s')}\n${AM}`, HOUR))
  it('a field of a record, a `switch` in a function, and an item of a list', () => {
    alike(`type hours\n    string t\nvar h = hours.new("0930-1130")\n${IN('h.t')}\n${AM}`, HOUR)
    alike(`f(k) =>\n    s = switch k\n        "a" => "0930-1130"\n        => "1300-1500"\n    na(time(timeframe.period, s)) ? 0 : 1\nplot(f("a"))\n${AM}`, HOUR)
    alike('a = array.from("0930-1130", "1300-1500")\nx = 0\nfor i = 0 to 1\n    s = a.get(i)\n    if not na(time(timeframe.period, s))\n        x += i + 1\nplot(x)\n'
      + 'plot((na(time(timeframe.period, "0930-1130")) ? 0 : 1) + (na(time(timeframe.period, "1300-1500")) ? 0 : 2))', HOUR)
  })
  it('one that moves with the bars is each bar\'s own', () => {
    const open = (t) => `(na(time(timeframe.period, "${t}")) ? 0 : 1)`
    alike(`s = switch\n    close > open => "0930-1130"\n    => "1300-1500"\n${IN('s')}\nplot(close > open ? ${open('0930-1130')} : ${open('1300-1500')})`, HOUR)
  })
  it('`time_close` with a function\'s session is the written one', () => {
    alike('f(s) => time_close(timeframe.period, s)\nplot(f("0930-1130"))\nplot(time_close(timeframe.period, "0930-1130"))', HOUR)
  })
  it('… and one no arm chose stops the run by name', () => {
    expect(() => cols(`s = switch input.string("zz")\n    "ny" => "0930-1130"\n${IN('s')}`, HOUR)).toThrow(/is not a session read here/)
  })
  it('a setting with several sessions, with days, and with a list to pick from', () => {
    for (const s of ['0930-1130,1300-1500', '0930-1130:23456']) alike(`s = input.session("${s}", "s", options = ["${s}", "0400-2000"])\n${IN('s')}\n${IN(`"${s}"`)}`, HOUR)
  })
})

describe('a timeframe a record holds', () => {
  const REC = 'type conf\n    string tf = "W"\n    float top\n'
  it('`timeframe.change(r.tf)`, by name, by default, and through a function and a method', () => {
    alike(`${REC}var r = conf.new(input.timeframe("M"), 0.0)\nr.top := high\nplot(timeframe.change(r.tf) ? 1 : 0)\nplot(timeframe.change("M") ? 1 : 0)`)
    alike(`${REC}r = conf.new(top = high)\nplot(timeframe.change(r.tf) ? 1 : 0)\nplot(timeframe.change("W") ? 1 : 0)`)
    alike(`${REC}method starts(conf r) => timeframe.change(r.tf)\nvar r = conf.new(input.timeframe("M"), 0.0)\nplot(r.starts() ? 1 : 0)\nplot(timeframe.change("M") ? 1 : 0)`)
  })
  it('a text chosen once, alone, joined to another, and tested', () => {
    const TF = 'tf = switch input.string("wk", options = ["wk", "mo"])\n    "wk" => "W"\n    => "M"\n'
    alike(`${TF}plot(timeframe.change("1" + tf) ? 1 : 0)\nplot(timeframe.change("W") ? 1 : 0)`)
    alike(`${TF}plot(time_close("1" + tf))\nplot(time_close("W"))`)
    alike('var string tf = timeframe.isdaily ? "W" : "M"\nn = tf == "W" ? 5 : 9\nplot(ta.ema(close, n))\nplot(ta.ema(close, 5))')
  })
  it('… and one no arm chose is the chart\'s own to `timeframe.change` (hist-check-300) and stops `time` by name, out of a block and out of a tuple', () => {
    for (const pre of ['tf = switch\n    close > 1e9 => "W"\n', '[tf, n] = switch\n    close > 1e9 => ["W", 1]\n', 'g() =>\n    if close > 1e9\n        ["W", 1]\n[tf, n] = g()\n']) {
      alike(`${pre}plot(timeframe.change(tf) ? 1 : 0)\nplot(timeframe.change(timeframe.period) ? 1 : 0)`)
      expect(() => cols(`${pre}plot(time(tf))`)).toThrow(/a timeframe no line chose/)
      // (printed, a missing text is nothing: `hist-check-48`)
      alike(`${pre}plot(bar_index + str.length(str.tostring(tf)))\nplot(bar_index)`)
    }
  })
  it('a request at it is the request written out', () => {
    const at = (tf) => `request.security(syminfo.tickerid, ${tf}, ta.sma(close, 3))`
    alike(`${REC.replace('"W"', '"D"')}r = conf.new(top = high)\nplot(${at('r.tf')})\nplot(${at('"D"')})`)
    alike(`${REC}var r = conf.new(input.timeframe("D"), 0.0)\nplot(${at('r.tf')})\nplot(${at('"D"')})`)
  })
  it.each([
    ['a line that writes the field on another name for it', `${REC}r = conf.new("W", 0.0)\nq = r\nif bar_index > 5\n    q.tf := "M"\n`],
    ['the record made again', `${REC}conf r = conf.new("W", 0.0)\nif close > open\n    r := conf.new("M", 0.0)\n`],
    ['a field the bars choose', `${REC}r = conf.new(close > open ? "W" : "M", 0.0)\n`],
  ])('… not with %s', (_, pre) => {
    expect(why(`${pre}plot(request.security(syminfo.tickerid, r.tf, close))`)).toMatch(/runtime:request/)
  })
  it('… nor where a function\'s own record has the name', () => {
    expect(why(`${REC}r = conf.new("W", 0.0)\nf(conf r) => request.security(syminfo.tickerid, r.tf, close)\nplot(f(conf.new("M", 0.0)))`)).toMatch(/runtime:request/)
  })
})

describe('the collection functions by argument name, in any order', () => {
  const one = (src) => cols(src)[0][0]
  const A = 'a = array.from(3.0, 1.0, 2.0, 5.0)\n'
  const M = 'm = matrix.new<float>(rows = 2, columns = 3, initial_value = 1.0)\nmatrix.set(id = m, row = 0, column = 1, value = 7.0)\n'
  const P = 'm = map.new<string, float>()\nmap.put(value = 4.0, key = "b", id = m)\nmap.put(id = m, key = "a", value = 3.0)\n'
  it.each([
    ['sort_indices', `${A}i = array.sort_indices(id = a, order = order.descending)\nplot(array.get(i, 0) * 10 + array.get(i, 1))`, 30],
    ['sort', `${A}array.sort(order = order.descending, id = a)\nplot(array.get(index = 1, id = a))`, 3],
    ['slice', `${A}plot(array.sum(id = array.slice(index_to = 3, id = a, index_from = 1)))`, 3],
    ['slice as a method', `${A}plot(a.slice(index_from = 0, index_to = 2).sum())`, 4],
    ['fill from the first item', `a = array.new_float(size = 5, initial_value = 0.0)\narray.fill(id = a, value = 3.0, index_to = 2)\nplot(array.sum(a))`, 6],
    ['indexof', `${A}plot(array.indexof(value = 2.0, id = a))`, 2],
    ['percentile', `${A}plot(array.percentile_nearest_rank(percentage = 100, id = a))`, 5],
    ['covariance', `${A}plot(array.covariance(id1 = a, id2 = a, biased = true) - array.variance(a) + 1)`, 1],
    ['matrix get', `${M}plot(matrix.get(column = 1, row = 0, id = m))`, 7],
    ['matrix add_row', `${M}matrix.add_row(id = m, row = 0, array_id = array.from(5.0, 6.0, 8.0))\nplot(matrix.get(m, 0, 2) * 10 + matrix.rows(id = m))`, 83],
    ['matrix submatrix', `${M}plot(matrix.columns(matrix.submatrix(id = m, to_column = 2, from_column = 1, from_row = 0, to_row = 1)))`, 1],
    ['matrix sort by the first column', 'm = matrix.new<float>(2, 1, 1.0)\nmatrix.set(m, 1, 0, 7.0)\nmatrix.sort(id = m, order = order.descending)\nplot(matrix.get(m, 0, 0))', 7],
    ['map', `${P}map.remove(key = "a", id = m)\nplot(map.get(key = "b", id = m) * 10 + map.size(id = m))`, 41],
  ])('%s', (_, src, want) => expect(one(src)).toBeCloseTo(want, 9))
  it('a name the function does not have, one given twice, and a place left out keep their refusal', () => {
    expect(why(`${A}array.set(id = a, value = 9.0)\nplot(close)`)).toMatch(/runtime:statement/)
    for (const call of ['array.get(id = a, place = 1)', 'array.get(a, id = a)', 'array.slice(id = a, index_from = 1) == a ? 1 : 0']) {
      expect(why(`${A}plot(${call})`)).toMatch(/runtime:statement/)
    }
  })
})

describe('`x[n]` with an `n` that moves', () => {
  it('is the value that many bars back, under a bound of the script', () => {
    const at = (i) => { let k = 0; while (i - k >= 0 && !(DAY.bars[i - k].c > DAY.bars[i - k].o)) k += 1; return i - k < 0 ? null : k }
    const [min, block] = cols('var int k = 0\nk := close > open ? 0 : k + 1\nn = ta.barssince(close > open)\nplot(close[math.min(k, 200)])\nx = 0.0\nif n < 200\n    x := close[n]\nplot(x)')
    DAY.bars.forEach((b, i) => {
      const k = at(i)
      if (k === null) return
      expect(min[i]).toBe(DAY.bars[i - k].c)
      expect(block[i]).toBe(DAY.bars[i - k].c)
    })
  })
})

describe('the account currency of a strategy', () => {
  const graded = (name) => {
    const { cap, bars, opts, drew } = capture(name)
    const built = buildRuntimeIr(cap.source.text, { bars, inputs: {}, ...opts, strategyBroker: true })
    expect(built.ok, built.refusal && built.refusal.message).toBe(true)
    const { outputs, live } = play(built, bars)
    const plots = cap.study.plots.filter((p) => p.type === 'line')
    return { plots: plots.length, off: plots.filter((p) => !outputs.some((o) => !offBars(o, drew(p.id), 1e-6).length)).map((p) => p.title),
      labels: [cap.objects.records.labels.map((l) => l.t).sort(), live.filter((o) => o.family === 'label').map((o) => o.props.text).sort()] }
  }
  it('`currency.USD` on a stock quoted in dollars is TradingView\'s report, trade for trade', () => {
    const r = graded('opt-currency-usd-rddt-1d-2026-12-10')
    expect([r.plots, r.off]).toEqual([37, []])
    expect(r.labels[1]).toEqual(r.labels[0])
    expect(r.labels[0].length).toBe(20)
    expect(graded('s1b-v4-margin-g6-rddt-1d-2026-12-10').off).toEqual([])
  })
  it('… any other one, and one on a symbol whose own is not known, is refused by name', () => {
    const call = (cur) => ({ type: 'call', name: 'strategy', args: [{ name: 'currency', value: { type: 'name', name: `currency.${cur}` } }] })
    expect(() => readStrategyDeclaration(call('EUR'), 6, 'USD')).toThrow(/`currency` \(an account currency other than the symbol's/)
    expect(() => readStrategyDeclaration(call('USD'), 6)).toThrow(/`currency`/)
    expect(() => readStrategyDeclaration(call('USD'), 6, 'USD')).not.toThrow()
    expect(() => readStrategyDeclaration(call('NONE'), 6)).not.toThrow()
  })
})

describe('the chart\'s own colours', () => {
  it('are painted with, and stop by name where a script asks what they are', () => {
    expect(why('label.new(bar_index, close, "x", textcolor = color.new(chart.fg_color, 40))')).toBe(null)
    expect(why('plot(chart.bg_color == color.white ? 1 : 0)')).toMatch(/chart's own|chart settings/)
  })
})

describe('`ta.pivot_point_levels`', () => {
  it.each(['a', 'b'])('half %s of the captures: three types, eleven levels, every bar of RDDT and SPY', (half) => {
    for (const s of ['rddt', 'spy']) {
      const { cap, bars, opts, drew } = capture(`vw-bi-pivot-point-levels-${half}-${s}-1d-2026-11-19`)
      const built = buildRuntimeIr(cap.source.text, { bars, inputs: {}, ...opts })
      expect(built.ok, built.refusal && built.refusal.message).toBe(true)
      const { outputs } = play(built, bars)
      expect(cap.study.plots.length).toBe(34)
      expect(cap.study.plots.filter((p, i) => offBars(outputs[i], drew(p.id)).length).map((p) => p.title)).toEqual([])
    }
  }, 60000)
  it('in Pine 5, on a month (`hist-check-123` d3)', () => {
    const on = capture('hist-check-123-rddt-1d-2026-12-23')
    const [p] = cols('v = ta.pivot_point_levels("Traditional", timeframe.change("M"))\nplot(array.get(v, 0))', on, 5)
    expect(offBars(p, on.drew('d3'))).toEqual([])
  })
  it('of the period still being built stop the script for Woodie, which has no such form (the others: Hist Check 342)', () => {
    expect(why('v = ta.pivot_point_levels("Traditional", timeframe.change("W"), true, 1)\nplot(array.get(v, 0))')).toMatch(/ta\.pivot_point_levels/)
    expect(() => cols('v = ta.pivot_point_levels("Woodie", timeframe.change("W"), true)\nplot(array.get(v, 0))')).toThrow(/Woodie levels have no developing form/)
  })
})

describe('five published scripts, as TradingView drew them', () => {
  const short = (x) => (x === null || x === undefined || Number.isNaN(x) ? 'na' : String(+(+x).toPrecision(7)))
  const replay = (name, kinds = ['line', 'shapes']) => {
    const { cap, bars, opts, drew } = capture(name)
    const built = buildRuntimeIr(cap.source.text, { bars, inputs: {}, ...opts })
    expect(built.ok, built.refusal && built.refusal.message).toBe(true)
    const { outputs, live } = play(built, bars)
    const plots = cap.study.plots.filter((p) => kinds.includes(p.type))
    const of = (f) => live.filter((o) => o.family === f).map((o) => o.props)
    const rec = cap.objects.records
    const two = (a, b) => `${short(Math.max(a, b))}/${short(Math.min(a, b))}`
    return { cap, bars, live, columns: plots.length, off: plots.filter((p) => !outputs.some((o) => !offBars(o, drew(p.id), 1e-6).length)).map((p) => p.title || p.id),
      lines: [rec.lines.map((l) => two(l.y1, l.y2)).sort(), of('line').map((p) => two(p.y1, p.y2)).sort()],
      labels: [rec.labels.map((l) => `${short(l.y)}|${l.t}`).sort(), of('label').map((p) => `${short(p.y)}|${p.text ?? ''}`).sort()],
      boxes: [rec.boxes.map((b) => two(b.y1, b.y2)).sort(), of('box').map((p) => two(p.top, p.bottom)).sort()] }
  }
  it.each([['rddt', 11], ['spy', 33]])('support-and-resistance-logistic-regression, %s: a list read at a half gives the item below, so each label stands on its bar', (s, count) => {
    const r = replay(`support-and-resistance-logistic-regression-flux-charts-${s}-1d-2026-11-17`, ['alertcondition'])
    expect([r.columns, r.off]).toEqual([4, []])
    expect(r.lines[1]).toEqual(r.lines[0])
    const X = r.cap.objects.xIndex
    const at = (x) => r.bars[X.indexes[x] - X.modelBars.first].t * 1000
    const tv = r.cap.objects.records.labels.map((l) => `${at(l.x)}|${l.t}`).sort()
    expect(tv.length).toBe(count)
    expect(r.live.filter((o) => o.family === 'label').map((o) => `${o.props.x}|${o.props.text}`).sort()).toEqual(tv)
  }, 60000)
  it('… a half below zero, and one in Pine 5, stop the run', () => {
    expect(() => cols('a = array.from(1.0, 2.0)\nh = (bar_index % 2 - 2) / 4\nplot(array.get(a, h))')).toThrow(/outside an array/)
    expect(() => cols('a = array.from(1.0, 2.0)\nh = 0.25 + bar_index % 2 / 2.0\nplot(array.get(a, h))', DAY, 5)).toThrow(/outside an array/)
  })
  it.each(['rddt-1d-2026-09-28', 'spy-1d-2026-10-03'])('position-size-calculator, %s: a format a function works out', (s) => {
    const r = replay(`position-size-calculator-${s}`)
    expect([r.columns, r.off]).toEqual([3, []])
    expect(r.labels[1]).toEqual(r.labels[0])
    expect(r.labels[0].length).toBe(4)
  })
  it('previous-day-high-and-low-separators: 505 lines and 503 boxes at the month\'s pivot levels', () => {
    const r = replay('previous-day-high-and-low-separators-dailyweekly-rddt-1d-2026-11-14')
    expect(r.lines[1]).toEqual(r.lines[0])
    expect(r.boxes[1]).toEqual(r.boxes[0])
    expect([r.lines[0].length, r.boxes[0].length]).toEqual([505, 503])
  }, 30000)
  it.each(['rddt', 'spy'])('anchored-vwap-pinch-handoff, %s: a line switched off asks nothing of the built-in it would read', (s) => {
    const r = replay(`anchored-vwap-pinch-handoff-intervals-and-signals-${s}-1d-2026-11-14`)
    expect([r.columns, r.off]).toEqual([20, []])
  }, 60000)
  it('… switched on it refuses by name', () => {
    const src = (on) => `on = input.bool(${on})\nx = on and close > 0 ? ta.vwap(close, timeframe.change("2D")) : close\nplot(x)\nplot(close)`
    alike(src('false'))
    expect(why(src('true'))).toMatch(/"2D" is not one of those measured/)
    expect(why('on = input.bool(true)\nx = on ? ta.vwap(close, timeframe.change("2D")) : close\nplot(x)')).toMatch(/"2D" is not one of those measured/)
  })
  it('relative-volume: what a helper is handed and never reads stops nothing', () => {
    const r = replay('relative-volume-rddt-1d-2026-11-14')
    // (its three alert columns are blank, not 0, on the bars before the averages start: not drawn, and no alert either way)
    expect([r.columns, r.off]).toEqual([10, []])
    alike('f(x, d) => x * 2\nplot(f(close, syminfo.description))\nplot(close * 2)')
    expect(why('f(x, d) => d == "a" ? x : 0\nplot(f(close, syminfo.description))')).toMatch(/syminfo\.description/)
  })
})

describe('small things on the way', () => {
  it('pre- and post-market are false on a daily chart (`vw-bi-session-isfirstbar-spy-1d` F6, F7), and refused on an hourly one', () => {
    const on = capture('vw-bi-session-isfirstbar-spy-1d-2026-11-19')
    const [pre, post] = cols('plot(session.ispremarket ? 1 : 0)\nplot(session.ispostmarket ? 1 : 0)', on)
    expect([offBars(pre, on.drew('F6_ispremarket')), offBars(post, on.drew('F7_ispostmarket'))]).toEqual([[], []])
    expect(why('plot(session.ispostmarket ? 1 : 0)', HOUR)).toMatch(/session\.ispostmarket/)
  })
  it('a function named as a type is told from the type', () => {
    const src = 'type mark\n    float v\n    line[] l\nmark(mark m) =>\n    if close > open\n        m.l.unshift(line.new(bar_index, m.v, bar_index, close))\n        if m.l.size() > 3\n            m.l.pop().delete()\n'
      + '        else\n            m.v += 1\nvar m = mark.new(1.0, array.new_line())\nmark(m)\nplot(m.v)\nvar n = 0\nif close > open\n    n += 1\nplot(1 + math.min(n, 3))'
    alike(src)
  })
})
