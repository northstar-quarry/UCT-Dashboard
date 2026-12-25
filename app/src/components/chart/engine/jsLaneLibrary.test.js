// ⭐⭐⭐ (2026-12-12, change B) THE JAVASCRIPT LANE'S LIBRARY (`jsLane/prelude.js::__lib`), each helper checked bar for bar
// against UCT's own engine on the same bars: the formula table's functions (`vwapAnchor`, `cum`, `cumSince`,
// `valuewhenOccurrence`, `percentrank`, ...) and Pine's `ta.*` as the Pine door translates them (`ta.supertrend`,
// `ta.dmi`, `ta.linreg`, ...), both pinned to TradingView's numbers by their own vendor tests. Where the engine has no
// such function (a VWAP anchored on a period, pivot-point levels, the zigzag), the value is worked out here by hand.
// And the writer's table (`jsLane/helperTable.json`) names exactly what the runtime attaches, no more and no fewer.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { translatePine } from './ast/pine.js'
import { parseFormula } from './ast/parse.js'
import { interpret } from './ast/interpret.js'
import TABLE from './jsLane/helperTable.json'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (source, bars) => { const r = runScript(Q, source, { bars, inputs: {} }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))

// ── bars: a seeded random walk on weekdays (daily), and five New York sessions of 5-minute bars (intraday)
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 } }
function walkBars(n, stamp, seed = 7) {
  const r = rng(seed); let c = 100; const out = []
  for (let i = 0; i < n; i++) {
    const o = c * (1 + (r() - 0.5) * 0.02); c = o * (1 + (r() - 0.5) * 0.04)
    const h = Math.max(o, c) * (1 + r() * 0.015); const l = Math.min(o, c) * (1 - r() * 0.015)
    out.push({ t: stamp(i), o, h, l, c, v: Math.round(1e5 + r() * 9e5) })
  }
  return out
}
const DAY_LIST = (() => { const out = []; let ms = Date.UTC(2024, 0, 2); while (out.length < 640) { const wd = new Date(ms).getUTCDay(); if (wd > 0 && wd < 6) out.push(new Date(ms).toISOString().slice(0, 10)); ms += 86400000 } return out })()
const DAILY = walkBars(DAY_LIST.length, (i) => DAY_LIST[i])
// 2026-03-02 .. 03-06 (EST, UTC-5): 09:30 New York is 14:30 UTC; 78 bars a session
const INTRA = walkBars(5 * 78, (i) => Date.UTC(2026, 2, 2 + Math.floor(i / 78), 14, 30 + 5 * (i % 78)) / 1000, 11)
const NY_DAY = (b) => new Date(b.t * 1000 - 5 * 3600000).toISOString().slice(0, 10)

/** One column of UCT's engine, NaN read as null. */
const engine = (formula, bars) => {
  const p = parseFormula(formula)
  if (!p.ok) throw new Error(`${formula}: ${JSON.stringify(p.error || p)}`)
  return Array.from(interpret(p.ast, bars), (v) => (Number.isFinite(v) ? v : null))
}
/** The formulas the Pine door translates a script's plots into. */
const pine = (body) => {
  const out = translatePine(`//@version=6\nindicator("t")\n${body}\n`)
  if (out.refusal) throw new Error(out.refusal.message)
  return out.outputs.map((o) => o.formula)
}
const near = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))
/** Ours and the reference agree on every bar, and the reference has values (a check that cannot pass on all-null). */
function same(ours, ref, what) {
  expect(ours.length).toBe(ref.length)
  const bad = ours.map((v, i) => [i, v, ref[i]]).filter(([, v, w]) => !near(v, w))
  expect(bad.slice(0, 5), `${what}: [bar, ours, reference]`).toEqual([])
  expect(ref.filter((v) => v !== null).length, `${what}: the reference has values`).toBeGreaterThan(ref.length / 2)
}
/** The same, on the bars where the reference has a value: the engine withholds warm-up bars of its own (Pine's supertrend
 *  through a 409-bar accumulator, a cross before its average has a value). At least 100 bars are compared. */
function sameWhereRef(ours, ref, what) {
  const bad = ours.map((v, i) => [i, v, ref[i]]).filter(([, v, w]) => w !== null && !near(v, w))
  expect(bad.slice(0, 5), `${what}: [bar, ours, reference]`).toEqual([])
  expect(ref.filter((v) => v !== null).length, `${what}: bars compared`).toBeGreaterThan(100)
}
/** A program returning each named expression as a value output. */
const program = (exprs, pre = '') => `indicator({ outputs: { ${Object.keys(exprs).map((k) => `${k}: { type: 'value' }`).join(', ')} },
  compute(bar) { ${pre}; return { ${Object.entries(exprs).map(([k, e]) => `${k}: ${e}`).join(', ')} } } })`
const ours = (exprs, bars, pre) => { const r = run(program(exprs, pre), bars); return Object.fromEntries(Object.keys(exprs).map((k) => [k, col(r, k)])) }
// an event: an up bar after a down bar (the engine's spelling and the program's)
const EVENT_F = 'close > open && close[1] < open[1]'
const EVENT_JS = "bar.set('ev', bar.close > bar.open && (bar.past('close', 1) ?? Infinity) < (bar.past('open', 1) ?? -Infinity))"

describe('VWAP', () => {
  it('vwap / vwapBands on an event: TradingView\'s anchored ta.vwap and its deviation bands (engine vwapAnchor)', () => {
    const o = ours({ v: "bar.ta.vwap('hlc3', 'ev')", u: "bar.ta.vwapBands('hlc3', 'ev', 2).upper", l: "bar.ta.vwapBands('close', 'ev', 1.5).lower" }, DAILY, EVENT_JS)
    const ev = engine(`${EVENT_F} ? 1 : 0`, DAILY)
    expect(ev[0]).toBe(0)
    const v = engine(`vwapAnchor((high + low + close) / 3, ${EVENT_F}, volume)`, DAILY)
    const d = engine(`vwapAnchorDev((high + low + close) / 3, ${EVENT_F}, volume)`, DAILY)
    const vc = engine(`vwapAnchor(close, ${EVENT_F}, volume)`, DAILY)
    const dc = engine(`vwapAnchorDev(close, ${EVENT_F}, volume)`, DAILY)
    same(o.v, v, 'vwap')
    same(o.u, v.map((x, i) => (x === null ? null : x + 2 * d[i])), 'upper band')
    same(o.l, vc.map((x, i) => (x === null ? null : x - 1.5 * dc[i])), 'lower band')
    expect(o.v[0]).toBe(null)     // before the first anchor: no value
  })
  it("vwap 'D' restarts each New York session; 'W' each week (worked out by hand)", () => {
    const brute = (bars, keyOf) => { let k = null, pv = 0, vv = 0; return bars.map((b, i) => { const kk = keyOf(b, i); if (kk !== k) { k = kk; pv = 0; vv = 0 } const p = (b.h + b.l + b.c) / 3; pv += p * b.v; vv += b.v; return pv / vv }) }
    same(ours({ v: 'bar.ta.vwap()' }, INTRA).v, brute(INTRA, NY_DAY), "intraday 'D'")
    const monday = (b) => { const ms = Date.parse(b.t); const wd = new Date(ms).getUTCDay(); return new Date(ms - ((wd + 6) % 7) * 86400000).toISOString().slice(0, 10) }
    same(ours({ v: "bar.ta.vwap('hlc3', 'W')" }, DAILY).v, brute(DAILY, monday), "daily 'W'")
    same(ours({ v: "bar.ta.vwap('hlc3', 'M')" }, DAILY).v, brute(DAILY, (b) => b.t.slice(0, 7)), "daily 'M'")
  })
  // three New York days of extended-hours bars, 04:00 to 19:55: 2026-03-02 .. 03-04 (EST, 04:00 is 09:00 UTC)
  const ethBars = (step, seed) => { const per = (16 * 60) / step; return walkBars(3 * per, (i) => Date.UTC(2026, 2, 2 + Math.floor(i / per), 9, step * (i % per)) / 1000, seed) }
  const nyMinute = (b) => { const d = new Date(b.t * 1000 - 5 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes() }
  /** The running VWAP and its deviation over the bars `inside` says, summed again each New York day. */
  const daily = (bars, inside) => { let day = null, pv = 0, vv = 0, ppv = 0
    return bars.map((b) => { if (!inside(b)) return { v: null, dev: null }
      if (NY_DAY(b) !== day) { day = NY_DAY(b); pv = 0; vv = 0; ppv = 0 }
      const p = (b.h + b.l + b.c) / 3; pv += p * b.v; vv += b.v; ppv += p * p * b.v
      return { v: pv / vv, dev: Math.sqrt(Math.max(0, ppv / vv - (pv / vv) ** 2)) } }) }
  const exactly = (got, want, what) => { const bad = got.map((v, i) => [i, v, want[i]]).filter(([, v, w]) => !near(v, w)); expect(bad.slice(0, 5), what).toEqual([]); expect(want.filter((v) => v !== null).length).toBeGreaterThan(15) }
  it("⭐ 'RTH' restarts at the 09:30 open and has no value outside the regular session; 'D' still starts at 04:00", () => {
    const bars = ethBars(5, 13)
    const o = ours({ v: "bar.ta.vwap('hlc3', 'RTH')", u: "bar.ta.vwapBands('hlc3', 'RTH', 2).upper", l: "bar.ta.vwapBands('hlc3', 'RTH', 2).lower", d: "bar.ta.vwap('hlc3', 'D')" }, bars)
    const want = daily(bars, (b) => nyMinute(b) >= 570 && nyMinute(b) < 960)
    exactly(o.v, want.map((w) => w.v), 'vwap RTH')
    exactly(o.u, want.map((w) => (w.v === null ? null : w.v + 2 * w.dev)), 'upper band')
    exactly(o.l, want.map((w) => (w.v === null ? null : w.v - 2 * w.dev)), 'lower band')
    exactly(o.d, daily(bars, () => true).map((w) => w.v), "'D' from 04:00")
    // the open itself: bar 66 is 09:30, its VWAP is its own typical price; 09:25 and 16:00 have none
    expect([65, 66, 143, 144].map((i) => [nyMinute(bars[i]), o.v[i] !== null])).toEqual([[565, false], [570, true], [955, true], [960, false]])
    expect(o.v[66]).toBeCloseTo((bars[66].h + bars[66].l + bars[66].c) / 3, 9)
    expect(Math.abs(o.d[66] - o.v[66])).toBeGreaterThan(0.01)       // CONTROL: the two anchors are two lines
  })
  it("'RTH' where no bar starts at 09:30: the bar that holds the open, or the day's first regular bar when that one is missing", () => {
    const hourly = ethBars(60, 17)
    exactly(ours({ v: "bar.ta.vwap('hlc3', 'RTH')" }, hourly).v, daily(hourly, (b) => nyMinute(b) >= 540 && nyMinute(b) < 960).map((w) => w.v), 'hourly, from the 09:00 bar')
    const late = ethBars(5, 19).filter((b) => nyMinute(b) < 560 || nyMinute(b) >= 600)
    exactly(ours({ v: "bar.ta.vwap('hlc3', 'RTH')" }, late).v, daily(late, (b) => nyMinute(b) >= 600 && nyMinute(b) < 960).map((w) => w.v), 'no bar from 09:20 to 09:55')
  })
  it("'RTH' on a regular-hours chart is 'D'; on daily bars each bar is its own; a series a script named 'RTH' stays that series", () => {
    const o = ours({ r: "bar.ta.vwap('hlc3', 'RTH')", d: "bar.ta.vwap('hlc3', 'D')" }, INTRA)
    expect(o.r).toEqual(o.d)
    expect(ours({ r: "bar.ta.vwap('close', 'RTH')" }, DAILY.slice(0, 40)).r.every((v, i) => near(v, DAILY[i].c))).toBe(true)
    const own = ours({ a: "bar.ta.vwap('hlc3', 'RTH')", b: "bar.ta.vwap('hlc3', 'ev')" }, DAILY, `${EVENT_JS}; bar.set('RTH', bar.past('ev', 0))`)
    expect(own.a.filter((v) => v !== null).length).toBeGreaterThan(100)
    expect(own.a).toEqual(own.b)
  })
  it('avwap(index) sums from the anchor bar, even when the anchor is found later', () => {
    const want = DAILY.map((_, i) => { if (i < 40) return null; let pv = 0, vv = 0; for (let k = 40; k <= i; k++) { const b = DAILY[k]; pv += ((b.h + b.l + b.c) / 3) * b.v; vv += b.v } return pv / vv })
    // asked first on bar 60, about bar 40
    same(ours({ a: 'bar.index >= 60 ? bar.ta.avwap(40) : null' }, DAILY).a, want.map((v, i) => (i >= 60 ? v : null)), 'avwap found later')
    same(ours({ a: 'bar.ta.avwap(40)' }, DAILY).a, want, 'avwap')
  })
})

describe('running totals, extremes and values since an event', () => {
  it('cum / sumSince / highestSince / lowestSince: the engine\'s cum, cumSince, cummaxSince, cumminSince', () => {
    const o = ours({ c: "bar.ta.cum('volume')", s: "bar.ta.sumSince('ev', 'close')", h: "bar.ta.highestSince('ev')", l: "bar.ta.lowestSince('ev', 'close')" }, DAILY, EVENT_JS)
    same(o.c, engine('cum(volume)', DAILY), 'cum')
    same(o.s, engine(`cumSince(close, ${EVENT_F})`, DAILY), 'sumSince')
    same(o.h, engine(`cummaxSince(high, ${EVENT_F})`, DAILY), 'highestSince')
    same(o.l, engine(`cumminSince(close, ${EVENT_F})`, DAILY), 'lowestSince')
  })
  it.each([0, 1, 3])('valuewhen(event, close, %i): TradingView\'s ta.valuewhen (engine valuewhenOccurrence)', (n) => {
    same(ours({ w: `bar.ta.valuewhen('ev', 'close', ${n})` }, DAILY, EVENT_JS).w, engine(`valuewhenOccurrence(${EVENT_F}, close, ${n})`, DAILY), 'valuewhen')
  })
  it('cross(a, b): either direction (engine crossAny)', () => {
    const w = engine('crossAny(close, sma(close, 10)) ? 1 : 0', DAILY)
    const x = ours({ x: "bar.ta.cross('close', 'm')" }, DAILY, "bar.set('m', bar.ta.sma('close', 10))").x
    sameWhereRef(x, w, 'cross')
    expect(x.filter((v) => v === 1).length).toBeGreaterThan(5)
  })
})

describe('trend and direction', () => {
  it('supertrend: TradingView\'s ta.supertrend (the Pine door\'s translation); dir 1 up', () => {
    const [st, dir] = pine('[st, d] = ta.supertrend(3, 10)\nplot(st)\nplot(d)')
    const o = ours({ v: 'bar.ta.supertrend(3, 10).value', d: 'bar.ta.supertrend(3, 10).dir' }, DAILY)
    sameWhereRef(o.v, engine(st, DAILY), 'supertrend')
    sameWhereRef(o.d, engine(dir, DAILY).map((v) => (v === null ? null : -v)), 'direction')
    expect(new Set(o.d.filter((v) => v !== null))).toEqual(new Set([1, -1]))
  })
  it('dmi: TradingView\'s ta.dmi +DI, -DI, ADX', () => {
    const [p, m, a] = pine('[p, m, a] = ta.dmi(14, 14)\nplot(p)\nplot(m)\nplot(a)')
    const o = ours({ p: 'bar.ta.dmi(14, 14).plus', m: 'bar.ta.dmi(14).minus', a: 'bar.ta.dmi().adx' }, DAILY)
    same(o.p, engine(p, DAILY), '+DI'); same(o.m, engine(m, DAILY), '-DI'); same(o.a, engine(a, DAILY), 'ADX')
  })
  it('linreg, correlation, roc, vwma, hma, mfi: Pine\'s ta.* as translated', () => {
    const [lr, cr, rc, vw, hm, mf] = pine('plot(ta.linreg(close, 20, 0))\nplot(ta.correlation(close, volume, 15))\nplot(ta.roc(close, 10))\nplot(ta.vwma(close, 20))\nplot(ta.hma(close, 9))\nplot(ta.mfi(hlc3, 14))')
    const o = ours({ lr: "bar.ta.linreg('close', 20)", cr: "bar.ta.correlation('close', 'volume', 15)", rc: "bar.ta.roc('close', 10)", vw: "bar.ta.vwma('close', 20)", hm: "bar.ta.hma('close', 9)", mf: 'bar.ta.mfi(14)' }, DAILY)
    same(o.lr, engine(lr, DAILY), 'linreg'); same(o.cr, engine(cr, DAILY), 'correlation'); same(o.rc, engine(rc, DAILY), 'roc')
    same(o.vw, engine(vw, DAILY), 'vwma'); same(o.hm, engine(hm, DAILY), 'hma'); same(o.mf, engine(mf, DAILY), 'mfi')
  })
  it('linreg(src, len, offset) reads the same least-squares line offset bars back', () => {
    const o = ours({ a: "bar.ta.linreg('close', 20, 0)", b: "bar.ta.linreg('close', 20, 1)", c: "bar.ta.linreg('close', 20, 2)" }, DAILY)
    // a straight line: the step between offsets is the slope, the same both times
    o.a.forEach((v, i) => { if (v !== null) expect(Math.abs((v - o.b[i]) - (o.b[i] - o.c[i]))).toBeLessThan(1e-9) })
  })
})

describe('ranks and percentiles', () => {
  it('percentrank, percentile, median: the engine\'s percentrank, percentileLinearInterpolation, median', () => {
    const o = ours({ r: "bar.ta.percentrank('close', 20)", p: "bar.ta.percentile('close', 30, 80)", q: "bar.ta.percentile('volume', 25, 50)", m: "bar.ta.median('close', 21)", n: "bar.ta.median('volume', 20)" }, DAILY)
    same(o.r, engine('percentrank(close, 20)', DAILY).map((v, i) => (i < 20 ? null : v)), 'percentrank')
    same(o.p, engine('percentileLinearInterpolation(close, 30, 80)', DAILY), 'percentile')
    same(o.q, engine('percentileLinearInterpolation(volume, 25, 50)', DAILY), 'percentile 50')
    same(o.m, engine('median(close, 21)', DAILY), 'median odd'); same(o.n, engine('median(volume, 20)', DAILY), 'median even')
  })
})

describe('levels', () => {
  it("pivotPoints: the last finished period's high, low and close, by hand", () => {
    const o = ours({ p: "bar.ta.pivotPoints('traditional', 'W').p", r1: "bar.ta.pivotPoints('traditional', 'W').r1", s3: "bar.ta.pivotPoints('traditional', 'W').s3",
      fr2: "bar.ta.pivotPoints('fibonacci', 'M').r2", fs1: "bar.ta.pivotPoints('fibonacci', 'M').s1", cs1: "bar.ta.pivotPoints('camarilla').s1", k3: "bar.ta.pivotPoints('classic', 'W').r3" }, DAILY)
    const prevOf = (keyOf) => { let k = null, cur = null, prev = null; return DAILY.map((b) => { const kk = keyOf(b); if (kk !== k) { prev = cur; cur = null; k = kk } cur = cur ? { h: Math.max(cur.h, b.h), l: Math.min(cur.l, b.l), c: b.c } : { h: b.h, l: b.l, c: b.c }; return prev }) }
    const monday = (b) => { const ms = Date.parse(b.t); const wd = new Date(ms).getUTCDay(); return new Date(ms - ((wd + 6) % 7) * 86400000).toISOString().slice(0, 10) }
    const W = prevOf(monday), M = prevOf((b) => b.t.slice(0, 7)), D = prevOf((b) => b.t)
    const P = (x) => (x ? (x.h + x.l + x.c) / 3 : null)
    same(o.p, W.map(P), 'P'); same(o.r1, W.map((x) => (x ? 2 * P(x) - x.l : null)), 'R1'); same(o.s3, W.map((x) => (x ? x.l - 2 * (x.h - P(x)) : null)), 'S3')
    same(o.fr2, M.map((x) => (x ? P(x) + 0.618 * (x.h - x.l) : null)), 'fib R2'); same(o.fs1, M.map((x) => (x ? P(x) - 0.382 * (x.h - x.l) : null)), 'fib S1'); same(o.cs1, D.map((x) => (x ? x.c - 1.1 * (x.h - x.l) / 12 : null)), 'camarilla S1')
    same(o.k3, W.map((x) => (x ? P(x) + 2 * (x.h - x.l) : null)), 'classic R3')
  })
  it("pivotPoints 'D' below a day reads the last finished regular session", () => {
    const o = ours({ p: 'bar.ta.pivotPoints().p' }, INTRA)
    const days = [...new Set(INTRA.map(NY_DAY))]
    const hlc = days.map((d) => { const bs = INTRA.filter((b) => NY_DAY(b) === d); return { h: Math.max(...bs.map((b) => b.h)), l: Math.min(...bs.map((b) => b.l)), c: bs[bs.length - 1].c } })
    same(o.p, INTRA.map((b) => { const k = days.indexOf(NY_DAY(b)); return k ? (hlc[k - 1].h + hlc[k - 1].l + hlc[k - 1].c) / 3 : null }), 'P intraday')
  })
  it('zigzag confirms a swing on the bar price comes back pct% from it, never sooner', () => {
    const closes = [100, 104, 108, 112, 110, 105, 101, 99, 103, 107, 111, 116, 120, 113, 108]
    const bars = closes.map((c, i) => ({ t: DAY_LIST[i], o: c, h: c, l: c, c, v: 1 }))
    const r = run(program({ i: 'z ? z.index : null', p: 'z ? z.price : null', hi: 'z ? z.isHigh : null', pi: 'z ? z.prevIndex : null' }, 'const z = bar.ta.zigzag(5)'), bars)
    // the low at bar 0 is confirmed on bar 2 (108 >= 100 * 1.05); the high 112 (bar 3) on bar 5 (105 <= 106.4); the low 99
    // (bar 7) on bar 9 (107 >= 103.95); the high 120 (bar 12) on bar 13 (113 <= 114)
    expect(col(r, 'i')).toEqual([null, null, 0, 0, 0, 3, 3, 3, 3, 7, 7, 7, 7, 12, 12])
    expect(col(r, 'p')).toEqual([null, null, 100, 100, 100, 112, 112, 112, 112, 99, 99, 99, 99, 120, 120])
    expect(col(r, 'hi')).toEqual([null, null, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1])
    expect(col(r, 'pi')[14]).toBe(7)
  })
})

describe('⭐⭐ (2026-12-15) JS capability wave 1: the rest of Pine\'s ta.* a member reaches for, against the Pine door', () => {
  const one = (body) => pine(body)[0]
  it('alma, mom, dev, cmo, tsi, swma, cog, range: Pine\'s ta.* as translated', () => {
    const o = ours({ alma: "bar.ta.alma('close', 9, 0.85, 6)", mom: "bar.ta.mom('close', 10)", dev: "bar.ta.dev('close', 20)",
      cmo: "bar.ta.cmo('close', 9)", tsi: "bar.ta.tsi('close', 13, 25)", swma: "bar.ta.swma('close')", cog: "bar.ta.cog('close', 10)",
      range: "bar.ta.range('close', 10)" }, DAILY)
    sameWhereRef(o.alma, engine(one('plot(ta.alma(close, 9, 0.85, 6))'), DAILY), 'alma')
    sameWhereRef(o.mom, engine(one('plot(ta.mom(close, 10))'), DAILY), 'mom')
    sameWhereRef(o.dev, engine(one('plot(ta.dev(close, 20))'), DAILY), 'dev')
    sameWhereRef(o.cmo, engine(one('plot(ta.cmo(close, 9))'), DAILY), 'cmo')
    sameWhereRef(o.tsi, engine(one('plot(ta.tsi(close, 13, 25))'), DAILY), 'tsi')
    sameWhereRef(o.swma, engine(one('plot(ta.swma(close))'), DAILY), 'swma')
    sameWhereRef(o.cog, engine(one('plot(ta.cog(close, 10))'), DAILY), 'cog')
    sameWhereRef(o.range, engine(one('plot(ta.range(close, 10))'), DAILY), 'range')
  })
  it('rising, falling, highestbars, lowestbars: Pine\'s ta.* as translated', () => {
    const o = ours({ up: "bar.ta.rising('close', 3) ? 1 : 0", dn: "bar.ta.falling('close', 3) ? 1 : 0",
      hb: "bar.ta.highestbars('high', 10)", lb: "bar.ta.lowestbars('low', 10)" }, DAILY)
    same(o.up, engine(one('plot(ta.rising(close, 3) ? 1 : 0)'), DAILY), 'rising')
    same(o.dn, engine(one('plot(ta.falling(close, 3) ? 1 : 0)'), DAILY), 'falling')
    sameWhereRef(o.hb, engine(one('plot(ta.highestbars(high, 10))'), DAILY), 'highestbars')
    sameWhereRef(o.lb, engine(one('plot(ta.lowestbars(low, 10))'), DAILY), 'lowestbars')
  })
  it('kc, kcw, bbw: Keltner channels and widths, Bollinger width', () => {
    const o = ours({ b: "bar.ta.kc('close', 20, 2).basis", u: "bar.ta.kc('close', 20, 2).upper", l: "bar.ta.kc('close', 20, 2).lower",
      kw: "bar.ta.kcw('close', 20, 2)", bw: "bar.ta.bbw('close', 20, 2)" }, DAILY)
    const [b, u, l] = pine('[m, u, l] = ta.kc(close, 20, 2)\nplot(m)\nplot(u)\nplot(l)')
    sameWhereRef(o.b, engine(b, DAILY), 'kc basis')
    sameWhereRef(o.u, engine(u, DAILY), 'kc upper')
    sameWhereRef(o.l, engine(l, DAILY), 'kc lower')
    sameWhereRef(o.kw, engine(one('plot(ta.kcw(close, 20, 2))'), DAILY), 'kcw')
    sameWhereRef(o.bw, engine(one('plot(ta.bbw(close, 20, 2))'), DAILY), 'bbw')
  })
  it('variance is the square of the population deviation', () => {
    const o = ours({ v: "bar.ta.variance('close', 20)", s: "bar.ta.stdev('close', 20)" }, DAILY)
    sameWhereRef(o.v, o.s.map((x) => (x === null ? null : x * x)), 'variance')
  })
})

describe('⭐⭐ (2026-12-15) JS capability wave 2: Ichimoku', () => {
  it('ichimoku: the conversion, base and span B lines are the middle of their high-low ranges (engine highest / lowest)', () => {
    const o = ours({ c: 'bar.ta.ichimoku(9, 26, 52).conversion', b: 'bar.ta.ichimoku(9, 26, 52).base', a: 'bar.ta.ichimoku(9, 26, 52).spanA',
      s: 'bar.ta.ichimoku(9, 26, 52).spanB', l: 'bar.ta.ichimoku(9, 26, 52).lagging' }, DAILY)
    const mid = (n) => engine(`(highest(high, ${n}) + lowest(low, ${n})) / 2`, DAILY)
    const c = mid(9), b = mid(26)
    sameWhereRef(o.c, c, 'conversion')
    sameWhereRef(o.b, b, 'base')
    sameWhereRef(o.a, c.map((v, i) => (v === null || b[i] === null ? null : (v + b[i]) / 2)), 'span A')
    sameWhereRef(o.s, mid(52), 'span B')
    same(o.l, DAILY.map((x) => x.c), 'lagging')
  })
  it('sar: the chart\'s own Parabolic SAR (indicators.js computeParabolicSAR), every bar, any step', async () => {
    const { computeParabolicSAR } = await import('../indicators.js')
    for (const [st, mx] of [[0.02, 0.2], [0.01, 0.1], [0.03, 0.3]]) {
      const o = ours({ v: `bar.ta.sar(${st}, ${mx}).value`, d: `bar.ta.sar(${st}, ${mx}).dir` }, DAILY)
      const ref = computeParabolicSAR(DAILY, st, mx)
      same(o.v, ref.map((p) => (Number.isFinite(p.value) ? p.value : null)), `sar ${st}/${mx}`)
      same(o.d, ref.map((p) => (Number.isFinite(p.value) ? (p.isUptrend ? 1 : -1) : null)), `sar dir ${st}/${mx}`)
    }
  })
  it('(2026-12-15) bar.gradient and bar.alpha are not offered: bisect H measured them washing colours out', () => {
    const r = runScript(Q, `indicator({ outputs: { g: { type: 'value' }, a: { type: 'value' } }, compute(bar) { return { g: typeof bar.gradient === 'function' ? 1 : 0, a: typeof bar.alpha === 'function' ? 1 : 0 } } })`, { bars: DAILY.slice(0, 3), inputs: {} })
    expect(Array.from(r.columns.g)).toEqual([0, 0, 0])
    expect(Array.from(r.columns.a)).toEqual([0, 0, 0])
  })
})

describe('⭐⭐ the writer\'s table names exactly what the runtime attaches', () => {
  const nameOf = (sig) => sig.split('(')[0]
  it('every bar.ta function and every library part of bar is a row, and every row is one', () => {
    const r = run(`indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
      if (bar.isLast) {
        const ta = Object.getOwnPropertyNames(bar.ta).filter((k) => typeof bar.ta[k] === 'function')
        const parts = Object.getOwnPropertyNames(bar).filter((k) => !Object.prototype.propertyIsEnumerable.call(bar, k))
        bar.table('names', 'top_right', ta.map((k) => ['ta', k]).concat(parts.map((k) => ['bar', k])))
      }
      return { x: 1 } } })`, DAILY.slice(0, 5))
    const rows = []
    for (const c of r.drawings[0].cells) (rows[c.row] = rows[c.row] || [])[c.col] = c.props.text
    const ta = rows.filter((x) => x[0] === 'ta').map((x) => x[1])
    const parts = rows.filter((x) => x[0] === 'bar').map((x) => x[1])
    expect(new Set(TABLE.ta.map((row) => nameOf(row[0])))).toEqual(new Set(ta))
    expect(new Set(TABLE.bar.map((row) => nameOf(row[0])))).toEqual(new Set(parts))
    expect(TABLE.ta.length).toBe(ta.length)
    expect(ta.length).toBeGreaterThan(45)
  })
  it('CONTROL: a helper missing from the runtime would be seen (the check can fail)', () => {
    const r = run(`indicator({ outputs: { x: { type: 'value' } }, compute(bar) { delete bar.ta.zigzag; if (bar.isLast) bar.table('n', 'top_right', Object.getOwnPropertyNames(bar.ta).map((k) => [k])); return { x: 1 } } })`, DAILY.slice(0, 3))
    const names = r.drawings[0].cells.map((c) => c.props.text)
    expect(names).toContain('vwap')
    expect(names).not.toContain('zigzag')
  })
})
