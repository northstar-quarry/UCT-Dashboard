import { describe, it, expect } from 'vitest'
import { computePrevDayLevels, buildPrevDayLines, createPrevDayLevelsPrimitive, createPrevDayLines, prevDayOpenMin } from './prevDayLevelsPrimitive'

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
    const lv = computePrevDayLevels(bars, 0, 570)   // (its first row is the session's first minute)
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
    const lv = computePrevDayLevels([...prev, ...cur], 0, 570)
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

// ── ⛔ (2026-12-30) ONLY A WHOLE SESSION HAS A HIGH, A LOW AND A CLOSE ─────────────────────────────────────────────────
//   W1 whatever row the page begins at, the levels are the whole history's or none: never another price. Seeded: regular and extended
//      hours, the 24-hour view, a thin name whose sessions begin at any minute. (Red before: a cut session gave its own.)
//   W2 what proves a session whole, one at a time, each with its control
//   W3 the 24-hour view: the overnight rows before 04:00 prove it as an older row does; the levels still leave them out
//   W4 the chart's lines: 'open' draws nothing, a settled history or a render brings them, a drawn line is never moved by either
describe('only a whole session has levels', () => {
  const D = 20500
  const at = (d, min, p = 100) => ({ t: (D + d) * 86400 + min * 60, o: p, h: p + 1, l: p - 1, c: p })
  const session = (d, from, to, step = 1, price = (m) => 100 + (m % 37) / 10) => { const out = []; for (let m = from; m < to; m += step) out.push(at(d, m, price(m))); return out }

  it('W1 every possible page of a history: the same levels as the whole of it, or none', () => {
    let s = 7
    const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
    let some = 0, none = 0
    for (const [openMin, from, to, shift, thin] of [[570, 570, 960, 0, 0], [240, 240, 1200, 0, 0], [240, 240, 1200, 0, 0.6], [570, 570, 960, 0, 0.4], [240, 240, 1200, 4 * 3600, 0.3]]) {
      const all = []
      for (let d = 0; d < 4; d++) {
        if (shift && d) all.push(...session(d, 0, 240, 10))   // (the overnight rows after midnight)
        all.push(...session(d, from, d === 3 ? from + 200 : to, 5).filter(() => rnd() >= thin).map((b) => ({ ...b, h: b.h + Math.round(rnd() * 9), l: b.l - Math.round(rnd() * 9) })))
        if (shift && d < 3) all.push(...session(d, 1200, 1440, 10))
      }
      const want = computePrevDayLevels(all, shift, openMin)
      expect(want, 'NON-VACUITY: the whole history has them').not.toBe(null)
      for (let k = 0; k < all.length - 1; k++) {
        const got = computePrevDayLevels(all.slice(k), shift, openMin)
        if (got) { expect(got, `the page from row ${k}`).toEqual(want); some++ } else none++
      }
    }
    expect(some).toBeGreaterThan(100)
    expect(none).toBeGreaterThan(100)
  })

  it('W2 an older row, the first minute, or the word that nothing is older; and nothing else', () => {
    const today = session(1, 240, 300)
    const cut = [...session(0, 700, 1200), ...today]
    expect(computePrevDayLevels(cut, 0, 240)).toBe(null)
    expect(computePrevDayLevels([at(-1, 1199), ...cut], 0, 240)?.high.price, 'a row before the session').toBeCloseTo(104.6)
    expect(computePrevDayLevels(cut, 0, 240, true)?.close.startTime, 'nothing older exists').toBe(at(0, 1199).t)
    const full = [...session(0, 240, 1200), ...today]
    expect(computePrevDayLevels(full, 0, 240), 'a page of exactly the session: 04:00 is its first row').not.toBe(null)
    expect(computePrevDayLevels(full.slice(1), 0, 240), '04:01 is not').toBe(null)
    expect(computePrevDayLevels(full.slice(330), 0, 570), '09:30 in regular hours').not.toBe(null)
    expect(computePrevDayLevels(full.slice(330), 0, 240), '...is not in the extended view').toBe(null)
    expect(computePrevDayLevels(full.slice(331), 0, 570)).toBe(null)
    expect(computePrevDayLevels(today, 0, 240, true), 'a listing on its first day has none').toBe(null)
    expect([prevDayOpenMin({}), prevDayOpenMin({ extended: true }), prevDayOpenMin({ extended: true, aroundTheClock: true }), prevDayOpenMin({ aroundTheClock: true })]).toEqual([570, 240, 0, 0])
  })

  it('W3 the 24-hour view', () => {
    const shift = 4 * 3600
    const today = session(1, 240, 300)
    const day = session(0, 240, 1200)
    expect(computePrevDayLevels([...day, ...session(0, 1200, 1440, 60, () => 500), ...today], shift, 240)?.high.price).toBeCloseTo(104.6)
    expect(computePrevDayLevels([...day.slice(1), ...today], shift, 240)).toBe(null)
    const thin = [at(0, 200, 500), ...day.slice(55), ...today]   // (a row at 03:20: the store's rows begin before it)
    expect(computePrevDayLevels(thin, shift, 240)?.high.price).toBeCloseTo(104.6)
  })

  const CFG = { high: { enabled: true, color: '#fff' }, low: { enabled: true, color: '#fff' }, close: { enabled: true, color: '#fff' } }
  /** What the primitive draws: the y of each line (price as the coordinate). */
  const drawn = (ctl) => {
    const ys = []
    const ctx = { save() {}, restore() {}, beginPath() {}, setLineDash() {}, moveTo: (x, y) => ys.push(y), lineTo() {}, stroke() {} }
    ctl.primitive.attached({ chart: { timeScale: () => ({ timeToCoordinate: (t) => (t - D * 86400) / 100 }) }, series: { priceToCoordinate: (p) => p * 100, dataByIndex: () => null }, requestUpdate: () => {} })
    ctl.primitive.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (f) => f({ context: ctx, mediaSize: { width: 1000 } }) })
    return ys
  }
  it('W4 one chart\'s lines: none while open, and they come once', () => {
    const cut = [...session(0, 700, 1200), ...session(1, 240, 300)]
    let whole = false, told = null, stopped = 0, asked = 0
    const src = (over = {}) => ({ id: 'AAA|1|true', bars: () => cut, dayShift: 0, openMin: 240, whole: () => { asked++; return whole }, watch: (cb) => { told = cb; return () => { stopped++ } }, ...over })
    const ctl = createPrevDayLines()
    expect(ctl.stands(), 'no pass yet: nothing is wanted').toBe(true)
    ctl.draw(CFG, src())
    expect([ctl.state(), ctl.stands(), drawn(ctl)]).toEqual(['open', false, []])
    told()                                             // the history settled, and it is still not whole
    ctl.recheck(src())
    expect([ctl.state(), drawn(ctl), stopped]).toEqual(['open', [], 0])
    whole = true
    ctl.recheck(src({ id: 'BBB|1|true' }))              // another chart's rows say nothing about these
    expect(ctl.state()).toBe('open')
    told()
    expect([ctl.state(), ctl.stands(), stopped]).toEqual(['whole', true, 1])
    const ys = drawn(ctl)
    expect(ys).toHaveLength(3)
    whole = false                                      // the store takes its word back: a hidden chart's picture stands no more
    expect(ctl.stands()).toBe(false)
    ctl.recheck(src())
    expect(drawn(ctl), 'a drawn line stays').toEqual(ys)

    asked = 0; told = null
    ctl.draw(CFG, src({ bars: () => [at(-1, 1199), ...cut] }))
    expect([ctl.state(), ctl.stands(), asked, told]).toEqual(['rows', true, 0, null])   // the rows prove it: the store is not asked
    ctl.draw(null, src())
    expect([ctl.state(), ctl.stands(), drawn(ctl)]).toEqual([null, true, []])

    ctl.draw(CFG, src())
    stopped = 0
    ctl.draw(CFG, src())                               // the next pass watches anew, once
    expect(stopped).toBe(1)
    ctl.rest(); ctl.rest()
    expect(stopped).toBe(2)
    whole = true
    ctl.recheck(src())                                 // a render brings them without the settle
    expect(ctl.state()).toBe('whole')
    ctl.draw(CFG, src({ whole: () => { throw new Error('no store') }, watch: () => { throw new Error('no store') } }))
    expect(ctl.state(), 'a store that cannot say: no line').toBe('open')
  })
  it('W5 who asks when the lines came is told once, of these rows alone', () => {
    const cut = [...session(0, 700, 1200), ...session(1, 240, 300)], full = [at(-1, 1199), ...cut]
    let rows = cut, whole = false, n = 0
    const src = (id = 'AAA') => ({ id, bars: () => rows, dayShift: 0, openMin: 240, whole: () => whole })
    const ctl = createPrevDayLines()
    expect(ctl.late(() => n++), 'nothing is wanted').toBe(false)
    ctl.draw(CFG, src())
    expect(ctl.late(() => n++)).toBe(true)
    ctl.draw(CFG, src())
    expect(n, 'a pass that brings none').toBe(0)
    rows = full
    ctl.draw(CFG, src()); ctl.draw(CFG, src())
    expect(n).toBe(1)
    expect(ctl.late(() => n++), 'they are there').toBe(false)
    rows = cut
    ctl.draw(CFG, src()); ctl.late(() => n++)
    whole = true; ctl.recheck(src())
    expect(n, 'by the word of the store too').toBe(2)
    whole = false
    ctl.draw(CFG, src()); ctl.late(() => n++)
    rows = full
    ctl.draw(CFG, src('BBB'))
    expect(n, 'another chart\'s lines').toBe(2)
    rows = cut
    ctl.draw(CFG, src()); ctl.late(() => n++)
    ctl.draw(null, src())
    rows = full
    ctl.draw(CFG, src())
    expect(n, 'they were turned off meanwhile').toBe(2)
  })
})
