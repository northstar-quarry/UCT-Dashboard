// app/src/components/chart/engine/runtime/__tests__/historyPerRun.test.js
//
// ENGINE 133: HISTORY READ INSIDE CODE THAT RUNS ON SOME BARS, in the plot build AND in the drawing build.
//
// TradingView's own readings (`hist-check-1` Pine v6, `hist-check-2` Pine v5, NYSE:RDDT 1D from its first bar; the two
// agree on every row): a name's past is counted in BARS and a bar its code did not run on carries the last value. A name
// of a function's body belongs to the CALL, whatever block of the body reads it; a name born in a block belongs to the
// block; the chart's own `close[1]` stays the chart's, and `bar_index[1]` in a function is the call's.
//
// Every row is run alone, cut out of the captured script, in both builds, and compared with TradingView bar by bar.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { runtimeClockOpts } from '../../ast/pineRuntimeClock.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { perRun, offBars } from './perRunOracle.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const load = (n) => JSON.parse(fs.readFileSync(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
const CAPS = { 'Pine v6': load(1), 'Pine v5': load(2) }

const sourceOf = (cap) => cap.source.text
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
const column = (cap, title) => {
  const at = cap.plotValues.fields.indexOf(cap.study.plots.find((p) => p.title === title).id)
  const by = new Map(cap.plotValues.rows.map((r) => [r[0], r[at]]))
  return cap.bars.rows.map((b) => (by.has(b[0]) ? by.get(b[0]) : null))
}
/** The captured script cut down to one plotted row: its function, its declaration, its line of the block. */
const oneRow = (cap, title) => {
  const lines = sourceOf(cap).split('\n')
  const plot = lines.find((l) => l.startsWith('plot(') && l.includes(`"${title}"`))
  const name = /^plot\((\w+)/.exec(plot)[1]
  const uses = lines.filter((l) => new RegExp(`^\\s*(float )?${name} :?= `).test(l))
  const fn = (/\b(f\d+)\(/.exec(uses.join(' ')) || [])[1]
  const keep = []
  let on = false
  let block = null
  for (const l of lines) {
    if (/^(\/\/@version|indicator|up =|d =|var float G|G :=|s =)/.test(l)) { keep.push(l); continue }
    if (/^\S/.test(l)) { on = !!fn && l.startsWith(`${fn}(`); block = /^(if|for) /.test(l) ? l : null; if (on) { keep.push(l); continue } }
    if (on && /^\s/.test(l)) { keep.push(l); continue }
    if (/^\s/.test(l) && block && (uses.includes(l) || (title === 'G3' && l.includes('bv')))) {
      if (keep[keep.length - 1] !== block && !keep.includes(block)) keep.push(block)
      keep.push(l); continue
    }
    if (uses.includes(l)) keep.push(l)
  }
  return [...keep, plot]
}
const run = (lines, bars, objectsInRun) => {
  const src = [...lines, ...(objectsInRun ? ['if barstate.islast', "    label.new(bar_index, close, 'x')"] : [])].join('\n')
  const built = buildRuntimeIr(src, { bars, inputs: {}, tf: 'D', basePeriod: 'D', newestBarIsForming: false, interpretOpts: { newestBarIsForming: false }, ...(objectsInRun ? { objectsInRun } : { pane: true }) })
  if (!built.ok) return { guard: built.refusal.guard, line: built.refusal.line, message: built.refusal.message, src }
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
  return { ys: Array.from(r.outputs[0]) }
}
const ROWS = CAPS['Pine v6'].study.plots.map((p) => p.title)

describe.each(Object.keys(CAPS))('%s', (version) => {
  const cap = CAPS[version]
  const bars = barsOf(cap)
  describe.each([['plot build', false], ['drawing build', true]])('%s', (_n, drawing) => {
    it.each(ROWS)('%s is TradingView\'s on every bar', (title) => {
      const r = run(oneRow(cap, title), bars, drawing)
      expect(r.guard ? `${r.guard} L${r.line} ${r.message}\n${r.src}` : 'built').toBe('built')
      const want = column(cap, title)
      const off = want.map((w, i) => [i, w, r.ys[i]]).filter(([i, w, g]) => (w == null || Number.isNaN(w)
        ? !(g == null || Number.isNaN(g)) : !(Math.abs(g - w) <= 1e-9 * Math.max(1, Math.abs(w)))))
        // (the newest day was not yet confirmed on TradingView when this was read)
        .filter(([i]) => !(title === 'CF' && i === want.length - 1))
      expect(off.slice(0, 4)).toEqual([])
    })
  })
})

// ─── EVERY BUILT-IN ONE COLUMN SHOWS, WHEREVER IT IS WRITTEN ───
//
// `hist-check-5` (v6) and `-6` (v5): 24 built-ins in a block of a function called every bar (`E_`) and on some bars
// (`C_`), 12 in a one-line function called on some bars (`B_`). The older captures hold the root block and the arm of
// `?:`, on NYSE:RDDT and AMEX:SPY. Each script runs WHOLE, so no column passes for want of its neighbours.
// `hist-check-7` (v4, the bare names) holds the same 27 in a function's block and in an arm of `?:`; `-8` (v6) holds 33 more
// columns in a function's block and a root block, with `ta.macd`, `ta.bb`, `ta.dmi` and `ta.supertrend`. `-9` is the script of
// `vw-cond-window-extremes` (2026-10-02) read again: TradingView answers it another way today.
const BUILTINS = { 'functions, Pine v6': load(5), 'functions, Pine v5': load(6), 'functions and arms, Pine v4': load(7), 'the rest, Pine v6': load(8), 'highest and lowest again, Pine v6': load(9) }
const OLD = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/cond-history')
for (const f of fs.readdirSync(OLD).filter((n) => /^vw-(cond-builtins|hist-callsite-kernels|wsc-h2)/.test(n))) {
  BUILTINS[f.replace(/-1d-.*/, '')] = JSON.parse(fs.readFileSync(path.join(OLD, f), 'utf8'))
}
/** The script without the lines of a built-in this lane does not serve there (`ta.vwap`, `ta.sar`) and
 *  without its every-bar columns, and a reader of the captured ones. */
const NOT_SERVED = /ta\.(vwap|sar)\(/
const whole = (cap) => {
  // (a function whose body calls one goes whole: nothing plots it)
  const text = sourceOf(cap).replace(/^\w+\(.*=>\r?\n(?:[ \t]+.*\r?\n)+/gm, (fn) => (NOT_SERVED.test(fn) ? '' : fn))
  const drop = [...text.matchAll(/^\s+(\w+) := .*/gm)].filter((m) => NOT_SERVED.test(m[0])).map((m) => m[1])
  const lines = text.split(/\r?\n/).filter((l) => !NOT_SERVED.test(l) && !/_every_bar"/.test(l) && !drop.some((n) => new RegExp(`\\b${n}\\b`).test(l)))
  const titles = (ls) => ls.map((l) => (l.match(/^\s*plot\(.*"([^"]+)"\)/) || [])[1]).filter(Boolean)
  const all = titles(sourceOf(cap).split(/\r?\n/))
  const by = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  const read = (title) => (cap.study ? column(cap, title) : cap.bars.rows.map((b) => (by.get(b[0]) || [])[all.indexOf(title) + 1] ?? null))
  return { lines, titles: titles(lines), read }
}
describe.each(Object.keys(BUILTINS))('%s', (name) => {
  const cap = BUILTINS[name]
  const bars = barsOf(cap)
  const { lines, titles, read } = whole(cap)
  it.each([['plot build', false], ['drawing build', true]])('every column is TradingView\'s on every bar, in the %s', (_n, drawing) => {
    const src = [...lines, ...(drawing ? ['if barstate.islast', "    label.new(bar_index, close, 'x')"] : [])].join('\n')
    const built = buildRuntimeIr(src, { bars, inputs: {}, tf: 'D', basePeriod: 'D', newestBarIsForming: false, interpretOpts: { newestBarIsForming: false }, ...(drawing ? { objectsInRun: true } : { pane: true }) })
    if (!built.ok) throw new Error(`${built.refusal.guard} L${built.refusal.line} ${built.refusal.message}`)
    const program = lowerIrProgram(built.ir, { historyFromListing: true })
    const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
      series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
    const nn = (y) => (y == null || Number.isNaN(y) ? null : y)
    const off = {}
    titles.forEach((title, c) => {
      const want = read(title)
      const bad = []
      // (the newest bar was still forming in the older captures)
      for (let i = 0; i < bars.length - 1; i += 1) {
        const [w, g] = [nn(want[i]), nn(r.outputs[c][i])]
        if (w === null || g === null ? w !== g : !(Math.abs(g - w) <= 1e-7 * Math.max(1, Math.abs(w)))) bad.push([i, w, g])
      }
      if (bad.length) off[title] = [bad.length, ...bad.slice(0, 2)]
    })
    expect(titles.length).toBeGreaterThan(7)
    expect(off).toEqual({})
  }, 240000)
})

// ─── A DRAWING'S OWN PAST, IN CODE THAT SKIPS BARS ───
//
// `line.delete(a[1])` where the block runs on some bars deletes the drawing the LAST RUN made: TradingView is left with
// one line, one box and 24 labels (`hist-check-3` v6, `-4` v5). Each drawing left is compared, not only the count.
describe.each([['Pine v6', 3], ['Pine v5', 4]])('drawings, %s', (_n, id) => {
  it('leaves the drawings TradingView leaves', () => {
    const cap = load(id)
    const bars = barsOf(cap)
    const built = buildRuntimeIr(sourceOf(cap), { bars, inputs: {}, tf: 'D', basePeriod: 'D', newestBarIsForming: false, interpretOpts: { newestBarIsForming: false }, objectsInRun: true })
    if (!built.ok) throw new Error(`${built.refusal.guard} L${built.refusal.line} ${built.refusal.message}`)
    const program = lowerIrProgram(built.ir, { historyFromListing: true })
    const r = execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
      series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) })
    const live = r.objects.finish().live
    const of = (family) => live.filter((o) => o.family === family)
    const { records, counts } = cap.objects
    expect([of('line').length, of('box').length, of('label').length]).toEqual([counts.lines, counts.boxes, counts.labels])
    const two = (y) => Math.round(y * 100) / 100
    expect(of('line').map((o) => two(o.props.y1))).toEqual(records.lines.map((l) => l.y1))
    expect(of('label').map((o) => `${two(o.props.y)} ${o.props.text}`).sort()).toEqual(records.labels.map((l) => `${l.y} ${l.t}`).sort())
    // (the counts the script plots itself, bar by bar)
    ;['LINES', 'BOXES', 'LABELS'].forEach((title, c) => {
      const want = column(cap, title)
      expect(want.map((w, i) => [i, w, r.outputs[c][i]]).filter(([, w, g]) => w !== null && w !== g).slice(0, 3)).toEqual([])
    })
  }, 60000)
})

// ─── THE REFERENCE THE OTHER TESTS USE (`perRunOracle.js`) IS TRADINGVIEW'S TOO ───
describe('the reference written a second time answers what TradingView answers', () => {
  it.each([['Pine v4', 7, 27], ['Pine v6', 8, 13]])('%s', (_n, id, least) => {
    const cap = load(id)
    const bars = barsOf(cap)
    const ran = bars.map((b) => b.c > b.o)
    let compared = 0
    for (const [, k, body] of sourceOf(cap).matchAll(/^f_(\w+)\([^)]*\) =>\n.*\n.*\n\s+r := (.*)$/gm)) {
      const text = body.replace(/\bs\b/g, 'close')
      if (!cap.study.plots.some((p) => p.title === `E_${k}`)) continue
      let want
      try { want = perRun(text, ran, bars) } catch (e) { if (/^the oracle has no/.test(e.message)) continue; throw e }
      expect(offBars(column(cap, `E_${k}`).slice(0, -1).map((v) => (v == null ? NaN : v)), want.slice(0, -1), ran, 1e-7).slice(0, 3), text).toEqual([])
      compared += 1
    }
    expect(compared).toBeGreaterThanOrEqual(least)
  })
})

// ─── CALLS WITH NO COLUMN OF THEIR OWN, ON EVERY BAR ───
describe('a call only the run computes, in plain code', () => {
  const cap = load(8)
  const bars = barsOf(cap)
  const C = bars.map((b) => b.c)
  const run6 = (...lines) => {
    const built = buildRuntimeIr(['//@version=6', 'indicator("t")', ...lines].join('\n'), { bars, inputs: {}, objectTrees: [], symbol: { ticker: 'RDDT', exchange: 'NYSE' }, basePeriod: 'D', tf: 'D', ...runtimeClockOpts(false, { tf: 'D' }) })
    expect(built.ok, built.refusal && built.refusal.message).toBe(true)
    const program = lowerIrProgram(built.ir, { historyFromListing: true })
    return execute(program, { bars: bars.length, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))), columns: program.columns, confirmed: true })
      .outputs.map((o) => Array.from(o))
  }
  const last5 = (f) => C.map((_, i) => (i < 4 ? NaN : f(C.slice(i - 4, i + 1))))
  const mean = (w) => w.reduce((a, b) => a + b, 0) / w.length
  const spread = (w, k) => w.reduce((a, b) => a + (b - mean(w)) ** 2, 0) / k
  it('ta.variance, ta.stdev with biased = false, ta.mode, and ta.max / ta.min of one argument', () => {
    let hi = -Infinity
    let lo = Infinity
    const want = [last5((w) => spread(w, 5)), last5((w) => spread(w, 4)), last5((w) => Math.sqrt(spread(w, 4))),
      last5((w) => { const r = w.map((v) => Math.round(v / 5)); const n = (v) => r.filter((x) => x === v).length; return [...r].sort((a, b) => n(b) - n(a) || a - b)[0] }),
      C.map((c) => { hi = Math.max(hi, c); return hi }), C.map((c) => { lo = Math.min(lo, c); return lo })]
    const got = run6('plot(ta.variance(close, 5))', 'plot(ta.variance(close, 5, false))', 'plot(ta.stdev(close, 5, false))', 'plot(ta.mode(math.round(close / 5), 5))', 'plot(ta.max(close))', 'plot(ta.min(close))')
    want.forEach((w, k) => expect(offBars(w, got[k], undefined, 1e-7).slice(0, 3), `row ${k}`).toEqual([]))
  })
  it('a value of a block that skips bars, rounded to the tick, in a script with no drawing', () => {
    const up = bars.map((b) => b.c > b.o)
    const low3 = perRun('ta.lowest(low, 3)', up, bars)
    const [got] = run6('float y = na', 'if close > open', '    y := math.round_to_mintick(ta.lowest(low, 3) * 0.995)', 'plot(y)')
    expect(offBars(low3.map((v) => Math.round(v * 0.995 * 100) / 100), got).slice(0, 3)).toEqual([])
  })
  // ⚰️ LIVE FAULT until engine 133 (double-topbottom-ultimate): the call's copy is compiled per call, its first record is taken
  // back, and the next function sits at that index: the statement dropped ANOTHER function's count of values and the run died.
  it('a function called for its effect drops its own count of values, whichever function comes after it', () => {
    const [got] = run6('var float seen = 0.0', 'two(float x, int n) =>', '    float r = 0.0', '    if n > 3', '        r := ta.sma(x, 3)', '    [r, x]',
      'one(float x) => x + 1', 'k = close > open ? 5 : 2', 'if close > 0', '    two(close, k)', 'two(close, k)', 'plot(one(close))')
    expect(offBars(C.map((c) => c + 1), got).slice(0, 3)).toEqual([])
  })
})
