// (2026-12-12, lane V) `chart.fg_color` reads against the chart's background. TradingView's manual, concepts/chart-information:
// "a grayscale color that provides high contrast with most chart background colors", `#dbdbdb` on dark, `#0f0f0f` on light.
import { describe, it, expect } from 'vitest'
import { chartThemeOf } from '../objectTheme.js'
import { contrastRatio } from '../oklab.js'
import { CHART_DEFAULTS, PRESETS, CHART_LIGHT_DEFAULT } from '../../chartDefaults'

describe('the theme foreground', () => {
  it('reads on the default chart, where the axis grey does not', () => {
    const { background, textColor } = CHART_DEFAULTS
    expect(contrastRatio(textColor, background)).toBeLessThan(4.5)
    expect(chartThemeOf(CHART_DEFAULTS).fg).toBe('#DBDBDB')
  })
  it('a light chart whose text is too pale gets the dark one', () => {
    expect(chartThemeOf({ background: '#ffffff', textColor: '#b0b0b0' }).fg).toBe('#0F0F0F')
  })
  it("is the chart's own text colour wherever that reads", () => {
    expect(chartThemeOf({ background: '#ffffff', textColor: '#555555' }).fg).toBe('#555555')
    expect(chartThemeOf({ background: '#101216', textColor: '#E8C468' }).fg).toBe('#E8C468')
  })
  it('reads on every theme we ship', () => {
    const solid = [CHART_DEFAULTS, CHART_LIGHT_DEFAULT, ...Object.values(PRESETS).map((p) => p.settings || p)]
      .map((s) => chartThemeOf(s)).filter((t) => t.bg && t.fg)
    expect(solid.length).toBeGreaterThan(3)
    for (const t of solid) expect(contrastRatio(t.fg, t.bg)).toBeGreaterThanOrEqual(4.5)
  })
  it('is left as it is where there is no one background', () => {
    expect(chartThemeOf({ bgMode: 'gradient', textColor: '#706b5e' }).fg).toBe('#706B5E')
  })
})
