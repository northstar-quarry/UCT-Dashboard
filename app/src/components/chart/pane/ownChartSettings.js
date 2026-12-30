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

// WHERE the winning settings sit in ONE chart: its main-tab `opts.settings` if non-empty (tabIndex null), else the first
// `opts.chartTabs[]` entry that has non-empty settings (its index), else undefined. A chart whose settings is
// absent/`{}`/`null` is NOT a candidate — that's the whole point, since an untouched one carries nothing worth
// resolving to.
function pickSlot(opts) {
  if (isNonEmptySettingsObj(opts?.settings)) return null
  const i = chartTabsOf(opts).findIndex((t) => isNonEmptySettingsObj(t?.settings))
  return i >= 0 ? i : undefined
}

const chartTabsOf = (opts) => (Array.isArray(opts?.chartTabs) ? opts.chartTabs : [])

// Every chart on a board: the chart widgets, then the charts that sit in another widget's tabs (`wtabs`). `id` is the id
// each one's ChartWidget is given (`<widget id>` or `<widget id>:<widget tab id>`).
function chartHosts(widgets) {
  const tabs = []
  for (const w of widgets) {
    for (const t of (Array.isArray(w?.wtabs) ? w.wtabs : [])) {
      if (t?.type === 'chart' && t.id) tabs.push({ id: `${w.id}:${t.id}`, widgetId: w.id, wtabId: t.id, opts: t.opts })
    }
  }
  return [...widgets.filter((w) => w?.type === 'chart').map((w) => ({ id: w.id, widgetId: w.id, wtabId: null, opts: w.opts })), ...tabs]
}

// The answer's shape; `wtabId` is there only for a chart in a widget tab.
function slotAt(host, tabIndex) {
  const settings = tabIndex == null ? host.opts?.settings : host.opts.chartTabs[tabIndex].settings
  return { widgetId: host.widgetId, ...(host.wtabId ? { wtabId: host.wtabId } : {}), tabIndex, empty: !isNonEmptySettingsObj(settings) }
}
const hostAt = (hosts, at) => hosts.find((h) => h.widgetId === at.widgetId && h.wtabId === (at.wtabId ?? null))

// `charts_default_chart_widget`: the chart(s) the member chose as their MAIN chart (the chart menu's "Use as my main
// chart", owner go 2026-12-22). A list of keys, newest choice first, so every saved layout keeps its own choice (the
// first key found on the board wins). A key is ChartWidget's own `paneChartId`: the chart's id (chartHosts), or
// `<that id>:<chart tab id>` for a chart tab. A bare or JSON-quoted id is accepted too; any other shape is no choice.
const MAX_CHOICES = 20
function chosenChartKeys(raw) {
  let v = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { v = raw } }
  return (Array.isArray(v) ? v : [v]).filter((k) => typeof k === 'string' && k)
}

// The slot one key names on this board, or null when it names none. A choice stands even while that chart has no
// settings of its own (`empty`): it draws the chart_settings seed, and so then does every chart that follows it.
function slotOfKey(hosts, key) {
  const named = hosts.find((h) => h.id === key)
  if (named) return slotAt(named, null)
  for (const h of hosts) {
    const i = chartTabsOf(h.opts).findIndex((t) => t?.id && `${h.id}:${t.id}` === key)
    if (i >= 0) return slotAt(h, i)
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
// before its first tab with settings; charts in another widget's tabs only when chosen, or when the board has no chart
// widget). `{ widgetId, wtabId?, tabIndex, empty }`: tabIndex null = the main `opts.settings`. `empty: true` when no chart widget carries settings (the chart_settings seed is
// what draws): the slot is then the named default chart widget, else the first chart widget — where
// a first edit belongs. null when there is no chart or the pref is unreadable. NEVER throws.
// (Multi chart, owner 2026-12-05: a cell's edits are written HERE, so the cells and the main chart
// cannot disagree about which blob is "my chart".)
export function locateOwnChartSettings(workspaceLayoutRaw, defaultWidgetIdRaw) {
  try {
    const widgets = parseWidgets(workspaceLayoutRaw)
    if (!widgets) return null
    const hosts = chartHosts(widgets)
    if (hosts.length === 0) return null

    for (const key of chosenChartKeys(defaultWidgetIdRaw)) {
      const at = slotOfKey(hosts, key)
      if (at) return at
    }
    const own = hosts.filter((h) => !h.wtabId)
    const scan = own.length ? own : hosts
    for (const host of scan) {
      const slot = pickSlot(host.opts)
      if (slot !== undefined) return slotAt(host, slot)
    }
    return slotAt(scan[0], null)
  } catch {
    return null
  }
}

// The main chart's key (the shape a choice is stored in), or null when the board has fewer than two charts to choose
// between: then there is nothing to mark and nothing to pick.
export function mainChartKeyOf(layout, defaultWidgetIdRaw) {
  try {
    const hosts = chartHosts(parseWidgets(layout) || [])
    if (hosts.reduce((n, h) => n + 1 + chartTabsOf(h.opts).length, 0) < 2) return null
    return mainChartIdOf(layout, defaultWidgetIdRaw)
  } catch {
    return null
  }
}

/** The chart `locateOwnChartSettings` writes to, by the id its own pane goes by (`chartId`); null with no chart on the
 *  board. Unlike `mainChartKeyOf`, a board's only chart has one: its changes are kept under this id (indicatorHistoryStore). */
export function mainChartIdOf(layout, defaultWidgetIdRaw) {
  try {
    const hosts = chartHosts(parseWidgets(layout) || [])
    const at = locateOwnChartSettings(layout, defaultWidgetIdRaw)
    if (!at) return null
    const host = hostAt(hosts, at)
    return at.tabIndex == null ? host.id : `${host.id}:${host.opts.chartTabs[at.tabIndex].id}`
  } catch {
    return null
  }
}

// The stored choice after the member picks `key` on this board: it leads, this board's older choice goes, and the
// choices made on other layouts stay. null when `key` names no chart here (nothing is written).
export function chooseMainChart(layout, defaultWidgetIdRaw, key) {
  const hosts = chartHosts(parseWidgets(layout) || [])
  if (!slotOfKey(hosts, key)) return null
  return [key, ...chosenChartKeys(defaultWidgetIdRaw).filter((k) => !slotOfKey(hosts, k))].slice(0, MAX_CHOICES)
}

// The chart the member CHOSE on this board (never the fallback): `{ id, settings }`, id = its ChartWidget's id and
// settings null while it has none of its own. null when nothing on this board was chosen.
export function chosenMainChart(layout, defaultWidgetIdRaw) {
  try {
    const hosts = chartHosts(parseWidgets(layout) || [])
    const key = chosenChartKeys(defaultWidgetIdRaw).find((k) => slotOfKey(hosts, k))
    if (!key) return null
    const at = slotOfKey(hosts, key)
    const host = hostAt(hosts, at)
    return { id: host.id, settings: at.empty ? null : at.tabIndex == null ? host.opts.settings : host.opts.chartTabs[at.tabIndex].settings }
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
    const { opts } = hostAt(chartHosts(parseWidgets(workspaceLayoutRaw)), at)
    return at.tabIndex == null ? opts.settings : opts.chartTabs[at.tabIndex].settings
  } catch {
    return null
  }
}

// The layout with `nextSettings` written where the main chart keeps its settings (see
// locateOwnChartSettings). A new object; every widget and tab it does not write keeps its identity.
// null when the layout has no chart (the caller writes the chart_settings seed instead).
export function withOwnChartSettings(layout, defaultWidgetIdRaw, nextSettings) {
  const at = locateOwnChartSettings(layout, defaultWidgetIdRaw)
  if (!at) return null
  const parsed = typeof layout === 'string' ? JSON.parse(layout) : layout
  const patched = (opts) => (at.tabIndex == null
    ? { ...(opts || {}), settings: nextSettings }
    : { ...opts, chartTabs: opts.chartTabs.map((t, i) => (i === at.tabIndex ? { ...t, settings: nextSettings } : t)) })
  return {
    ...parsed,
    widgets: parsed.widgets.map((w) => {
      if (w?.id !== at.widgetId) return w
      if (at.wtabId) return { ...w, wtabs: w.wtabs.map((t) => (t?.id === at.wtabId ? { ...t, opts: patched(t.opts) } : t)) }
      return w.type === 'chart' ? { ...w, opts: patched(w.opts) } : w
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
