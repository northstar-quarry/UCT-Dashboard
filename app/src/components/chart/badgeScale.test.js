// Event badges are sized for the pane they sit on (owner 2026-12-22).
import { describe, it, expect } from 'vitest'
import { badgeRowPx, badgeScale, BADGE_SCALE_MIN } from './badgeScale'
import { createEarningsBadgePrimitive } from './earningsBadgePrimitive'

// Draws one frame of the badge row on a pane of this size; returns the pills drawn (media px) and the controller.
function draw(width, height, times = [100]) {
  const pills = []
  const fonts = []
  const ctx = {
    save() {}, restore() {}, beginPath() {}, fill() {}, fillText() {},
    set font(v) { this._f = v; fonts.push(v) }, get font() { return this._f },
    measureText() { return { width: parseFloat(/([\d.]+)px/.exec(this._f)[1]) * 0.7 } },
    roundRect(x, y, w, h) { pills.push({ x, y, w, h }) },
  }
  const ctl = createEarningsBadgePrimitive({ enabled: true, points: times.map((time) => ({ time, beat: true })) })
  ctl.primitive.attached({ chart: { timeScale: () => ({ timeToCoordinate: (t) => t }) }, series: {}, requestUpdate() {} })
  ctl.primitive.paneViews()[0].renderer().draw({ useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width, height } }) })
  return { pills, fonts, ctl }
}

describe('badgeScale', () => {
  it('is full size on a normal single chart and up, smaller with the pane, never under the floor', () => {
    expect(badgeScale(1400, 700)).toBe(1)
    expect(badgeScale(720, 400)).toBe(1)
    const large = badgeScale(520, 272), medium = badgeScale(410, 205)
    expect(large).toBeLessThan(0.75)
    expect(medium).toBeLessThanOrEqual(large)
    expect(badgeScale(200, 100)).toBe(BADGE_SCALE_MIN)
  })
  it('an unmeasured pane keeps the full size', () => {
    for (const [w, h] of [[0, 0], [undefined, 300], [NaN, 5]]) expect(badgeScale(w, h)).toBe(1)
  })
})

describe('the badge row', () => {
  it('is as high as `badgeRowPx` says, at any size: what stands over it is placed by that', () => {
    for (const [w, h] of [[1400, 700], [520, 272], [300, 140]]) {
      const top = draw(w, h).pills[0].y
      expect(h - top).toBeLessThanOrEqual(badgeRowPx(w, h))
      expect(badgeRowPx(w, h) - (h - top)).toBeLessThan(1)
    }
  })
  it('the whole pill scales: letter, width and height together', () => {
    const main = draw(1400, 700), card = draw(520, 272)
    const k = badgeScale(520, 272)
    expect(main.pills[0].h).toBe(17)
    expect(card.pills[0].h).toBeCloseTo(17 * k, 5)
    expect(card.pills[0].w).toBeCloseTo(main.pills[0].w * k, 5)
    expect(card.fonts[0]).toContain(`${11 * k}px`)
  })
  it('a small badge keeps the full-size click area, and the nearer of two wins', () => {
    const { pills, ctl } = draw(520, 272, [100, 116])
    expect(pills).toHaveLength(2)
    const y = pills[0].y + pills[0].h / 2
    expect(ctl.hitTest(100 - 12, y)).toBe(100)
    expect(ctl.hitTest(107, y)).toBe(100)
    expect(ctl.hitTest(109, y)).toBe(116)
    expect(ctl.hitTest(60, y)).toBeNull()
  })
})
