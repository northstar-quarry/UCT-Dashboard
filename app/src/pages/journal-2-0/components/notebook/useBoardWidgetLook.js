// A widget in a note wears the look of the member's own widget of that kind on /charts, live (owner go 2026-12-22: the
// same rule as the charts). The note keeps the DATA it captured; the copy of the look stamped at capture is not read.
//
// News, Calendar, Alerts, Indexes, Market Context, Watchlist and Scanner keep their look on the widget itself (`opts.settings`), so it is found on the board:
// the first widget or widget tab of that kind that has one. null = none customised, and the widget then draws its own
// default for the site theme. (Breadth and Fundamentals keep theirs in a preference the widget reads by itself.)
import { useMemo } from 'react'
import usePreferences from '../../../../hooks/usePreferences'

const PREF_KEYS = ['charts_workspace_layout']
const THEMES_KEYS = ['theme_tracker_settings', 'theme']
const hasLook = (s) => !!s && typeof s === 'object' && !Array.isArray(s) && Object.keys(s).length > 0

export function boardWidgetLook(layoutRaw, type) {
  try {
    const layout = typeof layoutRaw === 'string' ? JSON.parse(layoutRaw) : layoutRaw
    for (const w of Array.isArray(layout?.widgets) ? layout.widgets : []) {
      for (const slot of [w, ...(Array.isArray(w?.wtabs) ? w.wtabs : [])]) {
        if (slot?.type === type && hasLook(slot.opts?.settings)) return slot.opts.settings
      }
    }
  } catch { /* an unreadable board has no look to give */ }
  return null
}

export default function useBoardWidgetLook(type) {
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  return useMemo(() => boardWidgetLook(prefs?.charts_workspace_layout, type), [prefs?.charts_workspace_layout, type])
}

// The Theme Tracker keeps its look in one preference, which counts only under the site theme it was saved under (the
// widget's own rule: chartThemes.resolveGlobalPrefSettings). Its symbol colour is the list's text colour.
export function themesLook(raw, theme) {
  let s = raw
  if (typeof raw === 'string') { try { s = JSON.parse(raw) } catch { return null } }
  if (!hasLook(s) || (s._appTheme ?? null) !== (theme == null ? null : String(theme))) return null
  return { ...s, textColor: s.symColor }
}

export function useThemesLook() {
  const { prefs } = usePreferences(true, { keys: THEMES_KEYS })
  return useMemo(() => themesLook(prefs?.theme_tracker_settings, prefs?.theme), [prefs?.theme_tracker_settings, prefs?.theme])
}
