// app/src/components/chart/builder/authoring/failureWords.js
//
// ⭐⭐ (2026-12-21, member-experience audit item 8) WHAT A MEMBER READS WHEN A TURN FAILS, BY STATE, IN ONE TABLE.
// Two places worded failures (`memberWords.memberRefusal` for the transcript line, `studio/plainWords.friendlyRefusal`
// for the dock's reply and its buttons) and they had drifted:
//   • a lost connection read "The assistant is briefly unavailable": the member's own connection was never named;
//   • no plan, no access and signed out were given a "Try again" that could not work;
//   • a build that read data UCT is not serving was told "asking again will not help" and then given a "Try again";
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

/**
 * The door says in its own sentence when asking again cannot work ("Asking again will not help until it is served"):
 * the data the build reads is not being served. No "Try again" is offered over such a sentence.
 */
export function retryCannotHelp(line) {
  return /\bAsking again will not help\b/i.test(String(line == null ? '' : line))
}
