// Where the member's main chart keeps its settings, and writing there (Multi chart, owner 2026-12-05:
// every grid cell follows the main chart, and an edit from a cell lands ON the main chart).
import { describe, it, expect } from 'vitest'
import { chooseMainChart, locateOwnChartSettings, mainChartIdOf, mainChartKeyOf, resolveOwnChartSettingsSource, withOwnChartSettings } from './ownChartSettings'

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

describe('the member\'s chosen main chart ("Use as my main chart", 2026-12-22)', () => {
  const tabbed = layoutOf(chart('c1', { settings: LINE, chartTabs: [{ id: 't1', settings: AREA }, { id: 't2' }] }), chart('c2', { settings: AREA }), chart('c3', {}))
  it('the newest choice that is on this board wins; a choice from another layout is skipped', () => {
    expect(locateOwnChartSettings(raw(tabbed), '["gone","c2","c1"]')).toEqual({ widgetId: 'c2', tabIndex: null, empty: false })
    expect(locateOwnChartSettings(raw(tabbed), ['c2'])).toEqual({ widgetId: 'c2', tabIndex: null, empty: false })
  })
  it('a chart tab can be the main chart', () => {
    expect(locateOwnChartSettings(raw(tabbed), '["c1:t1"]')).toEqual({ widgetId: 'c1', tabIndex: 0, empty: false })
    expect(resolveOwnChartSettingsSource(raw(tabbed), '["c1:t1"]')).toEqual(AREA)
    expect(withOwnChartSettings(tabbed, '["c1:t2"]', LINE).widgets[1].opts.chartTabs[1].settings).toBe(LINE)
  })
  it('a chosen chart with no settings of its own stays chosen: it draws the seed, and so do its followers', () => {
    expect(locateOwnChartSettings(raw(tabbed), '["c3"]')).toEqual({ widgetId: 'c3', tabIndex: null, empty: true })
    expect(resolveOwnChartSettingsSource(raw(tabbed), '["c3"]')).toBeNull()
  })
  it('a chart in another widget\'s tab can be chosen, itself or one of its chart tabs, and is written where it lives', () => {
    const board = layoutOf(chart('c1', { settings: LINE }), { id: 'wl', type: 'watchlist', opts: { settings: { bg: '#000' } }, wtabs: [
      { id: 'n1', type: 'news', opts: {} }, { id: 'wt1', type: 'chart', opts: { settings: AREA, chartTabs: [{ id: 't9' }] } }] })
    expect(locateOwnChartSettings(raw(board), null)).toEqual({ widgetId: 'c1', tabIndex: null, empty: false })   // never unless chosen
    expect(chooseMainChart(board, null, 'wl:wt1')).toEqual(['wl:wt1'])
    expect(chooseMainChart(board, null, 'wl:n1')).toBeNull()          // a news tab is no chart
    expect(chooseMainChart(board, null, 'wl')).toBeNull()
    expect(mainChartKeyOf(raw(board), '["wl:wt1"]')).toBe('wl:wt1')
    expect(mainChartKeyOf(raw(board), '["wl:wt1:t9"]')).toBe('wl:wt1:t9')
    expect(resolveOwnChartSettingsSource(raw(board), '["wl:wt1"]')).toEqual(AREA)
    const next = withOwnChartSettings(board, '["wl:wt1"]', LINE)
    expect(next.widgets[2].wtabs[1].opts).toEqual({ settings: LINE, chartTabs: [{ id: 't9' }] })
    expect(next.widgets[2].opts).toBe(board.widgets[2].opts)          // the watchlist's own look is not the chart's
    expect(next.widgets[2].wtabs[0]).toBe(board.widgets[2].wtabs[0])
    expect(next.widgets[1]).toBe(board.widgets[1])
    expect(withOwnChartSettings(board, '["wl:wt1:t9"]', LINE).widgets[2].wtabs[1].opts.chartTabs[0]).toEqual({ id: 't9', settings: LINE })
  })

  it('on a board whose only chart sits in a widget tab, that is the main chart', () => {
    const board = layoutOf({ id: 'wl', type: 'watchlist', wtabs: [{ id: 'wt1', type: 'chart', opts: { settings: AREA } }] })
    expect(resolveOwnChartSettingsSource(raw(board), null)).toEqual(AREA)
    expect(mainChartKeyOf(raw(board), null)).toBeNull()
  })

  it('choosing leads the list, drops this board\'s older choice, keeps other layouts\' choices, and refuses a key not here', () => {
    expect(chooseMainChart(tabbed, '["c1","other-layout"]', 'c2')).toEqual(['c2', 'other-layout'])
    expect(chooseMainChart(tabbed, null, 'c1:t2')).toEqual(['c1:t2'])
    expect(chooseMainChart(tabbed, '["c1"]', 'nope')).toBeNull()
    expect(chooseMainChart(tabbed, JSON.stringify(Array.from({ length: 40 }, (_, i) => `x${i}`)), 'c2')).toHaveLength(20)
  })
  it('names the main chart only when there is more than one chart to choose from', () => {
    expect(mainChartKeyOf(raw(tabbed), null)).toBe('c1')
    expect(mainChartKeyOf(raw(tabbed), '["c1:t2"]')).toBe('c1:t2')
    expect(mainChartKeyOf(raw(layoutOf(chart('c1', { settings: LINE }))), null)).toBeNull()
    expect(mainChartKeyOf('{bad', null)).toBeNull()
  })
  it('says whose settings a write lands on, for a board\'s only chart too', () => {
    expect(mainChartIdOf(raw(tabbed), null)).toBe('c1')
    expect(mainChartIdOf(raw(tabbed), '["c1:t2"]')).toBe('c1:t2')
    expect(mainChartIdOf(raw(layoutOf(chart('c1', { settings: LINE }))), null)).toBe('c1')
    expect(mainChartIdOf(raw(layoutOf()), null)).toBeNull()
    expect(mainChartIdOf('{bad', null)).toBeNull()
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
