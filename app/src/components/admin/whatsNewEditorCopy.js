// The owner's "What's new" editor (Release 6 spec B8; ruling R6-1): every word on it and the small shaping around a
// week. Pure: no React, no DOM. Sentence case, plain words, typographic apostrophes (as handoffCopy.js). What a MEMBER
// reads of a week is not here: it is components/help/whatsNewCopy.js, which the preview draws with.
import { parseServerTime } from '../../lib/serverTime'
import { WHATS_NEW_GROUPS, WHATS_NEW_TITLE, longDate, weekHeading } from '../help/whatsNewCopy'

export const TITLE = WHATS_NEW_TITLE
/** The last sentence is the phone apps' rule (components/help/whatsNewInApp.js): the writer is told what is left out there. */
export const INTRO = 'One plain line per change. Members see a week only after you publish it. A line that names another phone platform or a price is not shown inside the phone apps.'
export const WEEK_LABEL = 'Week'
export const GROUPS = WHATS_NEW_GROUPS
export const groupLabel = (key) => GROUPS.find((g) => g.key === key)?.label || ''

export const CREDIT_LABEL = 'From a member’s report'
export const GROUP_LABEL = 'Group'
export const EDIT = 'Edit'
export const EDIT_BOX_NAME = 'Line'
export const SAVE = 'Save'
export const CANCEL = 'Cancel'
export const DELETE_NAME = 'Delete this line'
/** In a published week a delete shows to members at once, so the editor asks first, in place. */
export const DELETE_ASK = 'Delete this line? Members stop seeing it at once.'
export const DELETE_YES = 'Delete'
export const SESSION_TAG = 'Drafted by a session'
export const ADD_PLACEHOLDER = 'Add a line'
export const addName = (key) => `Add a line to ${groupLabel(key)}`
export const ADD = 'Add'
export const NO_LINES = 'No lines yet for this week.'
export const PREVIEW_TITLE = 'What members will see'

/** A line is 3 to 160 characters (the server is the judge: spec D4). The box stops at 160 and counts as he types. */
export const LINE_MAX = 160
export const counter = (length) => `${length} of ${LINE_MAX}`
/** The "Add a line" box shows its count from here on, so the stop at 160 is not a surprise. */
export const ADD_COUNT_FROM = 120

export const DISCORD_TICK = 'Also post it in Discord (the #TSDR room)'
export const DISCORD_NOT_SET = 'Discord posting is not set up on this server.'
export const PUBLISH = 'Publish this week'
export const PUBLISH_YES = 'Publish'
/** The question before a publish: "Publish 6 lines to every member?", and with the Discord box ticked,
 *  "Publish 6 lines to every member and post them in Discord?". */
export function publishAsk(lines, discord = false) {
  const what = `Publish ${lines} ${lines === 1 ? 'line' : 'lines'} to every member`
  return discord ? `${what} and post ${lines === 1 ? 'it' : 'them'} in Discord?` : `${what}?`
}
/** What a publish did, by what the server said about the Discord post. "skipped" is a publish with the box not
 *  ticked. The server says "not_set_up" and "already" only when he ticked the box and nothing was posted, so each
 *  says why. "unknown" is a post Discord did not answer: it may be there, so it is never called failed. */
export const PUBLISHED = Object.freeze({
  plain: 'Published. Members see it now.',
  posted: 'Published and posted in Discord.',
  failed: 'Published. Discord did not take the post.',
  unknown: 'Published. Discord did not answer, so the post may or may not be there. Check the room before you try again.',
  notSetUp: 'Published. Members see it now. Discord posting is not set up, so nothing was posted there.',
  already: 'Published. Members see it now. This week was already posted in Discord, so it was not posted again.',
})
const PUBLISHED_BY_ANSWER = new Map([
  ['posted', PUBLISHED.posted], ['failed', PUBLISHED.failed], ['unknown', PUBLISHED.unknown],
  ['not_set_up', PUBLISHED.notSetUp], ['already', PUBLISHED.already],
])
export const publishedLine = (discord) => PUBLISHED_BY_ANSWER.get(discord) || PUBLISHED.plain
export const RETRY_DISCORD = 'Try the Discord post again'
export const IS_PUBLISHED = 'This week is published: changes show to members at once.'
export const UNPUBLISH = 'Unpublish'
export const UNPUBLISH_ASK = 'Hide this week from members? A Discord post stays.'
export const HIDE = 'Hide'
export const CALL_FAILED = 'That didn’t go through. Try again.'

/** What a tap on a line did, said once in the status line under the lines. */
export const SAID = Object.freeze({
  added: 'Line added.',
  saved: 'Line saved.',
  deleted: 'Line deleted.',
  hidden: 'Hidden from members.',
})
export const movedLine = (key) => `Moved to ${groupLabel(key)}.`

const isPublished = (week) => week?.status === 'published'
/** A week in the "Week" list: "Week of December 21 · Draft" or "· Published". */
export function weekOption(week, thisYear) {
  return `${weekHeading(week?.week, week?.label, thisYear)} · ${isPublished(week) ? 'Published' : 'Draft'}`
}

/** "Posted in Discord on December 23." from the server's stamp, read in the owner's own day. '' when it was not posted. */
export function postedLine(stamp, thisYear = new Date().getFullYear()) {
  if (!stamp) return ''
  const at = parseServerTime(stamp)
  if (Number.isNaN(at.getTime())) return ''
  const two = (n) => String(n).padStart(2, '0')
  const day = longDate(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, thisYear)
  return day ? `Posted in Discord on ${day}.` : ''
}

const isEntry = (e) => e && typeof e === 'object' && (typeof e.id === 'string' || typeof e.id === 'number') && typeof e.line === 'string'

/**
 * The weeks the editor offers, from the server's answer: this week first, always, even when the server left it out;
 * then the others in the server's order, each once. Each week keeps only the lines that are lines, and the stamp
 * the server gave with them ('' when it gave none): a publish hands it back, so only what was read is published.
 */
export function editorWeeks(answer) {
  const thisWeek = typeof answer?.this_week === 'string' ? answer.this_week.trim() : ''
  const out = []
  const seen = new Set()
  for (const w of Array.isArray(answer?.weeks) ? answer.weeks : []) {
    const week = typeof w?.week === 'string' ? w.week.trim() : ''
    if (!week || seen.has(week)) continue
    seen.add(week)
    out.push({
      week,
      label: typeof w.label === 'string' ? w.label : '',
      status: isPublished(w) ? 'published' : 'draft',
      published_at: w.published_at || null,
      discord_at: w.discord_at || null,
      stamp: typeof w.stamp === 'string' ? w.stamp : '',
      entries: (Array.isArray(w.entries) ? w.entries : []).filter(isEntry).map((e) => ({ ...e, id: String(e.id) })),
    })
  }
  if (thisWeek) {
    const at = out.findIndex((w) => w.week === thisWeek)
    if (at > 0) out.unshift(out.splice(at, 1)[0])
    else if (at < 0) out.unshift({ week: thisWeek, label: '', status: 'draft', published_at: null, discord_at: null, stamp: '', entries: [] })
  }
  return out
}

/**
 * The week the editor opens on: this week, unless this week is already published and a draft week holds lines that
 * wait. A line drafted for a published week goes to the next one (tools/fix_desk "news add" says so), and until
 * 2026-12-27 the editor still opened on the published week: the waiting line was one list away, with nothing on
 * screen saying it was there. The first such draft week in the list is the one opened.
 */
export function openingWeek(weeks) {
  const list = Array.isArray(weeks) ? weeks : []
  const first = list[0] || null
  if (!first || first.status !== 'published') return first
  return list.find((w) => w.status !== 'published' && lineCount(w) > 0) || first
}

/** One group's lines in the order they are shown: by position, and where two share one, as the server sent them. */
export function linesOf(week, key) {
  return (week?.entries || []).map((e, i) => ({ e, i })).filter(({ e }) => e.grp === key)
    .sort((a, b) => ((Number(a.e.position) || 0) - (Number(b.e.position) || 0)) || (a.i - b.i))
    .map(({ e }) => e)
}

/** How many lines a publish would send: the lines in the three groups members are shown. */
export const lineCount = (week) => GROUPS.reduce((n, g) => n + linesOf(week, g.key).length, 0)

/** The server's answer with one line replaced by what a write returned (so a tick shows at once, before the reload). */
export function withEntry(answer, entry) {
  if (!answer || !Array.isArray(answer.weeks) || !isEntry(entry)) return answer
  const id = String(entry.id)
  return {
    ...answer,
    weeks: answer.weeks.map((w) => (Array.isArray(w?.entries) && w.entries.some((e) => String(e?.id) === id)
      ? { ...w, entries: w.entries.map((e) => (String(e?.id) === id ? { ...e, ...entry } : e)) }
      : w)),
  }
}
