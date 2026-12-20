// ⭐ ONE WRITER FOR "MY CHART" (owner 2026-12-19: "every chart location should have the same visual
// in the header and all the settings and indicators as the user has in the main chart widget").
//
// Every surface that draws the member's own chart (a popup, a page chart, the screener, a Multi
// chart cell) READS the main /charts chart's settings (ownChartSettings.js). Until now only the Multi
// chart grid could also WRITE them; every other surface wrote the `chart_settings` seed, a layer the
// main chart's own blob outranks, so its edits snapped back and the settings gear was hidden there.
// This module is the one write door for all of them:
//
//   1. /charts is mounted  → its own writer (ChartsWorkspace.writeMainChartSettings), registered
//      below. The workspace holds the board in memory and autosaves it; it does NOT re-read the
//      layout pref once loaded, so a pref write behind its back would be overwritten by its next
//      autosave. Going through it is the only safe route while it is mounted. That includes the
//      KEPT workspace after the member leaves /charts (ChartsDeskHost route keep, layer mode, the
//      default: its effects stay connected, so the registration stands).
//      ⚠️ Known gap: the opt-in <Activity> route keep ('1') disconnects the hidden workspace's
//      effects, so the registration is gone while it is hidden and a write takes route 2.
//   2. /charts was never opened this session (or was disposed) →
//      patch the stored layout in place: the main chart's settings slot only, every other widget and
//      the blob's own `version` stamp untouched. NOT `serializeLayout`: that stamps the current
//      schema version, and stamping an unversioned legacy board would make the next load skip its
//      shape migration (layoutSchemaVersion.test.js). This write does not reshape anything, so it
//      keeps whatever the stored blob already states.
//   3. The member has no chart widget at all → the `chart_settings` seed IS their chart.

import { locateOwnChartSettings, withOwnChartSettings } from './ownChartSettings'

let workspaceWriter = null

/** ChartsWorkspace registers its writer while mounted. Returns the unregister function. */
export function registerMainChartWriter(fn) {
  workspaceWriter = typeof fn === 'function' ? fn : null
  return () => { if (workspaceWriter === fn) workspaceWriter = null }
}

/** The stored layout with `next` in the main chart's settings slot, as a string; undefined when the
 *  layout holds no chart widget (or is unreadable) — the caller then writes the seed. Never throws. */
export function patchStoredLayoutSettings(currentLayout, defaultWidgetIdRaw, next) {
  try {
    const out = withOwnChartSettings(currentLayout, defaultWidgetIdRaw, next)
    return out ? JSON.stringify(out) : undefined
  } catch {
    return undefined
  }
}

/**
 * Write `next` (a full settings blob) as the member's main chart settings.
 * `keyed` holds the caller's chart_settings / charts_workspace_layout / charts_default_chart_widget pref values;
 * `setPref` / `setPrefMerged` are its usePreferences handles.
 */
export function writeMainChartSettings(next, { keyed, setPref, setPrefMerged }) {
  if (workspaceWriter) {
    workspaceWriter(next)
    return
  }
  const defaultId = keyed?.charts_default_chart_widget ?? null
  if (!locateOwnChartSettings(keyed?.charts_workspace_layout, defaultId) || typeof setPrefMerged !== 'function') {
    setPref('chart_settings', next)
    return
  }
  // Merged onto the cache as it stands when the write lands, never onto this render's copy.
  setPrefMerged('charts_workspace_layout', (current) => patchStoredLayoutSettings(current, defaultId, next))
}
