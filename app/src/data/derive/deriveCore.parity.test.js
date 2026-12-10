// @vitest-environment node
/**
 * THE DERIVE WORKER'S FRAME IS THE CHART'S OWN DERIVATION (2026-12-01, A1a).
 *
 * deriveCore computes StockChart's per-bar arrays as typed columns; materialize builds the point objects back. These
 * rails hold `materialize(deriveFrame(barsToColumns(bars), recipe))` DEEP-EQUAL to chartDerived's own
 * ohlcBaseOf / closeDataOf / volDataOf / volMaDataOf over the chart's chain (customTfRows resample / W-M from daily ->
 * sessionBarsOf -> each array), with every point frozen as chartDerived's are:
 *   P1 golden fixtures: pages/parityBars (5m extended hours across a DST change, a daily ramp), econHarness SPY (5m, D, W),
 *      every recipe in the matrix (sunrise, plain / net-change / open-close closes, blank / bold / dwm-live volume,
 *      HVC, the highest-volume bar inside and outside its year, volume averages 1 / 20 / 50 / 2.5)
 *   P2 the session filter and the custom timeframes: RTH-only 5m, off-grid strays folded, 10m / 2h resampled from 5m,
 *      2D from daily, W and M from daily (customTfRows.deriveWmFromDaily's rule)
 *   P3 values the columns must keep: null / undefined / NaN / -0 prices and volumes, string prices, duplicate times
 *   P4 random append / prepend / patch / rescale / re-cut (the tail's times move) sequences: every phase equals the oracle, and the delta form
 *      (columnsDelta + deriveFrame {from, prev}) equals the full frame
 *   P5 a window [from, to) is exactly the oracle's slice (volume average: the points whose row is in the window)
 *   P6 materializing 1,500 rows of all four series costs little more than making the points at all, timed side by side
 */
import { describe, it, expect } from 'vitest'
import { sessionBarsOf, ohlcBaseOf, closeDataOf, volDataOf, volMaDataOf, computeHVC, volExtremesOf } from '../../components/chart/chartDerived'
import { chartAdjustTime } from '../../components/chart/barTime'
import { resampleSpec } from '../../components/chart/timeframes'
import { resample, resampleForSpec } from '../../utils/resampleBars'
import intraday5m from '../../pages/parityBars/intraday5m.json'
import ramp200 from '../../pages/parityBars/ramp200.json'
import spy from '../../econHarness/fixtures/host_SYNTH_SPY.json'
import { barsToColumns, columnsDelta, applyColumnsDelta } from './columns'
import { deriveFrame, recipeSig, unsupportedReason } from './deriveCore'
import { materialize } from './materialize'

// ── the oracle: chartDerived, through the chart's own chain, from nothing ──
function oracle(bars, r) {
  let b = bars
  if (r.base?.spec) b = resampleForSpec(bars, r.base.spec)
  else if (r.base?.wmFromDaily) b = resample(bars, 'D', r.base.wmFromDaily)
  const f = r.session ? sessionBarsOf(b, r.session) : b
  const adj = r.time?.kind === 'chart' ? chartAdjustTime : (t) => t
  const hvc = r.hvc?.on && f.length > 20 ? computeHVC(f) : new Set()
  const vx = r.vx?.on && f.length ? volExtremesOf(f, r.vx.entryDate, r.vx.exitDate) : null
  return {
    ohlc: r.ohlc?.on ? ohlcBaseOf(f, r.ohlc.sunrise, adj) : null,
    close: r.close?.on ? closeDataOf(f, r.close.p, adj) : null,
    vol: r.vol?.on ? volDataOf(f, r.vol.p, hvc, vx, adj) : null,
    volMa: r.volMa?.on ? volMaDataOf(f, r.volMa.period, adj) : null,
  }
}
const ours = (bars, r, opts) => materialize(deriveFrame(barsToColumns(bars), r, opts))

const CHART = { kind: 'chart', tz: 'America/New_York' }
const RAW = { kind: 'raw' }
function recipe({
  time = CHART, base = null, session = null, sunrise = false, plain = false, mode = 'netchange',
  blank = false, bold = false, netChange = true, dwm = false, liveVol = NaN, hvc = true,
  vx = { on: true, entryDate: null, exitDate: null }, period = 20,
} = {}) {
  return {
    base, session, time, heikinAshi: false,
    ohlc: { on: true, sunrise },
    close: { on: true, p: { plain, mode, up: '#0f0', down: '#f00' } },
    hvc: { on: hvc },
    vx,
    vol: { on: true, p: { blank, upC: '#1a1', downC: '#a11', netChange, dwm, liveVol, bold } },
    volMa: { on: true, period },
  }
}
const MATRIX = [
  {},
  { sunrise: true },
  { plain: true },
  { mode: 'openclose' },
  { blank: true },
  { bold: true },
  { netChange: false },
  { hvc: false, vx: { on: false } },
  { period: 1 }, { period: 50 }, { period: 2.5 }, { period: 0 },
]

function expectSame(bars, r, opts) {
  const want = oracle(bars, r)
  const got = ours(bars, r, opts)
  expect(got).toEqual(want)
  // the exact keys (toEqual ignores undefined-valued keys: a missing `value` must still be missing)
  for (const k of ['ohlc', 'close', 'vol', 'volMa']) {
    if (!want[k]) continue
    for (let i = 0; i < want[k].length; i += Math.max(1, want[k].length >> 4)) {
      expect(Object.keys(got[k][i])).toEqual(Object.keys(want[k][i]))
      expect(Object.isFrozen(got[k][i])).toBe(true)
    }
  }
  return got
}

const fz = (rows) => Object.freeze(rows.map((b) => Object.freeze({ ...b })))
const FIVE = fz(intraday5m.bars)
const SPY5 = fz(spy['5'])
const SPYD = fz(spy.D)
const SPYW = fz(spy.W)
const RAMP = fz(ramp200.bars)
const INTRA = { intradayLike: true, isIntraday: true, showExtended: true, tf: '5' }
const INTRA_RTH = { ...INTRA, showExtended: false }

describe('P1 golden fixtures, every recipe', () => {
  for (const [name, bars, time] of [['intraday5m', FIVE, CHART], ['spy5', SPY5, CHART], ['spyD', SPYD, CHART], ['spyW', SPYW, CHART], ['ramp200', RAMP, CHART], ['spyD raw', SPYD, RAW]]) {
    it(`${name}: ${bars.length} rows x ${MATRIX.length} recipes`, () => {
      for (const m of MATRIX) expectSame(bars, recipe({ time, ...m }))
    })
  }
  it('the live day volume replaces the last row only when it is ahead (dwm)', () => {
    const last = SPYD[SPYD.length - 1].v
    for (const liveVol of [last + 1, last, last - 1, NaN, Infinity]) {
      const got = expectSame(SPYD, recipe({ dwm: true, liveVol }))
      if (liveVol === last + 1) expect(got.vol.at(-1).value).toBe(last + 1)
    }
    // a last bar with no volume yet and a live volume of 0: its own (undefined) value stays
    const noV = SPYD.slice(0, -1).concat([{ ...SPYD[SPYD.length - 1], v: undefined }])
    expect(expectSame(noV, recipe({ dwm: true, liveVol: 0 })).vol.at(-1).value).toBe(undefined)
  })
  it('the highest-volume bar inside and outside its year', () => {
    const hi = SPYD.reduce((a, b) => (b.v > a.v ? b : a))
    expectSame(SPYD, recipe({ vx: { on: true, entryDate: hi.t, exitDate: null } }))
    expectSame(SPYD, recipe({ vx: { on: true, entryDate: null, exitDate: SPYD[0].t } }))
    expectSame(SPYD, recipe({ vx: { on: true, entryDate: '2099-01-01', exitDate: null } }))
  })
})

describe('P2 session filter and custom timeframes', () => {
  it('RTH-only 5m and the extended view', () => {
    for (const session of [INTRA, INTRA_RTH]) for (const m of MATRIX.slice(0, 4)) {
      expectSame(FIVE, recipe({ session, ...m }))
      expectSame(SPY5, recipe({ session, ...m }))
    }
  })
  it('off-grid strays are folded into their bucket', () => {
    const rows = FIVE.map((b) => ({ ...b }))
    rows.splice(40, 0, { ...rows[40], t: rows[40].t + 37, c: rows[40].c + 0.5, v: 999 })
    rows.splice(90, 0, { ...rows[90], t: rows[90].t + 121, v: 5 }, { ...rows[90], t: rows[90].t + 200, c: 1, v: 8 })
    for (const session of [INTRA, INTRA_RTH]) expectSame(rows, recipe({ session }))
  })
  it('10m and 2h resampled from 5m, 2D from daily, W and M from daily', () => {
    for (const code of ['10', '120']) for (const ext of [false, true]) {
      const spec = resampleSpec(code, { extended: ext })
      expectSame(FIVE, recipe({ base: { spec }, session: { intradayLike: true, isIntraday: true, showExtended: ext, tf: code } }))
      expectSame(SPY5, recipe({ base: { spec } }))
    }
    expectSame(SPYD, recipe({ base: { spec: resampleSpec('2D') } }))
    expectSame(SPYD, recipe({ base: { wmFromDaily: 'W' } }))
    expectSame(SPYD, recipe({ base: { wmFromDaily: 'M' }, sunrise: true }))
  })
})

describe('P3 the values the columns keep', () => {
  it('null / undefined / NaN / -0 prices and volumes, string prices, duplicate times', () => {
    const rows = SPYD.slice(0, 120).map((b) => ({ ...b }))
    rows[3].o = null; rows[4].h = null; rows[5].l = undefined; rows[6].c = NaN; rows[7].v = undefined
    rows[8].v = null; rows[9].o = -0; rows[10].c = null; rows[11].v = 0; rows[30].v = NaN
    rows[50] = { ...rows[50], t: rows[49].t }   // a duplicate time
    for (const m of MATRIX) expectSame(rows, recipe(m))
    const str = rows.map((b, i) => (i === 12 ? { ...b, c: '101.5' } : b))
    for (const m of MATRIX.slice(0, 5)) expectSame(str, recipe(m))
    expectSame([], recipe())
    expectSame(rows.slice(0, 1), recipe({ sunrise: true }))
    expectSame(rows.slice(0, 21), recipe())
  })
})

// ── P4 random sequences ──
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) }
const rowAt = (i, f = 1, r = Math.random) => {
  const c = Math.round((100 + Math.sin(i / 5) * 8 + ((i * 37) % 11) - 5) * 100) / 100
  return Object.freeze({ t: 1_700_000_000 + i * 300, o: Math.round((c - 1 + (i % 3)) * f * 100) / 100, h: Math.round((c + 2 + r()) * f * 100) / 100,
    l: Math.round((c - 2 - (i % 2)) * f * 100) / 100, c: Math.round(c * f * 100) / 100, v: Math.floor(1_000_000 + r() * 400_000) })
}
describe('P4 random append / prepend / patch / rescale, and the delta form', () => {
  for (const seed of [1, 7, 42, 2026]) {
    it(`seed ${seed}`, () => {
      const r = rng(seed)
      let lo = 500, hi = 900
      let bars = Object.freeze(Array.from({ length: hi - lo }, (_, k) => rowAt(lo + k, 1, r)))
      const rec = recipe({ sunrise: seed % 2 === 1, dwm: true, liveVol: 1_500_000 })
      let prevBars = null, prevFrame = null, prevCols = null
      for (let step = 0; step < 14; step++) {
        const op = step % 5 === 4 ? 4 : Math.floor(r() * 4)
        let next = bars.slice()
        if (op === 0) { const k = 1 + Math.floor(r() * 30); for (let j = 0; j < k; j++) next.push(rowAt(hi++, 1, r)) }
        else if (op === 1) { const k = 1 + Math.floor(r() * 60); const pre = []; for (let j = k; j > 0; j--) pre.push(rowAt(lo - j, 1, r)); lo -= k; next = pre.concat(next) }
        else if (op === 2) { const i = next.length - 1 - Math.floor(r() * 3); next[i] = Object.freeze({ ...next[i], c: next[i].c + 0.37, h: next[i].h + 1, v: next[i].v + 1000 }) }
        else if (op === 4) { const k = 2 + Math.floor(r() * 5); for (let j = next.length - k; j < next.length; j++) next[j] = Object.freeze({ ...next[j], t: next[j].t + 60 }) }   // a re-cut: the tail's times move
        else { const f = 0.5 + r(); next = next.map((b, i) => (i < next.length - 50 ? Object.freeze({ ...b, o: b.o * f, h: b.h * f, l: b.l * f, c: b.c * f }) : b)) }
        bars = Object.freeze(next)
        const want = oracle(bars, rec)
        const cols = barsToColumns(bars)
        const full = deriveFrame(cols, rec)
        expect(materialize(full)).toEqual(want)
        // the delta form: columns spliced from the earlier columns, the frame reusing the earlier frame's times
        const d = prevBars ? columnsDelta(prevBars, bars) : null
        if (d) {
          const spliced = applyColumnsDelta(prevCols, d)
          const viaDelta = deriveFrame(spliced, rec, { from: d.from, prev: prevFrame })
          expect(materialize(viaDelta)).toEqual(want)
        }
        prevBars = bars; prevFrame = full; prevCols = cols
      }
    })
  }
})

describe('P5 a window is the oracle\'s slice', () => {
  it('[from, to) of every series', () => {
    const rec = recipe({ sunrise: true, period: 20 })
    const want = oracle(SPYD, rec)
    const frame = deriveFrame(barsToColumns(SPYD), rec)
    for (const [a, b] of [[0, 10], [5, 25], [100, 714], [700, 900], [19, 20]]) {
      const got = materialize(frame, { from: a, to: b })
      expect(got.ohlc).toEqual(want.ohlc.slice(a, b))
      expect(got.close).toEqual(want.close.slice(a, b))
      expect(got.vol).toEqual(want.vol.slice(a, b))
      expect(got.volMa).toEqual(want.volMa.slice(Math.max(0, a - 19), Math.max(0, Math.min(b, 714) - 19)))
    }
  })
})

describe('the recipe', () => {
  it('its signature names every value (NaN and -0 included) and ignores key order', () => {
    expect(recipeSig({ a: 1, b: NaN })).toBe(recipeSig({ b: NaN, a: 1 }))
    expect(recipeSig({ a: 0 })).not.toBe(recipeSig({ a: -0 }))
    expect(recipeSig(recipe())).not.toBe(recipeSig(recipe({ sunrise: true })))
    expect(recipeSig(recipe({ liveVol: 1 }))).not.toBe(recipeSig(recipe({ liveVol: 2 })))
  })
  it('a Heikin-Ashi chart or an unknown time zone is not derived here', () => {
    expect(unsupportedReason({ ...recipe(), heikinAshi: true })).toBe('heikinAshi')
    expect(unsupportedReason(recipe({ time: { kind: 'chart', tz: 'Europe/London' } }))).toMatch(/time zone/)
    expect(unsupportedReason(recipe())).toBe(null)
    expect(() => deriveFrame(barsToColumns(SPYD), { ...recipe(), heikinAshi: true })).toThrow()
  })
})

// ⛔ A RATIO, NOT MILLISECONDS (2026-12-10). It was "under 0.5 ms", and the same code took 0.21 to 0.70 ms from one CI
// machine to the next. So `materialize` is timed against `bare`, the least any code can do for the same answer (the
// same number of frozen points, read from typed columns), turn by turn in the same loop: a slow machine slows both.
// The best turn of each, after a warm-up: a pause or a collection costs a turn, never the answer.
describe('P6 materialize bench', () => {
  const FROM = 14500, N = 1500, WARM = 150, TURNS = 150
  const LIMIT = 3.5                                            // (measured on CI: 1.3 to 2.1; four times the work: 5.6 to 6.5)
  const rows = Object.freeze(Array.from({ length: 16000 }, (_, i) => rowAt(i)))
  const frame = deriveFrame(barsToColumns(rows), recipe({ sunrise: true }))
  const col = (k) => Float64Array.from(rows, (r) => Number(r[k]))
  const T = col('t'), O = col('o'), H = col('h'), L = col('l'), C = col('c'), V = col('v')
  const bare = (a, b) => {
    const ohlc = new Array(b - a), close = new Array(b - a), vol = new Array(b - a), volMa = []
    for (let i = a; i < b; i++) ohlc[i - a] = Object.freeze({ time: T[i], open: O[i], high: H[i], low: L[i], close: C[i] })
    for (let i = a; i < b; i++) close[i - a] = Object.freeze({ time: T[i], value: C[i], color: 'a', lineColor: 'a' })
    for (let i = a; i < b; i++) vol[i - a] = Object.freeze({ time: T[i], value: V[i], color: 'a' })
    for (let i = a; i < b; i++) volMa.push(Object.freeze({ time: T[i], value: V[i] }))
    return { ohlc, close, vol, volMa }
  }
  /** `fn`'s best turn over `bare`'s, the two taking turns. */
  const cost = (fn) => {
    let mine = Infinity, least = Infinity
    for (let k = 0; k < WARM + TURNS; k++) {
      const a = FROM - (k % 4)
      const t0 = performance.now()
      const x = bare(a, a + N)
      const t1 = performance.now()
      const y = fn(a, a + N)
      const t2 = performance.now()
      if (x.ohlc.length !== y.ohlc.length) throw new Error('not the same work')   // (and neither is optimised away)
      if (k >= WARM) { least = Math.min(least, t1 - t0); mine = Math.min(mine, t2 - t1) }
    }
    return mine / least
  }
  const once = (a, b) => materialize(frame, { from: a, to: b })

  it('1,500 rows of all four series: near the cost of making the points', () => {
    expect(cost(once)).toBeLessThan(LIMIT)
  })

  it('CONTROL: four times the work is over the limit', () => {
    expect(cost((a, b) => { once(a, b); once(a, b); once(a, b); return once(a, b) })).toBeGreaterThan(LIMIT)
  })
})
