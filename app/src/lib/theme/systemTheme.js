// app/src/lib/theme/systemTheme.js — the "System" app theme: Light when the device is set to light, OLED Black when it
// is set to dark, switching live when the device changes (owner approved 2026-12-22, top-tier audit #12).
//
// ⛔ ITS STORED VALUE IS 'auto', NEVER 'system'. 'system' is the value retired on 2026-08-23 (it painted the retired
//    Midnight-green / Dim palettes); accounts may still hold it and they resolve exactly as before (Classic Dark).
//    Reusing 'system' would silently switch those members to the new behaviour.
// ⛔ ONE PLACE RESOLVES IT: usePreferences hands every reader `prefs.theme` already resolved ('light' | 'oled'), with
//    the member's own choice in `prefs.theme_choice` ('auto'), so every theme reader (Layout, the charts, widgets'
//    theme defaults) follows the device without knowing System exists. Only the picker reads `theme_choice`.
import { useSyncExternalStore } from 'react'

export const SYSTEM_THEME = 'auto'
const QUERY = '(prefers-color-scheme: light)'

function mq() {
  try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null } catch { return null }
}

/** True when the device asks for a light appearance. */
export function deviceIsLight() { return !!mq()?.matches }

/** The concrete theme for a stored value: 'auto' resolves to 'light' or 'oled'; anything else is itself. */
export function resolveSystemTheme(value, light = deviceIsLight()) {
  return value === SYSTEM_THEME ? (light ? 'light' : 'oled') : value
}

function subscribe(cb) {
  const m = mq()
  if (!m) return () => {}
  if (m.addEventListener) { m.addEventListener('change', cb); return () => m.removeEventListener('change', cb) }
  m.addListener?.(cb) // iOS < 14 MediaQueryList
  return () => m.removeListener?.(cb)
}
const noSubscribe = () => () => {}
const never = () => false

/** The device's light/dark, live; only listens while `active` (a member on System). */
export function useDeviceIsLight(active) {
  return useSyncExternalStore(active ? subscribe : noSubscribe, active ? deviceIsLight : never, never)
}

/** `prefs` with `theme` resolved for a member on System (`theme_choice` keeps 'auto'); otherwise `prefs` itself. */
export function resolveThemePrefs(prefs, light = deviceIsLight()) {
  if (!prefs || prefs.theme !== SYSTEM_THEME) return prefs
  return { ...prefs, theme: resolveSystemTheme(SYSTEM_THEME, light), theme_choice: SYSTEM_THEME }
}
