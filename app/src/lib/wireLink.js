// ── The Morning Wire at an issue and a section, as a URL (X7, 2026-12-20) ────────────────────────────────
//
// `/morning-wire#top-picks` opens today's wire at that segment; `/morning-wire?date=2026-12-18#top-picks` opens the
// past issue of that morning (the paid archive, `WireArchive.jsx`) and scrolls to it. The section ids are DERIVED
// from the segment labels the engine writes (`.rd-seg-label`, `.rd-subsection-label`): `segmentHeadings.js` gives
// each one `id="wire-<slug>"`, so "TOP PICKS" is `#wire-top-picks`, and the short `#top-picks` resolves to it too.
// Continuity contract: docs §3.5, `tests/test_view_urls.py`.

export const WIRE_PATH = '/morning-wire'
export const WIRE_DATE_PARAM = 'date'
export const WIRE_SECTION_PREFIX = 'wire-'

/** "TOP PICKS ★" -> "top-picks". Pure. */
export function sectionSlug(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

/** The element id a segment label gets. Pure. */
export const sectionId = (label) => {
  const s = sectionSlug(label)
  return s ? `${WIRE_SECTION_PREFIX}${s}` : ''
}

/** `/morning-wire[?date=YYYY-MM-DD][#wire-<slug>]`. Pure. */
export function wireLinkPath({ date, section } = {}) {
  const d = readWireDate(date ? `?${WIRE_DATE_PARAM}=${date}` : '')
  const s = section ? (String(section).startsWith(WIRE_SECTION_PREFIX) ? String(section) : sectionId(section)) : ''
  return `${WIRE_PATH}${d ? `?${WIRE_DATE_PARAM}=${d}` : ''}${s ? `#${s}` : ''}`
}

/** The issue date a query string names (a real calendar date), or null. Pure. */
export function readWireDate(search) {
  const v = (new URLSearchParams(String(search || '')).get(WIRE_DATE_PARAM) || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const t = Date.parse(`${v}T12:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? v : null
}

/** The section element a hash names inside `root` (`#wire-top-picks` or the short `#top-picks`), or null. */
export function findWireSection(root, hash) {
  let h = ''
  try { h = decodeURIComponent(String(hash || '').replace(/^#/, '')).trim() } catch { return null }
  if (!root || !h) return null
  const want = h.startsWith(WIRE_SECTION_PREFIX) ? h : `${WIRE_SECTION_PREFIX}${sectionSlug(h)}`
  if (!/^[a-z0-9-]+$/.test(want)) return null
  // exact, else the same label made unique (`-2`: a past issue replayed under today's)
  return root.querySelector(`[id="${want}"]`) || root.querySelector(`[id^="${want}-"]`)
}
