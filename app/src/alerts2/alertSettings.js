// app/src/alerts2/alertSettings.js — Alerts v2: the member's alert settings, in one preference.
//
// `alert_center_settings` (an opaque preference, api/routers/auth.py) holds the templates, the sound defaults, the
// center alert's choices and quiet hours. The two shipped keys `alert_sound` ('on'|'off') and `alert_sound_type`
// stay the authority for "sounds on" and "the default sound": the bell, Settings and the phone already read them,
// so this file never keeps a second copy of either.
import { useCallback, useMemo } from 'react'
import usePreferences from '../hooks/usePreferences'
import { cleanMuted } from './inboxKinds'

// (the same reading as usePreferences' parsePref, kept here so a test that fakes usePreferences need not fake it too)
function readBlob(raw) {
  if (raw == null) return null
  if (typeof raw !== 'string') return raw
  try { return JSON.parse(raw) } catch { return null }
}

export const SETTINGS_KEY = 'alert_center_settings'
const KEYS = [SETTINGS_KEY, 'alert_sound', 'alert_sound_type']

/** Goes off (the server's `repeat`) and Expires (lib/alertKinds EXPIRY_CHOICES values). */
export const FIRES = [
  { value: 'once', label: 'Once' },
  { value: 'every', label: 'Every time' },
]
export const EXPIRES = [
  { value: 'never', label: 'Never' },
  { value: 'today', label: 'End of today' },
  { value: 'week', label: 'In 1 week' },
  { value: 'month', label: 'In 1 month' },
]
export const POPUP_WHERE = [
  { value: 'everywhere', label: 'On every page' },
  { value: 'charts', label: 'Only on chart pages' },
  { value: 'off', label: 'Off (bell only)' },
]
export const POPUP_HIDE = [
  { value: 8, label: 'After 8 seconds' },
  { value: 30, label: 'After 30 seconds' },
  { value: 0, label: 'Never (I close it)' },
]
export const QUIET = [
  { value: 'off', label: 'Off', hint: 'alerts can pop up any time' },
  { value: 'closed', label: 'When the market is closed', hint: 'nights, weekends and holidays' },
  { value: 'custom', label: 'My own hours', hint: 'pick a start and an end' },
]

export const DEFAULT_TEMPLATES = [
  { id: 'default', name: 'Default', fires: 'once', expires: 'never', sound: '', popup: true },
  { id: 'swing', name: 'Swing breakout', fires: 'once', expires: 'month', sound: 'major', popup: true },
  { id: 'urgent', name: 'Intraday urgent', fires: 'every', expires: 'today', sound: 'urgent', popup: true },
  { id: 'quiet', name: 'Quiet', fires: 'once', expires: 'never', sound: 'none', popup: false },
]

export const DEFAULTS = {
  templates: DEFAULT_TEMPLATES,
  defaultTemplate: 'default',
  volume: 0.8,
  customDefault: '',    // a recorded / uploaded sound as the default (alert_sound_type only takes built-ins)
  upSound: '',          // '' = the default sound
  downSound: '',
  popupWhere: 'everywhere',
  popupHide: 8,
  quiet: 'off',
  quietFrom: '22:00',
  quietTo: '07:00',
  quietKeepsPopup: false,
  // The bell Inbox (owner 12-28): Clear all hides everything up to this time; Delete hides one row. Kept with the
  // member's settings (server preferences), so a cleared inbox stays cleared on every device.
  inboxClearedAt: 0,
  inboxHidden: [],
  // Show in Inbox (owner 12-28): the groups (alerts2/inboxKinds.js) the member turned off. Not listed, no pop-up, no sound.
  inboxMuted: [],
}

/** Any stored blob → a complete settings object (unknown fields dropped, missing ones defaulted). */
export function normalizeSettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {}
  const out = { ...DEFAULTS }
  for (const k of Object.keys(DEFAULTS)) if (k !== 'templates' && v[k] !== undefined) out[k] = v[k]
  const t = Array.isArray(v.templates) ? v.templates.filter((x) => x && x.id) : null
  out.templates = t && t.length ? t.map((x) => ({ ...DEFAULT_TEMPLATES[0], ...x, name: typeof x.name === 'string' ? x.name : '' })) : DEFAULT_TEMPLATES
  if (!out.templates.some((x) => x.id === out.defaultTemplate)) out.defaultTemplate = out.templates[0].id
  const vol = Number(out.volume)
  out.volume = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : DEFAULTS.volume
  out.inboxClearedAt = Number(out.inboxClearedAt) || 0
  out.inboxHidden = Array.isArray(out.inboxHidden) ? out.inboxHidden.filter((x) => typeof x === 'string').slice(-300) : []
  out.inboxMuted = cleanMuted(out.inboxMuted)
  return out
}

/** Minutes since midnight for "HH:MM", or null. */
function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''))
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/** New York wall clock for a Date: { day 0-6, minutes }. */
function nyClock(now) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now)
  const get = (t) => parts.find((p) => p.type === t)?.value
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) }
}

/** True while quiet hours hold: the center alert and the sound wait, the bell still lists the alert. */
export function inQuietHours(settings, now = new Date()) {
  const s = settings || DEFAULTS
  if (s.quiet === 'closed') {
    // Regular session 9:30–16:00 ET, Monday–Friday. (Holidays are not known here; the bell still has every alert.)
    const { day, minutes } = nyClock(now)
    if (day === 0 || day === 6) return true
    return minutes < 9 * 60 + 30 || minutes >= 16 * 60
  }
  if (s.quiet === 'custom') {
    const from = minutesOf(s.quietFrom), to = minutesOf(s.quietTo)
    if (from == null || to == null || from === to) return false
    const mins = now.getHours() * 60 + now.getMinutes()
    return from < to ? (mins >= from && mins < to) : (mins >= from || mins < to)
  }
  return false
}

/** The sound an alert plays: its template's own, else up/down by direction, else the default. '' never escapes. */
export function soundFor(settings, { template, direction } = {}, defaultSound = 'chime') {
  const s = settings || DEFAULTS
  if (template && template.sound) return template.sound
  if (direction === 'above' && s.upSound) return s.upSound
  if (direction === 'below' && s.downSound) return s.downSound
  return s.customDefault || defaultSound || 'chime'
}

/** Only the alert settings blob, plus its merged writer: for a reader that must not render on a sound-key save
 *  (the shell's AlertBell, usePreferences.keyedOnCharts KS3). */
const BLOB_KEYS = [SETTINGS_KEY]
export function useAlertCenterSettings() {
  const { prefs, setPrefMerged } = usePreferences(true, { keys: BLOB_KEYS })
  const raw = prefs[SETTINGS_KEY]
  const settings = useMemo(() => normalizeSettings(readBlob(raw)), [raw])
  const save = useCallback((patch) => setPrefMerged('alert_center_settings',
    (cur) => JSON.stringify(normalizeSettings({ ...(normalizeSettings(readBlob(cur)) || {}), ...patch }))), [setPrefMerged])
  return { settings, save }
}

/** The member's alert settings, plus writers. */
export default function useAlertSettings() {
  const { prefs, setPref, setPrefMerged, loading } = usePreferences(true, { keys: KEYS })
  const raw = prefs[SETTINGS_KEY]
  const settings = useMemo(() => normalizeSettings(readBlob(raw)), [raw])
  const soundOn = prefs.alert_sound !== 'off'
  const defaultSound = prefs.alert_sound_type || 'chime'
  // ⛔ MERGED, never a blind write of this render's copy: the bell (Clear all, a deleted Inbox row) and the Alert
  // settings window both save into this one document, and a stale snapshot must not drop the other's field.
  // The key is written literally so the preferences rail (usePreferences.additionsOnly.test.js) can read it.
  const save = useCallback((patch) => setPrefMerged('alert_center_settings',
    (cur) => JSON.stringify(normalizeSettings({ ...(normalizeSettings(readBlob(cur)) || {}), ...patch }))), [setPrefMerged])
  const setSoundOn = useCallback((on) => setPref('alert_sound', on ? 'on' : 'off'), [setPref])
  const setDefaultSound = useCallback((key) => setPref('alert_sound_type', key), [setPref])
  return { settings, save, soundOn, setSoundOn, defaultSound, setDefaultSound, loading }
}
