import { describe, it, expect } from 'vitest'
import { computePrevDayLevels, buildPrevDayLines, createPrevDayLevelsPrimitive } from './prevDayLevelsPrimitive'

// Build intraday bars for a given ET day index at 5-min spacing.
function day(dayIdx, ohlc) {
  const t0 = dayIdx * 86400 + 9.5 * 3600 // 9:30
  return ohlc.map((b, i) => ({ t: t0 + i * 300, o: b[0], h: b[1], l: b[2], c: b[3] }))
}

describe('computePrevDayLevels', () => {
  it('returns null for daily/weekly (string bar times)', () => {
    const bars = [{ t: '2026-08-04', h: 1, l: 1, c: 1 }, { t: '2026-08-05', h: 1, l: 1, c: 1 }]
    expect(computePrevDayLevels(bars)).toBe(null)
  })

  it('finds the prior session H/L/C and their anchor candle times', () => {
    // prev day (idx 100): high 105 at the 2nd candle, low 98 at the 4th, close 101 at the last.
    const prev = day(100, [[100, 102, 99, 101], [102, 105, 101, 104], [104, 104, 100, 102], [102, 103, 98, 100], [100, 101, 99, 101]])
    const cur = day(101, [[101, 106, 100, 103], [103, 107, 102, 104]])
    const bars = [...prev, ...cur]
    const lv = computePrevDayLevels(bars)
    expect(lv.high.price).toBe(105)
    expect(lv.high.startTime).toBe(prev[1].t)
    expect(lv.low.price).toBe(98)
    expect(lv.low.startTime).toBe(prev[3].t)
    expect(lv.close.price).toBe(101)         // last candle of the prev day
    expect(lv.close.startTime).toBe(prev[4].t)
    expect(lv.endTime).toBe(cur[cur.length - 1].t)
  })

  it('returns null when there is no prior session loaded', () => {
    const only = day(101, [[101, 106, 100, 103], [103, 107, 102, 104]])
    expect(computePrevDayLevels(only)).toBe(null)
  })

  it('handles lightweight-charts {time,high,low,close} format', () => {
    const prev = day(100, [[100, 110, 90, 105]]).map(b => ({ time: b.t, high: b.h, low: b.l, close: b.c }))
    const cur = day(101, [[105, 106, 104, 105]]).map(b => ({ time: b.t, high: b.h, low: b.l, close: b.c }))
    const lv = computePrevDayLevels([...prev, ...cur])
    expect(lv.high.price).toBe(110)
    expect(lv.low.price).toBe(90)
    expect(lv.close.price).toBe(105)
  })
})

describe('buildPrevDayLines', () => {
  const levels = { high: { price: 105, startTime: 10 }, low: { price: 98, startTime: 20 }, close: { price: 101, startTime: 30 }, endTime: 40 }
  it('emits only enabled lines with their per-line style', () => {
    const cfg = {
      high: { enabled: true, color: '#3cb868', style: 'dashed', width: 1 },
      low: { enabled: false, color: '#e74c3c', style: 'dashed', width: 1 },
      close: { enabled: true, color: '#9aa0a6', style: 'dotted', width: 2 },
    }
    const lines = buildPrevDayLines(levels, cfg)
    expect(lines.map(l => l.key)).toEqual(['high', 'close'])
    expect(lines[0]).toMatchObject({ price: 105, style: 'dashed', color: '#3cb868' })
    expect(lines[1]).toMatchObject({ price: 101, style: 'dotted', width: 2 })
  })
  it('returns [] for null levels/cfg', () => {
    expect(buildPrevDayLines(null, {})).toEqual([])
    expect(buildPrevDayLines(levels, null)).toEqual([])
  })
})

describe('the primitive draws to the newest candle without copying the series', () => {
  // A series whose data() would copy every row: the draw must find the newest one by index instead
  // (2026-11-19: a whole-series copy on every repaint of a 50,000-bar hourly chart).
  function world({ newest = 1_800_000_600, endTime = 1_800_000_000 } = {}) {
    const strokes = []
    let copies = 0
    const series = {
      data: () => { copies++; return [] },
      dataByIndex: (i, dir) => (i === Number.MAX_SAFE_INTEGER && dir === -1 ? { time: newest, close: 1 } : null),
      priceToCoordinate: (p) => p,
    }
    const chart = { timeScale: () => ({ timeToCoordinate: (t) => (t - 1_800_000_000) / 10 }) }
    const ctx = { save() {}, restore() {}, beginPath() {}, setLineDash() {}, stroke() {},
      moveTo(x, y) { strokes.push({ from: x, y }) }, lineTo(x) { strokes[strokes.length - 1].to = x } }
    const p = createPrevDayLevelsPrimitive()
    p.primitive.attached({ chart, series, requestUpdate: () => {} })
    p.setLines([{ key: 'pdh', price: 50, startTime: 1_800_000_100, color: '#fff', style: 'solid', width: 1 }], endTime)
    const draw = () => p.primitive.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width: 999 } }) })
    return { draw, strokes, copies: () => copies }
  }

  it('the line runs from its anchor candle to the NEWEST candle (past the static end), with no data() copy', () => {
    const w = world()
    for (let i = 0; i < 5; i++) w.draw()
    expect(w.strokes[0]).toEqual({ from: 10, y: 50.5, to: 60 })   // newest bar at x=60, not endTime's x=0
    expect(w.copies()).toBe(0)
  })
})

// ── ⚡ (2026-12-12, eight linked charts) THE PREVIOUS SESSION IS READ, NOT THE HISTORY ───────────────────────────────
//   P1 the same levels as the walk over every bar (the reference below is computePrevDayLevels as it was, a92d034a0e), on
//      seeded random intraday histories: both bar shapes, the 24-hour view's shift with overnight bars, equal highs and
//      lows (the EARLIEST candle anchors), candles without a close at the session's end, a one-session history
//   P2 on a 60-session 5m history it reads the newest two sessions' bars, not every bar (red before: it read all of them)
function refComputePrevDayLevels(bars, dayShift = 0) {
  if (!Array.isArray(bars) || bars.length < 2) return null
  const timeOf = (b) => (b?.t ?? b?.time)
  if (typeof timeOf(bars[0]) !== 'number') return null
  const dayOf = (t) => Math.floor((t + dayShift) / 86400)
  const overnight = dayShift ? (t) => ((((Math.floor(t) + dayShift) % 86400) + 86400) % 86400) < 8 * 3600 : () => false
  const lastT = timeOf(bars[bars.length - 1])
  const curDay = dayOf(lastT)
  let prevDay = null
  for (let i = bars.length - 1; i >= 0; i--) {
    const d = dayOf(timeOf(bars[i]))
    if (d < curDay) { prevDay = d; break }
  }
  if (prevDay == null) return null
  let hi = -Infinity, lo = Infinity, hiT = null, loT = null, closeT = null, closeV = null
  for (const b of bars) {
    const t = timeOf(b)
    if (dayOf(t) !== prevDay || overnight(t)) continue
    const h = b.h ?? b.high, l = b.l ?? b.low, c = b.c ?? b.close
    if (h != null && h > hi) { hi = h; hiT = t }
    if (l != null && l < lo) { lo = l; loT = t }
    if (c != null) { closeT = t; closeV = c }
  }
  if (!Number.isFinite(hi) || !Number.isFinite(lo) || closeV == null) return null
  return { endTime: lastT, high: { price: hi, startTime: hiT }, low: { price: lo, startTime: loT }, close: { price: closeV, startTime: closeT } }
}

/** A seeded intraday history: `sessions` weekdays of `step`-second bars from `fromMin` to `toMin` minutes of the day,
 *  prices on a coarse grid (so equal highs and lows are common), some closes missing. */
function history(seed, { sessions = 8, step = 300, fromMin = 9.5 * 60, toMin = 16 * 60, lwc = false, gapsAtEnd = false } = {}) {
  let s = seed
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
  const out = []
  let day = 20000 + Math.floor(rnd() * 400)
  for (let k = 0; k < sessions; k++) {
    for (let m = fromMin * 60; m < toMin * 60; m += step) {
      const t = day * 86400 + m
      const base = 100 + Math.round(rnd() * 8)
      const h = base + Math.round(rnd() * 3), l = base - Math.round(rnd() * 3)
      const c = (gapsAtEnd && m >= toMin * 60 - 3 * step) || rnd() < 0.05 ? null : base
      out.push(lwc ? { time: t, open: base, high: h, low: l, close: c } : { t, o: base, h, l, c })
    }
    day += 1 + (rnd() < 0.3 ? 2 : 0)
  }
  return out
}

describe('the previous session is read, not the history', () => {
  it('P1 the same levels as the walk over every bar', () => {
    const cases = []
    for (let seed = 1; seed <= 40; seed++) {
      cases.push([history(seed), 0])
      cases.push([history(seed + 100, { lwc: true, step: 900 }), 0])
      cases.push([history(seed + 200, { gapsAtEnd: true, step: 1800 }), 0])
      // the 24-hour view: bars 04:00-20:00 and overnight, the day turning at 20:00 ET
      cases.push([history(seed + 300, { fromMin: 0, toMin: 24 * 60, step: 3600 }), 4 * 3600])
      cases.push([history(seed + 400, { sessions: 1 }), 0])
    }
    // every equal high / low case really is exercised (or this proves less than it says)
    let ties = 0
    for (const [bars, shift] of cases) {
      const want = refComputePrevDayLevels(bars, shift)
      expect(computePrevDayLevels(bars, shift)).toEqual(want)
      if (want) {
        const tf = (b) => b.t ?? b.time
        const highs = bars.filter((b) => Math.floor((tf(b) + shift) / 86400) === Math.floor((want.high.startTime + shift) / 86400) && (b.h ?? b.high) === want.high.price)
        if (highs.length > 1) ties++
      }
    }
    expect(ties).toBeGreaterThan(20)
  })

  it('P2 a 60-session history: the newest two sessions are read, not every bar', () => {
    const bars = history(7, { sessions: 60 })                    // 78 bars a session, 4,680 in all
    const perDay = 78
    let reads = 0
    const counted = new Proxy(bars, { get(target, p, r) { if (typeof p === 'string' && /^\d+$/.test(p)) reads++; return Reflect.get(target, p, r) } })
    const got = computePrevDayLevels(counted)
    expect(got).toEqual(refComputePrevDayLevels(bars))
    expect(got).not.toBe(null)
    // the newest session, the one before it, and the bar that ends it (plus the first and last bars' reads)
    expect(reads).toBeLessThan(2 * perDay + 10)
    expect(reads).toBeGreaterThan(perDay)                        // control: the counter counts
  })
})
