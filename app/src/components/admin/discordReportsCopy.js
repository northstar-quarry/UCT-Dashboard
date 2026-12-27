// The owner's "From Discord" card (Release 6 spec B5; rulings R6-2 and R6-3): every word on it and the small shaping
// around a row. Pure: no React, no DOM. Sentence case, plain words, typographic apostrophes (as handoffCopy.js).
import { parseServerTime } from '../../lib/serverTime'
import { longDate } from '../help/whatsNewCopy'

export const TITLE = 'From Discord'
/** The card's title with how many are new: "From Discord (3)". No number when there are none, or before the list is in. */
export const titleLine = (count) => (Number.isInteger(count) && count > 0 ? `${TITLE} (${count})` : TITLE)
export const INTRO = 'Sent with /report in Discord. Nobody is emailed and there is no conversation.'

export const TABS = Object.freeze([
  Object.freeze({ key: 'new', label: 'New' }),
  Object.freeze({ key: 'marked', label: 'Marked' }),
])
export const TABS_NAME = 'Show Discord reports'
export const EMPTY = Object.freeze({ new: 'Nothing new from Discord.', marked: 'Nothing marked yet.' })
export const LOAD_FAILED = 'We couldn’t load the Discord reports.'
export const RETRY = 'Try again'

export const KIND_LABEL = Object.freeze({ problem: 'Problem', idea: 'Idea', question: 'Question' })
/** What a row is: the report panel knows three kinds, and anything else is read as a problem (as the panel does). */
export const kindOf = (report) => (Object.hasOwn(KIND_LABEL, report?.kind) ? report.kind : 'problem')

export const STATUS_LABEL = Object.freeze({ new: 'New', no_reply: 'No reply needed', handled: 'Handled' })
export const statusOf = (report) => (Object.hasOwn(STATUS_LABEL, report?.status) ? report.status : 'new')

/** The buttons. A mark is what the server is told: { "as": "no_reply" | "handled" | "new" }. */
export const MARK_NO_REPLY = STATUS_LABEL.no_reply
export const MARK_HANDLED = STATUS_LABEL.handled
export const PUT_BACK = 'Put back'
export const REPORT_MYSELF = 'Report this myself'
export const REPORT_HINT = 'It becomes your own report. Write it in your words, then you can send it to the developers.'
export const SHOW_ALL = 'Show all'
export const SHOW_LESS = 'Show less'
export const OPEN_PERSON = 'Open this person in Discord'
export const OPEN_CHANNEL = 'Open the channel'

/** What a tap did, said once in the card's status line. */
export const SAID = Object.freeze({
  no_reply: 'Marked as no reply needed.',
  handled: 'Marked as handled.',
  new: 'Put back in New.',
})
export const CALL_FAILED = 'That didn’t go through. Try again.'

/** A report's words are folded once they run past this many lines. */
export const FOLD_LINES = 6

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'} ago`

/** "just now", "1 minute ago", "2 hours ago", "3 days ago", and past a month the date itself ("on June 21").
 *  '' for nothing or nonsense. `now` is for tests. */
export function agoWords(stamp, now = Date.now()) {
  if (!stamp) return ''
  const then = parseServerTime(stamp).getTime()
  if (Number.isNaN(then)) return ''
  const minutes = Math.floor(Math.max(0, now - then) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return plural(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return plural(hours, 'hour')
  const days = Math.floor(hours / 24)
  if (days <= 30) return plural(days, 'day')
  const date = longDate(new Date(then).toISOString(), new Date(now).getUTCFullYear())
  return date ? `on ${date}` : ''
}

/** "R-1043": the number the report was given, from the same sequence as the app's own reports. */
export const refNo = (report) => (Number.isInteger(report?.public_no) ? `R-${report.public_no}` : '')

/** A row's first line: "R-1043 · Problem · 2 hours ago". A part that is not known is left out. */
export function rowHead(report, now = Date.now()) {
  return [refNo(report), KIND_LABEL[kindOf(report)], agoWords(report?.created_at, now)].filter(Boolean).join(' · ')
}

/** "From Marek": the name they had in Discord when they sent it. */
export function fromLine(report) {
  const name = typeof report?.discord_name === 'string' ? report.discord_name.trim() : ''
  return name ? `From ${name}` : 'From someone in Discord'
}

/** The day the server says the row will be deleted, as words: "June 21", with the year when it is not this year.
 *  '' when the server sent none. The date is the server's (ruling R6-2): nothing is worked out here. */
export function deleteDay(report, thisYear = new Date().getFullYear()) {
  return typeof report?.delete_on === 'string' ? longDate(report.delete_on, thisYear) : ''
}

/** Under a row: when it was marked and when it goes ("Marked 2 days ago. Deleted on June 21."), or for a row nobody
 *  has marked, when it goes if it stays that way ("Not marked. Deleted on December 24, 2027."). '' with nothing to say. */
export function keepLine(report, now = Date.now(), thisYear = new Date(now).getFullYear()) {
  const day = deleteDay(report, thisYear)
  const goes = day ? `Deleted on ${day}.` : ''
  if (statusOf(report) === 'new') return goes ? `Not marked. ${goes}` : ''
  const ago = agoWords(report?.marked_at, now)
  return [ago ? `Marked ${ago}.` : '', goes].filter(Boolean).join(' ')
}

/** What "Report this myself" puts in the box (ruling R6-3): the report's number and nothing else. The Discord person's
 *  words are NOT copied: they never agreed to AI features, and the owner's own reports go to the developers. */
export const prefillFor = (report) => (Number.isInteger(report?.public_no) ? `From Discord report ${report.public_no}: ` : 'From a Discord report: ')

const DISCORD = 'https://discord.com/'
const isDiscordUrl = (v) => typeof v === 'string' && v.startsWith(DISCORD)
const SNOWFLAKE = /^\d{5,25}$/

/** Where the row's two links go: only ever discord.com. The person's page is built from their id when the server
 *  sent no address; a report from a direct message has no channel. */
export function discordLinks(report) {
  const id = String(report?.discord_user_id ?? '').trim()
  const person = isDiscordUrl(report?.user_url) ? report.user_url : SNOWFLAKE.test(id) ? `${DISCORD}users/${id}` : ''
  const channel = isDiscordUrl(report?.channel_url) ? report.channel_url : ''
  return { person, channel }
}

/** Whether a report's words run past the fold by their own line breaks. A long line that wraps is measured on screen. */
export const foldsByLines = (words) => String(words ?? '').split('\n').length > FOLD_LINES

/** The rows of a list answer, each once, in the server's order. Anything that is not a row is dropped. */
export function cleanReports(answer) {
  const out = []
  const seen = new Set()
  for (const r of Array.isArray(answer?.reports) ? answer.reports : []) {
    const id = typeof r?.id === 'string' || typeof r?.id === 'number' ? String(r.id) : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ ...r, id, words: typeof r.words === 'string' ? r.words : '' })
  }
  return out
}
