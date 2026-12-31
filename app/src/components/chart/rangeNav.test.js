// rangeNav.js: a range press lands on the span asked or holds while its history loads, and a newer press always wins
// (the speed rig's range pass, run 46215464324: 5Y pending on a young listing, Origin ignored, then 5Y's stall timer laid
// a five-year frame over the member's later 1Y).
import { test, expect } from 'vitest'
import { rangePressPlan, stallStillOurs, wholeAsDrawn, intradayDeepLoaded, wholeProof, landsUnproven, rangeFrame, lockWidthOk } from './rangeNav'
import { lastCandlePos } from './rightMargin'
import { MIN_BAR_SPACING } from './zoomOutLimit'

const DAY = 86400000
const young = { firstMs: 1000 * DAY, fetchDepth: 600, fullTarget: 12500 }   // 910 bars: the listing is ~3.6 years back

test('history proved whole: a range reaching past the listing frames NOW (blank before it), never "loads again"', () => {
  expect(rangePressPlan({ val: 60, cutoffMs: 0, historyComplete: true, ...young })).toEqual({ action: 'frame', supersede: false })
})

test('CONTROL: history not proved whole and not at full depth: the press loads first (and holds the pill)', () => {
  expect(rangePressPlan({ val: 60, cutoffMs: 0, historyComplete: false, ...young }).action).toBe('load')
})

test('a range inside the loaded bars frames at once', () => {
  expect(rangePressPlan({ val: 12, cutoffMs: 2000 * DAY, ...young }).action).toBe('frame')
})

test('a NEWER press supersedes the pending one; only a repeat of the same pending press is ignored', () => {
  const pending5Y = { kind: 'range', target: 60 }
  expect(rangePressPlan({ val: 12, pending: pending5Y, cutoffMs: 2000 * DAY, ...young })).toEqual({ action: 'frame', supersede: true })
  expect(rangePressPlan({ val: 'origin', pending: pending5Y, ...young })).toEqual({ action: 'load', supersede: true })
  expect(rangePressPlan({ val: 60, pending: pending5Y, cutoffMs: 0, ...young })).toEqual({ action: 'repeat', supersede: false })
  expect(rangePressPlan({ val: 'origin', pending: { kind: 'origin' }, ...young }).action).toBe('repeat')
  expect(rangePressPlan({ val: 6, pending: { kind: 'date', target: '2016-06-14' }, cutoffMs: 2000 * DAY, ...young }).supersede).toBe(true)
})

test('Origin frames at once when history is whole or the deep rows are here; else it loads', () => {
  expect(rangePressPlan({ val: 'origin', historyComplete: true, ...young }).action).toBe('frame')
  expect(rangePressPlan({ val: 'origin', deepLoaded: true, ...young }).action).toBe('frame')
  expect(rangePressPlan({ val: 'origin', ...young }).action).toBe('load')
})

test('intraday never loads for a range (a 30,000-bar pull for an ordinary press): it frames', () => {
  expect(rangePressPlan({ val: 3, cutoffMs: 0, intraday: true, ...young }).action).toBe('frame')
})

// (2026-12-10, the ticker sweep: Origin on an intraday chart waited for its 6 s stall timer, for rows nobody asked)
test('intraday on the bar store: never by its rows alone (only the proof frames at once); the legacy source keeps its rule', () => {
  expect(intradayDeepLoaded({ store: true, rows: 900, barCount: 32000, fullTarget: 32000 })).toBe(false)
  expect(rangePressPlan({ val: 'origin', intraday: true, historyComplete: true }).action, 'proved whole').toBe('frame')
  expect(rangePressPlan({ val: 'origin', intraday: true }).action).toBe('load')
  expect(intradayDeepLoaded({ store: false, rows: 900, barCount: 600, fullTarget: 32000 })).toBe(false)
  expect(intradayDeepLoaded({ store: false, rows: 900, barCount: 32000, fullTarget: 32000 })).toBe(true)
  expect(intradayDeepLoaded({ store: false, rows: 900, barCount: 32000, fullTarget: 32000, validating: true })).toBe(false)
})

// (2026-12-23) 1Y on a 1-minute coin blanked the chart. `onAxis` is lightweight-charts' own clamp (setVisibleRange): the
// spacing is held at the floor, the right edge kept, and the left edge moves in.
const onAxis = ({ from, to }, px) => ({ from: Math.max(from, to - px / MIN_BAR_SPACING), to })
const YEAR_1M = 525600

test('a year of 1-minute bars frames the newest candle at its usual margin, on every plot width', () => {
  for (const px of [320, 700, 1000, 2400]) {
    for (const lastIdx of [899, 5999, 40000]) {
      const f = rangeFrame({ lastIdx, windowBars: YEAR_1M, plotWidthPx: px })
      const v = onAxis(f, px)
      expect(v, `${px}px ${lastIdx}`).toEqual(f)                       // the library has nothing left to clamp
      expect((lastIdx - v.from) / (v.to - v.from)).toBeCloseTo(lastCandlePos(px), 6)
      expect(v.from).toBeGreaterThanOrEqual(-1e-6)                     // only bars the chart holds: no blank left half
    }
  }
})

test("CONTROL: the old frame for the same press leaves every candle off the axis", () => {
  const px = 1000, lastIdx = 5999, from = lastIdx - YEAR_1M
  const v = onAxis({ from, to: from + YEAR_1M / lastCandlePos(px) }, px)
  expect(v.from).toBeGreaterThan(lastIdx)
})

test('a span the axis holds is framed exactly as before, the blank before a young listing included', () => {
  for (const windowBars of [63, 252, 1260]) {
    for (const lastIdx of [100, 5000]) {
      const from = lastIdx - windowBars
      expect(rangeFrame({ lastIdx, windowBars, plotWidthPx: 1000 })).toEqual({ from, to: from + windowBars / lastCandlePos(1000) })
      expect(rangeFrame({ lastIdx, windowBars, plotWidthPx: 1000, gapBars: 12 })).toEqual({ from, to: lastIdx + 12 })
    }
  }
})

test("the member's own right gap is kept when the span is cut to the axis", () => {
  const f = rangeFrame({ lastIdx: 40000, windowBars: YEAR_1M, plotWidthPx: 1000, gapBars: 20 })
  expect(f.to).toBe(40020)
  expect(onAxis(f, 1000)).toEqual(f)
})

test('a saved view no axis can have held is not restored; a real one is', () => {
  expect(lockWidthOk(YEAR_1M / 0.95)).toBe(false)
  expect(lockWidthOk(24000)).toBe(true)
  expect(lockWidthOk(0)).toBe(false)
  expect(lockWidthOk(undefined)).toBe(false)
})

test('a stall timer applies only the press that is still pending', () => {
  const a = { kind: 'range', target: 60 }
  expect(stallStillOurs(a, a)).toBe(true)
  expect(stallStillOurs({ kind: 'range', target: 12 }, a)).toBe(false)   // a newer press replaced it
  expect(stallStillOurs(null, a)).toBe(false)                            // superseded and framed
})

// THE WIRING (StockChart.jsx): the decisions above are the ones the chart takes. Read from the source because the chart's
// range path needs a whole board to drive; dailyFirstPaintAcceptance / dailyDeepHistoryClock drive the clicks end to end.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const SRC = readFileSync(join(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
const body = (name) => { const i = SRC.indexOf(`const ${name} = (`); return i < 0 ? '' : SRC.slice(i, SRC.indexOf('\n  }\n', i)) }

test('wiring: a press is planned by rangePressPlan, and a superseded pending press is dropped before anything else', () => {
  const ar = body('applyRange')
  expect(ar).toMatch(/rangePressPlan\(\{ val, pending: pendingNavRef\.current/)
  expect(ar).toMatch(/if \(_plan\.action === 'repeat'\) return/)
  expect(ar).toMatch(/if \(_plan\.supersede\) \{ pendingNavRef\.current = null/)
  expect(ar).toMatch(/_plan && _plan\.action === 'load'\) \{\s*\n\s*startNavLoad\(\{ kind: 'range'/)
  // (2026-12-19) the store's proof is any of its proofs (rangeNav.wholeProof), read by _storeWholeNow
  expect(ar).toMatch(/if \(_storeWholeNow\(\)\) \{/)
  expect(body('_storeWholeNow')).toMatch(/wholeProof\(\{ complete: storeHistoryComplete\(sym, resolvedTf/)
  expect(ar).toMatch(/_complete = wholeAsDrawn\(\{ storeComplete: true, storeFirstMs: .*chartFirstMs: _first \}\)/)
})

test('wiring: the stall timer applies only its own press; the landing applies the pending press as itself', () => {
  expect(body('startNavLoad')).toMatch(/if \(stallStillOurs\(pendingNavRef\.current, nav\)\)/)
  expect(body('applyPendingNav')).toMatch(/applyRange\(nav\.target, true\)/)
})

// (review of #3168) the store's proof counts only when the chart draws the store's first row
test("whole as drawn: the store proved it AND the chart first row is the store first row; else not proved", () => {
  expect(wholeAsDrawn({ storeComplete: true, storeFirstMs: 5, chartFirstMs: 5 })).toBe(true)
  expect(wholeAsDrawn({ storeComplete: true, storeFirstMs: 5, chartFirstMs: 9 })).toBe(false)   // the chart drew fewer rows
  expect(wholeAsDrawn({ storeComplete: false, storeFirstMs: 5, chartFirstMs: 5 })).toBe(false)
  expect(wholeAsDrawn({ storeComplete: true, storeFirstMs: NaN, chartFirstMs: 5 })).toBe(false) // no store row to compare
})

test('(2026-12-19) whole by ANY of the store\'s proofs: a sealed join, the server\'s stated series start, or a device copy of the whole series', () => {
  expect(wholeProof({ complete: true })).toBe(true)
  expect(wholeProof({ wholeSeries: true })).toBe(true)
  expect(wholeProof({ deviceWhole: true })).toBe(true)
  expect(wholeProof({ settled: true })).toBe(true)   // (2026-12-31) the deep history settled with nothing older to join
  // CONTROL: none of them, or an unknown, is no proof
  expect(wholeProof({})).toBe(false)
  expect(wholeProof({ complete: 1, wholeSeries: 'yes', deviceWhole: null, settled: 1 })).toBe(false)
})

test('(review of #7029) a waiting press with no proof: framed on rows that grew or a read that ended, but not while older rows are to come', () => {
  expect(landsUnproven({ grew: true })).toBe(true)
  expect(landsUnproven({ sawRead: true })).toBe(true)
  expect(landsUnproven({})).toBe(false)
  // older rows still to come: the read that ended was not the history's; rows that grew serve a range or a date, never Origin
  expect(landsUnproven({ sawRead: true, coming: true })).toBe(false)
  expect(landsUnproven({ grew: true, coming: true })).toBe(true)
  expect(landsUnproven({ grew: true, sawRead: true, coming: true, origin: true })).toBe(false)
  expect(landsUnproven({ sawRead: true, origin: true })).toBe(true)
})

test('the chart frames a range press and reads a saved view through them', () => {
  const src = readFileSync('src/components/StockChart.jsx', 'utf8')
  const press = src.slice(src.indexOf('const applyRange = (val, fromPending = false)'), src.indexOf('appliedRangeRef.current = { val, from, to }'))
  // (2026-12-26) by the one routine its preparation reads too (StockChart rangeFrameFor, rangePrepare.wiring.test.js)
  expect(press).toMatch(/const _f = rangeFrameFor\(val, _bars\)/)
  expect(body('rangeFrameFor')).toMatch(/return rangeFrame\(\{ lastIdx, windowBars,/)
  expect(src).toMatch(/const hOK = typeof v\?\.anchorFrac === 'number' && lockWidthOk\(v\?\.width\)/)
})
