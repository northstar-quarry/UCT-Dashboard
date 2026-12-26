// ⭐⭐ (2026-12-17, dev asks K019, K020) the price chart fits what a script draws near price, and only that
import { describe, it, expect } from 'vitest'
import { drawingsRangeNearPrice, candlesInView, NEAR_PRICE_REACH, NEAR_PRICE_TOUCH } from './drawingAnchor.js'

// candles in view run 100 to 150: a drawing that comes within 5 of them counts, up to 75 and 175
const candles = { min: 100, max: 150 }
const near = (state, from = 0, to = 100) => drawingsRangeNearPrice(state, from, to, candles)

describe('the part of a script\'s drawings the price scale makes room for', () => {
  it('⭐⭐ THE CASE: a channel line that ends above the highest candle is in the range', () => {
    expect(near({ lines: [{ bx1: 10, y1: 105, bx2: 90, y2: 126 }] })).toEqual({ min: 105, max: 126 })
  })
  it('a line is cut to the bars in view: its far anchor moves nothing', () => {
    // from bar -400 at 20 to bar 50 at 110: in view (0..100) it runs from 100 to 110
    const r = near({ lines: [{ bx1: -400, y1: 20, bx2: 50, y2: 110 }] })
    expect(r.min).toBeCloseTo(100, 6)
    expect(r.max).toBe(110)
  })
  it('a line carried past the newest bar counts up to the right edge of the view', () => {
    // bars 0..99 loaded, the view runs to 104: a line to bar 120 at 140 is read at bar 104
    const r = near({ lines: [{ bx1: 80, y1: 110, bx2: 120, y2: 140 }] }, 0, 104)
    expect(r.max).toBeCloseTo(110 + (24 * 30) / 40, 6)     // 128
  })
  it('⛔ a level far from price does not count at all, so the candles are never squashed', () => {
    expect(near({ lines: [{ bx1: 0, y1: 200, bx2: 99, y2: 200 }] })).toBeNull()
    expect(near({ boxes: [{ bleft: 10, bright: 20, top: 60, bottom: 50 }] })).toBeNull()
    expect(near({ labels: [{ bx: 50, y: 400 }] })).toBeNull()
  })
  it('a line that leaves the band on its way counts up to the band\'s edge', () => {
    const r = near({ lines: [{ bx1: 0, y1: 110, bx2: 100, y2: 300 }] })
    expect(r).toEqual({ min: 110, max: candles.max + (candles.max - candles.min) * NEAR_PRICE_REACH })
  })
  it('an extended line is read across the whole view', () => {
    const r = near({ lines: [{ bx1: 40, y1: 110, bx2: 60, y2: 112, extend: 'right' }] })
    expect(r.max).toBeCloseTo(116, 6)                        // bar 100: 110 + 60 * 0.1
    expect(r.min).toBe(110)
  })
  it('boxes, labels and paths in view count; out of view they do not', () => {
    expect(near({ boxes: [{ bleft: 10, bright: 20, top: 125, bottom: 95 }] })).toEqual({ min: 95, max: 125 })
    expect(near({ boxes: [{ bleft: 200, bright: 220, top: 125, bottom: 95 }] })).toBeNull()
    expect(near({ labels: [{ bx: 50, y: 124 }, { bx: 500, y: 128 }] })).toEqual({ min: 124, max: 124 })
    expect(near({ polylines: [{ points: [{ bx: 90, y: 104 }, { bx: 99, y: 123 }, { bx: 110, y: 96 }] }] }, 0, 104)).toEqual({ min: 104, max: 123 })
  })
  it('what stands on another chart\'s price (overlay), and a drawing with no bar position, are left out', () => {
    expect(near({ lines: [{ bx1: 10, y1: 105, bx2: 90, y2: 126, overlay: true }] })).toBeNull()
    expect(near({ lines: [{ x1: 1, y1: 105, x2: 2, y2: 126 }] })).toBeNull()
  })
  it('nothing to say without candles in view', () => {
    expect(drawingsRangeNearPrice({ lines: [{ bx1: 10, y1: 105, bx2: 90, y2: 126 }] }, 0, 100, null)).toBeNull()
    expect(drawingsRangeNearPrice({ lines: [{ bx1: 10, y1: 105, bx2: 90, y2: 126 }] }, 0, 100, { min: 5, max: 5 })).toBeNull()
  })
})

describe('the candles in view', () => {
  const bars = Array.from({ length: 10 }, (_, i) => ({ t: i, o: 10, h: 10 + i, l: 9 - i, c: 10 }))
  it('reads the lows and highs of the bars between two positions, fractions and overshoot included', () => {
    expect(candlesInView(bars, 2.4, 5.2)).toEqual({ min: 9 - 6, max: 10 + 6 })
    expect(candlesInView(bars, -5, 400)).toEqual({ min: 0, max: 19 })
    expect(candlesInView([], 0, 5)).toBeNull()
  })
})

describe('a drawing must come close to price to count (2026-12-17, K012 and K020)', () => {
  const c = { min: 260, max: 370 }                    // a tenth of the range is 11, half is 55
  it('⭐⭐ THE CASE: old zones 40% below price do not count; one just under the candles does', () => {
    const r = drawingsRangeNearPrice({ boxes: [{ bleft: 10, bright: 90, top: 215, bottom: 205 }, { bleft: 10, bright: 90, top: 250, bottom: 244 }] }, 0, 100, c)
    expect(r).toEqual({ min: 244, max: 250 })
  })
  it('a steep channel that starts at the candles carries the scale up to half their range', () => {
    const r = drawingsRangeNearPrice({ lines: [{ bx1: 60, y1: 360, bx2: 100, y2: 440 }] }, 0, 100, c)
    expect(r).toEqual({ min: 360, max: 370 + 55 })
    expect([NEAR_PRICE_REACH, NEAR_PRICE_TOUCH]).toEqual([0.5, 0.1])
  })
  it('⛔ CONTROL: a line that stays 30% above the candles for its whole length does not count', () => {
    expect(drawingsRangeNearPrice({ lines: [{ bx1: 10, y1: 403, bx2: 90, y2: 410 }] }, 0, 100, c)).toBeNull()
  })
})

// (2026-12-19) the lines a script plots on the price chart, near price
describe('a Pine script\'s level within 3% of price (2026-12-25, member census)', () => {
  const c = { min: 495, max: 504 }                    // a tenth of the range is 0.9 points; 3% of price is 15
  const at = (state) => drawingsRangeNearPrice(state, 0, 100, c)
  it('⭐⭐ THE CASE: a horizontal line and a label 2.5% under price are on the scale, at their own value', () => {
    expect(at({ lines: [{ bx1: 0, y1: 482.5, bx2: 100, y2: 482.5 }] })).toEqual({ min: 482.5, max: 482.5 })
    expect(at({ labels: [{ bx: 50, y: 516 }] })).toEqual({ min: 516, max: 516 })
  })
  it('CONTROL: beyond 3%, slanted, a zone, or a flat stretch of a path: the near-price rule as it was', () => {
    expect(at({ lines: [{ bx1: 0, y1: 479, bx2: 100, y2: 479 }] })).toBeNull()
    expect(at({ lines: [{ bx1: 0, y1: 482, bx2: 100, y2: 483 }] })).toBeNull()
    expect(at({ boxes: [{ bleft: 0, bright: 90, top: 483, bottom: 482 }] })).toBeNull()
    expect(at({ polylines: [{ points: [{ bx: 0, y: 483 }, { bx: 50, y: 483 }, { bx: 90, y: 470 }] }] })).toBeNull()
  })
})

describe('linesRangeNearPrice', () => {
  it('⭐ (2026-12-20, HL1220 multi_timeframe-D005) on a 5-minute view, yesterday\'s S1 2.5% under price is near', async () => {
    const { linesRangeNearPrice } = await import('./drawingAnchor.js')
    const intraday = { min: 636, max: 645 }               // ~9 points in view: S1 is 1.8 of those ranges below
    const s1 = Array.from({ length: 101 }, (_, i) => (i < 60 ? 621.2 : 623.7))   // flat, one daily step
    expect(linesRangeNearPrice([s1], 0, 100, intraday)).toEqual({ min: 621.2, max: 623.7 })
    // ⛔ CONTROL: 5% and 30% under price are still far on the same view
    expect(linesRangeNearPrice([Array(101).fill(607)], 0, 100, intraday)).toBeNull()
    expect(linesRangeNearPrice([Array(101).fill(450)], 0, 100, intraday)).toBeNull()
  })
  const c = { min: 100, max: 200 }                       // reach is half the range: the band is 50..250
  const col = (v, n = 101) => Array.from({ length: n }, () => v)
  it('a level a little outside the candles widens the scale to itself', async () => {
    const { linesRangeNearPrice } = await import('./drawingAnchor.js')
    expect(linesRangeNearPrice([col(215), col(92)], 0, 100, c)).toEqual({ min: 92, max: 215 })
  })
  it('a line that leaves the band anywhere in view counts for nothing, and the others still count', async () => {
    const { linesRangeNearPrice } = await import('./drawingAnchor.js')
    const plunges = col(180); plunges[50] = 20
    expect(linesRangeNearPrice([plunges], 0, 100, c)).toBeNull()
    expect(linesRangeNearPrice([plunges, col(210)], 0, 100, c)).toEqual({ min: 210, max: 210 })
    expect(linesRangeNearPrice([col(400)], 0, 100, c)).toBeNull()
  })
  it('THE OWNER\'S CLOUD: a band that rides with price counts out to the candles\' whole range, never past it', async () => {
    const { linesRangeNearPrice } = await import('./drawingAnchor.js')
    // a 13 ATR line 0.8 of the range above the candles, moving a little each bar (the AAPL picture: 70 above a range of 90)
    const band = Array.from({ length: 101 }, (_, i) => 270 + 10 * Math.sin(i / 8))
    expect(linesRangeNearPrice([band, col(150)], 0, 100, c)).toEqual({ min: 150, max: Math.max(...band) })
    // the same band just past the whole range does not count
    expect(linesRangeNearPrice([band.map((v) => v + 40)], 0, 100, c)).toBeNull()
    // a line out there that JUMPS (a step of 30 on a range of 100) is no band: the half-range rule decides alone
    const jumps = col(260); jumps[50] = 290
    expect(linesRangeNearPrice([jumps], 0, 100, c)).toBeNull()
  })
  it('only the bars in view count, blanks are skipped, and nothing to read is null', async () => {
    const { linesRangeNearPrice, rangesTogether } = await import('./drawingAnchor.js')
    const far = col(220); far[5] = 900; far[60] = NaN
    expect(linesRangeNearPrice([far], 40, 100, c)).toEqual({ min: 220, max: 220 })
    expect(linesRangeNearPrice([col(NaN)], 0, 100, c)).toBeNull()
    expect(linesRangeNearPrice([], 0, 100, c)).toBeNull()
    expect(linesRangeNearPrice([col(150)], 0, 100, null)).toBeNull()
    expect(rangesTogether({ min: 1, max: 2 }, { min: 0, max: 1.5 })).toEqual({ min: 0, max: 2 })
    expect(rangesTogether(null, { min: 0, max: 1 })).toEqual({ min: 0, max: 1 })
    expect(rangesTogether(null, null)).toBeNull()
  })
})

describe('whose lines join the near-price fit (2026-12-19, plan C1: one policy for every created indicator)', () => {
  it('⭐⭐ THE CASE: a Pine script joins, as a JavaScript script does', async () => {
    const { fitsLinesNearPrice } = await import('./drawingAnchor.js')
    expect(fitsLinesNearPrice({ compute: { kind: 'runtime' } })).toBe(true)
    expect(fitsLinesNearPrice({ compute: { kind: 'script' } })).toBe(true)
  })
  it('⛔ CONTROL: a built-in, a formula and nothing at all keep their own place on the scale', async () => {
    const { fitsLinesNearPrice } = await import('./drawingAnchor.js')
    for (const kind of ['native', 'ast', 'server', undefined]) expect(fitsLinesNearPrice({ compute: { kind } })).toBe(false)
    expect(fitsLinesNearPrice(null)).toBe(false)
  })
})

// ⭐⭐ (2026-12-20, owner's ruling) a pasted Deepvue indicator fits every line it draws, as Deepvue does: AMD 5m, the ATR%
// cloud's 7X..13X levels near 690..800 while the candles sat near 215, and Deepvue's scale ran 420 to 820
describe('a Deepvue port fits every line it draws', () => {
  const PORT = 'var __dvH = { name: "x" };\nglobalThis.__dvDef = { compute: (bar) => ({}) };\nindicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));'
  const UCT = "indicator({ name: 'x', compute(bar) { return {} } })"
  const cloud = () => Array.from({ length: 100 }, (_, i) => 690 + i * 0.01)
  const candles5m = { min: 212, max: 218 }

  it('⭐⭐ THE CASE: the cloud far above the candles is in the range for a port', async () => {
    const { linesRangeNearPrice, fitsWholeLines, NEAR_PRICE_REACH: reach } = await import('./drawingAnchor.js')
    const def = { compute: { kind: 'script', source: PORT } }
    expect(fitsWholeLines(def)).toBe(true)
    const r = linesRangeNearPrice([cloud()], 0, 99, candles5m, reach, { whole: fitsWholeLines(def) })
    expect(r.min).toBeCloseTo(690, 6)
    expect(r.max).toBeCloseTo(690.99, 6)
  })

  it('⛔ CONTROL: the same cloud from any other script keeps the near-price rule (counts for nothing)', async () => {
    const { linesRangeNearPrice, fitsWholeLines, NEAR_PRICE_REACH: reach } = await import('./drawingAnchor.js')
    for (const def of [{ compute: { kind: 'script', source: UCT } }, { compute: { kind: 'runtime', source: PORT } },
      { compute: { kind: 'script' } }, { compute: { kind: 'native' } }, null]) {
      expect(fitsWholeLines(def)).toBe(false)
      expect(linesRangeNearPrice([cloud()], 0, 99, candles5m, reach, { whole: fitsWholeLines(def) })).toBeNull()
    }
    expect(linesRangeNearPrice([cloud()], 0, 99, candles5m)).toBeNull()       // the default is the near-price rule
  })

  it('a port\'s lines still count only the bars in view, and blanks are skipped', async () => {
    const { linesRangeNearPrice, NEAR_PRICE_REACH: reach } = await import('./drawingAnchor.js')
    const col = cloud()
    col[50] = 2000
    col[10] = NaN
    expect(linesRangeNearPrice([col], 0, 40, candles5m, reach, { whole: true }).max).toBeCloseTo(690.40, 6)
  })
})

describe('the binder hands the port\'s fit to the price scale', () => {
  it('each script\'s price fit carries fitsWholeLines(def) into linesRangeNearPrice', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/chart/engine/binder.js'), 'utf8')
    expect(src).toMatch(/a\.whole = fitsWholeLines\(def\)/)
    expect(src).toMatch(/linesRangeNearPrice\(cols, view\.from, view\.to, candles, NEAR_PRICE_REACH, \{ whole: a\.whole === true \}\)/)
  })
})
