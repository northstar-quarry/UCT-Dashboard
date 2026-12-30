// (2026-12-28) rangeNav.rangeAlreadyWidest: does a range press ask for the very frame on screen because the chart can show
// no more? The frames are rangeNav.rangeFrame's own.
import { expect, test } from 'vitest'
import { rangeAlreadyWidest, rangeFrame } from './rangeNav'

const PX = 600   // the axis holds about 5,700 candles beside its right margin
const f = (windowBars, lastIdx = 11699, gapBars = null) => rangeFrame({ lastIdx, windowBars, plotWidthPx: PX, gapBars })
const ask = (frame, view, lastIdx = 11699, gapBars = null, whole = false) => rangeAlreadyWidest({ frame, view, lastIdx, plotWidthPx: PX, gapBars, whole })

test('N1 the axis full, and already on screen: yes, with the usual margin and with the member gap', () => {
  expect(ask(f(19656), f(19656 * 5))).toBe(true)
  expect(ask(f(19656, 11699, 12), f(19656 * 5, 11699, 12), 11699, 12)).toBe(true)
})
// (review of #6660) a 5m chart a second after a ticker click: 1,050 rows held, the axis room for ~5,700. 1Y and 5Y frame the
// same rows now, and thousands more once the backfill lands: not the widest. It is only when nothing older can come.
test('N2 every bar held already on screen, the axis not full: no, unless the history is proved whole and drawn', () => {
  for (const last of [1049, 4000]) {
    const now = f(19656 * 5, last)
    expect(ask(f(19656, last), now, last), `${last + 1} rows, history not proved whole`).toBe(false)
    expect(ask(f(19656, last), now, last, null, undefined)).toBe(false)
    expect(ask(f(19656, last), now, last, null, true), `${last + 1} rows, all there is`).toBe(true)
  }
  // non-vacuity: with the backfill's rows drawn the same press does widen
  const later = f(19656 * 5, 7049)
  expect(later.to - later.from).toBeGreaterThan(4 * (f(19656 * 5, 1049).to - f(19656 * 5, 1049).from))
})
test('N2b the axis full: yes, whatever is still to come (it can hold no more)', () => {
  expect(ask(f(19656), f(19656 * 5), 11699, null, false)).toBe(true)
})
test('N3 the view on screen is another one (narrower, or the same width at an older date): no', () => {
  expect(ask(f(19656), f(4914))).toBe(false)
  const at = f(19656)
  expect(ask(f(19656), { from: at.from - 3000, to: at.to - 3000 })).toBe(false)
})
test('N4 a span the axis holds, pressed twice: no (the button shows its own range)', () => {
  expect(ask(f(4914), f(4914))).toBe(false)
  // a young listing: five years asked, two held, blank on the left. It is the five-year view
  expect(ask(f(1260, 500), f(1260, 500), 500)).toBe(false)
})
test('N5 a move under one pixel is no move; two pixels are', () => {
  const at = f(19656)   // (0.1 px a candle)
  expect(ask(at, { from: at.from + 5, to: at.to + 5 })).toBe(true)
  expect(ask(at, { from: at.from + 20, to: at.to + 20 })).toBe(false)
})
test('N6 nothing measurable: no', () => {
  expect(rangeAlreadyWidest()).toBe(false)
  expect(ask(f(19656), null)).toBe(false)
  expect(rangeAlreadyWidest({ frame: f(19656), view: f(19656), lastIdx: 11699, plotWidthPx: 0 })).toBe(false)
})
