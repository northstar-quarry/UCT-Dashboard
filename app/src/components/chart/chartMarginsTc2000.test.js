// TC2000-style chart margins (owner 12-01): top / bottom / right margins the member SETS and that survive every flip.
import { describe, it, expect } from 'vitest'
import { topMarginOf, bottomMarginOf, marginHandleColorOf, sanitizeScaleTime, scaleTimePatch, marginFraction, VERT_MARGIN_MAX } from './chartViewOptions'
import { pinNewestRange } from './rightMargin'
import { marginFromPointer, gapFromPointer } from './chartMarginGeometry'
import { mergeChartSettings } from './chartDefaults'

describe('top / bottom margin settings', () => {
  it('absent = auto (null), so an untouched blob is unchanged', () => {
    expect(topMarginOf({})).toBe(null)
    expect(bottomMarginOf({ scaleTime: { rightMargin: 4 } })).toBe(null)
    expect(sanitizeScaleTime({ rightMargin: 4 })).toEqual({ rightMargin: 4 })
  })
  it('keeps valid integer percents and drops junk', () => {
    expect(sanitizeScaleTime({ topMargin: 12, bottomMargin: 0 })).toEqual({ topMargin: 12, bottomMargin: 0 })
    expect(sanitizeScaleTime({ topMargin: VERT_MARGIN_MAX + 1, bottomMargin: 2.5 })).toBe(null)
    expect(topMarginOf({ scaleTime: { topMargin: '10' } })).toBe(null)
  })
  it('the patch writes and clears one field, leaving the others', () => {
    const cs = { scaleTime: { rightMargin: 7 } }
    expect(scaleTimePatch(cs, 'topMargin', 15)).toEqual({ scaleTime: { rightMargin: 7, topMargin: 15 } })
    expect(scaleTimePatch({ scaleTime: { rightMargin: 7, topMargin: 15 } }, 'topMargin', null)).toEqual({ scaleTime: { rightMargin: 7 } })
  })
  it('survives the settings merge (a saved margin is what every next chart reads)', () => {
    const merged = mergeChartSettings(JSON.stringify({ scaleTime: { topMargin: 8, bottomMargin: 20, rightMargin: 7 } }))
    expect(topMarginOf(merged)).toBe(8)
    expect(bottomMarginOf(merged)).toBe(20)
    expect(merged.scaleTime.rightMargin).toBe(7)
  })
  it('percent becomes a scaleMargins fraction', () => {
    expect(marginFraction(null)).toBe(null)
    expect(marginFraction(25)).toBe(0.25)
  })
})

describe('arrow color (owner 12-02): scaleTime.handleColor, absent = Auto', () => {
  it('absent is Auto (null)', () => {
    expect(marginHandleColorOf({})).toBe(null)
    expect(marginHandleColorOf({ scaleTime: { topMargin: 20 } })).toBe(null)
  })
  it('keeps a #rrggbb color, lower-cased', () => {
    expect(marginHandleColorOf({ scaleTime: { handleColor: '#FF00AA' } })).toBe('#ff00aa')
    expect(sanitizeScaleTime({ handleColor: '#FF00AA' })).toEqual({ handleColor: '#ff00aa' })
  })
  it('drops junk from an old or foreign blob, so it reads Auto', () => {
    for (const junk of ['red', '#12345', 7, '#ff00aa80', null, {}]) {
      expect(marginHandleColorOf({ scaleTime: { handleColor: junk } })).toBe(null)
      expect(sanitizeScaleTime({ topMargin: 20, handleColor: junk })).toEqual({ topMargin: 20 })
    }
  })
  it('the patch writes and clears only the color', () => {
    expect(scaleTimePatch({ scaleTime: { topMargin: 20 } }, 'handleColor', '#00ff00'))
      .toEqual({ scaleTime: { topMargin: 20, handleColor: '#00ff00' } })
    expect(scaleTimePatch({ scaleTime: { topMargin: 20, handleColor: '#00ff00' } }, 'handleColor', null))
      .toEqual({ scaleTime: { topMargin: 20 } })
  })
  it('survives the settings merge', () => {
    const merged = mergeChartSettings(JSON.stringify({ scaleTime: { handleColor: '#2f6bff', bottomMargin: 20 } }))
    expect(marginHandleColorOf(merged)).toBe('#2f6bff')
    expect(bottomMarginOf(merged)).toBe(20)
  })
})

describe('right gap: the member’s bars win on every reframe', () => {
  it('null keeps the width-fraction policy, byte-identical', () => {
    expect(pinNewestRange(100, 60, 1000)).toEqual(pinNewestRange(100, 60, 1000, 0, null))
  })
  it('a member gap puts the newest bar exactly that many bars from the axis, at any width', () => {
    for (const w of [30, 65, 200]) {
      const r = pinNewestRange(100, w, 1000, 0, 7)
      expect(r.to).toBe(107)
      expect(r.to - r.from).toBe(w)
    }
    expect(pinNewestRange(100, 60, 1000, 1, 0).to).toBe(101)
  })
})

describe('handle geometry', () => {
  it('top handle: pointer depth in the pane is the top margin', () => {
    expect(marginFromPointer('top', 100, 400, 0.1)).toBeCloseTo(0.25)
  })
  it('bottom handle: distance from the pane bottom is the bottom margin', () => {
    expect(marginFromPointer('bottom', 300, 400, 0.1)).toBeCloseTo(0.25)
  })
  it('clamps so the candles always keep a band, and never below 0', () => {
    expect(marginFromPointer('top', -50, 400, 0)).toBe(0)
    expect(marginFromPointer('top', 390, 400, 0.4)).toBeCloseTo(0.45)
    expect(marginFromPointer('top', 390, 400, 0.6)).toBeCloseTo(0.3)
  })
  it('right gap in whole bars, clamped 0..30', () => {
    expect(gapFromPointer(1000 - 7.5 * 10, 1000, 10)).toBe(7)
    expect(gapFromPointer(1200, 1000, 10)).toBe(0)
    expect(gapFromPointer(0, 1000, 10)).toBe(30)
    expect(gapFromPointer(10, 0, 10)).toBe(null)
  })
})
