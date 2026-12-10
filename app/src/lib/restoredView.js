// app/src/lib/restoredView.js — a chart's committed view date across a QUIET reload (lib/quietReload.js), and only that.
//
// A chart widget's view date (the date box's Go / Enter, a year, a step: pages/charts/widgets/ChartWidget.jsx `viewDate`)
// lives in memory ON PURPOSE: the 8/19 incident was a STORED view that sent every later search back in time. So it is
// never written to preferences or localStorage. A quiet reload is not the member's own reload, though: the page reloads
// itself and must come back as it was. So the reload writes each chart's committed view date into its one-shot
// sessionStorage note (RESTORE_KEY, applied once within RESTORE_MAX_AGE_MS and deleted), and the chart that mounts after
// it starts at that date. A reload the member makes by hand restores nothing, exactly as before.
//
// Eager and tiny (ChartWidget imports it; the quiet reload itself is a lazy chunk). Two ways in, whichever comes first:
// a chart that mounts BEFORE the lazy restore ran reads the note itself; one that mounts after finds what
// `seedRestoredViewDates` left (the restore seeds this module before it deletes the note).

/** The quiet reload's note (lib/quietReload.js RESTORE_KEY / RESTORE_MAX_AGE_MS; pinned equal by its tests). */
export const NOTE_KEY = 'uct.quietReload.restore'
export const NOTE_MAX_AGE_MS = 2 * 60_000
const DAY = /^\d{4}-\d\d-\d\d$/

const _sources = new Map()        // chartId -> () => viewDate | null
let _restored = null              // Map chartId -> { date, width } (null: not looked yet)

function _valid(v) {
  return !!v && typeof v === 'object' && typeof v.date === 'string' && DAY.test(v.date)
    && typeof v.width === 'number' && Number.isFinite(v.width) && v.width > 0
}

/** A chart widget says where its committed view date can be read. Returns the unregister. */
export function registerViewDate(chartId, get) {
  if (!chartId || typeof get !== 'function') return () => {}
  _sources.set(chartId, get)
  return () => { if (_sources.get(chartId) === get) _sources.delete(chartId) }
}

/** Every registered chart's committed view date now, as { chartId: { date, width } } (the quiet reload writes it). */
export function captureViewDates() {
  const out = {}
  for (const [id, get] of _sources) {
    try { const v = get(); if (_valid(v)) out[id] = { date: v.date, width: v.width } } catch { /* that chart's */ }
  }
  return out
}

/** The restore hands over what the note carried (before it deletes the note). A no-op once a chart already read the
 *  note itself (the same note: seeding again would hand a date already taken to the next mount). */
export function seedRestoredViewDates(views) {
  if (_restored) return
  _restored = _mapOf(views)
}

function _mapOf(views) {
  const m = new Map()
  for (const [id, v] of Object.entries(views && typeof views === 'object' ? views : {})) if (_valid(v)) m.set(id, { date: v.date, width: v.width })
  return m
}

function _session() {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
}

function _readNote(store, now) {
  try {
    const r = JSON.parse(store?.getItem(NOTE_KEY) || 'null')
    if (!r || !(now - r.at >= 0 && now - r.at <= NOTE_MAX_AGE_MS)) return new Map()
    return _mapOf(r.views)
  } catch { return new Map() }   // no note
}

/** The view date a quiet reload left for `chartId`, ONCE (null: none). */
export function takeRestoredViewDate(chartId, {
  store = _session(), now = Date.now(),
} = {}) {
  if (!chartId) return null
  if (!_restored) _restored = _readNote(store, now)
  const v = _restored.get(chartId) || null
  _restored.delete(chartId)
  return v
}

/** Tests only. */
export function __resetRestoredViewForTests() { _sources.clear(); _restored = null }
