// app/src/components/chart/engine/runtime/__tests__/haOwnDaily.test.js
//
// ⭐⭐ HA-OWN (2026-12-11) — `request.security(ticker.heikinashi(<this chart's symbol>), <the chart's own daily
// timeframe>, x)` on the run: `x` over Heikin-Ashi bars made from the chart's own (`pine.js::heikinAshiOwnTickerOf`,
// `runtime/requestSupply.js::heikinAshiRows`).
// GRADED against TradingView's own numbers: `vw-chart-type-tickers-{rddt,spy}-1d-2026-12-11` (#4882, our probe
// `tools/visual_conformance/probes/vw-chart-type-tickers.pine`), plots H01-H05, on EVERY bar of both captures. The
// script run here is those five plots alone, written here (the capture's own script also asks renko, line break, kagi,
// and point & figure, which keep their refusals, so the whole probe is not served). H06-H09, the weekly read, since engine 152.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns, resetRuntimeSessions, resetRuntimeLedgers } from '../runtimeColumns.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { heikinAshiRows } from '../requestSupply.js'

const REPO = path.resolve(process.cwd(), '..')
const load = (sym) => JSON.parse(fs.readFileSync(path.join(REPO,
  `tests/fixtures/vendor/harness/vw-chart-type-tickers-${sym}-1d-2026-12-11.json`), 'utf8'))
const rowsOf = (cap) => {
  const f = cap.bars.fields
  const at = (k) => f.indexOf(k)
  return cap.bars.rows.map((r) => ({ t: new Date(r[at('time')] * 1000).toISOString().slice(0, 10),
    o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
}
// plot_2 .. plot_10 are H01 .. H09 (A00 / A01 are plot_0 / plot_1), the probe's own order
const vendorCol = (cap, k) => cap.plotValues.rows.map((r) => r[cap.plotValues.fields.indexOf(`plot_${k}`)])

const HA = (lines, v = 6) => [`//@version=${v}`, 'indicator("ha own")', ...lines].join('\n')
const NINE = HA([
  'ha = ticker.heikinashi(syminfo.tickerid)',
  'plot(request.security(ha, timeframe.period, open), "H01")',
  'plot(request.security(ha, timeframe.period, high), "H02")',
  'plot(request.security(ha, timeframe.period, low), "H03")',
  'plot(request.security(ha, timeframe.period, close), "H04")',
  'plot(request.security(ha, timeframe.period, close, lookahead = barmerge.lookahead_on), "H05")',
  'plot(request.security(ha, "W", open), "H06")',
  'plot(request.security(ha, "W", high), "H07")',
  'plot(request.security(ha, "W", low), "H08")',
  'plot(request.security(ha, "W", close), "H09")',
])
let n = 0
const doc = (source, outs) => {
  n += 1
  const id = `u_ha${n}`
  return { id, meta: { runtimeHistory: 'listing' },
    compute: { kind: 'runtime', fn: `runtime:${id}`, outputs: Object.fromEntries(outs.map((k, i) => [k, i])), source } }
}
const ctxOf = (ticker, extra = {}) => ({ tf: 'D', historyFromListing: true, newestBarIsForming: false,
  symbol: { ticker, exchange: 'NYSE', firstTradeDate: '1990-01-01' }, ...extra })
const BARS = Array.from({ length: 6 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 104 + i, l: 97 + i, c: 101 + i * 2, v: 1000 }))
const refusalOf = (source, opts = {}) => {
  const b = buildRuntimeIr(source, { bars: BARS, inputs: {}, symbol: { ticker: 'SPY' }, tf: 'D', ...opts })
  return b.ok ? null : b.refusal
}

afterEach(() => { resetRuntimeSessions(); resetRuntimeLedgers() })

describe('HA-OWN — the chart\'s own Heikin-Ashi bars at its own daily timeframe, graded on every bar', () => {
  for (const [sym, ticker, bars] of [['rddt', 'RDDT', 685], ['spy', 'SPY', 8526]]) {
    it(`vw-chart-type-tickers-${sym}-1d: H01-H09 equal TradingView's on all ${bars} bars`, () => {
      const cap = load(sym)
      const rows = rowsOf(cap)
      expect(rows.length).toBe(bars)
      const outs = ['H01', 'H02', 'H03', 'H04', 'H05', 'H06', 'H07', 'H08', 'H09']
      const got = computeRuntimeColumns(doc(NINE, outs), rows, ctxOf(ticker))
      let compared = 0
      outs.forEach((k, j) => {
        const want = vendorCol(cap, 2 + j)
        const ours = Array.from(got[k])
        expect(ours.length, k).toBe(bars)
        for (let i = 0; i < bars; i += 1) {
          // RDDT's first week has no finished week before it: TradingView draws nothing there, and so does this chart
          if (sym === 'rddt' && j >= 5 && i < 1) { expect([Number.isFinite(want[i]), Number.isFinite(ours[i])], `${k} bar ${i}`).toEqual([false, false]); compared += 1; continue }
          expect(Number.isFinite(want[i]), `${k} vendor bar ${i}`).toBe(true)
          // exact to the double's last bits (TradingView's numbers are not rounded to the tick: #4882)
          expect(Math.abs(ours[i] - want[i]) <= 1e-9 * Math.max(1, Math.abs(want[i])), `${k} bar ${i}: ${ours[i]} vs ${want[i]}`).toBe(true)
          compared += 1
        }
      })
      expect(compared).toBe(9 * bars)
    })
  }

  it('the v3 spelling `security(heikinashi(tickerid), period, x)` is the same request', () => {
    const cap = load('rddt')
    const rows = rowsOf(cap)
    const v4 = ['//@version=3', 'study("ha v3")', 'plot(security(heikinashi(tickerid), period, close))'].join('\n')
    const got = Array.from(computeRuntimeColumns(doc(v4, ['a']), rows, ctxOf('RDDT')).a)
    const want = vendorCol(cap, 5)
    expect(got.every((x, i) => Math.abs(x - want[i]) <= 1e-9 * Math.abs(want[i]))).toBe(true)
  })

  it('v2 (look-ahead on by default) and a v4 tuple read the same bars: at the chart\'s own timeframe look-ahead is one answer (H05)', () => {
    const cap = load('rddt')
    const rows = rowsOf(cap)
    const v2 = ['//@version=2', 'study("ha v2")', 'plot(security(heikinashi(tickerid), period, close))'].join('\n')
    const want = vendorCol(cap, 5)
    const a = Array.from(computeRuntimeColumns(doc(v2, ['a']), rows, ctxOf('RDDT')).a)
    expect(a.every((x, i) => Math.abs(x - want[i]) <= 1e-9 * Math.abs(want[i]))).toBe(true)
    const v4 = ['//@version=4', 'study("ha tuple")',
      '[o, h, l, c] = security(heikinashi(syminfo.tickerid), timeframe.period, [open, high, low, close])', 'plot(o)', 'plot(l)'].join('\n')
    const t = computeRuntimeColumns(doc(v4, ['o', 'l']), rows, ctxOf('RDDT'))
    const wo = vendorCol(cap, 2)
    const wl = vendorCol(cap, 4)
    expect(Array.from(t.o).every((x, i) => Math.abs(x - wo[i]) <= 1e-9 * Math.abs(wo[i]))).toBe(true)
    expect(Array.from(t.l).every((x, i) => Math.abs(x - wl[i]) <= 1e-9 * Math.abs(wl[i]))).toBe(true)
  })

  it('an expression is evaluated over the Heikin-Ashi bars (an EMA of their close, not of the chart\'s)', () => {
    const rows = rowsOf(load('rddt'))
    const src = HA(['plot(request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, ta.ema(close, 5)))',
      'plot(ta.ema(request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, close), 5))', 'plot(ta.ema(close, 5))'])
    const got = computeRuntimeColumns(doc(src, ['a', 'b', 'c']), rows, ctxOf('RDDT'))
    const a = Array.from(got.a)
    const b = Array.from(got.b)
    const c = Array.from(got.c)
    expect(a.filter(Number.isFinite).length).toBe(rows.length - 4)
    expect(a.every((x, i) => (Number.isNaN(x) && Number.isNaN(b[i])) || Math.abs(x - b[i]) < 1e-9)).toBe(true)
    expect(a.some((x, i) => Number.isFinite(x) && Math.abs(x - c[i]) > 1e-6)).toBe(true)
  })

  it('a name bound to the request carries its past (`hc[1]`) and reaches calls as the run\'s value', () => {
    const cap = load('rddt')
    const rows = rowsOf(cap)
    const src = HA(['hc = request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, close)', 'plot(hc[1])', 'plot(nz(hc, -1))'])
    const got = computeRuntimeColumns(doc(src, ['p', 'z']), rows, ctxOf('RDDT'))
    const want = vendorCol(cap, 5)
    const p = Array.from(got.p)
    expect(Number.isNaN(p[0])).toBe(true)
    expect(p.slice(1).every((x, i) => Math.abs(x - want[i]) <= 1e-9 * Math.abs(want[i]))).toBe(true)
    expect(Array.from(got.z).every((x, i) => Math.abs(x - want[i]) <= 1e-9 * Math.abs(want[i]))).toBe(true)
  })

  it('heikinAshiRows: the first bar seeds (open + close) / 2; every other field is the bar\'s own', () => {
    const ha = heikinAshiRows([{ t: 1, o: 10, h: 14, l: 8, c: 12, v: 5 }, { t: 2, o: 12, h: 13, l: 11, c: 11, v: 6 }])
    expect(ha[0]).toEqual({ t: 1, o: 11, h: 14, l: 8, c: 11, v: 5 })
    expect(ha[1]).toEqual({ t: 2, o: 11, h: 13, l: 11, c: 11.75, v: 6 })
  })
})

describe('⛔ HA-OWN — what still refuses, by name', () => {
  it('a period below the chart\'s (⭐ a longer one and another symbol\'s are served since engine 152: `hist-check-447`)', () => {
    const r = refusalOf(HA(['plot(request.security(ticker.heikinashi(syminfo.tickerid), "60", close))']))
    expect(r && r.guard).toMatch(/^pine:(builtin|request)$|^runtime:request$/)
    expect(refusalOf(HA(['plot(request.security(ticker.heikinashi("AAPL"), timeframe.period, close))']))).toBe(null)
  })
  it('a bare `heikinashi` in v5 is no built-in (v5 renamed it `ticker.heikinashi`)', () => {
    expect(refusalOf(HA(['plot(request.security(heikinashi(syminfo.tickerid), timeframe.period, close))'], 5))).not.toBe(null)
    // ⭐ CONTROL: the v4 spelling is the built-in
    expect(refusalOf(['//@version=4', 'study("t")', 'plot(security(heikinashi(syminfo.tickerid), timeframe.period, close))'].join('\n'))).toBe(null)
  })
  it('a script that binds `heikinashi` itself means its own function (v3)', () => {
    const src = ['//@version=3', 'study("own fn")', 'heikinashi(s) => s', 'plot(security(heikinashi(tickerid), period, close))'].join('\n')
    const rows = rowsOf(load('rddt'))
    let threw = null
    let got = null
    try { got = Array.from(computeRuntimeColumns(doc(src, ['a']), rows, ctxOf('RDDT')).a) } catch (e) { threw = e }
    // never the Heikin-Ashi close: the script's own `heikinashi` returns the symbol, so the request is the identity
    if (got) expect(got.every((x, i) => x === rows[i].c)).toBe(true)
    else expect(threw).not.toBe(null)
  })
  it('a v4 bare `security` over Heikin-Ashi inside another call\'s arguments is never folded to the chart\'s own bars', () => {
    const src = ['//@version=4', 'study("nested")', 'plot(sma(security(heikinashi(syminfo.tickerid), timeframe.period, close), 3))'].join('\n')
    const rows = rowsOf(load('rddt'))
    let got = null
    let threw = null
    try { got = Array.from(computeRuntimeColumns(doc(src, ['a']), rows, ctxOf('RDDT')).a) } catch (e) { threw = e }
    if (got) {
      // served: it must be the SMA of the Heikin-Ashi close, never of the chart's close
      const plain = rows.map((r, i) => (i < 2 ? NaN : (rows[i].c + rows[i - 1].c + rows[i - 2].c) / 3))
      expect(got.some((x, i) => Number.isFinite(x) && Math.abs(x - plain[i]) > 1e-6)).toBe(true)
    } else expect(String(threw && (threw.guard || threw.message))).toMatch(/request/)
  })
  it('on an intraday chart (no capture)', () => {
    const r = refusalOf(HA(['plot(request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, close))']),
      { basePeriod: '60', tf: '60' })
    // ⭐ CONTROL: the same build on the daily chart is served (so the refusal above is the chart's timeframe)
    expect(refusalOf(HA(['plot(request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, close))']))).toBe(null)
    expect(r && r.guard).toMatch(/^pine:(builtin|request)$|^runtime:request$/)
  })
})
