/**
 * The developers' hand-off, in words (Release 5). Pure: nothing here reads the page or the network.
 *
 * The owner taps "Send to developers" on a report in the admin conversation drawer. From then on the report has a
 * hand-off: queued, picked up, fix merged, fix live, reporter told. The server builds what the drawer shows about it
 * (the state, the steps and their stamps, the ready line, whose words go, what may be tapped) and HandoffPanel prints
 * it. This file holds what the server does not send: the sentences around it, and the mark on an inbox row.
 *
 * Only the owner reads these. A member never sees "developers", "queued" or any other hand-off word.
 *
 * 2026-12-26: the owner is not a developer, so what he reads is in his words. A row says "With the developers",
 * "Developers are on it" or "Fix ready, not live yet" (never "queued" or "merged"), and the fix's own numbers (a pull
 * request, a commit) sit behind "Fix details" in the drawer (fixDetailLine) for when a developer asks for them. The
 * steps strip prints the server's labels (stepsOf), all but one: the server's "Fix merged" reads "Fix ready" here.
 */
import { parseServerTime } from '../../lib/serverTime'

/** The one step whose label is not printed as the server sends it. The server says "Fix merged" (the developers' own
 *  brief is written from the same list); the owner reads "Fix ready", as his row mark and the line under the steps say. */
const OWNER_STEP_LABEL = new Map([['merged', 'Fix ready']])

/** The five steps, in order, as the owner reads them. The panel prints the server's own list; this stands in when a
 *  view carries none. */
export const HANDOFF_STEPS = [
  { key: 'queued', label: 'Sent to developers' },
  { key: 'picked', label: 'Picked up' },
  { key: 'merged', label: 'Fix ready' },
  { key: 'live', label: 'Fix live' },
  { key: 'told', label: 'Reporter told' },
]
/** The last step on the owner's own report: there is nobody to tell. */
export const LAST_STEP_OWN = 'Closed'

/** The steps a view carries ({ key, label, at }), or the five above with no stamps when it carries none. */
export function stepsOf(handoff) {
  const sent = Array.isArray(handoff?.steps)
    ? handoff.steps.filter(st => st && typeof st.key === 'string' && typeof st.label === 'string')
    : []
  if (sent.length) return sent.map(st => ({ key: st.key, label: OWNER_STEP_LABEL.get(st.key) || st.label, at: st.at || null }))
  const own = handoff?.self === true
  return HANDOFF_STEPS.map(st => ({ key: st.key, label: st.key === 'told' && own ? LAST_STEP_OWN : st.label, at: null }))
}

// ── the inbox list ───────────────────────────────────────────────────────────

const QUIET_MARK = new Map([
  ['queued', 'With the developers'],
  ['picked', 'Developers are on it'],
  ['merged', 'Fix ready, not live yet'],
])

/**
 * The small mark on an inbox row: { text, tone }, or null for a report that is not with the developers (never sent,
 * taken back, reporter told). A fix that is live is the one gold mark: it waits on the owner's tap.
 */
export function handoffMark(state, self) {
  if (state === 'live') return { text: self === true ? 'Fixed, close it' : 'Fixed, tell them', tone: 'gold' }
  const text = QUIET_MARK.get(state)
  return text ? { text, tone: 'quiet' } : null
}

/** The "With developers" tab: queued, picked up, fix merged, or live and waiting on the owner. */
export const WITH_DEVELOPERS_LABEL = 'With developers'
const WITH_DEVELOPERS = new Set(['queued', 'picked', 'merged', 'live'])
export const isWithDevelopers = (state) => WITH_DEVELOPERS.has(state)

// ── the panel: before the tap ────────────────────────────────────────────────

export const SEND = 'Send to developers'
export const SEND_AGAIN = 'Send to developers again'
export const CANCEL = 'Cancel'
export const NOTE_LABEL_OPTIONAL = 'Note for the developers (optional)'
/** When the member's words are withheld the note is all the developers get, so it is not optional. */
export const NOTE_LABEL = 'Note for the developers'
export const NOTE_PLACEHOLDER = 'What to look at first'
export const NOTE_HINT = 'Do not put the member’s name here.'
/** Under the note whenever the member's words are withheld: the note must not carry them either. The server refuses
 *  a note that repeats a run of what they wrote, and says so in its own sentence. */
export const NOTE_HINT_WITHHELD = 'Use your own words. Do not paste what they wrote.'
export const NOTE_MAX = 300
/** From this many characters on, the form says how many of the 300 are used. */
export const NOTE_COUNT_FROM = 250
export const noteCount = (length) => `${length} of ${NOTE_MAX}`
/** A press on Send with no note, when one is required. */
export const NOTE_NEEDED = 'Write what the developers need to know first.'

/** Under the button, always: what the tap sends, and what it never does. Masking is best effort, and it says so. */
export const WHAT_IS_SENT = 'Sends the report’s number, their words and page details to the developers’ queue, where a coding session reads them. Their account name and email are masked where we find them. The picture never goes.'
/** The same line when their words are withheld: they stay here. */
export const WHAT_IS_SENT_WITHHELD = 'Sends the report’s number, your note and page details to the developers’ queue, where a coding session reads them. Their words and the picture never go.'

/** Whose words go, said in every state (it can change after sending). The server writes the sentence; these stand in
 *  when a view names only the case. The stand-in for "withheld" gives no reason: only the server knows why, and it
 *  must never be said of a member that they have not agreed to something when that is not the reason. */
export const WORDS_INCLUDED = 'Their words are included: this member has agreed to AI features.'
export const WORDS_WITHHELD = 'Their words are not included. Write what the developers need to know, in your own words.'
export function wordsLine(handoff) {
  const said = typeof handoff?.words_line === 'string' ? handoff.words_line.trim() : ''
  if (said) return said
  if (handoff?.member_words === 'withheld') return WORDS_WITHHELD
  if (handoff?.member_words === 'included') return WORDS_INCLUDED
  return ''
}

// ── the panel: after the tap ─────────────────────────────────────────────────

export const STATE_LINE = {
  queued: 'Waiting for the developers to pick it up.',
  picked: 'The developers are working on it.',
  merged: 'The fix is ready. It is not live yet.',
}
export const TAKE_BACK = 'Take back'
export const FIXED_AND_LIVE = 'Fixed and live'
export const TELL = 'Tell the reporter'
export const EDIT_FIRST = 'Edit first'
export const TELL_HINT = 'Sends this as your reply, emails the member and closes the report as Fixed.'
/** The owner told them some other way (a call, a message elsewhere): mark it, send nothing. */
export const ALREADY_TOLD = 'Already told them'
export const ALREADY_TOLD_HINT = 'Marks this as told. Sends nothing.'
export const CLOSE_SELF = 'Close as fixed'
/** "Edit first" with an internal note half written in the box: the ready line is for the member and never joins a note. */
export const EDIT_FIRST_NOTE_OPEN = 'Send or clear your internal note first.'
/** A told report that is open again. The server says which it is (a view's again_line): "They wrote back after the
 *  fix." only when the member wrote. This stands in when a view carries no line of its own, and claims nothing. */
export const OPEN_AGAIN = 'It is open again.'
export function againLine(handoff) {
  if (typeof handoff?.again_line === 'string') return handoff.again_line.trim()
  return OPEN_AGAIN
}
/** In the steps strip: an earlier step the server never stamped (a fix recorded on a brief nobody marked picked up). */
export const SKIPPED = 'skipped'
/** Where a step stands: 'now', 'done' (the server stamped it), 'skipped' (earlier, never stamped) or 'ahead'. */
export function stepState(index, now, at) {
  if (index === now) return 'now'
  if (now < 0 || index > now) return 'ahead'
  return at ? 'done' : 'skipped'
}

/** "Pull request 6301, commit 4f2a91c8d0". Whatever part is known; '' when neither is. */
export function fixDetail(pr, commit) {
  const n = Number(pr)
  const hasPr = Number.isInteger(n) && n > 0
  const sha = typeof commit === 'string' ? commit.trim() : ''
  if (hasPr && sha) return `Pull request ${n}, commit ${sha}`
  if (hasPr) return `Pull request ${n}`
  return sha ? `Commit ${sha}` : ''
}

/** What the drawer's fold for the fix's numbers is called. He may need to quote them; they are no part of the story. */
export const FIX_DETAILS = 'Fix details'
/** Inside that fold: "For the developers: pull request 6301, commit 4f2a91c8d0". '' when neither number is known. */
export function fixDetailLine(pr, commit) {
  const detail = fixDetail(pr, commit)
  return detail ? `For the developers: ${detail.charAt(0).toLowerCase()}${detail.slice(1)}` : ''
}

/** A fix nobody could prove from what the site serves, marked live by hand with a reason. '' for a proved one. */
export function byHandLine(how, why) {
  if (how !== 'by_hand') return ''
  const reason = typeof why === 'string' ? why.trim() : ''
  return reason ? `Marked live by hand: ${reason}` : 'Marked live by hand.'
}

/** "just now", "1 minute ago", "2 hours ago", "3 days ago": how long since a server stamp, in whole words. '' for no
 *  stamp or one that does not parse. `now` is for tests. */
export function agoWords(stamp, now = Date.now()) {
  if (!stamp) return ''
  const then = parseServerTime(stamp).getTime()
  if (Number.isNaN(then)) return ''
  const minutes = Math.floor(Math.max(0, now - then) / 60000)
  if (minutes < 1) return 'just now'
  const said = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`
  if (minutes < 60) return said(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return said(hours, 'hour')
  return said(Math.floor(hours / 24), 'day')
}

/** "Reporter told 2 hours ago." For the owner's own report: "Closed as fixed 2 hours ago." Marked by hand with
 *  "Already told them": "Marked as told 2 hours ago." (nothing was sent from here). */
export function toldLine(self, stamp, now = Date.now(), how = '') {
  const ago = agoWords(stamp, now)
  const lead = self === true ? 'Closed as fixed' : how === 'by_hand' ? 'Marked as told' : 'Reporter told'
  return ago ? `${lead} ${ago}.` : `${lead}.`
}

// ── what the panel says after a tap ──────────────────────────────────────────

export const SAID = {
  sent: 'Sent to developers.',
  takenBack: 'Taken back.',
  told: 'Told. Closed as Fixed.',
  markedTold: 'Marked as told. Nothing was sent.',
  closed: 'Closed as fixed.',
}
export const FAILED = 'That didn’t go through. Try again.'

/**
 * What a successful "Send to developers" puts in the reply box, only when the box is empty. Nothing is sent: the
 * owner sends it, edits it or clears it. A member reads this, so it names no hand-off word but "our developers".
 */
export const PREFILL = "We can see the problem and have passed it to our developers. We'll tell you here when it is fixed."
/** The same for an idea: nothing is broken, and nothing is promised. */
export const PREFILL_IDEA = "We have passed your idea to our developers. We'll tell you here when there is news."
export const prefillFor = (kind) => (kind === 'idea' ? PREFILL_IDEA : PREFILL)
