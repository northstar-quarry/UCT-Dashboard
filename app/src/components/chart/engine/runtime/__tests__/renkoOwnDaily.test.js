// app/src/components/chart/engine/runtime/__tests__/renkoOwnDaily.test.js
//
// ─── ⭐⭐ RENKO-OWN — `request.security(ticker.renko(<this chart's symbol>, "Traditional", box), <daily>, open|close)` ──
//
// Graded on every bar of `vw-chart-type-tickers-{rddt,spy}-1d-2026-12-11` (#4882, UCT probe): R01 (close) and R02
// (open), "Traditional" box 5, both from the listing, a finished day. The rule (`requestSupply.js::renkoBricks`) was
// derived on these captures and is held to them here; "ATR" is refused BY NAME (the capture shows one whole-number box
// per request and not how it is derived), as is every shape the capture does not grade.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { brickIndex, renkoBricks } from '../requestSupply.js'

// what each chart bar shows of the bricks
const NONE = { o: NaN, h: NaN, l: NaN, c: NaN }
const renkoRows = (rows, box, opts) => {
  const { bricks, newest } = renkoBricks(rows, box)
  return Array.from(brickIndex(newest, opts), (k) => bricks[k] || NONE)
}
const REPO = path.resolve(process.cwd(), '..')
const load = (sym) => JSON.parse(fs.readFileSync(path.join(REPO,
  `tests/fixtures/vendor/harness/vw-chart-type-tickers-${sym}-1d-2026-12-11.json`), 'utf8'))
const rowsOf = (cap) => {
  const f = cap.bars.fields
  const at = (k) => f.indexOf(k)
  return cap.bars.rows.map((r) => ({ t: new Date(r[at('time')] * 1000).toISOString().slice(0, 10),
    o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
}
const vendorCol = (cap, title) => {
  const k = cap.study.plots.findIndex((p) => p.title === title)
  return cap.plotValues.rows.map((r) => r[cap.plotValues.fields.indexOf(cap.study.plots[k].id)])
}
const SRC = (lines, v = 6) => [`//@version=${v}`, 'indicator("renko own")', ...lines].join('\n')
const TWO = SRC([
  'rt = ticker.renko(syminfo.tickerid, "Traditional", 5)',
  'plot(request.security(rt, timeframe.period, close), "R01")',
  'plot(request.security(rt, timeframe.period, open), "R02")',
])
let n = 0
const doc = (source, outs) => {
  n += 1
  const id = `u_renko${n}`
  return { id, meta: { runtimeHistory: 'listing' },
    compute: { kind: 'runtime', fn: `runtime:${id}`, outputs: Object.fromEntries(outs.map((k, i) => [k, i])), source } }
}
const ctxOf = (ticker, extra = {}) => ({ tf: 'D', historyFromListing: true, newestBarIsForming: false,
  symbol: { ticker, exchange: 'NYSE', firstTradeDate: '1990-01-01' }, ...extra })
const same = (a, b) => (b === null || b === undefined ? Number.isNaN(a) : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))
const BARS = Array.from({ length: 6 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 104 + i, l: 97 + i, c: 101 + i * 2, v: 1000 }))
const refusalOf = (source, opts = {}) => {
  const b = buildRuntimeIr(source, { bars: BARS, inputs: {}, symbol: { ticker: 'SPY' }, tf: 'D', ...opts })
  return b.ok ? null : b.refusal
}
const runOf = (source, rows, ctx) => computeRuntimeColumns(doc(source, ['a']), rows, ctx)

afterEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

describe('RENKO-OWN — "Traditional" bricks of the chart\'s own daily bars, graded on every bar', () => {
  for (const [sym, ticker, bars] of [['rddt', 'RDDT', 685], ['spy', 'SPY', 8526]]) {
    it(`vw-chart-type-tickers-${sym}-1d: R01 (close) and R02 (open) equal TradingView's on all ${bars} bars`, () => {
      const cap = load(sym)
      const rows = rowsOf(cap)
      expect(rows.length).toBe(bars)
      const got = computeRuntimeColumns(doc(TWO, ['R01', 'R02']), rows, ctxOf(ticker))
      let compared = 0
      let finite = 0
      for (const k of ['R01', 'R02']) {
        const want = vendorCol(cap, k === 'R01' ? 'R01_renko_trad5_close' : 'R02_renko_trad5_open')
        const ours = Array.from(got[k])
        expect(ours.length, k).toBe(bars)
        for (let i = 0; i < bars; i += 1) {
          expect(same(ours[i], want[i]), `${k} bar ${i}: ${ours[i]} vs ${want[i]}`).toBe(true)
          compared += 1
          if (want[i] !== null) finite += 1
        }
      }
      expect(compared).toBe(2 * bars)
      expect(finite).toBeGreaterThan(bars)       // most bars carry a brick; the early ones are na on both sides
    })
  }
  it('CONTROLS: the newest brick on every bar, or a floored grid, is NOT what TradingView drew', () => {
    const cap = load('spy')
    const rows = rowsOf(cap)
    const want = vendorCol(cap, 'R01_renko_trad5_close')
    const shown = renkoRows(rows, 5, { newestShowsLast: true })
    expect(shown.every((r, i) => same(r.c, want[i]))).toBe(true)
    // the newest brick everywhere: shift by one brick
    const last = renkoRows(rows.map((r, i) => r), 5).map((r, i, a) => (i + 1 < a.length ? a[i + 1] : r))
    expect(last.every((r, i) => same(r.c, want[i]))).toBe(false)
    // the newest bar of an unfinished history would show the brick before (not what this finished capture shows)
    const unfinished = renkoRows(rows, 5, { newestShowsLast: false })
    expect(same(unfinished[rows.length - 1].c, want[rows.length - 1])).toBe(false)
  })
  it('the input-default and named-argument spellings, and the v3 `renko(tickerid, "close", …)` one, are the same request', () => {
    const cap = load('rddt')
    const rows = rowsOf(cap)
    const want = vendorCol(cap, 'R01_renko_trad5_close')
    for (const src of [
      SRC(['st = input.string("Traditional", "Style")', 'bx = input.float(5.0, "Box")',
        'plot(request.security(ticker.renko(syminfo.tickerid, style = st, param = bx), timeframe.period, close), "a")']),
      SRC(['plot(security(renko(tickerid, "close", "Traditional", 5), period, close), "a")'], 3),
    ]) {
      const got = Array.from(runOf(src, rows, ctxOf('RDDT')).a)
      expect(got.every((v, i) => same(v, want[i])), src).toBe(true)
    }
  })
})

describe('RENKO-OWN — refused by name: everything the capture does not grade', () => {
  const runErr = (src, ctx) => {
    try { runOf(src, rowsOf(load('rddt')), ctx); return null } catch (e) { return e }
  }
  it('"ATR" is refused BY NAME (the box rule is not captured)', () => {
    const e = runErr(SRC(['plot(request.security(ticker.renko(syminfo.tickerid, "ATR", 14), timeframe.period, close), "a")']), ctxOf('RDDT'))
    expect(e).not.toBe(null)
    expect(String(e.message)).toMatch(/ATR/)
    expect(String(e.message)).toMatch(/not|no capture/)
  })
  it('the style and the box are the member\'s own settings, never the script\'s defaults', () => {
    const src = SRC(['st = input.string("Traditional", "Style")', 'bx = input.float(5.0, "Box")',
      'plot(request.security(ticker.renko(syminfo.tickerid, st, bx), timeframe.period, close), "a")'])
    // a document declares its settings; the run is handed the member's values beside them
    const inputs = [{ key: 'st', type: 'string', default: 'Traditional' }, { key: 'bx', type: 'float', default: 5 }]
    const rows = rowsOf(load('rddt'))
    const at = (runtimeInputs) => Array.from(computeRuntimeColumns({ ...doc(src, ['a']), inputs }, rows, ctxOf('RDDT', { runtimeInputs })).a)
    expect(() => at({ st: 'ATR' })).toThrow(/ATR/)
    const want = renkoRows(rows, 10, { newestShowsLast: true })
    const ten = at({ bx: 10 })
    expect(ten.every((v, i) => same(v, Number.isNaN(want[i].c) ? null : want[i].c))).toBe(true)
    expect(ten.some((v) => v % 10 === 5)).toBe(false)
  })
  it('a chart whose history does not reach the listing is refused (the grid starts at the first bar)', () => {
    const off = ctxOf('RDDT', { historyFromListing: false })
    const e = runErr(TWO, off)
    expect(String(e && e.message)).toMatch(/listing/)
    // ⛔ and by the renko rule itself where the document claims no need of its listing (`meta.runtimeHistory` absent): the
    // whole-run refusal above does not run there, and the bricks would start on the wrong grid
    const free = { ...doc(TWO, ['R01', 'R02']), meta: {} }
    let own = null
    try { computeRuntimeColumns(free, rowsOf(load('rddt')), off) } catch (err) { own = err }
    expect(String(own && own.message)).toMatch(/renko bricks, which are built from the first bar/)
  })
  it('a forming newest bar is withheld; every other bar is drawn', () => {
    const cap = load('rddt')
    const rows = rowsOf(cap)
    const want = vendorCol(cap, 'R01_renko_trad5_close')
    const got = Array.from(runOf(SRC(['plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 5), timeframe.period, close), "a")']),
      rows, ctxOf('RDDT', { newestBarIsForming: true })).a)
    expect(Number.isNaN(got[rows.length - 1])).toBe(true)
    expect(got.slice(0, -2).every((v, i) => same(v, want[i]))).toBe(true)
  })
  it.each([
    // ⚰️ high and low over the bricks (`hist-check-449`, engine 152); their volume, and any expression over them (`hist-check-866`, engine 159)
    ['a weekly read', 'plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 5), "W", close))'],
    ['request_wicks from a price', 'plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 5, request_wicks = close > open), timeframe.period, close))'],
    ['source = "hl"', 'plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 5, source = "hl"), timeframe.period, close))'],
    ['another symbol', 'plot(request.security(ticker.renko("NASDAQ:AAPL", "Traditional", 5), timeframe.period, close))'],
  ])('%s is refused', (_n, line) => {
    expect(refusalOf(SRC([line]))).not.toBe(null)
  })
  it('CONTROL: the same request of close builds', () => {
    expect(refusalOf(SRC(['plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 5), timeframe.period, close))']))).toBe(null)
  })
  it('an intraday chart is refused', () => {
    expect(refusalOf(SRC(['plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 5), timeframe.period, close))']), { tf: '60', basePeriod: '60' })).not.toBe(null)
  })
})

// ⭐⭐ ENGINE 159 — the bricks are bars like any others: averages, counts, volume, gaps and look-ahead over them (`hist-check-866`, `-867`,
// `-868`, `-869`, `-870`, NYSE:RDDT 1D, 694 bars). The lines about "ATR" renko, kagi, point and figure and a brick's time are taken out: those
// are refused by name, and a line gone changes no other.
describe('bricks and line break bars, every kept plot on every bar', () => {
  const LEFT_OUT = /"ATR"|kagi|pointfigure/
  const kept = (text) => {
    const gone = new Set()
    const mentions = (line) => [...gone].some((w) => new RegExp(`\\b${w}\\b`).test(line.replace(/"[^"]*"/g, '')))
    const out = []
    for (const line of text.split('\n')) {
      const named = /^(?:\[([^\]]+)\]|(\w+)) = /.exec(line)
      if (LEFT_OUT.test(line) || mentions(line)) {
        if (named) (named[1] || named[2]).split(',').forEach((w) => gone.add(w.trim()))
      } else out.push(line.replace('[volume, bar_index, time, ', '[volume, bar_index, 0, '))
    }
    return out
  }
  it.each([[866, 23], [867, 14], [868, 19], [869, 19], [870, 18]])('hist-check-%i', (n, plots) => {
    const cap = JSON.parse(fs.readFileSync(path.join(REPO, `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-26.json`), 'utf8'))
    const rows = rowsOf(cap)
    const lines = kept(cap.source.text)
    const titles = lines.map((l) => (/^plot\(.*"(\w\w)"\)$/.exec(l) || [])[1]).filter((t) => t)
    const got = computeRuntimeColumns(doc(lines.join('\n'), titles), rows, ctxOf('RDDT'))
    const off = []
    let read = 0
    for (const t of titles) {
      if (n === 866 && t === 'bc') continue // the brick's time, written 0 above
      const want = vendorCol(cap, t)
      const first = rows.length - want.length
      const bad = rows.findIndex((_, i) => !same(got[t][i], i < first ? null : want[i - first]))
      if (bad >= 0) off.push([t, bad, got[t][bad], want[bad - first]])
      read += 1
    }
    expect(off).toEqual([])
    expect(read).toBe(plots)
  })
})
