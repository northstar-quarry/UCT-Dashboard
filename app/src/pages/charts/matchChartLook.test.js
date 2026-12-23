import { describe, it, expect } from 'vitest'
import {
  matchChartOn, leadChartWidget, leadChartId, chartLookTheme, leadChartLook, editsOwnLook,
  applyLookToWidgets, globalPrefWrites, followingTypes, placeGlobalPrefWidgets, followsChart,
} from './matchChartLook'
import { CHART_THEME_BY_ID, mapThemeToWidgetSettings, resolveGlobalPrefSettings, tagAppTheme, themeWithAppSurface } from '../../components/chart/chartThemes'
import { paintedSurface } from './uctSurface'

const gradChart = (id, x, y, top = '#0c3a30', bottom = '#0a1838') => ({
  id, type: 'chart', x, y,
  opts: { settings: { bgMode: 'gradient', background: bottom, bgGradient: { top, bottom }, candles: { upColor: '#26a69a', downColor: '#ef5350' } } },
})

describe('matchChartLook', () => {
  it('is ON by default; only a recorded off turns it off', () => {
    expect(matchChartOn({})).toBe(true)
    expect(matchChartOn({ widgets: [] })).toBe(true)
    expect(matchChartOn({ matchChart: { on: true } })).toBe(true)
    expect(matchChartOn({ matchChart: { on: false } })).toBe(false)
    expect(matchChartOn(null)).toBe(false)
  })

  it('follows the named chart, else the top-left one', () => {
    const a = gradChart('a', 6, 0), b = gradChart('b', 0, 0), c = gradChart('c', 0, 8)
    expect(leadChartWidget([a, b, c], 'c').id).toBe('c')
    expect(leadChartWidget([a, b, c], 'gone').id).toBe('b')
    expect(leadChartWidget([{ id: 'w', type: 'watchlist' }], null)).toBe(null)
  })

  it('reads a gradient chart as a gradient look with its up/down colours', () => {
    const t = chartLookTheme(gradChart('a', 0, 0).opts.settings)
    expect(t.bgGradient).toEqual({ top: '#0c3a30', bottom: '#0a1838' })
    expect(t.up).toBeTruthy()
    expect(t.down).toBeTruthy()
  })

  it('paints following widgets and leaves own-look widgets and charts alone', () => {
    const layout = {
      matchChart: { on: true, chartId: 'a' },
      widgets: [
        gradChart('a', 0, 0),
        { id: 'w', type: 'watchlist', opts: {} },
        { id: 'n', type: 'news', opts: { ownLook: true, settings: { bg: '#123456' } } },
        { id: 's', type: 'watchlist', opts: {}, wtabs: [{ id: 't1', type: 'calendar', opts: {} }] },
      ],
    }
    const theme = leadChartLook(layout, {})
    const out = applyLookToWidgets(layout.widgets, theme)
    expect(out[0]).toBe(layout.widgets[0])
    expect(out[1].opts.settings.bgMode).toBe('gradient')
    expect(out[1].opts.settings.bgGradient.top).toBe('#0c3a30')
    expect(out[2]).toBe(layout.widgets[2])
    expect(out[3].wtabs[0].opts.settings.bgGradient.top).toBe('#0c3a30')
    // idempotent: a second pass changes nothing (so the sync can't loop on its own save)
    expect(applyLookToWidgets(out, theme)).toBe(out)
  })

  it('writes the global-pref widgets only when their look (or app-theme stamp) differs', () => {
    const widgets = [gradChart('a', 0, 0), { id: 't', type: 'themes', opts: {} }, { id: 'f', type: 'fundamentals', opts: { ownLook: true } }]
    const theme = chartLookTheme(widgets[0].opts.settings)
    const first = globalPrefWrites(widgets, theme, () => null, 'graphite')
    expect(Object.keys(first)).toEqual(['theme_tracker_settings'])
    expect(first.theme_tracker_settings.bgGradient.top).toBe('#0c3a30')
    expect(first.theme_tracker_settings._appTheme).toBe('graphite')
    const again = globalPrefWrites(widgets, theme, () => first.theme_tracker_settings, 'graphite')
    expect(again).toEqual({})
    expect(Object.keys(globalPrefWrites(widgets, theme, () => first.theme_tracker_settings, 'light'))).toEqual(['theme_tracker_settings'])
    expect([...followingTypes(widgets)]).toEqual(['themes'])
  })

  // Owner 2026-12-14: Board → Colors "UCT theme: Electric" left a Theme Tracker placed under an earlier app
  // theme on its old canvas while Watchlist and News took the theme. The write stamped the CURRENT app theme;
  // the tracker reads its pref only under the theme it was PLACED under. Writer and reader must agree.
  it('re-places the global-pref widgets under the theme a board write stamps, so they honor it', () => {
    const tracker = { id: 't', type: 'themes', opts: { placedTheme: 'uct:gunmetal' } }
    const list = { id: 'w', type: 'watchlist', opts: { placedTheme: 'uct:gunmetal', settings: {} } }
    const tabbed = { id: 'x', type: 'news', opts: {}, wtabs: [{ id: 'x1', type: 'news', opts: {} }, { id: 'x2', type: 'breadth', opts: { placedTheme: 'graphite' } }] }
    const written = tagAppTheme(mapThemeToWidgetSettings({}, themeWithAppSurface(CHART_THEME_BY_ID.electric), 'themes'), 'uct:electric')
    const defaults = () => ({ bg: '#default' })
    // before: the tracker ignores the board's write
    expect(resolveGlobalPrefSettings(written, tracker.opts.placedTheme, defaults).bg).toBe('#default')
    const out = placeGlobalPrefWidgets([tracker, list, tabbed], 'uct:electric')
    expect(out[0].opts.placedTheme).toBe('uct:electric')
    expect(resolveGlobalPrefSettings(written, out[0].opts.placedTheme, defaults)).toBe(written)
    expect(out[1]).toBe(list)                               // per-widget types carry their own settings
    expect(out[2].wtabs[1].opts.placedTheme).toBe('uct:electric')
    expect(out[2].wtabs[0]).toBe(tabbed.wtabs[0])
    // nothing to change → the same array (the chart-link sync must not loop on its own save)
    expect(placeGlobalPrefWidgets(out, 'uct:electric')).toBe(out)
    expect(placeGlobalPrefWidgets(out, null)).toBe(out)
    // the chart link re-places only the widgets that follow the chart
    const own = { id: 'f', type: 'fundamentals', opts: { ownLook: true, placedTheme: 'graphite' } }
    expect(placeGlobalPrefWidgets([own], 'uct:electric', followsChart)[0]).toBe(own)
  })

  it('counts only colour edits as a widget taking its own look', () => {
    expect(editsOwnLook({ bg: '#000' }, { bg: '#111' })).toBe(true)
    expect(editsOwnLook({ bg: '#000', fontSize: 12 }, { bg: '#000', fontSize: 14 })).toBe(false)
  })
})

describe('paintedSurface (UCT header colour)', () => {
  it('reads a gradient canvas by its top stop instead of a hidden toast below it', () => {
    const body = document.createElement('div')
    const page = document.createElement('div')
    page.style.backgroundImage = 'linear-gradient(rgb(12, 58, 48) 0%, rgb(10, 24, 56) 100%)'
    const toast = document.createElement('div')
    toast.style.backgroundColor = 'rgba(12, 12, 12, 0.92)'
    page.appendChild(toast)
    body.appendChild(page)
    document.body.appendChild(body)
    expect(paintedSurface(body)).toBe('rgb(12, 58, 48)')
    body.remove()
  })

  it('still reads a solid canvas', () => {
    const body = document.createElement('div')
    const page = document.createElement('div')
    page.style.backgroundColor = 'rgb(23, 24, 27)'
    body.appendChild(page)
    document.body.appendChild(body)
    expect(paintedSurface(body)).toBe('rgb(23, 24, 27)')
    body.remove()
  })
})

describe('the board follows the main chart the member chose (2026-12-23)', () => {
  const solid = (id, bg, extra = {}) => ({ id, type: 'chart', x: 0, y: 0, opts: { settings: { bgMode: 'solid', background: bg }, ...extra } })
  const b = { ...solid('b', '#222222', { chartTabs: [{ id: 't1', settings: { bgMode: 'solid', background: '#333333' } }] }), x: 6 }
  const news = { id: 'n', type: 'news', x: 0, y: 9, opts: {}, wtabs: [{ id: 'wt', type: 'chart', opts: { settings: { bgMode: 'solid', background: '#444444' } } }] }
  const layout = { widgets: [solid('a', '#111111'), b, news] }
  it.each([[null, 'a', '#111111'], ['["b"]', 'b', '#222222'], ['["b:t1"]', 'b', '#333333'], ['["n:wt"]', 'n:wt', '#444444'], ['["gone"]', 'a', '#111111']])('choice %s: %s leads', (raw, id, bg) => {
    expect(leadChartId(layout, raw)).toBe(id)
    expect(leadChartLook(layout, {}, raw).bg).toBe(bg)
  })
  it('a chart the board was linked to by name comes first, until that chart is gone', () => {
    expect(leadChartId({ ...layout, matchChart: { on: true, chartId: 'a' } }, '["b"]')).toBe('a')
    expect(leadChartLook({ ...layout, matchChart: { on: true, chartId: 'a' } }, {}, '["b"]').bg).toBe('#111111')
    expect(leadChartId({ ...layout, matchChart: { on: true, chartId: 'zz' } }, '["b"]')).toBe('b')
  })
  it('a chosen chart with no settings of its own leads with the seed', () => {
    const l = { widgets: [solid('a', '#111111'), { id: 'c', type: 'chart', x: 6, y: 0, opts: {} }] }
    expect(leadChartLook(l, { bgMode: 'solid', background: '#555555' }, '["c"]').bg).toBe('#555555')
  })
})
