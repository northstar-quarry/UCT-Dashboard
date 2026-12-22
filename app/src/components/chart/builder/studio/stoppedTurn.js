// app/src/components/chart/builder/studio/stoppedTurn.js
//
// A REQUEST GIVEN UP HERE IS STILL RUNNING ON THE DOOR (member-experience audit 2026-12-21, item 4: Stop).
//
// Stop, and closing the dock mid-turn, abort the request in the browser. The door does not hear that: it goes on with
// the turn until it ends by itself, never later than its own ceiling on one turn (`TURN_CEILING_MS`, the door's
// `TURN_CEILING_S`), and it takes one request per member at a time. So the next request, sent inside that time, comes
// back `rate:busy`. This file remembers WHEN a request was last given up, so that answer can say what is true: the
// stopped request is still finishing, and by when it will have ended (`busyWords.js`).
//
// ⛔ THE BOUND IS COUNTED FROM THE PRESS, NOT FROM THE SEND. The request in flight at the press was sent before it, so
// it has ended by the press plus one ceiling whatever it was (a first call, a repair, a resend after a lost
// connection). Past that, a busy answer is about some other request (another tab) and is said the plain way.
//
// Kept for the page, not for one dock: a dock closed mid-turn and opened again asks from a new hook.
import { TURN_CEILING_MS } from '../authoring/authoringSession'

let givenUpAt = null

/** A request in flight was given up now (Stop, or the dock closed on it). */
export function noteGivenUp(now = Date.now()) {
  if (typeof now === 'number' && Number.isFinite(now)) givenUpAt = now
}

/** Seconds until the request last given up here must have ended on the door; null when none was, or it has. */
export function stillFinishingLeftS(now = Date.now()) {
  if (givenUpAt === null) return null
  const left = givenUpAt + TURN_CEILING_MS - now
  return left > 0 && left <= TURN_CEILING_MS ? Math.ceil(left / 1000) : null
}

/**
 * One turn's outcome with, on a `rate:busy` refusal, how long the given-up request may still run (`entry.stoppedLeftS`).
 * Any other outcome, and a busy answer with no request given up in the last ceiling, comes back as it was given.
 */
export function withStillFinishing(out, now = Date.now()) {
  if (!out || !Array.isArray(out.entries)) return out
  const left = stillFinishingLeftS(now)
  if (left === null || !out.entries.some((e) => e && e.kind === 'refusal' && e.gate === 'rate:busy')) return out
  return { ...out, entries: out.entries.map((e) => (e && e.kind === 'refusal' && e.gate === 'rate:busy' ? { ...e, stoppedLeftS: left } : e)) }
}

/** For tests: forget the request given up. */
export function __forgetGivenUp() { givenUpAt = null }
