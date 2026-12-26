// Every word of the weekly "What's new" a member reads (Release 6 spec B6), and the shape of a week.
// The Help menu's row, the list it opens and the owner's preview (components/admin/WhatsNewEditor.jsx) read the same
// words and build a week the same way, so the preview is what members get.
// Sentence case, plain words, typographic apostrophes (as reportCopy.js). Pure: no React, no DOM, no imports.

/** The row in the Help menu, and the title of the list it opens. */
export const WHATS_NEW_TITLE = 'What’s new'
/** The row's name while a published week has not been opened. The gold dot beside it says the same to the eye.
 *  "since you last looked", never "this week": the dot shows for any published week not opened yet, an older one too. */
export const WHATS_NEW_UNREAD_NAME = 'What’s new, new since you last looked'
export const whatsNewRowName = (unread) => (unread ? WHATS_NEW_UNREAD_NAME : WHATS_NEW_TITLE)

export const BACK_NAME = 'Back to Help'
export const CLOSE_NAME = 'Close'
/** After a line that came from a member's report. Never a name. */
export const CREDIT_TAG = 'from a member’s report'
export const FOOT_ASK = 'Something missing or broken?'
/** The foot's button: the Help menu's own words for that door (reportCopy.js KIND_COPY.problem.title; whatsNewCopy.test.js
 *  holds the two equal). Spelled out here so the owner's preview does not pull the report panel's words in with it. */
export const FOOT_REPORT = 'Report a problem'
export const EMPTY_LINE = 'Nothing new yet.'
export const FAILED_LINE = 'We couldn’t load what’s new.'
export const RETRY_LABEL = 'Try again'

/** At most this many weeks are listed. */
export const WEEKS_MAX = 26

/** The three groups, in the order they are shown. A group with no lines is left out. */
export const WHATS_NEW_GROUPS = Object.freeze([
  Object.freeze({ key: 'new', label: 'New' }),
  Object.freeze({ key: 'improved', label: 'Improved' }),
  Object.freeze({ key: 'fixed', label: 'Fixed' }),
])

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const YMD = /^(\d{4})-(\d{2})-(\d{2})/

/** "December 21" for a "2026-12-21" (anything after the day is ignored), with the year when it is not `thisYear`:
 *  "December 21, 2025". '' for anything that is not a date. Read from the digits, never through a Date: a date has no
 *  time zone to shift it. */
export function longDate(ymd, thisYear = new Date().getFullYear()) {
  const m = YMD.exec(String(ymd ?? '').trim())
  if (!m) return ''
  const month = MONTHS[Number(m[2]) - 1]
  const day = Number(m[3])
  if (!month || day < 1 || day > 31) return ''
  return Number(m[1]) === thisYear ? `${month} ${day}` : `${month} ${day}, ${m[1]}`
}

/** A week's heading: "Week of December 21". `week` is the week's Monday; when it is not a date the server's own
 *  label stands. */
export function weekHeading(week, label = '', thisYear) {
  const date = longDate(week, thisYear)
  return date ? `Week of ${date}` : String(label ?? '').trim()
}

const isCredited = (credit) => credit === true || credit === 1

/**
 * A week's groups as they are shown: New, Improved, Fixed in that order, each with its lines, a group with no lines
 * left out. Takes what the server sends ([{ key, items: [{ line, credit }] }]) in any order and with anything else on
 * it; only a line's text and whether it is credited are kept.
 */
export function cleanGroups(groups) {
  const lines = new Map()
  for (const g of Array.isArray(groups) ? groups : []) {
    const key = String(g?.key ?? '').trim().toLowerCase()
    const items = (Array.isArray(g?.items) ? g.items : [])
      .map((it) => ({ line: typeof it?.line === 'string' ? it.line.trim() : '', credit: isCredited(it?.credit) }))
      .filter((it) => it.line)
    if (items.length) lines.set(key, [...(lines.get(key) || []), ...items])
  }
  return WHATS_NEW_GROUPS.filter((g) => lines.has(g.key)).map((g) => ({ key: g.key, label: g.label, items: lines.get(g.key) }))
}

/** The weeks as they are listed: newest first, a week with no lines left out, each week once, at most 26. */
export function cleanWeeks(weeks) {
  const out = []
  const seen = new Set()
  for (const w of Array.isArray(weeks) ? weeks : []) {
    const week = typeof w?.week === 'string' ? w.week.trim() : ''
    if (!week || seen.has(week)) continue
    const groups = cleanGroups(w.groups)
    if (!groups.length) continue
    seen.add(week)
    out.push({ week, label: typeof w.label === 'string' ? w.label : '', groups })
  }
  out.sort((a, b) => (a.week < b.week ? 1 : a.week > b.week ? -1 : 0))
  return out.slice(0, WEEKS_MAX)
}

/** The owner's lines for one week ([{ grp, line, credit, position }]) as the groups a member would be shown. */
export function groupsFromEntries(entries) {
  const rows = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e === 'object')
    .map((e, i) => ({ e, i }))
    .sort((a, b) => ((Number(a.e.position) || 0) - (Number(b.e.position) || 0)) || (a.i - b.i))
    .map(({ e }) => e)
  return cleanGroups(WHATS_NEW_GROUPS.map((g) => ({
    key: g.key,
    items: rows.filter((e) => e.grp === g.key).map((e) => ({ line: e.line, credit: isCredited(e.credit) })),
  })))
}
