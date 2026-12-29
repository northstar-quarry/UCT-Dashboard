// The Calendar widget's gold and its other canvas colours are set only for a canvas the member chose for this widget. On the theme's
// own ground the stylesheet's own gold is the right one: set here, it was the pale gold of a dark canvas on Sand's light ground
// (2026-12-28).
import { describe, expect, it } from 'vitest'
import { CALENDAR_WIDGET_DEFAULTS as D, calendarWidgetStyleVars, isCustomCanvas, mergeCalendarWidgetSettings } from './calendarWidgetSettings'
import { contrastRatio } from '../../../lib/theme'

const vars = (saved) => calendarWidgetStyleVars(mergeCalendarWidgetSettings(saved))

describe('the Calendar widget\'s canvas colours', () => {
  it('on the theme\'s own ground: none at all, whatever else was changed', () => {
    expect(isCustomCanvas(mergeCalendarWidgetSettings(null))).toBe(false)
    expect(vars(null)).toEqual({})
    expect(Object.keys(vars({ symbolColor: '#123456', textSize: 'l' }))).not.toContain('--cal-gold-strong')
    expect(vars({ bg: D.bg.toUpperCase() })).toEqual({})
  })
  it.each([['a light canvas', '#ffffff'], ['a dark one', '#101820']])('%s of its own: a gold that can be read on it', (_, bg) => {
    const v = vars({ bg })
    expect(v['--cal-bg']).toBe(bg)
    expect(contrastRatio(v['--cal-gold-strong'], bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(v['--cal-chrome'], bg)).toBeGreaterThanOrEqual(3)
  })
  it('a canvas that runs from one colour to another is read by its top, where the headings are', () => {
    const v = vars({ bgMode: 'gradient', bgGradient: { top: '#ffffff', bottom: '#dddddd' } })
    expect(v['--cal-bg']).toMatch(/^linear-gradient\(to bottom, #ffffff 0%, #dddddd 100%\)$/)
    expect(contrastRatio(v['--cal-gold-strong'], '#ffffff')).toBeGreaterThanOrEqual(4.5)
  })
})
