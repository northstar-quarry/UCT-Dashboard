// app/src/components/chart/builder/authoring/failureWords.js
//
// ⭐⭐ (2026-12-21, member-experience audit item 8) WHAT A MEMBER READS WHEN A TURN FAILS, BY STATE, IN ONE TABLE.
// Two places worded failures (`memberWords.memberRefusal` for the transcript line, `studio/plainWords.friendlyRefusal`
// for the dock's reply and its buttons) and they had drifted:
//   • a lost connection read "The assistant is briefly unavailable": the member's own connection was never named;
//   • no plan, no access and signed out were given a "Try again" that could not work;
//   • a build our own checks refused was voiced as a confession in the engine's terms ("I re-sent much more of the
//     indicator than a small change needs, so I changed nothing");
//   • the helper was "the assistant", "UCT Intelligence" and "the UCT Agent" in different lines. It is the UCT Agent
//     (UCT Intelligence is the pattern indicator, a different thing).
// Each state has ONE sentence and says which next step can work. Both places read this file.

/** The helper's one name in status and limit lines. (In its own replies it says "I".) */
export const HELPER = 'the UCT Agent'

export const FAILURE_WORDS = Object.freeze({
  offline: 'You’re offline or the connection dropped, so that was not sent and nothing on your chart changed. Check your connection, then try again.',
  signedOut: 'Your session has ended, so that was not sent. Sign in again to continue.',
  noPlan: 'Building your own indicators is part of a paid plan, so nothing was built.',
  noAccess: 'The UCT Agent isn’t available on your account yet, so nothing was built.',
  unavailable: 'The UCT Agent is briefly unavailable, so nothing on your chart changed.',
  allowance: 'Today’s UCT Agent allowance is used up. It renews each day, and nothing on your chart changed.',
  checkFailed: 'That build did not pass UCT’s checks, so nothing on your chart changed.',
  dataNotServed: 'That needs UCT data that is not being served right now, so nothing on your chart changed. Trying again will not help until it is back.',
})

/**
 * The failure states that are NOT about the build, by the door's gate: where "Try again" is decided.
 * @returns {{state: 'offline'|'signedOut'|'noPlan'|'noAccess', retry: boolean}|null}
 */
export function accessState(gate) {
  const g = String(gate || '')
  if (g === 'network') return { state: 'offline', retry: true }          // works once the connection is back
  if (g === 'http:401') return { state: 'signedOut', retry: false }
  if (g === 'http:402') return { state: 'noPlan', retry: false }
  if (g === 'http:403') return { state: 'noAccess', retry: false }
  return null
}

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
/** The door's sentence for a build its checks refused (`definition_conversation.member_voice`): "I ..., so I changed
 *  nothing." or "My ..., and I changed nothing." */
const CONFESSION = /^(I|My)\b(.*?),? (?:so|and) I changed nothing\.?$/
const WAY_FORWARD = /^(?:Ask again|Asking again|Try (?:it )?again)\b/i
/** First-person phrases whose verb changes with the subject, before the plain I → it. */
const THIRD_PERSON = [
  [/\bBelow a day I build\b/g, 'Below a day UCT builds'],
  [/\bwhere I build\b/g, 'where UCT builds'],
]
function thirdPerson(s) {
  let t = s
  for (const [re, to] of THIRD_PERSON) t = t.replace(re, to)
  return t.replace(/\bI\b/g, 'it').replace(/\bmy\b/g, 'its').replace(/\bMy\b/g, 'Its')
}
const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1)
const upperFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * A build our own checks refused, as the member reads it: the plain outcome first, then what the check found, no
 * longer in the first person, then any guidance the door gave. `null` for a sentence that is not such a refusal (it
 * is said as it is). Idempotent: its own output is not such a sentence.
 * @param {string} line the door's sentence
 * @returns {{text: string, retryHelps: boolean}|null} `retryHelps: false` when the door said asking again will not help
 */
export function plainCheckFailure(line) {
  const parts = clean(line).split(/(?<=[.!?])\s+/)
  const m = parts[0] ? parts[0].match(CONFESSION) : null
  if (!m) return null
  const rest = parts.slice(1)
  const stuck = rest.find((p) => /^Asking again will not help\b/i.test(p)) || null
  if (stuck) {
    // "...until it is served; a count of UCT's own universe can be built instead."
    const instead = stuck.includes(';') ? upperFirst(clean(stuck.slice(stuck.indexOf(';') + 1))) : ''
    return { text: [FAILURE_WORDS.dataNotServed, instead].filter(Boolean).join(' '), retryHelps: false }
  }
  const found = lowerFirst(clean(thirdPerson(`${m[1] === 'My' ? 'Its' : 'It'}${m[2]}`)))
  const guidance = rest.filter((p) => !WAY_FORWARD.test(p)).map(thirdPerson)
  return { text: [`${FAILURE_WORDS.checkFailed} What the check found: ${found}.`, ...guidance].join(' '), retryHelps: true }
}
