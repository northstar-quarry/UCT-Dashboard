import { describe, it, expect } from 'vitest'
import { todayLookVars } from './todayLook'
import { appLook } from '../drill/drillTheme'
import { THEME_LINES, SWATCHES, defaultColor } from './intradayPanels'
import { CHART_SWATCHES } from '../../../components/chart/chartSwatches'

describe('Today wears the app theme chart colors (owner 2026-12-01)', () => {
  it('Slate: up / down and the four line colors come from the Slate chart theme', () => {
    const slate = appLook('uct:slate')
    const v = todayLookVars('uct:slate')
    expect(v['--br-up']).toBe(slate.up)
    expect(v['--br-down']).toBe(slate.down)
    expect(v['--today-line-1']).toBe(slate.ma[0])
    expect(v['--today-line-4']).toBe(slate.ma[3])
  })

  it('follows the theme: another app theme gives its own colors', () => {
    expect(todayLookVars('uct:carbon')['--br-up']).toBe(appLook('uct:carbon').up)
  })

  it('no theme → no overrides (the Signature colors stay)', () => {
    expect(todayLookVars(undefined)).toEqual({})
  })

  it('default line colors read the theme lines; paired up / down read the theme up / down', () => {
    expect(defaultColor({ key: 'a' }, 0)).toBe(THEME_LINES[0])
    // a single line takes the theme's green / red by its direction vs the prior close
    expect(defaultColor({ key: 'a' }, 0, 1.2)).toBe('var(--br-up)')
    expect(defaultColor({ key: 'a' }, 0, 0)).toBe('var(--br-up)')
    expect(defaultColor({ key: 'a' }, 0, -0.4)).toBe('var(--br-down)')
    // a paired line keeps its own tone whatever the day did
    expect(defaultColor({ key: 'd', tone: 'down' }, 1, 5)).toBe('var(--br-down)')
    expect(defaultColor({ key: 'u', tone: 'up' }, 0)).toBe('var(--br-up)')
    expect(THEME_LINES[0]).toMatch(/^var\(--today-line-1, /)
    // the pickable colors are the UCT chart palette (owner 2026-12-01), the same list as the chart color pickers
    expect(SWATCHES).toEqual(CHART_SWATCHES)
    expect(SWATCHES).toHaveLength(16)
  })
})
