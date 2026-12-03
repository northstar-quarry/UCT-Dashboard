// Chart movement style (owner 12-03): 'classic' (absent) = drag the chart / price scale, no margin arrows;
// 'arrows' = TC2000 style, only the margin arrows move the chart.
import { describe, it, expect } from 'vitest'
import { mergeChartSettings } from './chartDefaults'
import { navStyleOf, navInteractionFor, sanitizeScaleTime, scaleTimePatch } from './chartViewOptions'

describe('chart movement style', () => {
  it('absent, unknown or junk reads classic; only "arrows" reads arrows', () => {
    expect(navStyleOf(undefined)).toBe('classic')
    expect(navStyleOf({})).toBe('classic')
    expect(navStyleOf({ scaleTime: { navStyle: 'tc2000' } })).toBe('classic')
    expect(navStyleOf({ scaleTime: { navStyle: 'arrows' } })).toBe('arrows')
  })

  it('survives the merge (the allow-list keeps it) and an untouched blob gains no key', () => {
    expect(mergeChartSettings(JSON.stringify({ scaleTime: { navStyle: 'arrows' } })).scaleTime).toEqual({ navStyle: 'arrows' })
    expect('scaleTime' in mergeChartSettings(JSON.stringify({}))).toBe(false)
    expect(sanitizeScaleTime({ navStyle: 'classic' })).toBeNull()
  })

  it('choosing classic removes the key; choosing arrows writes it', () => {
    expect(scaleTimePatch({ scaleTime: { navStyle: 'arrows', topMargin: 5 } }, 'navStyle', 'classic')).toEqual({ scaleTime: { topMargin: 5 } })
    expect(scaleTimePatch({}, 'navStyle', 'arrows')).toEqual({ scaleTime: { navStyle: 'arrows' } })
  })

  it('classic = the chart exactly as before: drag pans, axes stretch', () => {
    expect(navInteractionFor('classic')).toEqual({ handleScroll: true, handleScale: true })
  })

  it('arrows (revised 12-03) = drag left/right still works; the price scale cannot be stretched; the wheel zooms', () => {
    const o = navInteractionFor('arrows')
    expect(o.handleScroll.pressedMouseMove).toBe(true)
    expect(o.handleScroll.horzTouchDrag).toBe(true)
    expect(o.handleScroll.vertTouchDrag).toBe(false)
    expect(o.handleScale.axisPressedMouseMove).toEqual({ time: true, price: false })
    expect(o.handleScale.axisDoubleClickReset.price).toBe(false)
    expect(o.handleScale.mouseWheel).toBe(true)
  })

  it('frozen (a static exhibit, or a measure in progress) moves nothing in either style', () => {
    expect(navInteractionFor('classic', true)).toEqual({ handleScroll: false, handleScale: false })
    expect(navInteractionFor('arrows', true)).toEqual({ handleScroll: false, handleScale: false })
  })
})
