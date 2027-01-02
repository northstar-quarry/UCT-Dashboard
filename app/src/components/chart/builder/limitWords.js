// app/src/components/chart/builder/limitWords.js
//
// THE LIMITS A MEMBER CAN MEET WHILE MAKING AND KEEPING INDICATORS, SAID PLAINLY (member-experience audit 2026-12-21,
// item 19). Each one says what it is, shows before it is hit where that is cheap, and says what to do next.
// ⛔ NO LIMIT IS CHANGED HERE. The numbers are the server's; the two it does not send to the browser are mirrored
// below and held to the server's own constants by a rail in the test (`limitWords.test.js`).
//
//   50 saved indicators      `api/services/user_definitions.py` MAX_DEFINITIONS_PER_USER   -> `savedCountNote`
//   20 library listings      `api/services/user_definitions.py` LISTINGS_PER_MEMBER_MAX    -> `LISTING_LIMIT_LINE`
//   remembered messages      `converseClient.CONVERSE_LIMITS.maxSnippets` and `EARLIER_LIMITS.maxAsks`  -> `memoryNote`
//   2,000-character message  `converseClient.CONVERSE_LIMITS.maxMessage`   } `converseClient.messageLengthNote`
//   24,000-character paste   `codePaste.IMPORT_MAX_CHARS`                  } (the count under the message box): Pine,
//                            and any pasted code that is rewritten or changed
//   60,000-character paste   `codePaste.JS_PASTE_MAX_CHARS`, the JavaScript engine's own limit (`scriptLimits.js`): a
//                            JavaScript indicator pasted on its own and opened exactly as written

import { CONVERSE_LIMITS, EARLIER_LIMITS } from './authoring/converseClient'

/** The most indicators one member keeps (the server's `MAX_DEFINITIONS_PER_USER`). */
export const MAX_SAVED_INDICATORS = 50
/** The most indicators one member has in the library at once (the server's `LISTINGS_PER_MEMBER_MAX`). */
export const MAX_LIBRARY_LISTINGS = 20
/** From this many short of the limit the count is shown. */
export const SAVED_NOTE_WITHIN = 5

/**
 * The count of saved indicators, shown in Your indicators as the limit comes near. '' while it is far off, and for a
 * count that is not a whole number (an unread list is never reported as an empty one).
 * @param {number} count  how many the member has saved
 */
export function savedCountNote(count, max = MAX_SAVED_INDICATORS) {
  if (!Number.isInteger(count) || count < 0 || count < max - SAVED_NOTE_WITHIN) return ''
  if (count >= max) return `You have ${count} saved indicators, the most your plan keeps (${max}). Delete one here to save another.`
  const left = max - count
  return `You have ${count} of ${max} saved indicators: room for ${left} more. After that, delete one here to save another.`
}

/** A stored indicator's id. A preview on the chart, or a draft that is not saved, has another shape and is not counted. */
const STORED_ID = /^u_[0-9a-f]{12}$/
/** How many of these definitions are saved indicators, as the store counts them toward its limit. */
export function savedIndicatorCount(defs) {
  return (Array.isArray(defs) ? defs : []).filter((d) => d && STORED_ID.test(String(d.id || ''))).length
}

/** Said beside "Publish to the library", before the limit is met. */
export const LISTING_LIMIT_LINE = `You can have up to ${MAX_LIBRARY_LISTINGS} indicators in the library at once.`

/**
 * What the UCT Agent rereads on each turn, said once the conversation is longer than that. '' while every message of the
 * member's is still being read: the last ones whole, and up to `EARLIER_LIMITS.maxAsks` of their own before those
 * (2027-01-02; ⚰️ until then anything past the last six messages had to be said again).
 * @param {number} messages  how many messages the conversation holds (the member's and the UCT Agent's)
 */
export const MEMORY_MESSAGES = CONVERSE_LIMITS.maxSnippets + EARLIER_LIMITS.maxAsks * 2
export function memoryNote(messages) {
  if (!Number.isInteger(messages) || messages <= MEMORY_MESSAGES) return ''
  return `This is a long conversation: the UCT Agent rereads your last ${EARLIER_LIMITS.maxAsks + CONVERSE_LIMITS.maxSnippets / 2} messages and the indicator as it stands now. If something you said before that still matters and is not in the indicator, say it again.`
}
