// "Changed from default" (Settings home, owner's pick B, 2026-12-06). Few members change anything, so what they did
// change is worth one place: each change, where it lives, and Reset when going back is a plain value. Defaults are
// read from their owners (usePreferences' PREFERENCE_DEFAULTS and the chart defaults table), never restated.
import { PREFERENCE_DEFAULTS } from '../../hooks/usePreferences'
import { CHART_DEFAULTS, PRESETS } from '../../components/chart/chartDefaultValues'
import { themeName } from './homeStatus'
import { readOverrides } from '../../lib/readShortcutOverrides'

const TF = { 5: '5 min', 30: '30 min', 60: '1 hr', D: 'Daily', W: 'Weekly' }
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1)
// Only a preset's display NAME is read here, never its settings (the chart engine's door-seven census
// watches for whole-blob uses of the PRESETS table; this module writes nothing to chart_settings).
const presetLabel = (id) => Object.entries(PRESETS).find(([k]) => k === id)?.[1]?.label || cap(id)
const json = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) } catch { return null } }

export function changedSettings(prefs = {}) {
  const out = []
  const p = prefs || {}
  if (p.theme && p.theme !== PREFERENCE_DEFAULTS.theme) {
    out.push({ key: 'theme', label: 'Theme', now: themeName(p.theme), section: 'appearance', card: 'appearance', reset: PREFERENCE_DEFAULTS.theme })
  }
  if (p.default_chart_tf && p.default_chart_tf !== PREFERENCE_DEFAULTS.default_chart_tf) {
    out.push({ key: 'default_chart_tf', label: 'Opening timeframe', now: TF[p.default_chart_tf] || p.default_chart_tf, section: 'charts', card: 'chartDefaults', reset: PREFERENCE_DEFAULTS.default_chart_tf })
  }
  if (p.alert_sound === 'off') {
    out.push({ key: 'alert_sound', label: 'Alert sound', now: 'Off', section: 'notifications', card: 'notifications', reset: 'on' })
  }
  if (p.alert_sound_type && p.alert_sound_type !== 'chime') {
    out.push({ key: 'alert_sound_type', label: 'Alert tone', now: cap(p.alert_sound_type), section: 'notifications', card: 'notifications', reset: 'chime' })
  }
  const cs = json(p.chart_settings)
  if (cs && cs.preset && cs.preset !== CHART_DEFAULTS.preset) {
    out.push({ key: 'chart_settings', label: 'Chart look', now: presetLabel(cs.preset), section: 'charts', card: 'chartSettings', reset: null })
  }
  const keys = Object.keys(readOverrides(p.shortcut_overrides)).length
  if (keys) {
    out.push({ key: 'shortcut_overrides', label: 'Keyboard shortcuts', now: `${keys} custom key${keys === 1 ? '' : 's'}`, section: 'charts', card: 'shortcuts', reset: '{}' })
  }
  const freq = json(p.watchlist_digest)?.frequency
  if (freq && freq !== 'off') {
    out.push({ key: 'watchlist_digest', label: 'Watchlist digest', now: cap(freq), section: 'alerts', card: 'digest', reset: null })
  }
  return out
}
