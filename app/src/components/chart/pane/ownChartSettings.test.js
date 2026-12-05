// Where the member's main chart keeps its settings, and writing there (Multi chart, owner 2026-12-05:
// every grid cell follows the main chart, and an edit from a cell lands ON the main chart).
import { describe, it, expect } from 'vitest'
import { locateOwnChartSettings, resolveOwnChartSettingsSource, withOwnChartSettings } from './ownChartSettings'

const LINE = { chartType: 'line' }
const AREA = { chartType: 'area' }
const chart = (id, opts = {}) => ({ id, type: 'chart', opts })
const layoutOf = (...widgets) => ({ widgets: [{ id: 'w0', type: 'watchlist', opts: {} }, ...widgets] })
const raw = (l) => JSON.stringify(l)

const FIXTURES = {
  main: [layoutOf(chart('c1', { settings: LINE }), chart('c2', { settings: AREA })), null],
  tabOnly: [layoutOf(chart('c1', { settings: {}, chartTabs: [{}, { settings: LINE }] })), null],
  namedDefault: [layoutOf(chart('c1', { settings: LINE }), chart('c2', { settings: AREA })), 'c2'],
  noSettings: [layoutOf(chart('c1', {}), chart('c2', { settings: {} })), null],
  noSettingsNamed: [layoutOf(chart('c1', {}), chart('c2', {})), 'c2'],
}

describe('locateOwnChartSettings', () => {
  it('main opts.settings wins', () => {
    expect(locateOwnChartSettings(raw(FIXTURES.main[0]), null)).toEqual({ widgetId: 'c1', tabIndex: null, empty: false })
  })
  it('settings that live on a chart tab only are found on that tab', () => {
    expect(locateOwnChartSettings(raw(FIXTURES.tabOnly[0]), null)).toEqual({ widgetId: 'c1', tabIndex: 1, empty: false })
  })
  it('the named default widget wins over an earlier widget with settings', () => {
    expect(locateOwnChartSettings(raw(FIXTURES.namedDefault[0]), 'c2')).toEqual({ widgetId: 'c2', tabIndex: null, empty: false })
  })
  it('no settings anywhere: the first chart widget, marked empty', () => {
    expect(locateOwnChartSettings(raw(FIXTURES.noSettings[0]), null)).toEqual({ widgetId: 'c1', tabIndex: null, empty: true })
  })
  it('no settings anywhere: the named default chart widget, marked empty', () => {
    expect(locateOwnChartSettings(FIXTURES.noSettingsNamed[0], 'c2')).toEqual({ widgetId: 'c2', tabIndex: null, empty: true })
  })
  it('no chart widget, malformed JSON or nothing: null, never a throw', () => {
    expect(locateOwnChartSettings(raw({ widgets: [{ id: 'w', type: 'news' }] }), null)).toBeNull()
    expect(locateOwnChartSettings('{not json', null)).toBeNull()
    expect(locateOwnChartSettings(null, null)).toBeNull()
    expect(locateOwnChartSettings(raw({ widgets: 'nope' }), null)).toBeNull()
  })
})

describe('resolveOwnChartSettingsSource agrees with the locator', () => {
  it('returns the blob at the located slot, or null when that slot is empty', () => {
    expect(resolveOwnChartSettingsSource(raw(FIXTURES.main[0]), null)).toEqual(LINE)
    expect(resolveOwnChartSettingsSource(raw(FIXTURES.tabOnly[0]), null)).toEqual(LINE)
    expect(resolveOwnChartSettingsSource(raw(FIXTURES.namedDefault[0]), 'c2')).toEqual(AREA)
    expect(resolveOwnChartSettingsSource(raw(FIXTURES.noSettings[0]), null)).toBeNull()
    expect(resolveOwnChartSettingsSource(FIXTURES.noSettingsNamed[0], 'c2')).toBeNull()
  })
})

describe('withOwnChartSettings', () => {
  it('writes main opts.settings and leaves every other widget the same object', () => {
    const l = FIXTURES.main[0]
    const next = withOwnChartSettings(l, null, AREA)
    expect(next.widgets[1].opts.settings).toBe(AREA)
    expect(next.widgets[0]).toBe(l.widgets[0])
    expect(next.widgets[2]).toBe(l.widgets[2])
    expect(l.widgets[1].opts.settings).toBe(LINE)   // the input is not mutated
  })
  it('writes the tab slot when the settings live on a tab, and leaves main opts.settings alone', () => {
    const l = FIXTURES.tabOnly[0]
    const next = withOwnChartSettings(l, null, AREA)
    expect(next.widgets[1].opts.chartTabs[1].settings).toBe(AREA)
    expect(next.widgets[1].opts.chartTabs[0]).toBe(l.widgets[1].opts.chartTabs[0])
    expect(next.widgets[1].opts.settings).toEqual({})
  })
  it('a member with no settings yet gets them on the resolved widget, which then resolves to them', () => {
    const next = withOwnChartSettings(FIXTURES.noSettingsNamed[0], 'c2', LINE)
    expect(next.widgets[2].opts.settings).toBe(LINE)
    expect(resolveOwnChartSettingsSource(next, 'c2')).toBe(LINE)
  })
  it('no chart widget: null', () => {
    expect(withOwnChartSettings({ widgets: [{ id: 'w', type: 'news' }] }, null, LINE)).toBeNull()
  })
})
