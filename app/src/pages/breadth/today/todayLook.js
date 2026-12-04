/**
 * ⭐ Today wears the APP theme's chart colors (owner 2026-12-01): "all the colors of the lines and the
 * values … match by default the app theme the user has selected. I have Slate … there's a specific red
 * and green used in the charts that should be used by default in this section."
 *
 * The app theme → its chart-theme twin (the same resolution the Breadth drill and /charts use,
 * drill/drillTheme.js `appLook`), then:
 *   --br-up / --br-down      that theme's candle up / down (every gain/loss tone, bar, tag and dot on Today)
 *   --today-line-1 … -4      that theme's first four moving-average colors (the default line colors)
 * Set as inline custom properties on the Today root, so only Today changes; a member's own color picks
 * (panel ⋯ menu) still win. No theme twin → the Signature data colors, unchanged.
 */
import { useMemo } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import { appLook } from '../drill/drillTheme'

// The default line colors that read these are intradayPanels.js THEME_LINES.
export const THEME_LINE_COUNT = 4

const isColor = (c) => typeof c === 'string' && c.length > 0 && !c.startsWith('rgba') && !c.includes('gradient')

/** Pure: the inline custom properties for an app-theme pref value (e.g. 'uct:slate'). {} when unknown. */
export function todayLookVars(appTheme) {
  let look = null
  try { look = appTheme ? appLook(appTheme) : null } catch { look = null }
  if (!look) return {}
  const out = {}
  if (isColor(look.up)) out['--br-up'] = look.up
  if (isColor(look.down)) out['--br-down'] = look.down
  const ma = Array.isArray(look.ma) ? look.ma : []
  for (let i = 0; i < THEME_LINE_COUNT; i++) if (isColor(ma[i])) out[`--today-line-${i + 1}`] = ma[i]
  return out
}

/** The Today root's style: the current app theme's chart colors. */
export default function useTodayLook() {
  const { prefs } = usePreferences()
  const theme = prefs?.theme
  return useMemo(() => todayLookVars(theme), [theme])
}
