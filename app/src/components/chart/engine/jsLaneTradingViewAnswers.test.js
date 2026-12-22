// ⭐ (2026-12-22) FOUR HELPER ANSWERS BROUGHT TO TRADINGVIEW'S, for a script written for this site: hma's last average, an
// average across a missing value, the rsi of a price that never moved, and no first width of 0. Held to TradingView's own
// numbers where a capture has them (`tests/fixtures/vendor/runtime/`), and else to the Pine door's engine and the chart's own
// indicators, which are held to it by their vendor tests. A ported Deepvue program differs in two, as measured on Deepvue's
// chart: hma and an rsi with no loss (`prelude.js::__portedAnswers`; every helper's, in `jsLaneReferenceDeepvue.test.js`).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { translatePine } from './ast/pine.js'
import { interpret } from './ast/interpret.js'
import { computeRSI, computeMACD } from '../indicators.js'
import { SERIES, dailyStamps, walk } from './__tests__/helperReferenceKit.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const list = (a) => Array.from(a, (v) => (Number.isFinite(v) ? v : null))
const program = (exprs) => `outputs: { ${Object.keys(exprs).map((k) => `${k}: { type: 'line' }`).join(', ')} }, compute(bar) { return { ${Object.entries(exprs).map(([k, e]) => `${k}: ${e}`).join(', ')} } }`
const columns = (source, bars) => Object.fromEntries(Object.entries(runScript(Q, source, { bars }, { deadlineMs: 60000 }).columns).map(([k, v]) => [k, list(v)]))
const native = (exprs, bars) => columns(`indicator({ ${program(exprs)} })`, bars)
const ported = (exprs, bars) => columns(`var __dvH = { name: "P", pane: "own", timeframes: [], symbols: [], reqs: {} };
globalThis.__dvDef = { name: 'P', panel: 'separate', params: {}, ${program(exprs)} };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`, bars)
/** A Pine script's plots as the Pine door's engine draws them, from the first bar of history. */
const pine = (body, bars) => translatePine(`//@version=6\nindicator("t")\n${body}\n`).outputs
  .map((o) => list(interpret(o.ast, bars.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v ?? NaN]))), {}, undefined, undefined, { historyFromListing: true, naConditionFalse: true })))
/** [bar, ours, theirs] wherever they part, a value and none included. */
const apart = (ours, theirs, from = 0, rel = 1e-9) => ours.map((v, i) => [i, v, theirs[i]]).slice(from)
  .filter(([, a, b]) => (a === null || b === null ? a !== b : Math.abs(a - b) > rel * Math.max(1, Math.abs(b))))
const some = (a) => a.filter((v) => v !== null).length
const missing = (bars, at) => bars.map((b, i) => (at.includes(i) ? { ...b, o: null, h: null, l: null, c: null, v: null } : b))

describe('an average across a missing value', () => {
  it("is TradingView's own ema(10) and rma(10) of a source missing every third bar", () => {
    const rows = JSON.parse(readFileSync(resolve(process.cwd(), '../tests/fixtures/vendor/runtime/na-in-a-source-window-vs-recurrence-spy-1d-2026-09-08.json'), 'utf8')).vendor.rows
    // the capture is 16 bars deep in history: ten bars of its first average start ours where TradingView's stood
    for (const [name, key] of [['ema', 'ema10'], ['rma', 'rma10']]) {
      const source = [...Array(10).fill(rows[0][key]), ...rows.slice(1).map((x) => x.gappy)]
      const o = native({ v: `bar.ta.${name}('close', 10)` }, dailyStamps(source.length).map((ms, i) => ({ t: ms / 1000, o: source[i], h: source[i], l: source[i], c: source[i], v: 1 }))).v.slice(9)
      expect(apart(o, rows.map((x) => x[key]), 0, 1e-12), name).toEqual([])
      expect([o.length, o.filter((v) => v === null).length]).toEqual([16, 5])
    }
  })
  // an uptrend and a downtrend at a gap, gaps of one and of three bars, one inside the warm-up
  it.each([['random 1', [6, 60, 61, 62, 90]], ['random 2', [40, 100]], ['weekly bars', [8, 77, 120]]])("every helper on one is the Pine engine's: %s", (name, at) => {
    const bars = missing(SERIES[name](), at)
    const cases = {
      ema: ["bar.ta.ema('close', 10)", 'plot(ta.ema(close, 10))'], rma: ["bar.ta.rma('close', 10)", 'plot(ta.rma(close, 10))'], atr: ['bar.ta.atr(14)', 'plot(ta.atr(14))'],
      tsi: ["bar.ta.tsi('close', 5, 9)", 'plot(ta.tsi(close, 5, 9))'], kcw: ["bar.ta.kcw('close', 10, 2)", 'plot(ta.kcw(close, 10, 2))'],
      kcMid: ["bar.ta.kc('close', 10, 2).basis", '[m, u, l] = ta.kc(close, 10, 2)\nplot(m)'], kcTop: ["bar.ta.kc('close', 10, 2).upper", '[m, u, l] = ta.kc(close, 10, 2)\nplot(u)'],
      plus: ['bar.ta.dmi(7, 3).plus', '[p, m, a] = ta.dmi(7, 3)\nplot(p)'], minus: ['bar.ta.dmi(7, 3).minus', '[p, m, a] = ta.dmi(7, 3)\nplot(m)'], adx: ['bar.ta.dmi(7, 3).adx', '[p, m, a] = ta.dmi(7, 3)\nplot(a)'],
      stop: ['bar.ta.supertrend(1.5, 5).value', '[s, d] = ta.supertrend(1.5, 5)\nplot(s)'], down: ['-bar.ta.supertrend(1.5, 5).dir', '[s, d] = ta.supertrend(1.5, 5)\nplot(d)'],
    }
    const o = native(Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v[0]])), bars)
    for (const [k, [, body]] of Object.entries(cases)) {
      const p = pine(body, bars)[0], from = k === 'stop' || k === 'down' ? 12 : 0      // its warm-up is 0 there and nothing here
      expect(some(p), k).toBeGreaterThan(100)
      expect(apart(o[k], p, from).slice(0, 4), `${k}: [bar, ours, the Pine engine]`).toEqual([])
    }
  })
  it("rsi and macd are the chart's own: rsi has none on the missing bar and the next, macd on the missing bar alone", () => {
    const bars = missing(SERIES['random 1'](), [60, 61, 90]), closes = bars.map((b) => ({ ...b, c: b.c ?? NaN })), m = computeMACD(closes)
    const o = native({ r: "bar.ta.rsi('close', 14)", m: "bar.ta.macd('close').macd", s: "bar.ta.macd('close').signal" }, bars)
    expect(apart(o.r, list(computeRSI(closes, 14).map((x) => x.value)))).toEqual([])
    expect(apart(o.m, list(m.macd.map((x) => x.value)))).toEqual([])
    expect(apart(o.s, list(m.signal.map((x) => x.value)))).toEqual([])
    expect([58, 59, 60, 61, 62, 63].map((i) => o.r[i] === null)).toEqual([false, false, true, true, true, false])
    expect([59, 60, 61, 62].map((i) => o.m[i] === null)).toEqual([false, true, true, false])
  })
  // Deepvue counts the missing value as a price of 0 (measured: 487.93 fell to 399.22 on it); nobody meant that line
  it('a ported program carries on too: no dip towards zero, and no blank stretch', () => {
    const bars = missing(SERIES['random 1'](), [60])
    const ask = { e: "bar.ta.ema('close', 20)", w: "bar.ta.rma('close', 14)", r: "bar.ta.rsi('close', 14)", m: "bar.ta.macd('close').signal", s: 'bar.ta.supertrend(3, 10).value' }
    const o = ported(ask, bars), n = native(ask, bars)
    for (const k of Object.keys(ask)) expect(apart(o[k], n[k]), k).toEqual([])
    expect([o.e[59] > 50, o.e[60], o.e[61] > 50, o.e.slice(61).includes(null)]).toEqual([true, null, true, false])
  })
})

describe("hma's last average is the floor of the square root long", () => {
  it("14, 21, 50 and 55 are the Pine engine's; a ported program rounds", () => {
    const bars = SERIES['random 2']()
    for (const n of [14, 21, 50, 55]) {
      const want = pine(`plot(ta.hma(close, ${n}))`, bars)[0], ask = { h: `bar.ta.hma('close', ${n})` }
      expect(some(want)).toBeGreaterThan(100)
      expect(apart(native(ask, bars).h, want), `hma ${n}`).toEqual([])
      expect(apart(ported(ask, bars).h, want).length > 100, `ported hma ${n}`).toBe(n === 14 || n === 21)
    }
  })
})

describe('rsi with no losses', () => {
  const line = (f) => dailyStamps(40).map((ms, i) => ({ t: ms / 1000, o: f(i), h: f(i), l: f(i), c: f(i), v: 1 }))
  it.each([['never moved', () => 100.1, 100, null], ['only rose', (i) => 100 + i, 100, null], ['only fell', (i) => 100 - i, 0, 0]])('a price that %s', (_, f, want, wantPorted) => {
    const bars = line(f), ask = { r: "bar.ta.rsi('close', 14)" }, all = (v) => Array(26).fill(v)
    expect(native(ask, bars).r.slice(14)).toEqual(all(want))
    expect(list(computeRSI(bars, 14).map((x) => x.value)).slice(14)).toEqual(all(want))
    expect(ported(ask, bars).r.slice(14)).toEqual(all(wantPorted))
  })
})

describe('no first value of 0', () => {
  it.each([['a script written here', native], ['a ported program', ported]])('%s: kcw while its range warms up and after a gap, supertrend before it has a band', (_, run) => {
    const bars = missing(walk(dailyStamps(120), 11), [60]), o = run({ w: "bar.ta.kcw('close')", b: "bar.ta.kc('close').basis", s: 'bar.ta.supertrend(3, 1).value' }, bars)
    expect([o.b[19] === null, o.w[19], o.w[20] > 0]).toEqual([false, null, true])
    expect([o.s[0], o.s[1] > 50]).toEqual([null, true])
    expect([...o.w, ...o.s].filter((v) => v === 0)).toEqual([])
  })
})
