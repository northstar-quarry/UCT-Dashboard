// The colour a chart's frame stands on: one rule for the frame's own inks (WidgetHost) and for what stands on the chart inside
// it (the company panel, the earnings strip).
import { describe, expect, it } from 'vitest'
import { chartCanvasColor, chartTypeCanvasEntry, isDarkCanvas } from './headerChrome'

describe('chartCanvasColor', () => {
  it('is the background, or the top of a gradient', () => {
    expect(chartCanvasColor({ background: '#ffffff' })).toBe('#ffffff')
    expect(chartCanvasColor({ background: '#101010', bgMode: 'gradient', bgGradient: { top: '#fafafa', bottom: '#101010' } })).toBe('#fafafa')
    expect(chartCanvasColor({ background: '#101010', bgMode: 'gradient' })).toBe('#101010')
    expect(chartCanvasColor(undefined)).toBeUndefined()
  })
  it('is the frame\'s own canvas', () => {
    for (const pref of [{ background: '#ffffff' }, { background: '#101010', bgMode: 'gradient', bgGradient: { top: '#fafafa', bottom: '#eeeeee' } }]) {
      expect(chartTypeCanvasEntry(pref, 'default').canvas).toBe(chartCanvasColor(pref, 'default'))
    }
    expect(chartTypeCanvasEntry({}, 'sunrise').canvas).toBe(chartCanvasColor({}, 'sunrise'))
  })
  it('says light and dark; nothing known is the dark default', () => {
    expect([isDarkCanvas('#ffffff'), isDarkCanvas('#17181a'), isDarkCanvas(undefined)]).toEqual([false, true, true])
  })
})
