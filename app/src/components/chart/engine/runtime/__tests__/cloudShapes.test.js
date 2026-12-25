// app/src/components/chart/engine/runtime/__tests__/cloudShapes.test.js
//
// STATEMENT, HISTORY AND BUILT-IN SHAPES PUBLISHED SCRIPTS USE (2026-12-23). First the published scripts themselves, run on the
// bars of the captures TradingView gave of them: every column on every bar, and every line, label, box and table cell. Then each
// shape on its own, with the nearest one no reading shows, which stays refused by name.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const N = 12
const T0 = 1711027800 // a Thursday, 09:30 in New York
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + (i % 3) * 3.5
  const day = i + 2 * Math.floor((i + 3) / 5) // no Saturday or Sunday
  return { t: T0 + day * 86400, o: 101 + (i % 2) * 4, h: c + 9, l: c - 3, c, v: 1000 + i }
})
const optsOf = (tf, symbol) => ({ tf, basePeriod: tf, objectsInRun: true, pane: true, symbolAtBind: true, realtimeLedger: true,
  plotColours: true, newestBarIsForming: false, interpretOpts: { newestBarIsForming: false, tf, basePeriod: tf }, symbol })
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' }
const play = (built, bars) => {
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
  return { outputs: r.outputs.map((o) => Array.from(o)), live: r.objects ? r.objects.finish().live : [] }
}
const build = (src, version = 6, more = {}) => buildRuntimeIr(`//@version=${version}\nindicator("t", overlay = true)\n${src}`,
  { bars: BARS, inputs: {}, ...optsOf('D', RDDT), ...more })
function run(src, version, more) {
  const built = build(src, version, more)
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  return play(built, BARS)
}
const cols = (src, version, more) => run(src, version, more).outputs
const why = (src, version, more) => { const b = build(src, version, more); return b.ok ? null : `${b.refusal.guard} ${b.refusal.message}` }

// ─── THE PUBLISHED SCRIPTS, AGAINST THEIR OWN CAPTURES ───
const short = (x) => (x === null || x === undefined || Number.isNaN(x) ? 'na' : String(+(+x).toPrecision(7)))
/** what `a` holds that `b` does not */
const missing = (a, b) => {
  const left = new Map()
  b.forEach((x) => left.set(x, (left.get(x) || 0) + 1))
  return a.filter((x) => { const n = left.get(x) || 0; if (n) left.set(x, n - 1); return !n })
}
function replay(name) {
  const cap = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
  const [exchange, ticker] = cap.symbol.pro_name.split(':')
  const tf = cap.timeframe === '1D' ? 'D' : cap.timeframe
  const built = buildRuntimeIr(cap.source.text, { bars, inputs: {}, ...optsOf(tf, { ticker, exchange: exchange === 'AMEX' ? 'NYSE Arca' : exchange,
    securityType: cap.symbol.type === 'fund' ? 'ETF' : 'Stock' }) })
  expect(built.ok, built.refusal && built.refusal.message).toBe(true)
  const { outputs, live } = play(built, bars)
  const read = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  // (a plot's colour and a fill's two edges are no columns of the run)
  const plots = cap.study.plots.filter((p) => ['line', 'shapes', 'alertcondition'].includes(p.type))
  const off = plots.filter((p) => {
    const at = cap.plotValues.fields.indexOf(p.id)
    return !outputs.some((o) => bars.every((b, i) => {
      if (!read.has(b.t)) return true
      const tv = read.get(b.t)[at] ?? NaN
      return (Number.isNaN(tv) && Number.isNaN(o[i])) || Math.abs(tv - o[i]) <= 1e-6 * Math.max(1, Math.abs(tv))
    }))
  }).map((p) => p.title || p.id)
  const of = (family) => live.filter((o) => o.family === family).map((o) => o.props)
  const rec = cap.objects.records
  const ends = (a, b) => `${short(Math.max(a, b))}/${short(Math.min(a, b))}`
  const drawn = {
    lines: [rec.lines.map((l) => `${short(l.y1)}/${short(l.y2)}`), of('line').map((p) => `${short(p.y1)}/${short(p.y2)}`)],
    labels: [rec.labels.map((l) => `${short(l.y)}|${l.t}`), of('label').map((p) => `${short(p.y)}|${p.text ?? ''}`)],
    boxes: [rec.boxes.map((b) => ends(b.y1, b.y2)), of('box').map((p) => ends(p.top, p.bottom))],
  }
  for (const [kind, [tv, us]] of Object.entries(drawn)) drawn[kind] = { count: tv.length, notDrawn: missing(tv, us), extra: missing(us, tv) }
  return { columns: plots.length, off, drawn }
}
const whole = (count) => ({ count, notDrawn: [], extra: [] })

describe('the published scripts, as TradingView drew them', () => {
  it.each([
    ['candelacharts-equal-highslows-eqheql-rddt-1d-2026-11-14', 2, 9, 9, 0],
    ['ipda-standard-deviations-dexterlab-x-tfo-x-toodegrees-rddt-1d-2026-11-14', 0, 49, 45, 0],
    ['smart-money-breakouts-chartprime-rddt-1d-2026-11-14', 2, 21, 21, 0],
    ['breaks-and-retests-hg-rddt-1d-2026-11-14', 8, 0, 8, 7],
    ['trend-line-harrybot-rddt-1d-2026-11-14', 1, 7, 0, 0],
    ['smarter-snr-spy-1d-2026-11-14', 6, 8, 11, 0],
    ['ict-ipda-look-back-rddt-1d-2026-09-28', 0, 3, 0, 6],
  ])('%s: every column on every bar, every line, label and box', (name, columns, lines, labels, boxes) => {
    const r = replay(name)
    expect(r.off).toEqual([])
    expect(r.columns).toBe(columns)
    expect(r.drawn).toEqual({ lines: whole(lines), labels: whole(labels), boxes: whole(boxes) })
  }, 30000)
  it('machine-learning-logistic-regression-v3: the nine columns (its label prints the clock of the moment)', () => {
    const r = replay('machine-learning-logistic-regression-v3-rddt-1d-2026-11-14')
    expect(r.off).toEqual([])
    expect(r.columns).toBe(9)
  }, 60000)
  it('volume-delta-hapharmonic: every drawn column', () => {
    const r = replay('volume-delta-hapharmonic-rddt-1d-2026-11-14')
    expect(r.off).toEqual([])
    expect(r.columns).toBeGreaterThan(15)
  }, 30000)
})

describe('texts', () => {
  it('are equal only as they are written, never as the numbers they could be read as', () => {
    const src = 'string a = "0"\nstring b = "1.0"\nif close > open\n    b := "1"\nplot(a == "\\n" ? 1 : 0)\nplot(a == "" ? 1 : 0)\nplot(a != "00" ? 1 : 0)\nplot(b == "1" ? 1 : 0)'
    const [nl, empty, zeros, one] = cols(src)
    expect([nl, empty, zeros].map((o) => new Set(o))).toEqual([new Set([0]), new Set([0]), new Set([1])])
    expect(one).toEqual(BARS.map((b) => (b.c > b.o ? 1 : 0)))
  })
  it('a format a helper is handed prints as the written one', () => {
    const [given, written] = cols('s(d, f) => str.tostring(d, f)\nplot(str.length(s(close * 1.01, "#.##")))\nplot(str.length(str.tostring(close * 1.01, "#.##")))')
    expect(given).toEqual(written)
    const { live } = run('s(d, string f) => str.tostring(d, f)\nif barstate.islast\n    label.new(bar_index, close, s(12.345, "#.#") + s(12.5, format.percent) + s(2500000.0, format.volume))')
    expect(live[0].props.text).toBe('12.312.50%2.5M')
  })
  it('a parameter declared a number is no format, and a list prints with the format it is handed (Hist Check 306)', () => {
    expect(why('s(d, int f) => str.tostring(d, f)\nplot(str.length(s(close, 3)))')).toMatch(/runtime:call-text-state/)
    expect(cols('s(d, f) => str.tostring(d, f)\nplot(str.length(s(array.from(1, 2), "#.0")))')[0][0]).toBe('[1.0, 2.0]'.length)
  })
})

describe('statements', () => {
  it('a comma that ends an arm of a `switch` ends its statement', () => {
    const sw = (pick) => `z = switch input.string("${pick}", "m", options = ["a", "b", "c"])\n    "a" => 1 ,\n    "b" => 2 ,\n    => 3\nplot(z)`
    expect(['a', 'b', 'c'].map((p) => cols(sw(p))[0][0])).toEqual([1, 2, 3])
    const two = 'x = 0\ny = 0\nswitch input.string("b", "m", options = ["a", "b"])\n    "a" => x := 1, y := 2 ,\n    "b" => x := 3, y := 4 ,\n    => x := 5\nplot(x)\nplot(y)'
    expect(cols(two).map((o) => o[0])).toEqual([3, 4])
  })
  it('two commas with nothing between them keep their refusal', () => {
    expect(why('z = switch input.string("a", "m", options = ["a", "b"])\n    "a" => 1 , ,\n    => 3\nplot(z)')).toMatch(/pine:statement/)
  })
  it('`(l[1]).delete()` takes the last bar\'s drawing away', () => {
    const { live } = run('l = label.new(bar_index, close, "a")\n(l[1]).delete()')
    expect(live.map((o) => o.props.x)).toEqual([N - 1])
    expect(why('l = label.new(bar_index, close, "a")\nl[1].delete()')).toMatch(/runtime:statement/)
  })
  it('fewer names than a function hands back out of an `if` take the first values', () => {
    const f = 'f() =>\n    if bar_index >= 0\n        [close, open, high]\n'
    expect(cols(`${f}[a, b] = f()\nplot(a)\nplot(b)`)).toEqual([BARS.map((b) => b.c), BARS.map((b) => b.o)])
    expect(why(`${f}[a, b, c, d] = f()\nplot(a)`)).toMatch(/unpacks 4 names from a call that returns 3/)
    expect(why(`${f}[a] = f()\nplot(a)`)).toMatch(/unpacks 1 names from a call that returns 3/)
    expect(why('f() =>\n    [close, open, high]\n[a, b] = f()\nplot(a)')).toMatch(/unpacks 2 names from a call that returns 3/)
  })
  it('a helper that ends in `alert` is called for its effect, and has no value to read', () => {
    const tell = 'tell(c, m) =>\n    if c\n        alert(m)\n'
    expect(cols(`${tell}tell(close > open, "a")\nplot(close)`)).toEqual([BARS.map((b) => b.c)])
    expect(why(`${tell}x = tell(close > open, "a")\nplot(x)`, 5)).toMatch(/ends in `alert\(…\)`, which returns nothing/)
  })
  it('a loop that ends an arm of the last `if` hands its last pass on', () => {
    const f = (inner) => `f(x) =>\n    if bar_index > 3\n        r = 0.0\n        for i = 0 to 2\n            r := r * 10 + (bar_index - i)\n${inner}            r\nplot(f(close))`
    expect(cols(f(''), 5)[0]).toEqual(BARS.map((_, i) => (i > 3 ? i * 100 + (i - 1) * 10 + (i - 2) : NaN)))
    // engine 147: with a pass that is left it is the last finished one's (`hist-check-255`); here none is left
    expect(cols(f('            if r > 1e9\n                break\n'), 5)[0]).toEqual(cols(f(''), 5)[0])
  })
})

describe('lengths, looks back and loops', () => {
  const PICK = 'pick() =>\n    int p = 1\n    switch input.string("L", "m", options = ["S", "L"])\n        "S" => p := 1\n        "L" => p := 2\n    [p, close]\n'
  it('a pivot and a window sized by what a helper worked out are the ones of that size', () => {
    const [piv, pivOf, avg, avgOf, top, topOf] = cols(`${PICK}h() =>\n    [n, x] = pick()\n    ta.pivothigh(high, n, n)\ns() =>\n    [n, x] = pick()\n    ta.sma(close, n)\nt() =>\n    [n, x] = pick()\n    y = high + low\n    ta.highest(y, n)\n`
      + 'plot(h())\nplot(ta.pivothigh(high, 2, 2))\nplot(s())\nplot(ta.sma(close, 2))\nplot(t())\nplot(ta.highest(high + low, 2))')
    expect(piv).toEqual(pivOf)
    expect(piv.some(Number.isFinite)).toBe(true)
    expect(avg).toEqual(avgOf)
    expect(top).toEqual(topOf)
  })
  it('… and where the call runs on some bars only it is the pivot of the runs of that size (engine 152)', () => {
    const f = (n) => `${PICK}h() =>\n    [n, x] = pick()\n    if close > open\n        ta.pivothigh(high, ${n})\n    else\n        0\nplot(h())`
    const [moving] = cols(f('n, n'))
    expect(moving).toEqual(cols(f('2, 2'))[0])
    expect(moving.some((v) => v > 0)).toBe(true)
  })
  it('`bar_index[n]` in a loop of a function is what the call saw n bars back', () => {
    const f = 'f() =>\n    r = 0.0\n    if bar_index > 3\n        for i = 0 to 2\n            r := r * 100 + bar_index[i]\n    r\n'
    expect(cols(`${f}plot(f())`)[0]).toEqual(BARS.map((_, i) => (i > 3 ? i * 10000 + (i - 1) * 100 + (i - 2) : 0)))
    // called on every third bar only: the call before, held over the bars between
    const some = cols(`${f}x = 0.0\nif bar_index % 3 == 0\n    x := f()\nplot(x)`)[0]
    expect(some[9]).toBe(9 * 10000 + 606)
  })
  it('a one-line helper with a built-in, in a loop, is the built-in written there', () => {
    const [helper, inPlace] = cols('d(v, w, n) => math.sum(v * w, n)\nr = 0.0\nq = 0.0\nfor i = 1 to 3\n    r := r * 2 + nz(d(close + i, i, 3))\n    q := q * 2 + nz(math.sum((close + i) * i, 3))\nplot(r)\nplot(q)')
    expect(helper).toEqual(inPlace)
    expect(helper[5]).toBeGreaterThan(0)
  })
  it('… a body of several lines, and a parameter read twice that is handed a call (Hist Check 302)', () => {
    // each sum holds the last pass's value of the bars before, and this pass's own
    const c = BARS.map((b) => b.c)
    const [two] = cols('d(v, n) =>\n    x = v * 2\n    math.sum(x, n)\nr = 0.0\nfor i = 1 to 3\n    r += nz(d(close + i, 3))\nplot(r)')
    const [call] = cols('e(v) => math.sum(v, 2)\nd(v) => math.sum(v * v, 3)\nr = 0.0\nfor i = 1 to 3\n    r += nz(d(e(close + i)))\nplot(r)')
    const e = (k, i) => c[k] + i + c[k - 1] + 3
    for (let k = 3; k < c.length; k += 1) {
      expect(two[k]).toBeCloseTo([1, 2, 3].reduce((s, i) => s + 2 * (c[k] + i + c[k - 1] + 3 + c[k - 2] + 3), 0), 6)
      expect(call[k]).toBeCloseTo([1, 2, 3].reduce((s, i) => s + e(k, i) ** 2 + e(k - 1, 3) ** 2 + e(k - 2, 3) ** 2, 0), 4)
    }
  })
  it('the past of an expression, or of a name, written in a loop is the last pass of the bar before (Hist Check 257)', () => {
    const c = BARS.map((b) => b.c)
    expect(cols('a = array.from(1.0, 2.0)\nr = 0.0\nfor i = 0 to 1\n    r += nz((array.get(a, i))[1])\nplot(r)')[0]).toEqual(c.map((_, k) => (k ? 4 : 0)))
    const [x] = cols('r = 0.0\nfor i = 0 to 1\n    x = close + i\n    r += nz(x[1])\nplot(r)')
    x.forEach((v, k) => expect(v).toBeCloseTo(k ? 2 * (c[k - 1] + 1) : 0, 6))
  })
  const TAIL = (test, no = 'line(na)') => `f(d, up) =>\n    k = int(d) % 2\n    if bar_index > 5\n        ${test} ? line.new(bar_index, low, bar_index + 1, high) : ${no}\nf(close, close > open)\nplot(close)`
  it('a drawing chosen by `?:` at the end of an `if` is made on the bars its arm is taken', () => {
    const { live } = run(TAIL('k > 0'))
    expect(live.map((o) => o.props.x1)).toEqual(BARS.map((_, i) => i).filter((i) => i > 5 && Math.trunc(BARS[i].c) % 2 === 1))
    expect(live.length).toBeGreaterThan(0)
  })
  it('… and one a parameter chooses, one of two drawings, and the last line of the body itself (Hist Check 303)', () => {
    const value = (src) => src.replace('\nf(close', '\nx = f(close')
    const made = (src) => run(src).live.map((o) => [o.props.x1, o.props.y2])
    const bars = BARS.map((b, i) => [i, b]).filter(([i]) => i > 5)
    const up = bars.filter(([, b]) => b.c > b.o).map(([i, b]) => [i, b.h])
    expect(up.length).toBeGreaterThan(0)
    expect(made(value(TAIL('up')))).toEqual(up)
    const odd = (b) => Math.trunc(b.c) % 2 === 1
    expect(made(value(TAIL('k > 0', 'line.new(bar_index, low, bar_index + 1, low)')))).toEqual(bars.map(([i, b]) => [i, odd(b) ? b.h : b.l]))
    expect(made('f(d) =>\n    k = int(d) % 2\n    k > 0 ? line.new(bar_index, low, bar_index + 1, high) : line(na)\nx = f(close)\nplot(close)'))
      .toEqual(BARS.map((b, i) => [i, b]).filter(([, b]) => odd(b)).map(([i, b]) => [i, b.h]))
  })
})

describe('time', () => {
  it('`timenow` is milliseconds, as `time` is', () => {
    const [now, recent] = cols('plot(timenow)\nplot(time > timenow - 3 * 86400000 ? 1 : 0)')
    expect(new Set(now)).toEqual(new Set([BARS[N - 1].t * 1000]))
    expect(recent).toEqual(BARS.map((b) => (b.t > BARS[N - 1].t - 3 * 86400 ? 1 : 0)))
    expect(cols('plot(year(timenow) * 10000 + month(timenow) * 100 + dayofmonth(timenow))')[0][0]).toBe(20240405)
  })
  it('`time(tf, n)` and `time_close(tf, n)` are n bars back', () => {
    const [a, b, c, d] = cols('plot(time("D", 1))\nplot(time("D")[1])\nplot(time_close("D", 2))\nplot(time_close("D")[2])')
    expect(a).toEqual(b)
    expect(c).toEqual(d)
    expect(a[5]).toBe(BARS[4].t * 1000)
  })
  it('… a bar to come is read (`engine149.vendor.test.js`), and one of the timeframe\'s beside it (`hist-check-582`, replayed in `requestHelpers.test.js`), of two weeks it is not', () => {
    expect(why('plot(time("D", -1))')).toBeNull()
    expect(why('plot(time("D", 1, 2))')).toBeNull()
    expect(why('plot(time("2W", 1, 2))')).not.toBeNull()
  })
  it('a timeframe an `if` chose is that timeframe', () => {
    const [chosen, written] = cols('tf = if input.bool(true)\n    "W"\nelse\n    "M"\nplot(timeframe.change(tf) ? 1 : 0)\nplot(timeframe.change("W") ? 1 : 0)')
    expect(chosen).toEqual(written)
    expect(new Set(chosen)).toEqual(new Set([0, 1]))
  })
  it('… and one no line chose is the chart\'s own (Hist Check 300); `time` of one stops the run by name, a number is refused', () => {
    expect(cols('tf = if close > 1e9\n    "W"\nplot(timeframe.change(tf) ? 1 : 0)')[0]).toEqual(BARS.map((_, i) => (i ? 1 : 0)))
    expect(() => run('tf = if close > 1e9\n    "W"\nplot(time(tf))')).toThrow(/a timeframe no line chose/)
    expect(why('float tf = 5\ntf += 1\nplot(timeframe.change(tf) ? 1 : 0)')).toMatch(/runtime:call-undeclared-builtin-state/)
  })
  it('the past of a clock value the run works out is the bar before', () => {
    const [d, was, t, tWas] = cols('d = hour(time, "Europe/London")\nplot(d)\nplot(hour(time, "Europe/London")[1])\nt = timestamp(year, month, dayofmonth, 9, 30, 0)\nplot(t)\nplot(t[1])')
    expect(was).toEqual([NaN, ...d.slice(0, -1)])
    expect(tWas).toEqual([NaN, ...t.slice(0, -1)])
    expect(t[3]).toBe(BARS[3].t * 1000)
  })
  it('… and of such a name read in a block that skips bars: the bar before, not the block\'s last run (engine 147, `hist-check-253`)', () => {
    const [x, t] = cols('t = timestamp(year, month, dayofmonth, 9, 30, 0)\nx = 0.0\nif close > open\n    x := t[1]\nplot(x)\nplot(t)')
    const up = BARS.map((b) => b.c > b.o)
    expect(new Set(up).size).toBe(2)
    expect(x).toEqual(BARS.map((_, i) => (!up[i] ? 0 : i ? t[i - 1] : NaN)))
  })
  it('a date default written month first, to the second, is GMT+0', () => {
    const at = (text) => `a = input.time(timestamp("${text}"))\nplot(a / 1000)`
    expect(cols(at('Jan 01 2023 00:00:00'))[0][0]).toBe(1672531200)
    expect(cols(at('Jun 24 2023 00:00:00'))[0][0]).toBe(1687564800)
    expect(cols(at('Jan 1 2023 00:00:00'))[0][0]).toBe(1672531200) // (Hist Check 307, with the date alone)
    expect(cols(at('Jan 01 2023'))[0][0]).toBe(1672531200)
    expect(why(at('Jan 01, 2023'))).not.toBeNull()
  })
})

describe('inputs', () => {
  const READ = 'src = input(close, "Source")\nplot(request.security(syminfo.tickerid, "W", ta.sma(src, 2)))'
  it('a plain `input(close)` read inside a request is the source input it is', () => {
    expect(why(READ, 5)).toBe(null)
  })
  it('… of a bar price, the member\'s own where one is set; one over a formula is refused', () => {
    const read = READ.replace('"W"', '"D"')   // this fixture holds no weekly bars
    expect(cols(read, 5)[0].some(Number.isFinite)).toBe(true)
    const typed = (s) => cols(read.replace('input(close, "Source")', s), 5)[0]
    expect(cols(read, 5, { inputDefaults: { src: 'open' } })[0]).toEqual(typed('open'))
    expect(typed('open')).not.toEqual(typed('close'))
    expect(why(READ.replace('input(close', 'input(close * 2'), 5)).toMatch(/runtime:|pine:/)
  })
})
