/**
 * Charts → Studies: the four Views lenses that read best as a whole-window study,
 * offered as chips under the Charts presets. Picking one swaps the metric chart for that
 * lens; picking a preset (or the chip again) swaps back.
 *
 * ⭐ THE IDS ARE THE VIEWS REGISTRY'S OWN STYLE KEYS (`views/viewRegistry.js`), so an old
 * Views link (`?view=rotation`) maps onto `?study=rotation` one to one. A few readable
 * aliases are accepted on the way in; the canonical id is what gets written back.
 *
 * Pure — no React — so the URL rules are testable on their own.
 */
import { WEEKLY_METRICS } from '../chartMetrics'

/** The query parameter the Charts tab reads and writes. */
export const STUDY_PARAM = 'study'

export const STUDIES = [
  { id: 'clock', label: 'Regime clock', hint: 'Where participation sits and which way it is turning' },
  { id: 'divergence', label: 'Divergence', hint: 'Price against participation — where they disagree' },
  { id: 'rotation', label: 'Rotation', hint: 'Which groups are gaining and losing leadership' },
  { id: 'ribbon', label: 'Heat ribbon', hint: 'Every headline metric as a strip of time' },
]

export const STUDY_IDS = STUDIES.map(s => s.id)
const BY_ID = Object.fromEntries(STUDIES.map(s => [s.id, s]))

const ALIASES = {
  'regime-clock': 'clock',
  regime_clock: 'clock',
  regimeclock: 'clock',
  regime: 'clock',
  'heat-ribbon': 'ribbon',
  heat_ribbon: 'ribbon',
  heatribbon: 'ribbon',
  heat: 'ribbon',
  diverge: 'divergence',
  rotate: 'rotation',
}

/** A raw query value → a canonical study id, or null when it names nothing we offer. */
export function parseStudy(raw) {
  if (typeof raw !== 'string') return null
  const v = raw.trim().toLowerCase()
  if (!v) return null
  if (BY_ID[v]) return v
  return ALIASES[v] ?? null
}

export function studyById(id) {
  return BY_ID[id] ?? null
}

/**
 * How many stored sessions a study asks `/api/breadth-monitor` for.
 *
 * The Charts range is CALENDAR days; the monitor endpoint counts SESSIONS (rows), so the
 * range is converted at ~252 sessions a year. `Max` (days === null) asks for the
 * endpoint's ceiling. ⛔ The heat ribbon draws one cell per session per metric, so it is
 * capped — past a year the strip is too dense to read and too heavy to render.
 */
export const SESSIONS_PER_YEAR = 252
export const MONITOR_MAX_SESSIONS = 8000
export const STUDY_MAX_SESSIONS = { ribbon: 252 }

/** The lenses' palette lives with the other Breadth data colors (signature/sigFormat.js). */
export { SIG_LENS_PALETTE } from '../signature/sigFormat'

export function studySessions(studyId, calendarDays) {
  const wanted = calendarDays == null
    ? MONITOR_MAX_SESSIONS
    : Math.max(20, Math.ceil((calendarDays * SESSIONS_PER_YEAR) / 365))
  const cap = STUDY_MAX_SESSIONS[studyId] ?? MONITOR_MAX_SESSIONS
  return Math.min(wanted, cap)
}

/** `/api/breadth-monitor` URL for a study over a Charts window. */
export function studyUrl(studyId, { calendarDays, end = null } = {}) {
  const q = new URLSearchParams({ days: String(studySessions(studyId, calendarDays)) })
  if (end) q.set('end', end)
  return `/api/breadth-monitor?${q.toString()}`
}

/**
 * Newest-first rows with the weekly surveys carried forward — the same fill
 * `BreadthViews` applies — and the live intraday row on top when it is newer than the
 * newest stored session (never beside the reading it estimates).
 */
export function prepareRows(stored, liveRow) {
  const desc = [...(stored ?? [])].sort((a, b) => String(b.date).localeCompare(String(a.date)))
  const withLive = liveRow?.date && (!desc.length || liveRow.date > desc[0].date)
    ? [liveRow, ...desc]
    : desc
  const carry = {}
  const out = new Array(withLive.length)
  for (let i = withLive.length - 1; i >= 0; i -= 1) {
    const filled = { ...withLive[i] }
    for (const k of WEEKLY_METRICS) {
      if (filled[k] == null && carry[k] != null) filled[k] = carry[k]
      else if (filled[k] != null) carry[k] = filled[k]
    }
    out[i] = filled
  }
  return out
}
