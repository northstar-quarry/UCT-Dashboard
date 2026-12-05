// The own-chart settings RESOLUTION, hooks-free. useChartSurfaceSettings is
// the render-time consumer; capture-time consumers (journal chart embeds
// freeze the blob at insert) import from here so the pure journal core never
// drags React/usePreferences into its module graph. ONE authority for the
// resolution order: named default widget → board scan → chart_settings seed
// → defaults. (Extracted verbatim from useChartSurfaceSettings.js, which
// re-exports these — see that file's doc comments for the full history.)

import { mergeChartSettings } from '../chartDefaults'
import { mergeSettingsOverride } from '../instanceShape'

function isNonEmptySettingsObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0
}

// WHERE the winning settings sit in ONE chart widget: its main-tab `opts.settings` if non-empty
// (tabIndex null), else the first `opts.chartTabs[]` entry that has non-empty settings (its index),
// else undefined. A widget whose settings is absent/`{}`/`null` is NOT a candidate — that's the
// whole point, since an untouched widget carries nothing worth resolving to.
function pickWidgetSlot(widget) {
  if (isNonEmptySettingsObj(widget?.opts?.settings)) return null
  const tabs = widget?.opts?.chartTabs
  if (Array.isArray(tabs)) {
    const i = tabs.findIndex((t) => isNonEmptySettingsObj(t?.settings))
    if (i >= 0) return i
  }
  return undefined
}

function settingsAt(widget, tabIndex) {
  return tabIndex == null ? widget.opts.settings : widget.opts.chartTabs[tabIndex].settings
}

// `charts_default_chart_widget` is a plain widget-id pref (forward-wiring —
// no UI sets it yet). setPref only JSON.stringifies non-string values, so a
// string id written directly comes back unquoted; but preferences can also
// round-trip through JSON elsewhere, so defensively unwrap a quoted-string
// shape too. Any other shape (number, object, null) is not a usable id.
function resolveDefaultWidgetId(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'string' && parsed) return parsed
  } catch {
    // Not JSON — the raw string itself IS the id.
  }
  return raw
}

function parseWidgets(workspaceLayoutRaw) {
  if (!workspaceLayoutRaw) return null
  const parsed = typeof workspaceLayoutRaw === 'string' ? JSON.parse(workspaceLayoutRaw) : workspaceLayoutRaw
  return Array.isArray(parsed?.widgets) ? parsed.widgets : null
}

// WHERE the member's main chart keeps its settings in the layout pref — the ONE authority for the
// resolution order (named default widget → first chart widget with settings; a widget's main tab
// before its first tab with settings). `{ widgetId, tabIndex, empty }`: tabIndex null = the main
// `opts.settings`. `empty: true` when no chart widget carries settings (the chart_settings seed is
// what draws): the slot is then the named default chart widget, else the first chart widget — where
// a first edit belongs. null when there is no chart widget or the pref is unreadable. NEVER throws.
// (Multi chart, owner 2026-12-05: a cell's edits are written HERE, so the cells and the main chart
// cannot disagree about which blob is "my chart".)
export function locateOwnChartSettings(workspaceLayoutRaw, defaultWidgetIdRaw) {
  try {
    const widgets = parseWidgets(workspaceLayoutRaw)
    if (!widgets) return null
    const chartWidgets = widgets.filter((w) => w?.type === 'chart')
    if (chartWidgets.length === 0) return null

    const defaultId = resolveDefaultWidgetId(defaultWidgetIdRaw)
    const namedWidget = defaultId ? chartWidgets.find((w) => w?.id === defaultId) : null
    if (namedWidget) {
      const slot = pickWidgetSlot(namedWidget)
      if (slot !== undefined) return { widgetId: namedWidget.id, tabIndex: slot, empty: false }
    }
    for (const widget of chartWidgets) {
      const slot = pickWidgetSlot(widget)
      if (slot !== undefined) return { widgetId: widget.id, tabIndex: slot, empty: false }
    }
    return { widgetId: (namedWidget || chartWidgets[0]).id, tabIndex: null, empty: true }
  } catch {
    return null
  }
}

// Deterministic own-chart resolution over the raw layout pref. Returns the RAW, unmerged blob that
// won (or null). Derived from locateOwnChartSettings — the order lives there only.
export function resolveOwnChartSettingsSource(workspaceLayoutRaw, defaultWidgetIdRaw) {
  try {
    const at = locateOwnChartSettings(workspaceLayoutRaw, defaultWidgetIdRaw)
    if (!at || at.empty) return null
    const widget = parseWidgets(workspaceLayoutRaw).find((w) => w?.type === 'chart' && w.id === at.widgetId)
    return settingsAt(widget, at.tabIndex)
  } catch {
    return null
  }
}

// The layout with `nextSettings` written where the main chart keeps its settings (see
// locateOwnChartSettings). A new object; every widget and tab it does not write keeps its identity.
// null when the layout has no chart widget (the caller writes the chart_settings seed instead).
export function withOwnChartSettings(layout, defaultWidgetIdRaw, nextSettings) {
  const at = locateOwnChartSettings(layout, defaultWidgetIdRaw)
  if (!at) return null
  const parsed = typeof layout === 'string' ? JSON.parse(layout) : layout
  return {
    ...parsed,
    widgets: parsed.widgets.map((w) => {
      if (w?.type !== 'chart' || w.id !== at.widgetId) return w
      if (at.tabIndex == null) return { ...w, opts: { ...(w.opts || {}), settings: nextSettings } }
      const chartTabs = w.opts.chartTabs.map((t, i) => (i === at.tabIndex ? { ...t, settings: nextSettings } : t))
      return { ...w, opts: { ...w.opts, chartTabs } }
    }),
  }
}

// The capture-time twin of the own-chart resolution: the FULL merged settings
// blob for "the user's one chart", from raw prefs. Exported for surfaces that
// freeze the blob at a moment in time (journal chart embeds stamp it at
// insert) instead of subscribing through the hook. Shares the resolver above
// so the resolution ORDER can never drift from what ChartPane renders —
// stamping the bare seed instead is the exact popup "settings trap" of 8/5.
export function resolveOwnChartMergedSettings(prefs = {}) {
  const own = resolveOwnChartSettingsSource(prefs.charts_workspace_layout, prefs.charts_default_chart_widget)
  let seed = prefs.chart_settings
  if (typeof seed === 'string') {
    try { seed = JSON.parse(seed) } catch { seed = null }
  }
  if (!seed || typeof seed !== 'object' || Array.isArray(seed)) seed = null
  // Match the LIVE composition exactly — THREE layers, not two. StockChart
  // builds its base from the chart_settings seed and applies the widget blob
  // as a per-section OVERRIDE (mergeSettingsOverride), so a PARTIAL winning
  // blob composes over the seed's customized sections. mergeChartSettings(own)
  // alone dropped the whole seed layer whenever a widget fragment won —
  // capture-time and render-time disagreed (review finding).
  const base = mergeChartSettings(seed || {})
  return own ? mergeSettingsOverride(base, own) : base
}
