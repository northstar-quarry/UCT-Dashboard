// The double-buffered next row, the pure half (chart/doubleBuffer.js, 2026-11-27):
//   F1 THE FLIP RULE: a shadow is shown only when its chart REPORTED a pass of the very symbol, the front chart's
//      timeframe and session, the widget's settings, holding the bars the store gives that key NOW, with the two charts'
//      views alike and no replay; each mismatch is refused with its own reason (a stale flip is never shown)
//   F1b THE VIEWS: alike only at the same span and right edge with no range, lock, hand-set price scale or replay; the
//      shadow's mirror of the front's span
//   F2 the board's shadow budget: at most MAX_SHADOWS per board, a release frees one, boards are independent
//   F3 the switch: on by default; off on the touch tier, under the server's chart-speed kill, or with '0'
//   F4 the shadow's row: the first row the list names after the symbol (the direction of travel), none without a list
//   F5 (owner, 2026-11-27: instant scanning zoomed out and in change-date) THE VIEW MODE: a replay cutoff, a view lock
//      (a range, a pan or zoom), a replay view lock frame the switch, so the hidden chart is prepared in the SAME mode:
//      the same cutoff, the same locks, at the frame they give it, its history covering that frame; it flips then, and
//      refuses only what it cannot prove (another cutoff, another lock, a frame off, a lock past the newest bar, short rows)
//   F6 (owner, 2026-11-27) THE DATE THE MEMBER WENT TO (the date box's anchor): both charts carry it as a prop and frame
//      their own symbol at it; a flip needs the hidden chart drawn under the same anchor, at the frame it gives its own
//      rows, those rows holding the date; it is never mirrored
//   F7 (the cold-ticker measurement, 2026-11-28) a view lock only the front holds (its pan or zoom at the date) refuses
//      nothing while both charts share the anchor (the anchor frames the switch before any lock)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  flipDecision, viewParity, mirrorFrameFor, acquireShadow, shadowsHeld, MAX_SHADOWS, boardShadowCap, BOARD_SHADOWS_MAX, BOARD_SHADOWS_MIN_DEVICE_GB, BIG_BOARD_SHADOWS_MAX, BIG_BOARD_MIN_DEVICE_GB, reportsBigMemory, MAX_SHADOWS_MEASURE_KEY, __resetShadowCapForTests, doubleBufferOn, __setDoubleBufferForTests, DOUBLE_BUFFER_KEY,
  TOUCH_TIER_QUERY, nextShadowSym,
} from './doubleBuffer'
import * as nf from './neighborFrames'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressSamePictureForTests, __setPressSamePictureWideForTests } from './pressSwitch'

// (the rules by whole array alone: what chart/samePicture says after them is in its own tests)
__setPressSamePictureForTests(false); __setPressSamePictureWideForTests(false)

const settings = { a: 1 }
const bars = Object.freeze([1, 2, 3])
const want = { sym: 'BBB', tf: 'D', ext: false, settings, replay: false }
const report = { sym: 'BBB', tf: 'D', ext: false, bars, settings }
const now = () => bars
const ok = () => 'ok'

describe('F1 the flip rule (the shadow PROVES what it shows: review of #2922, F3)', () => {
  it("flips when the shadow reported the symbol, the front chart's timeframe and session, the settings, the bars of now, alike views", () => {
    expect(flipDecision(want, report, now, ok)).toEqual({ flip: true, why: 'flip' })
  })
  it.each([
    ['no-front', null, report],
    ['no-shadow', want, null],
    ['sym', want, { ...report, sym: 'CCC' }],
    ['tf', want, { ...report, tf: '60' }],
    ['tf', { ...want, tf: null }, report],
    ['session', want, { ...report, ext: true }],
    ['settings', want, { ...report, settings: { a: 1 } }],   // equal content, another object: the board hands both layers ONE
  ])('refuses %s', (why, w, r) => {
    expect(flipDecision(w, r, now, ok)).toEqual({ flip: false, why })
  })
  it("refuses a STALE shadow: its reported bars are not the store's now (moved on, none, a throw, never reported)", () => {
    expect(flipDecision(want, report, () => [...bars], ok)).toEqual({ flip: false, why: 'stale' })
    expect(flipDecision(want, report, () => null, ok)).toEqual({ flip: false, why: 'stale' })
    expect(flipDecision(want, report, () => { throw new Error('x') }, ok)).toEqual({ flip: false, why: 'stale' })
    expect(flipDecision(want, { ...report, bars: null }, () => null, ok)).toEqual({ flip: false, why: 'stale' })
  })
  it("refuses when the views differ (the reason is the view's), or cannot be read", () => {
    expect(flipDecision(want, report, now, () => 'view-zoom')).toEqual({ flip: false, why: 'view-zoom' })
    expect(flipDecision(want, report, now, () => { throw new Error('x') })).toEqual({ flip: false, why: 'view-unknown' })
  })
})

describe('F1b the views (review of #2922, F1; the typed-Enter dry run)', () => {
  // a frame pinned as the switch pins it on a 1000 px plot (gap 5 %): toRight = -(reserve + width x 0.05)
  const pinned = (width, reserve = 0, extra = {}) => {
    const toRight = -(reserve + width * 0.05)
    return { frame: { fromRight: toRight + width, toRight, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, ...extra }
  }
  it('alike: the same width, whatever the right edges (each chart pins its own symbol; the margin scales with the width)', () => {
    expect(viewParity(pinned(160), pinned(160))).toBe('ok')
    expect(viewParity(pinned(160), pinned(160, 1))).toBe('ok')                       // the hidden symbol's own reserve
    const panned = { ...pinned(160), frame: { fromRight: 400, toRight: 240, locked: false } }   // the front scrolled back
    expect(viewParity(panned, pinned(160))).toBe('ok')                               // the switch re-pins at present
  })
  it.each([
    ['view-zoom', pinned(80), pinned(160)],
    ['view-lock', { ...pinned(160), frame: { ...pinned(160).frame, locked: true, lock: { anchorFrac: 0.95, width: 160, tf: 'D' } } }, pinned(160)],
    ['view-price', pinned(160, 0, { priceAuto: false }), pinned(160)],
    ['replay', pinned(160, 0, { replay: { on: true } }), pinned(160)],
    ['view-unknown', null, pinned(160)],
    ['view-unknown', pinned(160), { frame: null }],
  ])('%s', (why, f, sh) => { expect(viewParity(f, sh, { tf: 'D' })).toBe(why) })
  it("a range button's read-back alone frames nothing (the switch reads the view lock the button wrote): alike", () => {
    expect(viewParity(pinned(160, 0, { activeRange: '1Y' }), pinned(160))).toBe('ok')
  })
  it("the mirror re-pins the hidden chart at the front's width, keeping its own reserve; then the views are alike", () => {
    expect(mirrorFrameFor(pinned(80), pinned(160))).toEqual({ fromRight: expect.closeTo(76, 6), toRight: expect.closeTo(-4, 6), activeRange: null, locked: false, lock: null, replayLock: null })
    expect(mirrorFrameFor(pinned(80), pinned(160, 1))).toEqual({ fromRight: expect.closeTo(75, 6), toRight: expect.closeTo(-5, 6), activeRange: null, locked: false, lock: null, replayLock: null })
    const noWidth = (m) => ({ ...m, plotWidthPx: null })
    expect(mirrorFrameFor(noWidth(pinned(80)), noWidth(pinned(160)))).toEqual({ fromRight: expect.closeTo(76, 6), toRight: expect.closeTo(-4, 6), activeRange: null, locked: false, lock: null, replayLock: null })
    const mirrored = { ...pinned(160), frame: { ...mirrorFrameFor(pinned(80), pinned(160)), locked: false } }
    expect(viewParity(pinned(80), mirrored)).toBe('ok')
  })
  it('nothing to mirror, or nothing that may be: null', () => {
    expect(mirrorFrameFor(pinned(160), pinned(160))).toBe(null)
    expect(mirrorFrameFor(pinned(80, 0, { replay: { mode: true, playing: true } }), pinned(160))).toBe(null)
    expect(mirrorFrameFor(pinned(80, 0, { priceAuto: false }), pinned(160))).toBe(null)
  })
  // (review of #2932) the same width, but the hidden chart is no longer where the switch would pin its symbol NOW: the
  // chart's own `pinReserve` (StockChart getDateMeta) says what that pin is
  const frameOf = (fromRight, toRight) => ({ fromRight: expect.closeTo(fromRight, 6), toRight: expect.closeTo(toRight, 6), activeRange: null, locked: false, lock: null, replayLock: null })
  it("re-pins a hidden chart more than half a bar off its own pin: today's first bar landed while pinned, or the widget was resized", () => {
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 0 })).toEqual(frameOf(152, -8))
    expect(mirrorFrameFor(pinned(160), { ...pinned(160), plotWidthPx: 400, pinReserve: 0 })).toEqual(frameOf(146.4, -13.6))   // gap 34/400
    expect(mirrorFrameFor(pinned(80), { ...pinned(160, 1), pinReserve: 0 })).toEqual(frameOf(76, -4))   // a new width: the chart's reserve, not the read-back
  })
  // (2027-01-02) THE MEMBER'S OWN RIGHT MARGIN (Chart Settings; `memberGapBars`) replaces the width fraction in every pin the chart makes. This pin had the
  // fraction alone: it MOVED a hidden chart that stood right, and the next ticker showed its newest candle at the default place.
  it("a member's own right margin: pinned that many bars from the axis, and left alone where the chart's own switch has put it", () => {
    const own = (width, gap, reserve = 0) => ({ ...pinned(width), frame: { fromRight: width - gap - reserve, toRight: -(gap + reserve), locked: false }, memberGapBars: gap, pinReserve: reserve })
    for (const gap of [30, 4, 0]) expect(mirrorFrameFor(own(160, gap), own(160, gap)), `margin ${gap}`).toBe(null)
    expect(mirrorFrameFor(own(80, 30), own(160, 30)), 'a new width, the same margin').toEqual(frameOf(50, -30))
    expect(mirrorFrameFor(own(80, 30), own(160, 30, 1)), 'behind its own reserve').toEqual(frameOf(49, -31))
    expect(mirrorFrameFor(own(80, 30), { ...own(160, 30, 1), pinReserve: undefined }), 'a reserve not said is read back').toEqual(frameOf(49, -31))
    expect(mirrorFrameFor(own(160, 30), { ...pinned(160), memberGapBars: 30, pinReserve: 0 }), 'at the default place: moved').toEqual(frameOf(130, -30))
    expect(mirrorFrameFor(own(160, 30), own(160, 30), { restate: true })).toEqual(frameOf(130, -30))
  })
  it('RESTATE (the press freshener): the frame is given even when the chart reads as there; never when the pin is not known or nothing may be moved', () => {
    const R = { restate: true }
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 1 }, R)).toEqual(frameOf(151, -9))
    expect(mirrorFrameFor(pinned(160), { ...pinned(160), pinReserve: 0 }, R)).toEqual(frameOf(152, -8))
    expect(mirrorFrameFor(pinned(160), { ...pinned(160), pinReserve: 0, frame: { fromRight: 151.6, toRight: -8.4, locked: false } }, R)).toEqual(frameOf(152, -8))
    // (a frame it gives anyway is the same frame)
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 0 }, R)).toEqual(frameOf(152, -8))
    expect(mirrorFrameFor(pinned(80), { ...pinned(160, 1), pinReserve: 0 }, R)).toEqual(frameOf(76, -4))
    // the pin not known, or nothing that may be moved: null, as without it
    expect(mirrorFrameFor(pinned(160), pinned(160, 1), R)).toBe(null)
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 0, plotWidthPx: null }, R)).toBe(null)
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 0, priceAuto: false }, R)).toBe(null)
    expect(mirrorFrameFor(pinned(160, 0, { replay: { mode: true, playing: true } }), { ...pinned(160, 1), pinReserve: 0 }, R)).toBe(null)
    // CONTROL: without it the chart that reads at its pin is left alone
    expect(mirrorFrameFor(pinned(160), { ...pinned(160), pinReserve: 0 })).toBe(null)
  })
  it('on its own pin, within half a bar of it, no pin to read, or nothing that may be moved: null', () => {
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 1 })).toBe(null)
    expect(mirrorFrameFor(pinned(160), { ...pinned(160), pinReserve: 0, frame: { fromRight: 151.6, toRight: -8.4, locked: false } })).toBe(null)
    expect(mirrorFrameFor(pinned(160), pinned(160, 1))).toBe(null)
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 0, plotWidthPx: null })).toBe(null)
    expect(mirrorFrameFor(pinned(160), { ...pinned(160, 1), pinReserve: 0, priceAuto: false })).toBe(null)
    expect(mirrorFrameFor(pinned(160, 0, { replay: { mode: true, playing: true } }), { ...pinned(160, 1), pinReserve: 0 })).toBe(null)
  })
})

describe('F5 the view MODE (owner, 2026-11-27: instant scanning zoomed out 2014-2026 and in change-date at 2006)', () => {
  // zoomed out to 2014-2026 on a daily chart: a view lock (a range button writes one, as a pan or a zoom does) of
  // ~3,000 bars with the newest bar at 95 % of the width. The switch frames the next symbol from the lock alone
  // (StockChart: from = lastIdx - anchorFrac x width), so the hidden chart's frame is fromRight 2850, toRight -150.
  const lock = { anchorFrac: 0.95, width: 3000, tf: 'D', top: null, bottom: null }
  const atLock = { fromRight: 2850, toRight: -150 }
  const meta = (frame, extra = {}) => ({ frame: { locked: false, lock: null, ...frame }, activeRange: null, priceAuto: true, replay: { mode: false }, plotWidthPx: 1000, rows: 6000, replayLock: null, ...extra })
  const locked = (frame, extra = {}, l = lock) => meta({ ...frame, locked: true, lock: { ...l } }, extra)
  const D = { tf: 'D' }

  it("flips in change-date mode at a 2006 date: the hidden chart reported the front's cutoff; another cutoff, or none, refuses", () => {
    const w = { ...want, cutoff: '2006-03-15' }
    expect(flipDecision(w, { ...report, cutoff: '2006-03-15' }, now, ok)).toEqual({ flip: true, why: 'flip' })
    expect(flipDecision(w, { ...report, cutoff: '2006-03-16' }, now, ok)).toEqual({ flip: false, why: 'cutoff' })
    expect(flipDecision(w, report, now, ok)).toEqual({ flip: false, why: 'cutoff' })
    expect(flipDecision(want, { ...report, cutoff: '2006-03-15' }, now, ok)).toEqual({ flip: false, why: 'cutoff' })
  })
  it('flips zoomed out 2014-2026: the hidden chart holds the same lock at the frame the lock gives it (whatever the range read-back)', () => {
    expect(viewParity(locked(atLock, { activeRange: '12Y' }), locked(atLock), D)).toBe('ok')
    expect(viewParity(locked({ fromRight: 2900, toRight: -100 }), locked(atLock), D)).toBe('ok')   // the lock frames the switch, not the front's frame
    expect(viewParity(locked(atLock), locked({ fromRight: 2850.4, toRight: -149.6 }), D)).toBe('ok')
  })
  // (2026-11-28, zo-m1-arrows: 23 of 24 presses had one chart refuse 'view-frame') A LOCK WIDER THAN AN AXIS HOLDS: the
  // library clamps a range to plotWidthPx / 0.1 - 1 bars keeping its right edge, and the hidden chart's axis is its own
  // symbol's (its price labels: 402 px against the front's 406). The production case, from the sweep's view log: the lock
  // is 4,059 bars (the front's 406 px axis holds exactly that), the hidden chart on 402 px holds 4,019.
  const zl = { anchorFrac: 4023.44 / 4059, width: 4059, tf: '1', top: null, bottom: null }
  const zo = (fromRight, plotWidthPx) => locked({ fromRight, toRight: -35.56 }, { plotWidthPx, rows: 40000 }, zl)
  const M1 = { tf: '1' }
  it('A1 flips a zoomed-out lock drawn on a narrower axis: exactly the frame the normal switch draws on that axis', () => {
    expect(viewParity(zo(4023.44, 406), zo(3983.44, 402), M1)).toBe('ok')
    expect(viewParity(zo(4023.44, 406), zo(4023.44, 406), M1)).toBe('ok')                 // the same axis: unchanged
  })
  it.each([
    ['the shadow framed for the OLD (front) plot width on its narrower axis', zo(4023.44, 406), zo(4023.44, 402)],
    ['a frame short of the clamp by more than half a bar', zo(4023.44, 406), zo(3982.8, 402)],
    ['a frame on a narrower axis past the right edge the lock gives', zo(4023.44, 406), locked({ fromRight: 3983.44, toRight: -34.9 }, { plotWidthPx: 402, rows: 40000 }, zl)],
    ['a narrower frame on an axis that holds the whole lock', zo(4023.44, 406), zo(3983.44, 410)],
  ])('A2 refuses view-frame: %s', (_n, f, sh) => { expect(viewParity(f, sh, M1)).toBe('view-frame') })
  it.each([
    ['view-lock', zo(4023.44, 406), meta({ fromRight: 3983.44, toRight: -35.56 }, { plotWidthPx: 402, rows: 40000 })],               // unlocked
    ['view-lock', zo(4023.44, 406), locked({ fromRight: 3983.44, toRight: -35.56 }, { plotWidthPx: 402, rows: 40000 }, { ...zl, width: 4019 })],   // another lock
  ])('A3 the axis rule never opens another pair: %s', (why, f, sh) => { expect(viewParity(f, sh, M1)).toBe(why) })
  it.each([
    ['view-lock', locked(atLock), meta(atLock)],                                                     // the hidden chart holds no lock
    ['view-lock', locked(atLock), locked(atLock, {}, { ...lock, anchorFrac: 0.9 })],                 // another lock
    ['view-lock', meta({ fromRight: 152, toRight: -8 }), locked({ fromRight: 152, toRight: -8 })],   // the front's was reset
    ['view-frame', locked(atLock), locked({ fromRight: 2800, toRight: -200 })],                      // not where the lock puts it
    ['view-short', locked(atLock), locked(atLock, { rows: 2000 })],                                  // its history does not reach the frame's left edge
    ['replay', locked(atLock), locked(atLock, { replay: { mode: true, playing: true } })],                          // a bar-by-bar replay is running
  ])('refuses %s', (why, f, sh) => { expect(viewParity(f, sh, D)).toBe(why) })
  // ⭐ (2026-11-28) 'view-short' IS THE LAST CHECK: a short hidden chart that differs in anything else answers THAT
  // difference, so a 'view-short' means shortness was the only one (useDoubleBuffer flips a proved-whole short shadow on it)
  it.each([
    ['view-frame', locked(atLock), locked({ fromRight: 2800, toRight: -200 }, { rows: 2000 })],
    ['view-lock', locked(atLock), meta(atLock, { rows: 2000 })],
    ['view-lock', locked(atLock), locked(atLock, { rows: 2000 }, { ...lock, anchorFrac: 0.9 })],
    ['replay', locked(atLock), locked(atLock, { rows: 2000, replay: { mode: true, playing: true } })],
  ])('a short hidden chart that also differs answers %s, never view-short', (why, f, sh) => { expect(viewParity(f, sh, D)).toBe(why) })
  it('a lock captured on another timeframe does not frame the switch (the pin does), but the hidden chart must still hold it', () => {
    const wk = { ...lock, tf: 'W' }
    expect(viewParity(locked({ fromRight: 152, toRight: -8 }, {}, wk), locked({ fromRight: 152, toRight: -8 }, {}, wk), D)).toBe('ok')
    expect(viewParity(locked({ fromRight: 152, toRight: -8 }, {}, wk), meta({ fromRight: 152, toRight: -8 }), D)).toBe('view-lock')
  })
  it('a replay view lock (a pan in change-date mode) frames the switch from the cutoff: the same lock at its frame is alike', () => {
    const rl = { barsFromRight: 1, width: 120 }
    expect(viewParity(meta({ fromRight: 300, toRight: 180 }, { replayLock: rl }), meta({ fromRight: 120, toRight: 0 }, { replayLock: { ...rl } }), D)).toBe('ok')
    expect(viewParity(meta({ fromRight: 300, toRight: 180 }, { replayLock: rl }), meta({ fromRight: 120, toRight: 0 }), D)).toBe('view-lock')
    expect(viewParity(meta({ fromRight: 300, toRight: 180 }, { replayLock: rl }), meta({ fromRight: 126, toRight: 6 }, { replayLock: { ...rl } }), D)).toBe('view-frame')
  })
  it("the mirror prepares the hidden chart in the front's mode: its locks, at the frame they give it; nothing when it is there", () => {
    const at = (fromRight, toRight, l, replayLock = null) => ({ fromRight: expect.closeTo(fromRight, 6), toRight: expect.closeTo(toRight, 6), activeRange: null, locked: !!l, lock: l, replayLock })
    expect(mirrorFrameFor(locked(atLock), meta({ fromRight: 152, toRight: -8 }), D)).toEqual(at(2850, -150, lock))
    expect(mirrorFrameFor(locked(atLock), locked(atLock), D)).toBe(null)
    expect(mirrorFrameFor(locked(atLock), locked(atLock), { ...D, restate: true }), 'restated: the lock frame even when the chart reads at it').toEqual(at(2850, -150, lock))
    expect(mirrorFrameFor(meta({ fromRight: 152, toRight: -8 }), locked(atLock), D)).toEqual(at(152, -8, null))   // the front's lock was reset: the pin, unlocked
    const rl = { barsFromRight: 1, width: 120 }
    expect(mirrorFrameFor(meta({ fromRight: 300, toRight: 180 }, { replayLock: rl }), meta({ fromRight: 152, toRight: -8 }), D)).toEqual(at(120, 0, null, rl))
    const mirrored = locked({ fromRight: 2850, toRight: -150 })
    expect(viewParity(locked(atLock), mirrored, D)).toBe('ok')
  })
  // (2027-01-02) A LOCK THAT STANDS IN THE PAST (the newest bar off the right edge) FRAMES NO NEXT SYMBOL: StockChart opens it at the present with the
  // member's zoom width (rightMargin.js lockInPast; the real component: StockChart.handScale.test.jsx), so the pin prepares the hidden chart.
  // Until then the switch gave the default zoom there, and every press was refused ('view-locked-past').
  it('a lock in the past: the hidden chart holds it and stands at the pin of the front width', () => {
    const past = { ...lock, anchorFrac: 1.5 }
    const front = locked({ fromRight: 4500, toRight: 1500 }, {}, past)
    const pinned = { fromRight: 2850, toRight: -150 }   // 3,000 bars, 5 % of them right of the newest (a 1000 px plot)
    expect(viewParity(front, locked({ fromRight: 152, toRight: -8 }, {}, past), D), 'NON-VACUITY: another zoom').toBe('view-zoom')
    expect(mirrorFrameFor(front, meta({ fromRight: 152, toRight: -8 }, { pinReserve: 0 }), D)).toEqual({
      fromRight: expect.closeTo(2850, 6), toRight: expect.closeTo(-150, 6), activeRange: null, locked: true, lock: past, replayLock: null })
    expect(viewParity(front, locked(pinned, {}, past), D)).toBe('ok')
    expect(mirrorFrameFor(front, locked(pinned, { pinReserve: 0 }, past), D), 'nothing left to mirror').toBe(null)
    expect(viewParity(front, meta(pinned), D), 'the lock itself must be held too').toBe('view-lock')
  })
  // ...and the way back: after the swap the row the member left stands behind the front as he left it
  it('the chart left in the past is no picture of the way back to it: refused, whole history or not, and put at the pin', () => {
    const past = { ...lock, anchorFrac: 1.5 }
    const front = locked({ fromRight: 2850, toRight: -150 }, {}, past)
    const left = (rows) => locked({ fromRight: 4500, toRight: 1500 }, { pinReserve: 0, ...(rows ? { rows } : {}) }, past)
    expect(viewParity(front, left(), D)).toBe('view-frame')
    expect(viewParity(front, left(2000), D), 'before its rows are asked').toBe('view-frame')
    expect(mirrorFrameFor(front, left(), D)).toEqual({
      fromRight: expect.closeTo(2850, 6), toRight: expect.closeTo(-150, 6), activeRange: null, locked: true, lock: past, replayLock: null })
    // the same with no lock on either (a surface that keeps none: Terminal, Review)
    expect(viewParity(meta({ fromRight: 152, toRight: -8 }), meta({ fromRight: 240, toRight: 80 }), D)).toBe('view-frame')
    expect(viewParity(meta({ fromRight: 152, toRight: -8 }), meta({ fromRight: 160, toRight: 0 }), D), 'CONTROL: at the edge (a right margin of 0)').toBe('ok')
  })
  it('CONTROL: the newest bar half a bar past the edge or less is no past: the lock frames', () => {
    const edge = { ...lock, anchorFrac: 1 + 0.4 / 3000 }
    const front = locked({ fromRight: 3000.4, toRight: 0.4 }, {}, edge)
    expect(viewParity(front, locked({ fromRight: 3000.4, toRight: 0.4 }, {}, edge), D)).toBe('ok')
    expect(viewParity(front, locked({ fromRight: 2850, toRight: -150 }, {}, edge), D)).toBe('view-frame')
  })
})

describe("F2 the board\'s shadow budget", () => {
  it(`at most ${MAX_SHADOWS} per board; a release frees one; another board has its own`, () => {
    const board = {}
    const a = {}, b = {}, c = {}
    const ra = acquireShadow(board, a)
    const rb = acquireShadow(board, b)
    expect(typeof ra).toBe('function')
    expect(typeof rb).toBe('function')
    expect(acquireShadow(board, c)).toBe(null)
    expect(shadowsHeld(board)).toBe(MAX_SHADOWS)
    expect(typeof acquireShadow({}, c)).toBe('function')   // another board
    ra()
    expect(typeof acquireShadow(board, c)).toBe('function')
    expect(shadowsHeld(board)).toBe(2)
  })
})

describe('F2b (2026-12-11) a board of up to four charts gives each its own', () => {
  afterEach(() => { localStorage.removeItem(MAX_SHADOWS_MEASURE_KEY); __resetShadowCapForTests() })
  it('the cap by the charts on the board and the memory of the device', () => {
    const big = { deviceMemory: 8 }, none = {}, small = { deviceMemory: BOARD_SHADOWS_MIN_DEVICE_GB }
    expect([null, 1, 2, 3, 4, 5, 8].map((n) => boardShadowCap(n, big))).toEqual([2, 2, 2, 3, 4, 5, 8])
    expect([3, 4].map((n) => boardShadowCap(n, none)), 'no memory reported: not limited by it').toEqual([3, 4])
    expect([3, 4].map((n) => boardShadowCap(n, small))).toEqual([2, 2])
    expect(BOARD_SHADOWS_MAX).toBe(4)
    localStorage.setItem(MAX_SHADOWS_MEASURE_KEY, '8'); __resetShadowCapForTests()
    expect(boardShadowCap(4, small), 'the measurement key wins').toBe(8)
  })
  it('four owners on a board of four; a fifth refused; a board of eight keeps two', () => {
    const board = {}, owners = [{}, {}, {}, {}, {}]
    const got = owners.map((o) => acquireShadow(board, o, { charts: 4 }))
    expect(got.map((r) => typeof r)).toEqual(['function', 'function', 'function', 'function', 'object'])
    expect(shadowsHeld(board)).toBe(4)
    const eight = {}
    const nav = globalThis.navigator
    vi.stubGlobal('navigator', { ...nav, deviceMemory: 4 })
    try {
      expect([{}, {}, {}].map((o) => typeof acquireShadow(eight, o, { charts: 8 })), 'a board of eight on a 4 GB device keeps two').toEqual(['function', 'function', 'object'])
    } finally { vi.unstubAllGlobals() }
    const unknown = {}
    expect([{}, {}, {}].map((o) => typeof acquireShadow(unknown, o)), 'CONTROL no count: two').toEqual(['function', 'function', 'object'])
  })
})

describe('F2c (2026-12-11) a board of 5 to 8 charts gives each its own on an 8 GB device, or in the desktop app when none is reported', () => {
  afterEach(() => { localStorage.removeItem(MAX_SHADOWS_MEASURE_KEY); __resetShadowCapForTests(); vi.unstubAllGlobals() })
  it('the cap by the device memory, the desktop app and the board size', () => {
    expect(BIG_BOARD_SHADOWS_MAX).toBe(8)
    expect(BIG_BOARD_MIN_DEVICE_GB).toBe(8)
    const eightGb = { deviceMemory: 8 }, fourGb = { deviceMemory: 4 }, none = {}
    expect([5, 6, 8].map((n) => boardShadowCap(n, eightGb, { desktop: false })), '8 GB: one per chart').toEqual([5, 6, 8])
    expect([5, 8].map((n) => boardShadowCap(n, fourGb, { desktop: true })), 'under 8 GB, even the desktop app: two').toEqual([2, 2])
    expect([5, 8].map((n) => boardShadowCap(n, none, { desktop: true })), 'none reported, the desktop app: one per chart').toEqual([5, 8])
    expect([5, 8].map((n) => boardShadowCap(n, none, { desktop: false })), 'none reported, a browser: two').toEqual([2, 2])
    expect([9, 12, 16].map((n) => boardShadowCap(n, eightGb, { desktop: true })), 'past 8 charts: two (unmeasured)').toEqual([2, 2, 2])
    expect([3, 4].map((n) => boardShadowCap(n, none, { desktop: false })), 'CONTROL boards of 3-4 unchanged').toEqual([3, 4])
  })
  it('(2027-01-01) the one test of it: 8 GB reported or more; less, nothing and a word are not', () => {
    expect([8, 16, 32].map((deviceMemory) => reportsBigMemory({ deviceMemory }))).toEqual([true, true, true])
    expect([0.25, 4, 7.9, NaN, null, undefined, '8'].map((deviceMemory) => reportsBigMemory({ deviceMemory }))).toEqual(Array(7).fill(false))
    expect([reportsBigMemory({}), reportsBigMemory(null), reportsBigMemory()], 'no memory, no navigator, this browser').toEqual([false, false, false])
    vi.stubGlobal('navigator', { ...globalThis.navigator, deviceMemory: 8 })
    expect(reportsBigMemory(), 'read where it is asked').toBe(true)
  })
  it('eight owners on a board of eight on an 8 GB device; a ninth refused', () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, deviceMemory: 8 })
    const board = {}
    const got = Array.from({ length: 9 }, () => typeof acquireShadow(board, {}, { charts: 8 }))
    expect(got).toEqual([...Array(8).fill('function'), 'object'])
  })
})

describe('F3 the switch', () => {
  let mq = false
  beforeEach(() => {
    __setDoubleBufferForTests(null)
    __resetChartSpeedForTests()
    localStorage.removeItem(DOUBLE_BUFFER_KEY)
    mq = false
    vi.stubGlobal('matchMedia', (q) => ({ matches: q === TOUCH_TIER_QUERY ? mq : false, media: q, addEventListener() {}, removeEventListener() {} }))
  })
  afterEach(() => { __setDoubleBufferForTests(null); vi.unstubAllGlobals(); document.cookie = 'uct_chart_speed=; max-age=0' })
  it('on by default (desktop)', () => { expect(doubleBufferOn()).toBe(true) })
  it('off on the touch tier', () => { mq = true; expect(doubleBufferOn()).toBe(false) })
  it("off with localStorage '0'", () => { localStorage.setItem(DOUBLE_BUFFER_KEY, '0'); expect(doubleBufferOn()).toBe(false) })
  it("off under the server's chart-speed kill", () => { document.cookie = 'uct_chart_speed=0'; expect(doubleBufferOn()).toBe(false) })
  it('the touch tier query is the owner\'s', () => { expect(TOUCH_TIER_QUERY).toBe('(max-width: 1024px), (pointer: coarse)') })
})

describe("F4 the shadow\'s row", () => {
  beforeEach(() => { nf.__setNeighborFramesForTests(true); nf.__resetScanForTests() })
  afterEach(() => nf.__setNeighborFramesForTests(null))
  it('the first row the list names ahead; none without a list', () => {
    expect(nextShadowSym('AAA')).toBe(null)
    nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], ['ZZZ'])
    expect(nextShadowSym('AAA')).toBe('BBB')
    nf.publishScanNeighbors('AAA', ['ZZZ'], ['BBB'])   // moving up: ahead is the row above
    expect(nextShadowSym('aaa')).toBe('ZZZ')
  })
})

describe('F6 the date the member went to (owner, 2026-11-27: scanning charts at 1/3/2006)', () => {
  const anchor = { date: '2006-01-03', width: 120 }
  const at = (fromRight, toRight, extra = {}) => ({ frame: { fromRight, toRight, locked: false, lock: null }, activeRange: null, priceAuto: true,
    replay: { mode: false }, plotWidthPx: 1000, rows: 6000, replayLock: null, anchor, anchorFrame: { fromRight, toRight }, anchorEarliest: false, ...extra })
  const D = { tf: 'D' }
  it('flips when the hidden chart drew under the same anchor; another anchor, or none, refuses', () => {
    const w = { ...want, anchor: '2006-01-03|120' }
    expect(flipDecision(w, { ...report, anchor: '2006-01-03|120' }, now, ok)).toEqual({ flip: true, why: 'flip' })
    expect(flipDecision(w, { ...report, anchor: '2006-01-04|120' }, now, ok)).toEqual({ flip: false, why: 'anchor' })
    expect(flipDecision(w, report, now, ok)).toEqual({ flip: false, why: 'anchor' })
    expect(flipDecision(want, { ...report, anchor: '2006-01-03|120' }, now, ok)).toEqual({ flip: false, why: 'anchor' })
  })
  it("alike when the hidden chart sits at the frame the anchor gives ITS rows (whatever the front's own frame)", () => {
    expect(viewParity(at(4700, 4580), at(5200, 5080), D)).toBe('ok')
  })
  // (the cold-ticker measurement, 2026-11-28: 16 of 16 arrows refused for a view lock) a pan or zoom at the date writes
  // the FRONT a view lock; the anchor frames the switch before any lock, so a lock only one chart holds refuses nothing
  it('F7 a view lock only the front holds (its pan or zoom at the date) refuses nothing while both share the anchor', () => {
    const zoomed = at(4900, 4500, { frame: { fromRight: 4900, toRight: 4500, locked: true, lock: { anchorFrac: 12.25, width: 400, tf: 'D', top: null, bottom: null } } })
    expect(viewParity(zoomed, at(5200, 5080), D)).toBe('ok')
    expect(viewParity({ ...zoomed, anchor: null, anchorFrame: null }, { ...at(5200, 5080), anchor: null, anchorFrame: null }, D)).toBe('view-lock')   // no anchor: the lock rule, as before
  })
  it.each([
    ['view-anchor', at(4700, 4580), at(5200, 5080, { anchor: null, anchorFrame: null })],
    ['view-anchor', at(4700, 4580), at(5200, 5080, { anchor: { date: '2006-01-04', width: 120 } })],
    ['view-frame', at(4700, 4580), { ...at(5200, 5080), frame: { fromRight: 120, toRight: -6, locked: false, lock: null } }],
    ['view-short', at(4700, 4580), at(5200, 5080, { anchorFrame: null })],          // the anchor names no bar of its rows yet
    ['view-short', at(4700, 4580), at(5200, 5080, { anchorEarliest: true })],       // its rows start after the date
    ['view-short', at(4700, 4580), at(5200, 5080, { rows: 5100 })],                 // its rows do not reach the frame's left edge
  ])('refuses %s', (why, f, sh) => { expect(viewParity(f, sh, D)).toBe(why) })
  it('never mirrored: each chart frames its own symbol at the anchor', () => {
    expect(mirrorFrameFor(at(4700, 4580), { ...at(5200, 5080), frame: { fromRight: 120, toRight: -6, locked: false, lock: null } }, D)).toBe(null)
    expect(mirrorFrameFor({ ...at(160, -8), anchor: null, anchorFrame: null }, at(5200, 5080), D)).toBe(null)
  })
})
