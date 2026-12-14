// app/src/components/chart/chartThemes.js — UCT Chart Themes catalog + apply helper
//
// A "UCT theme" is a curated VISUAL SKIN for a chart. Unlike PRESETS/templates
// (chartDefaults.js), which snapshot a WHOLE settings blob (indicators,
// timeframes, header layout and all), a theme touches ONLY the visual layer:
// candle colors, canvas background, grid, text, crosshair, volume colors, the
// moving-average line colors, and the watermark tint — plus the up/down-derived
// bits (day-change readout, earnings markers, prev-day H/L lines) so the whole
// chart reads as one palette. Everything else the user set up is preserved.
//
// `applyThemeToSettings(settings, theme)` is a PURE merge: spread the existing
// blob, override the visual keys, mark `preset: 'custom'`. It never toggles an
// indicator, changes a timeframe favorite, or rewrites the header layout. The
// gallery UI lives in ChartThemesModal.jsx; the button that opens it is in
// ChartSettingsModal's header. "Apply to all charts" rides the same helper via
// the workspace (patchOptsWithTheme + ChartsWorkspace.applyThemeToAllCharts).

import { APP_THEME_BY_ID } from '../../styles/appThemes'
import { parseColor, parseColorAlpha } from '../../utils/dividerColor'
import { isAdoptedSlot, recolorAdoptedAverage } from './maAdoption'
import { THEME_FAMILIES, CHART_THEMES } from './chartThemeCatalog'
export { THEME_FAMILIES, CHART_THEMES }

export const CHART_THEME_BY_ID = Object.fromEntries(CHART_THEMES.map(t => [t.id, t]))

// Perceived luminance (0..1) of a #rrggbb color. Used to decide whether the
// OHLCV legend must be forced dark so it stays readable on a light canvas.
function _luminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim())
  if (!m) return 0
  const n = parseInt(m[1], 16)
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
}

// ⭐ THE ONE RULE FOR THE LEGEND'S INK: dark ink on a light canvas, light ink on a dark one,
// decided by the luminance of the CANVAS the legend is drawn over. `applyThemeToSettings` below
// stores it as `header.colors.legend` when a /charts theme is applied, and StockChart falls back
// to it when that key is unset — so the legend follows the chart's canvas, never the APP theme.
// (Unset, the legend used to take the app's `--text-*` tokens over a canvas painted from
// chart_settings: a light app theme over the default dark canvas measured 2.28:1 in WebKit.)
// The choice is the ink with the higher WCAG contrast against the canvas. On every catalogued
// theme that is the same answer the old `perceived luminance > 0.6` split gave (railed in
// chartThemes.legendInk.test.js); it differs only on mid-grey canvases a member can pick, where
// the old split put #d6d8dd on #959595 (2.1:1) although #1c2128 reads at 5.4:1 there.
export const LEGEND_INK_ON_LIGHT = '#1c2128'
export const LEGEND_INK_ON_DARK = '#d6d8dd'
function _wcagLum([r, g, b]) {
  const f = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const _ratio = (a, b) => { const [x, y] = [_wcagLum(a), _wcagLum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const _INK_LIGHT_RGB = parseColor(LEGEND_INK_ON_LIGHT)
const _INK_DARK_RGB = parseColor(LEGEND_INK_ON_DARK)

/** The canvas colour a legend actually sits on, as [r,g,b]: `bg` parsed by the app's one colour
 *  parser (utils/dividerColor), and — when it carries alpha (the colour menu's opacity slider can
 *  store an 8-digit canvas) — composited over `under`, the opaque surface the chart is mounted
 *  on (black when the caller cannot say). null when `bg` is unreadable. */
export function legendCanvasRgb(bg, under = null) {
  const p = parseColorAlpha(bg)
  if (!p) return null
  if (p.a >= 1) return p.rgb
  const u = (under && parseColor(under)) || [0, 0, 0]
  return p.rgb.map((c, i) => Math.round(c * p.a + u[i] * (1 - p.a)))
}

/** WCAG contrast of text `fg` (any colour the parser reads; its own alpha times `opacity`)
 *  against the opaque canvas `canvasRgb`. null when `fg` is unreadable. */
export function legendTextContrast(fg, canvasRgb, opacity = 1) {
  const p = parseColorAlpha(fg)
  if (!p || !canvasRgb) return null
  const a = p.a * opacity
  const comp = p.rgb.map((c, i) => c * a + canvasRgb[i] * (1 - a))
  return _ratio(comp, canvasRgb)
}

export function legendInkForCanvas(bg, under = null) {
  const c = legendCanvasRgb(bg, under)
  if (!c) return LEGEND_INK_ON_DARK            // unreadable canvas: the dark-canvas ink, as before
  return _ratio(_INK_LIGHT_RGB, c) > _ratio(_INK_DARK_RGB, c) ? LEGEND_INK_ON_LIGHT : LEGEND_INK_ON_DARK
}

// Return `color` at alpha `a` as an rgba() string. Handles #rgb / #rrggbb / #rrggbbaa
// and rgb()/rgba() (overriding any existing alpha). Passes anything else through.
function _rgbaAlpha(color, a) {
  if (!color || typeof color !== 'string') return color
  const s = color.trim()
  if (s[0] === '#') {
    let h = s.slice(1)
    if (h.length === 3) h = h.split('').map(c => c + c).join('')
    if (h.length === 6 || h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16)
      return `rgba(${r}, ${g}, ${b}, ${a})`
    }
    return color
  }
  const m = s.match(/rgba?\(([^)]+)\)/i)
  if (m) {
    const p = m[1].split(',').map(x => x.trim())
    if (p.length >= 3) return `rgba(${p[0]}, ${p[1]}, ${p[2]}, ${a})`
  }
  return color
}

// High-contrast readable ink for a given canvas color — bright on a dark canvas,
// near-black on a light one. Used for widget DATA text (symbol/price/volume/etc.),
// which must read crisply in dense rows rather than fade like the muted chart-axis
// text does. `theme.text` is intentionally subtle for the big chart canvas; widgets
// use this instead so their text always stands out.
export function readableInk(bg) {
  return _luminance(bg) > 0.55 ? '#14181d' : '#e8e8ec'
}

/**
 * Merge a theme's VISUAL layer over an existing chart-settings blob. Pure — never
 * mutates `settings`. Non-visual settings (indicators, timeframes, header layout,
 * chart type, scales, comparisons, drawings) pass straight through untouched.
 *
 * `settings` may be a fully-merged blob, a partial stored blob, or a seed — the
 * spread preserves whatever is there and only the visual keys below are replaced.
 */
export function applyThemeToSettings(settings, theme) {
  if (!theme) return settings
  const s = settings || {}
  const up = theme.up
  const down = theme.down
  const upWick = theme.upWick || up
  const downWick = theme.downWick || down
  const upBorder = theme.upBorder || up
  const downBorder = theme.downBorder || down
  const maColors = Array.isArray(theme.ma) ? theme.ma : []

  // Overlays merge POSITIONALLY (same rule mergeChartSettings uses): only recolor
  // each slot that has a themed color, keep enabled/type/period exactly as the
  // user has them. A slot past the theme's palette keeps its current color. The
  // themed MA color is softened to 75% opacity (owner default) so the price action
  // reads above the moving averages.
  const overlays = Array.isArray(s.overlays)
    ? s.overlays.map((o, i) => (maColors[i] ? { ...o, color: _rgbaAlpha(maColors[i], 0.75) } : { ...o }))
    : s.overlays

  const bgGrad = theme.bgGradient
  const wm = theme.watermark || theme.text

  // The legend + header title sit top-left, so a gradient's TOP color is what they
  // render over. Both are set EXPLICITLY every time (never left to inherit a stale
  // color from a prior theme) and chosen by background luminance so they stay
  // readable on any canvas — dark ink on a light canvas, light ink on a dark one.
  // `legend` is ONE color applied to BOTH the OHLCV labels and their values, so the
  // two always match (ChartPane feeds it to StockChart's single `legendColor`).
  const legendBg = bgGrad ? bgGrad.top : theme.bg
  const isLightBg = _luminance(legendBg) > 0.6
  const legend = theme.legend || legendInkForCanvas(legendBg)
  const title = theme.title || (isLightBg ? '#14181d' : '#e8e8ec')

  const out = {
    ...s,
    preset: 'custom',
    // Canvas
    background: bgGrad ? bgGrad.bottom : (theme.bg || s.background),
    bgMode: bgGrad ? 'gradient' : 'solid',
    bgGradient: bgGrad ? { top: bgGrad.top, bottom: bgGrad.bottom } : (s.bgGradient),
    textColor: theme.text || s.textColor,
    grid: { ...(s.grid || {}), color: theme.grid || (s.grid || {}).color },
    crosshair: { ...(s.crosshair || {}), color: theme.crosshair || theme.text || (s.crosshair || {}).color },
    // Candles
    candles: {
      ...(s.candles || {}),
      upColor: up, downColor: down,
      upWick, downWick, upBorder, downBorder,
      oneColor: up,
    },
    // Volume — the MA line matches the on-chart SMA50 (overlay index 2) at the same
    // 75% opacity, so the two read as one color per theme (owner default).
    volume: {
      ...(s.volume || {}),
      upColor: theme.volUp || up,
      downColor: theme.volDown || down,
      maColor: theme.volMa || (maColors[2] ? _rgbaAlpha(maColors[2], 0.75) : (s.volume || {}).maColor),
    },
    overlays,
    watermark: { ...(s.watermark || {}), ...(wm ? { color: wm } : {}) },
    // Up/down-derived readouts so the whole chart reads as one palette. These are
    // COLORS only (not layout): the header day-change pair, earnings E-badge, and
    // the prev-day High/Low reference lines are all semantically up/down colored.
    header: {
      ...(s.header || {}),
      colors: { ...((s.header || {}).colors || {}), dayChangeUp: up, dayChangeDown: down, legend, title },
    },
    markers: { ...(s.markers || {}), earningsBeat: up, earningsMiss: down },
    prevDayLevels: {
      ...(s.prevDayLevels || {}),
      high:  { ...((s.prevDayLevels || {}).high  || {}), color: up },
      low:   { ...((s.prevDayLevels || {}).low   || {}), color: down },
      close: { ...((s.prevDayLevels || {}).close || {}), ...(theme.text ? { color: theme.text } : {}) },
    },
  }
  // ⭐ AN ADOPTED SLOT'S COLOUR LIVES ON ITS INSTANCE (`maAdoption.js`): the
  // recoloured slot above is kept for an older client, and the average a member
  // actually sees is `ovl:<i>` — so the theme's palette lands there, by position,
  // exactly as it always landed on the slot.
  let themed = out
  if (Array.isArray(s.overlays)) {
    s.overlays.forEach((o, i) => {
      if (maColors[i] && isAdoptedSlot(o)) themed = recolorAdoptedAverage(themed, i, _rgbaAlpha(maColors[i], 0.75))
    })
  }
  return themed
}

/**
 * Apply a theme to a widget's `opts` for the "apply to all charts" broadcast:
 * skins the main-tab settings AND every extra chart tab's settings. `seed` is the
 * global chart_settings blob an un-customized surface inherits, so an unedited
 * widget keeps the user's global indicators/layout and only its look changes.
 */
export function patchOptsWithTheme(opts, theme, seed) {
  const o = opts || {}
  const base = o.settings || seed || {}
  const next = { ...o, settings: applyThemeToSettings(base, theme) }
  if (Array.isArray(o.chartTabs)) {
    next.chartTabs = o.chartTabs.map(t =>
      t && typeof t === 'object'
        ? { ...t, settings: applyThemeToSettings(t.settings || seed || {}, theme) }
        : t)
  }
  return next
}

// Visible-but-not-bold gridline for a widget canvas — a light hairline on a dark
// canvas, a dark one on a light canvas. The raw `theme.grid` is tuned faint for a
// big chart and disappears in dense widget rows, so widgets derive their own.
export function readableGrid(bg) {
  return _luminance(bg) > 0.55 ? 'rgba(0,0,0,0.13)' : 'rgba(255,255,255,0.14)'
}

// ── "Apply to all WIDGETS" — theme every widget type ─────────────────────────
//
// Each widget type exposes a DIFFERENT subset of appearance keys. This descriptor
// says, per type: which key(s) carry the DATA text (`text`), whether it has an
// up/down color pair (`updown`) or a pos/neg pair (`posneg`, calendar), a gridline
// (`grid`), or a %-flash tint (`tint`). `mapThemeToWidgetSettings` writes only the
// keys a type understands, merged over its current blob so unrelated prefs (logos,
// fontSize, columns) survive. Text uses high-contrast `readableInk` (never the
// muted chart-axis color); grid uses `readableGrid`; up/down come from the theme.
//
// Two storage models: PER-WIDGET types keep appearance in `opts.settings` (patched
// here); GLOBAL types read a single pref (`WIDGET_GLOBAL_PREF_KEYS`) and are written
// by the workspace instead.
const _WIDGET_THEME_MAP = {
  watchlist:    { text: ['textColor'],              updown: true, grid: true, tint: true },
  scanner:      { text: ['textColor'],              updown: true, grid: true, tint: true },
  themes:       { text: ['symColor'],               updown: true, tint: true },
  fundamentals: { text: ['textColor'],              updown: true },
  breadth:      { text: ['headerColor', 'valueColor'], updown: true },
  optionsflow:  { text: ['textColor'],              updown: true },
  calendar:     { text: ['textColor'],              posneg: true },
  alerts:       { text: ['textColor'] },
  profile:      { text: ['textColor', 'headerColor'], updown: true },
  news:         { text: ['textColor', 'headerColor'], updown: true },
  tradeExchangeNews: { text: ['textColor', 'headerColor'], updown: true },
  researchLibrary: { text: ['textColor', 'headerColor'], updown: true },
  notebook:     { text: ['textColor', 'headerColor'] },
  nhnl:         { text: ['textColor'],              updown: true },
  nhnlPulse:    { text: ['textColor'],              updown: true },
  volumescan:   { text: ['textColor'],              updown: true },
  scatter:      { text: ['textColor'],              updown: true },
  aisearch:     { text: ['textColor'] },
}

// Types whose appearance lives in a single GLOBAL pref (not opts.settings). The
// workspace writes these; patchWidgetOptsWithTheme leaves their opts untouched.
export const WIDGET_GLOBAL_PREF_KEYS = {
  themes: 'theme_tracker_settings',
  fundamentals: 'fundamentals_settings',
  breadth: 'breadth_widget_settings',
  aisearch: 'aisearch_settings',
}
const _PER_WIDGET_TYPES = new Set(['watchlist', 'scanner', 'optionsflow', 'calendar', 'alerts', 'profile', 'news', 'notebook', 'nhnl', 'nhnlPulse', 'volumescan', 'scatter', 'tradeExchangeNews', 'researchLibrary'])
const _hex6 = (c) => /^#[0-9a-f]{6}$/i.test(c || '')

export function mapThemeToWidgetSettings(base, theme, type) {
  const cfg = _WIDGET_THEME_MAP[type]
  if (!theme || !cfg) return base
  const b = base || {}
  const grad = theme.bgGradient
  const topBg = grad ? grad.top : theme.bg
  const ink = readableInk(topBg)
  const out = {
    ...b,
    bgMode: grad ? 'gradient' : 'solid',
    bg: grad ? grad.bottom : theme.bg,
    ...(grad ? { bgGradient: { top: grad.top, bottom: grad.bottom } } : {}),
  }
  for (const k of cfg.text) out[k] = ink
  if (cfg.updown) { out.upColor = theme.up; out.downColor = theme.down }
  if (cfg.posneg) { out.posColor = theme.up; out.negColor = theme.down }
  if (cfg.grid) out.gridColor = readableGrid(topBg)
  if (cfg.tint && _hex6(theme.up) && _hex6(theme.down)) {
    out.tintEnabled = true
    out.tintUp = theme.up + '47'    // ~28% alpha, matching the widget defaults
    out.tintDown = theme.down + '47'
  }
  return out
}

// App themes and chart themes are separate registries that share most ids; a few
// differ. Map the current APP theme → the chart theme that matches it. Returns a
// valid chart-theme id or null.
const _APP_TO_CHART_THEME = {
  forest: 'deep-forest', navy: 'midnight-navy', softblue: 'soft-blue', coolgray: 'cool-gray',
}
export function appThemeToChartTheme(appTheme) {
  if (!appTheme) return null
  if (appTheme === 'dark' || appTheme === 'default') return 'graphite'   // Basics default
  if (appTheme === 'oled') return 'obsidian'
  if (appTheme === 'light') return 'light'
  const raw = String(appTheme).replace(/^uct:/, '')
  const id = _APP_TO_CHART_THEME[raw] || raw
  return CHART_THEME_BY_ID[id] ? id : null
}

// The app theme's SURFACE color — the tone of the left sidebar + the top header
// bar (--bg-surface), which is LIGHTER than the page canvas (--bg). Widgets adopt
// this as their canvas so they read as a card lifted off the background instead of
// blending into it (owner request 2026-08-27). Covers every app theme: the catalog
// (APP_THEME_BY_ID), the two base themes (oled/light), and 'default'/'dark' →
// graphite. `family` picks the fallback chart theme for the ink/up-down mapping.
export function appThemeSurface(appTheme) {
  const t = appTheme ? String(appTheme) : ''
  // A `uct:<id>` value applies that catalog theme's own inline tokens (Layout.jsx).
  if (t.startsWith('uct:')) {
    const th = APP_THEME_BY_ID[t.slice(4)]
    if (th) return { bg: th.tokens['--bg-surface'], elevated: th.tokens['--bg-elevated'], family: th.family }
  }
  if (t === 'oled') return { bg: '#0a0a0a', elevated: '#111111', family: 'dark' }
  if (t === 'light') return { bg: '#f4f5f6', elevated: '#ffffff', family: 'light' }
  // Everything else — 'graphite'/'dark'/'default'/null/unknown — is NOT a uct: theme,
  // so Layout applies data-theme="dark" and the tokens.css :root base shows through.
  // :root is now the catalog Graphite ramp (2026-08-27): surface #17181b lifts off
  // the #101012 canvas — the sidebar/header tone widgets adopt to stand out.
  return { bg: '#17181b', elevated: '#1d1f23', family: 'dark' }
}

// A CHART theme id → the APP theme it corresponds to (the inverse of the app→chart
// map), or null for a chart theme with no app-theme twin (Warm Charcoal, Midnight,
// gradients, vibrant…). Used so that APPLYING an app-mirrored chart theme (Graphite,
// Slate, Carbon, Navy…) to a widget/chart uses that app theme's SURFACE as the canvas,
// same as picking the app theme itself.
const _CHART_TO_APP_THEME = { 'deep-forest': 'forest', 'midnight-navy': 'navy', 'soft-blue': 'softblue', 'cool-gray': 'coolgray' }
export function chartThemeToAppTheme(chartId) {
  if (!chartId) return null
  if (chartId === 'graphite') return 'graphite'   // Basics default → :root base surface
  if (chartId === 'obsidian') return 'oled'
  if (chartId === 'light') return 'light'
  const appId = _CHART_TO_APP_THEME[chartId] || chartId
  // An app theme BUILT from a chart theme (fromChart) is not a twin: the chart keeps its own canvas.
  const app = APP_THEME_BY_ID[appId]
  return app && !app.fromChart ? 'uct:' + appId : null
}

// Given a CHART theme object, if its id mirrors an app theme, return a clone whose
// canvas (`bg`) is that app theme's SURFACE tone (solid — a lifted card). Chart themes
// with no app twin pass through unchanged (they keep their own designed background).
export function themeWithAppSurface(theme) {
  if (!theme || !theme.id) return theme
  const app = chartThemeToAppTheme(theme.id)
  if (!app) return theme
  const surf = appThemeSurface(app)
  return surf ? { ...theme, bg: surf.bg, bgGradient: null } : theme
}

// THE all-charts theme apply — what Chart Settings → 🎨 does with scope "all charts"
// (ChartsWorkspace.applyThemeToAllCharts) and what UCT Agent's chart.applyThemeAll does. Pure:
// every chart widget and every chart TAB gets the theme (app-mirrored themes paint the app
// surface), and the layout remembers it as the default look for new charts.
export function themeAllChartWidgets(widgets, rawTheme, seed) {
  const theme = themeWithAppSurface(rawTheme)
  const next = (widgets || []).map(w => {
    let nw = w
    if (w.type === 'chart') nw = { ...nw, opts: patchOptsWithTheme(nw.opts, theme, seed) }
    if (Array.isArray(w.wtabs) && w.wtabs.some(t => t?.type === 'chart')) {
      nw = { ...nw, wtabs: nw.wtabs.map(t => (t?.type === 'chart' ? { ...t, opts: patchOptsWithTheme(t.opts, theme, seed) } : t)) }
    }
    return nw
  })
  return { widgets: next, layoutTheme: { id: rawTheme.id, scope: 'charts' } }
}

// THE one-chart theme apply — what Chart Settings → 🎨 does with scope "this chart"
// (ChartSettingsModal.applyTheme) and what UCT Agent's chart.applyTheme does. One function so
// the two can never diverge: an app-mirrored theme paints the app SURFACE as its canvas.
export function applyThemeToOneChart(settings, theme) {
  return applyThemeToSettings(settings, themeWithAppSurface(theme))
}

// The DEFAULT appearance a widget should show when uncustomized, matched to the app
// theme. Two things happen here:
//   1. The widget CANVAS uses the app theme's SURFACE (sidebar/header) color, not
//      the darker page background — so the widget stands off the canvas cleanly.
//   2. EVERY app theme themes its widgets: a theme with a matching chart theme uses
//      it for the ink/up-down/tint mapping; one without (e.g. Carbon) falls back to
//      a family default (graphite / light) so its widgets still match instead of
//      showing a fixed near-black. Returns `base` unchanged only if nothing resolves.
export function widgetDefaultsForAppTheme(type, appTheme, base) {
  const surf = appThemeSurface(appTheme)
  let id = appThemeToChartTheme(appTheme)
  if (!id) id = surf?.family === 'light' ? 'light' : 'graphite'
  const theme = CHART_THEME_BY_ID[id]
  if (!theme) return base
  // Swap the canvas to the app theme's surface (solid — a lifted card, no gradient).
  const themed = surf ? { ...theme, bg: surf.bg, bgGradient: null } : theme
  return mapThemeToWidgetSettings(base, themed, type)
}

// GLOBAL-PREF widgets (theme tracker / breadth / fundamentals / AI search) store
// appearance in ONE pref shared across every layout, so a value written under one app
// theme would otherwise shadow another. Stamp every write with the app theme it was
// made under (`_appTheme`) and honor a saved pref ONLY when its stamp matches the
// widget's placed theme; otherwise (different theme, or a legacy un-stamped pref)
// follow the current app theme's default. Net effect: a NEW widget always matches the
// current app theme, an existing widget keeps what it was set to under that theme, and
// a genuine per-theme customization is preserved.
export function tagAppTheme(settings, appTheme) {
  return { ...(settings || {}), _appTheme: appTheme == null ? null : String(appTheme) }
}
export function resolveGlobalPrefSettings(saved, placedTheme, defaultsForTheme) {
  const pt = placedTheme == null ? null : String(placedTheme)
  if (saved && typeof saved === 'object' && saved._appTheme === pt) return saved
  return defaultsForTheme(placedTheme)
}

/**
 * Patch ONE PER-WIDGET widget's (or widget-tab's) opts to adopt `theme`. Charts get
 * the full chart mapping (incl. chart tabs); watchlist/scanner/optionsflow/calendar/
 * alerts/profile/news get their opts.settings mapped. GLOBAL-pref widgets (themes/
 * fundamentals/breadth/aisearch) are handled by the workspace via their pref, so
 * their opts pass through unchanged here.
 */
export function patchWidgetOptsWithTheme(type, opts, theme, chartSeed) {
  if (type === 'chart') return patchOptsWithTheme(opts, theme, chartSeed)
  if (_PER_WIDGET_TYPES.has(type)) {
    const o = opts || {}
    return { ...o, settings: mapThemeToWidgetSettings(o.settings || {}, theme, type) }
  }
  return opts || {}
}
