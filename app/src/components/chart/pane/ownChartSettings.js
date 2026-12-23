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

// `charts_default_chart_widget`: the chart(s) the member chose as their MAIN chart (the chart menu's "Use as my main
// chart", owner go 2026-12-22). A list of keys, newest choice first, so every saved layout keeps its own choice (the
// first key found on the board wins). A key is a chart widget's id, or `<widget id>:<chart tab id>` for a chart tab
// (ChartWidget's own `paneChartId`). A bare or JSON-quoted id is accepted too; any other shape is no choice.
const MAX_CHOICES = 20
function chosenChartKeys(raw) {
  let v = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { v = raw } }
  return (Array.isArray(v) ? v : [v]).filter((k) => typeof k === 'string' && k)
}

// The slot one key names on this board, or null when it names none. A choice stands even while that chart has no
// settings of its own (`empty`): it draws the chart_settings seed, and so then does every chart that follows it.
function slotOfKey(chartWidgets, key) {
  const named = chartWidgets.find((w) => w?.id === key)
  if (named) return { widgetId: named.id, tabIndex: null, empty: !isNonEmptySettingsObj(named.opts?.settings) }
  for (const w of chartWidgets) {
    const tabs = Array.isArray(w?.opts?.chartTabs) ? w.opts.chartTabs : []
    const i = tabs.findIndex((t) => t?.id && `${w.id}:${t.id}` === key)
    if (i >= 0) return { widgetId: w.id, tabIndex: i, empty: !isNonEmptySettingsObj(tabs[i].settings) }
  }
  return null
}

function parseWidgets(workspaceLayoutRaw) {
  if (!workspaceLayoutRaw) return null
  const parsed = typeof workspaceLayoutRaw === 'string' ? JSON.parse(workspaceLayoutRaw) : workspaceLayoutRaw
  return Array.isArray(parsed?.widgets) ? parsed.widgets : null
}

// WHERE the member's main chart keeps its settings in the layout pref — the ONE authority for the
// resolution order (the member's chosen chart → first chart widget with settings; a widget's main tab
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

    for (const key of chosenChartKeys(defaultWidgetIdRaw)) {
      const at = slotOfKey(chartWidgets, key)
      if (at) return at
    }
    for (const widget of chartWidgets) {
      const slot = pickWidgetSlot(widget)
      if (slot !== undefined) return { widgetId: widget.id, tabIndex: slot, empty: false }
    }
    return { widgetId: chartWidgets[0].id, tabIndex: null, empty: true }
  } catch {
    return null
  }
}

// The main chart's key (the shape a choice is stored in), or null when the board has fewer than two charts to choose
// between: then there is nothing to mark and nothing to pick.
export function mainChartKeyOf(layout, defaultWidgetIdRaw) {
  try {
    const charts = (parseWidgets(layout) || []).filter((w) => w?.type === 'chart')
    const count = charts.reduce((n, w) => n + 1 + (Array.isArray(w.opts?.chartTabs) ? w.opts.chartTabs.length : 0), 0)
    if (count < 2) return null
    const at = locateOwnChartSettings(layout, defaultWidgetIdRaw)
    if (at?.tabIndex == null) return at?.widgetId ?? null
    return `${at.widgetId}:${charts.find((w) => w.id === at.widgetId).opts.chartTabs[at.tabIndex].id}`
  } catch {
    return null
  }
}

// The stored choice after the member picks `key` on this board: it leads, this board's older choice goes, and the
// choices made on other layouts stay. null when `key` names no chart here (nothing is written).
export function chooseMainChart(layout, defaultWidgetIdRaw, key) {
  const charts = (parseWidgets(layout) || []).filter((w) => w?.type === 'chart')
  if (!slotOfKey(charts, key)) return null
  return [key, ...chosenChartKeys(defaultWidgetIdRaw).filter((k) => !slotOfKey(charts, k))].slice(0, MAX_CHOICES)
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
