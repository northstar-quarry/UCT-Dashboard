// The UCT script lane's sandbox: values by hand, the conditional-history case, isolation, limits.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17, 18, 17, 16, 15, 19, 20]
const BARS = closes.map((c, i) => ({ t: Date.UTC(2026, 0, 5 + i), o: c - 0.5, h: c + 1, l: c - 1, c, v: 1000 + i }))
const vals = (col) => Array.from(col, (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null))
const run = (src, extra = {}) => runScript(Q, src, { bars: BARS, ...extra })

describe('the script lane', () => {
  it('⭐ an SMA by hand, a null before its window is full, and the output metadata', () => {
    const r = run(`indicator({ name: 'S', pane: 'price', outputs: { s: { type: 'line', label: 'SMA 3' } },
      compute(bar) { return { s: bar.ta.sma('close', 3) } } })`)
    expect(vals(r.columns.s).slice(0, 5)).toEqual([null, null, 11, 12, 13])
    expect(r.meta).toMatchObject({ name: 'S', pane: 'price', outputs: { s: { type: 'line', label: 'SMA 3' } } })
  })
  it('⭐⭐ an EMA asked only on some bars equals the EMA asked on every bar (no conditional-history trap)', () => {
    const every = run(`indicator({ outputs: { e: {} }, compute(bar) { return { e: bar.ta.ema('close', 4) } } })`)
    const some = run(`indicator({ outputs: { e: {} }, compute(bar) { if (bar.index % 3 === 0) return { e: bar.ta.ema('close', 4) }; return {} } })`)
    const a = vals(every.columns.e), b = vals(some.columns.e)
    for (let i = 0; i < a.length; i++) if (i % 3 === 0) expect(b[i]).toBe(a[i])
    // and the EMA itself, by hand: seeded by the first full SMA (bar 3: 11.5), then alpha 0.4
    expect(a[3]).toBe(11.5)
    expect(a[4]).toBeCloseTo(0.4 * 14 + 0.6 * 11.5, 9)
  })
  it('RSI on a rising-only stretch is 100, and bar.set makes a series the helpers read', () => {
    const r = run(`indicator({ outputs: { r: {}, x: {} }, compute(bar) {
      bar.set('rng', bar.high - bar.low); return { r: bar.ta.rsi('close', 3), x: bar.ta.sma('rng', 2) } } })`)
    expect(vals(r.columns.r)[3]).toBe(100)
    expect(vals(r.columns.x)[1]).toBe(2)
  })
  it('a running value in bar.state: the highest close since the last close above 15', () => {
    const r = run(`indicator({ outputs: { hi: {} }, compute(bar) {
      if (bar.close > 15 && !(bar.past('close') > 15)) bar.state.hi = bar.close
      else if (bar.state.hi !== undefined) bar.state.hi = Math.max(bar.state.hi, bar.close)
      return { hi: bar.state.hi === undefined ? null : bar.state.hi } } })`)
    expect(vals(r.columns.hi).slice(7, 16)).toEqual([null, 16, 17, 18, 18, 18, 18, 19, 20])   // bar 14 (19 after a 15) restarts it
  })
  it('a data read is the declared, point-in-time column; an undeclared one is refused', () => {
    const data = { 'EV-FRV-Q0': BARS.map((b, i) => (i < 4 ? null : 100 + i)) }
    const r = run(`indicator({ data: ['EV-FRV-Q0'], outputs: { d: {} }, compute(bar) { return { d: bar.data('EV-FRV-Q0') } } })`, { data })
    expect(vals(r.columns.d).slice(2, 6)).toEqual([null, null, 104, 105])
    expect(() => run(`indicator({ outputs: { d: {} }, compute(bar) { return { d: bar.data('EV-FRV-Q0') } } })`, { data }))
      .toThrow(/not declared/)
  })
  it('booleans are 1 / 0 and a non-finite value is null', () => {
    const r = run(`indicator({ outputs: { up: { type: 'marker' }, bad: {} }, compute(bar) { return { up: bar.ta.crossover('close', 15.5), bad: 1 / 0 } } })`)
    expect(vals(r.columns.up)[5]).toBe(0)
    expect(vals(r.columns.up)[8]).toBe(1)
    expect(vals(r.columns.bad)[0]).toBe(null)
  })
})

describe('isolation and limits', () => {
  it('⛔ there is no fetch, no window, no document, no setTimeout in the sandbox', () => {
    const r = run(`indicator({ outputs: { f: {} }, compute() { return { f: [typeof fetch, typeof window, typeof document, typeof setTimeout, typeof XMLHttpRequest].every((t) => t === 'undefined') ? 1 : 0 } } })`)
    expect(vals(r.columns.f)[0]).toBe(1)
  })
  it('⛔ an endless loop is stopped at the deadline, by name', () => {
    expect(() => runScript(Q, `indicator({ outputs: { x: {} }, compute() { for (;;) {} } })`, { bars: BARS }, { deadlineMs: 200, memoryBytes: 64e6, stackBytes: 512e3 }))
      .toThrow(expect.objectContaining({ code: 'script:deadline' }))
  })
  it('⛔ a syntax error and a missing indicator() are named', () => {
    expect(() => run('indicator({ outputs: {}, compute(bar) { return { ')).toThrow(expect.objectContaining({ code: 'script:syntax' }))
    expect(() => run('var x = 1')).toThrow(/never called indicator/)
    expect(() => run('indicator(1)')).toThrow(ScriptLaneError)
  })
  it('⛔ memory over the ceiling is stopped', () => {
    expect(() => runScript(Q, `indicator({ outputs: { x: {} }, compute() { var a = []; for (;;) a.push(new Array(100000).fill(1)) } })`,
      { bars: BARS }, { deadlineMs: 5000, memoryBytes: 8e6, stackBytes: 512e3 }))
      .toThrow(ScriptLaneError)
  })
})

describe('more helpers, by hand', () => {
  it('Bollinger, stochastic, Williams %R, OBV on the fixture', () => {
    const r = run(`indicator({ outputs: { u: {}, l: {}, k: {}, w: {}, o: {} }, compute(bar) {
      const b = bar.ta.bb('close', 4, 2); return { u: b.upper, l: b.lower, k: bar.ta.stoch(4), w: bar.ta.wpr(4), o: bar.ta.obv() } } })`)
    // closes 10..13 at bar 3: mean 11.5, population sd sqrt(1.25)
    expect(vals(r.columns.u)[3]).toBeCloseTo(11.5 + 2 * Math.sqrt(1.25), 6)
    expect(vals(r.columns.l)[3]).toBeCloseTo(11.5 - 2 * Math.sqrt(1.25), 6)
    // bar 3: highs 11..14, lows 9..12, close 13 -> (13 - 9) / (14 - 9) = 80; %R = -100 * (14 - 13) / 5 = -20
    expect(vals(r.columns.k)[3]).toBe(80)
    expect(vals(r.columns.w)[3]).toBe(-20)
    // OBV: +1001 +1002 +1003 +1004 +1005 (bars 1..5 up), then bar 6 down -1006
    expect(vals(r.columns.o).slice(0, 7)).toEqual([0, 1001, 2003, 3006, 4010, 5015, 4009])
  })
  it('MACD is the fast EMA less the slow EMA, its signal an EMA of it, its histogram the difference', () => {
    const r = run(`indicator({ outputs: { m: {}, s: {}, h: {}, f: {}, sl: {} }, compute(bar) {
      const x = bar.ta.macd('close', 3, 5, 2); return { m: x.macd, s: x.signal, h: x.hist, f: bar.ta.ema('close', 3), sl: bar.ta.ema('close', 5) } } })`)
    const m = vals(r.columns.m), f = vals(r.columns.f), sl = vals(r.columns.sl), s = vals(r.columns.s), h = vals(r.columns.h)
    for (let i = 4; i < m.length; i++) expect(m[i]).toBeCloseTo(f[i] - sl[i], 5)
    expect(s[4]).toBe(null)
    expect(s[5]).toBeCloseTo((m[4] + m[5]) / 2, 5)            // the signal EMA(2) seeds with the SMA of its first 2
    expect(h[6]).toBeCloseTo(m[6] - s[6], 5)
  })
})

describe('a marker that shows a value', () => {
  it('the output metadata carries the marker\'s text key', () => {
    const r = run(`indicator({ outputs: { m: { type: 'marker', text: 'v' }, v: { type: 'value' } }, compute(bar) { return { m: true, v: bar.volume } } })`)
    expect(r.meta.outputs.m.text).toBe('v')
    expect(r.meta.outputs.v.type).toBe('value')
  })
})

// ⭐⭐ (2026-12-08 exam) bar.past on a name set LATER on the same bar threw "unknown series" on the first bar.
describe('a past read before the set on the same bar', () => {
  it('reads no value on the first bar, the prior bar after', () => {
    const r = run(`indicator({ outputs: { p: {} }, compute(bar) {
      const prev = bar.past('cl2', 1); bar.set('cl2', bar.close * 2); return { p: prev } } })`)
    const p = vals(r.columns.p)
    expect(p[0]).toBe(null)
    expect(p[1]).toBe(20)
    expect(p[5]).toBe(28)
  })
  it('a name never set anywhere still throws unknown series', () => {
    expect(() => run(`indicator({ outputs: { p: {} }, compute(bar) { return { p: bar.past('nevr', 1) } } })`)).toThrow(/unknown series 'nevr'/)
  })
  it('a run after a pending-name run starts clean (no stale pending name)', () => {
    run(`indicator({ outputs: { p: {} }, compute(bar) { const q = bar.past('aa', 1); bar.set('aa', 1); return { p: q } } })`)
    expect(() => run(`indicator({ outputs: { p: {} }, compute(bar) { return { p: bar.close } } })`)).not.toThrow()
  })
})
