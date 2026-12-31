import { useCallback, useMemo, useRef, useState } from 'react'
import usePreferences from '../../../hooks/usePreferences'
const SURFACE_PREF_KEYS = ['chart_settings', 'charts_theme']
const OWN_SURFACE_PREF_KEYS = ['chart_settings', 'charts_theme', 'charts_workspace_layout', 'charts_default_chart_widget']
import { mergeChartSettings } from '../chartDefaults'
import { mergeSettingsOverride } from '../instanceShape'
import { resolveOwnChartSettingsSource } from './ownChartSettings'
import { writeMainChartSettings } from './mainChartWriter'
import { pricesOn, storedPrices } from '../tickerPrices'
import { menuThemeVars } from '../../../utils/dividerColor'

// The resolution itself lives in ownChartSettings.js (hooks-free) so
// capture-time consumers — journal chart embeds freeze the merged blob at
// insert — can import it without dragging React into their module graph.
// Re-exported here so the hook module stays the discoverable front door.
export { resolveOwnChartSettingsSource, resolveOwnChartMergedSettings } from './ownChartSettings'

// Resolves the chart settings a surface should render with, and gives it one
// write sink.
//
//   stored = null, no onStore  -> the user's ONE chart ("your chart,
//                     everywhere"): read from the main /charts chart widget's
//                     settings (falling back to the chart_settings seed), and
//                     WRITE to that same place (mainChartWriter.js), so an edit
//                     made on any surface is the main chart's edit (owner
//                     2026-12-19). This is what every non-workspace surface passes.
//   stored = blob, or onStore  -> a surface that owns its own settings (a
//                     /charts widget or tab, identified by ALWAYS passing
//                     onStore even before its first edit, when stored is still
//                     null). Reads stay on `stored`/the seed; writes go to
//                     onStore and NEVER to the global pref — that isolation is
//                     load-bearing.
export default function useChartSurfaceSettings({ stored = null, onStore = null, chartsTheme = null, sym = null } = {}) {
  const isOwnChartSurface = stored === null && !onStore
  // (2026-11-28) a KEYED preferences reader: it re-renders only when one of these keys changes (usePreferences.js)
  // (a surface that owns its settings never reads the workspace layout: it is not re-rendered by a board switch)
  const { prefs, setPref, setPrefMerged } = usePreferences(true, { keys: isOwnChartSurface ? OWN_SURFACE_PREF_KEYS : SURFACE_PREF_KEYS })
  // The workspace's light/dark chart theme is a SEPARATE mechanism from
  // chart_settings: it lives in the `charts_theme` pref and ChartsWorkspace hands
  // it to its widgets through context. A popup is not inside that context, so it
  // used to fall back to 'default' (dark) and render dark even when the user's
  // /charts is on sunrise — the single most visible property on the chart, and
  // exactly why the owner reported "literally no difference". An explicit
  // chartsTheme from a host still wins; null means "resolve it like my settings".
  const theme = chartsTheme ?? (prefs.charts_theme || 'default')
  // The RAW, unmerged blob that won the own-chart resolution (the widget's or
  // a tab's settings) — or null when it fell back to the chart_settings seed
  // (in which case StockChart's own base, read from that same seed, is already
  // correct and needs no override). null on every non-own-chart surface. MUST
  // stay identity-stable across renders with unchanged inputs — ChartPane hands
  // this straight to StockChart's `settingsOverride`, documented there as a
  // memo dep that must not thrash.
  const storedOwnSource = useMemo(
    () => (isOwnChartSurface
      ? resolveOwnChartSettingsSource(prefs.charts_workspace_layout, prefs.charts_default_chart_widget)
      : null),
    [isOwnChartSurface, prefs.charts_workspace_layout, prefs.charts_default_chart_widget],
  )
  // ⭐ AN EDIT MADE HERE SHOWS AT ONCE. While /charts is mounted the write goes through the
  // workspace, which saves the board ~500 ms later; until the stored settings move, this surface
  // draws its own edit instead of snapping back to the old blob. Dropped the moment the stored
  // source changes (the save landed, or another surface wrote).
  const [pendingOwn, setPendingOwn] = useState(null)   // { basis, seed, settings }
  const ownChartSource = (pendingOwn && pendingOwn.basis === storedOwnSource && pendingOwn.seed === prefs.chart_settings)
    ? pendingOwn.settings
    : storedOwnSource
  // The write reads these through a ref so `write` keeps ONE identity (StockChart keys effects on it).
  const writeCtxRef = useRef(null)
  // (only the keys the writer reads: the keyed-reader rail forbids handing the prefs object itself on)
  const keyedForWriter = {
    chart_settings: prefs.chart_settings,
    charts_workspace_layout: prefs.charts_workspace_layout,
    charts_default_chart_widget: prefs.charts_default_chart_widget,
  }
  writeCtxRef.current = { keyed: keyedForWriter, setPref, setPrefMerged, basis: storedOwnSource, sym }
  const globalCs = useMemo(() => mergeChartSettings(
    isOwnChartSurface
      ? (ownChartSource || prefs.chart_settings)
      : prefs.chart_settings,
  ), [isOwnChartSurface, ownChartSource, prefs.chart_settings])
  const storedCs = useMemo(() => (stored ? mergeChartSettings(stored) : null), [stored])
  // `sym` (2026-12-30): the ticker a chart shows, so a program's placed prices are that ticker's (tickerPrices.js)
  const cs = pricesOn(storedCs || globalCs, sym)
  // ⭐ WHAT THE CANVAS DRAWS WITH: StockChart merges this surface's RAW blob (the same one ChartPane
  // hands it as `settingsOverride`) over the ACCOUNT's chart_settings, not over the defaults. For a
  // partial blob the two differ: `cs` above fills a missing key from the defaults, the canvas from the
  // account. Anything that must name what the member SEES (the EXT pill, the symbol handoff's 60m
  // series) reads this. Measured 2026-11-16: a widget blob without `extendedHoursShading` on an account
  // with it off -> `cs` said ON, the canvas drew regular hours, and the handoff prepared the wrong
  // 60m series. (GridChartCell already resolved it this way.)
  const canvasCs = useMemo(() => {
    const base = mergeChartSettings(prefs.chart_settings)
    const raw = stored || ownChartSource
    return raw ? mergeSettingsOverride(base, raw) : base
  }, [prefs.chart_settings, stored, ownChartSource])

  const write = useCallback((next) => {
    const nextFull = storedPrices(next, writeCtxRef.current.sym)
    if (stored || onStore) {
      onStore?.(nextFull)
      return
    }
    const ctx = writeCtxRef.current
    setPendingOwn(nextFull && typeof nextFull === 'object'
      ? { basis: ctx.basis, seed: ctx.keyed.chart_settings, settings: nextFull }
      : null)
    writeMainChartSettings(nextFull, ctx)
  }, [stored, onStore])

  const patchHeader = useCallback((patch) => {
    write({ ...cs, header: { ...cs.header, ...patch }, preset: 'custom' })
  }, [cs, write])

  const menuCanvasColor = theme === 'sunrise'
    ? '#eaf3fb'
    : (cs.bgMode === 'gradient' ? (cs.bgGradient?.top || cs.background) : cs.background)
  const menuGradient = (theme !== 'sunrise' && cs.bgMode === 'gradient' && cs.bgGradient)
    ? { top: cs.bgGradient.top, bottom: cs.bgGradient.bottom }
    : null
  const menuVars = useMemo(
    () => menuThemeVars(menuCanvasColor, menuGradient ? { gradient: menuGradient } : undefined) || {},
    [menuCanvasColor, menuGradient?.top, menuGradient?.bottom],
  )

  return {
    cs, canvasCs, menuVars, write, patchHeader,
    // Resolved workspace chart theme — the host's value if it passed one, else
    // the `charts_theme` pref. ChartPane feeds this to StockChart's canvasTheme.
    theme,
    // The raw resolved own-chart source (or null) — see the doc comment above
    // `ownChartSource`. Consumed by ChartPane as StockChart's `settingsOverride`
    // so the ACTUAL CHART (candles/MAs/background/watermark), not just the
    // chrome around it, renders what the owner configured.
    ownChartSource,
  }
}
