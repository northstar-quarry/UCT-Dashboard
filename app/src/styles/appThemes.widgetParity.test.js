// Same theme on the app (Settings → Appearance) and on the widgets (Widget settings → Board →
// Colors → UCT theme) = the widgets' frames match the site's (owner 2026-12-14). It held for the
// hand-tuned themes (Slate…) and broke for the ones built from a chart theme (Electric…): the board
// gave those widgets the chart's designed canvas instead of the app theme's surface, so the frame
// (the app's --border over the widget canvas, ChartsWorkspace.module.css .widget/.widgetUct) sat on
// a different tone than the rail and panels (the same --border over --bg-surface).
// This holds it for EVERY theme that is both an app theme and a widget theme.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CHART_THEME_BY_ID, appThemeToChartTheme, boardThemeFor, mapThemeToWidgetSettings,
  themeWithAppSurface, widgetDefaultsForAppTheme, widgetThemeWithAppSurface,
} from '../components/chart/chartThemes'
import { APP_THEMES } from './appThemes'

// Every app theme with a widget (chart-catalog) theme of the same name: the pairs a member can pick on both sides.
const PAIRS = APP_THEMES
  .map(app => ({ app, widget: CHART_THEME_BY_ID[appThemeToChartTheme('uct:' + app.id)] }))
  .filter(p => p.widget)

const WIDGET_TYPES = ['watchlist', 'scanner', 'themes', 'fundamentals', 'breadth', 'news', 'calendar', 'optionsflow', 'aisearch']

describe('app theme ⇄ widget theme: one frame', () => {
  it('covers every app theme, the hand-tuned and the ones built from a chart theme', () => {
    expect(PAIRS.length).toBe(APP_THEMES.filter(t => appThemeToChartTheme('uct:' + t.id)).length)
    expect(PAIRS.some(p => p.app.id === 'slate' && !p.app.fromChart)).toBe(true)
    expect(PAIRS.some(p => p.app.id === 'electric' && p.app.fromChart)).toBe(true)
    expect(PAIRS.filter(p => p.app.fromChart).length).toBeGreaterThan(30)
  })

  it.each(PAIRS.map(p => [p.app.id, p]))('%s: a widget wears the app theme\'s surface, so its border tokens are the site\'s', (_id, { app, widget }) => {
    const surface = app.tokens['--bg-surface']
    const themed = widgetThemeWithAppSurface(widget)
    // The tokens the widget frame paints with: its canvas + the app's --border/--border-accent.
    expect({ canvas: themed.bg, gradient: themed.bgGradient, border: app.tokens['--border'], borderAccent: app.tokens['--border-accent'] })
      .toEqual({ canvas: surface, gradient: null, border: app.tokens['--border'], borderAccent: app.tokens['--border-accent'] })
    for (const type of WIDGET_TYPES) {
      const s = mapThemeToWidgetSettings({}, boardThemeFor(type, widget), type)
      expect([type, s.bgMode, s.bg], type).toEqual([type, 'solid', surface])
      // ... exactly what an untouched widget shows under that app theme
      expect(s.bg, type).toBe(widgetDefaultsForAppTheme(type, 'uct:' + app.id, {}).bg)
    }
  })

  it('the widget frame draws with the app\'s own --border, over the widget canvas', () => {
    const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../pages/charts/ChartsWorkspace.module.css'), 'utf8')
    expect(css).toMatch(/\.widget \{\s*background: var\(--widget-canvas[^;]*;\s*border: 1px solid var\(--border[,)]/)
    expect(css).toMatch(/\.widgetUct \{[^}]*border-color: color-mix\(in srgb, var\(--border[,)]/)
  })

  it('charts keep a derived theme\'s designed canvas (owner 12-14); a hand-tuned twin still paints the surface', () => {
    const electric = CHART_THEME_BY_ID.electric
    expect(themeWithAppSurface(electric).bg).toBe(electric.bg)
    expect(boardThemeFor('chart', electric).bg).toBe(electric.bg)
    const slate = APP_THEMES.find(t => t.id === 'slate')
    expect(boardThemeFor('chart', CHART_THEME_BY_ID.slate).bg).toBe(slate.tokens['--bg-surface'])
  })

  it('a chart theme with no app twin keeps its own canvas on widgets too', () => {
    const lone = Object.values(CHART_THEME_BY_ID).find(t => !APP_THEMES.some(a => appThemeToChartTheme('uct:' + a.id) === t.id)
      && !['graphite', 'obsidian', 'light'].includes(t.id))
    if (!lone) return
    expect(widgetThemeWithAppSurface(lone)).toBe(lone)
  })
})
