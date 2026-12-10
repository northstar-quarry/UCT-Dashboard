// app/src/data/deviceStore/successor.js — (2026-12-09) WHEN THE LEADER LOOKS FOR TONIGHT'S BUILD.
//
// A page used to ask the leader for the seed on its load and then every client.RECHECK_MS (30 min) while visible, and
// the leader fetched the manifest at most once per workerCore.MANIFEST_RECHECK_MIN_MS (25 min). The nightly build is
// published some time after the close (20261208T0213Z at 23:59:37 ET, 20261209T0211Z at 00:53:38 ET), so a page
// open across that moment took the new build up to ~30 minutes late, and a copy that had stopped serving at midnight
// (engine split guard) left every read on the network meanwhile.
//
// From SUCCESSOR_FROM_MINUTE (21:30 ET) of a session, until a build as of that session is held, the successor is DUE:
// the leader then fetches the manifest at most once per SUCCESSOR_RECHECK_MS (3 min), on the visible beat every page
// already reports (client.js VISIBLE_HEARTBEAT_MS: the 'live' report) and when a page becomes visible. Each fetch is a
// revalidation (`cache: 'no-cache'` against the edge's ETag: edge/bars-edge-router/seed.js answers 304 while the
// manifest is unchanged). Hidden pages ask nothing, as before. A held build as of that session ends it.

import { etDateLabel, etMinuteOfDay } from '../../components/chart/barTime'
import { sessionISO, prevSessionISO } from './sessions'

/** ET minute of a session day from which its build is looked for (the build is published after ~21:15 ET at best). */
export const SUCCESSOR_FROM_MINUTE = 21 * 60 + 30
/** While the successor is due, the leader fetches the manifest at most this often. */
export const SUCCESSOR_RECHECK_MS = 3 * 60_000

/** The as-of session ('YYYY-MM-DD') whose build may be published by epoch ms `ms`: the latest session whose 21:30 ET has
 *  passed (a session before its 21:30, a weekend or a holiday: the session before), or null. */
export function expectedAsof(ms) {
  if (!Number.isFinite(ms)) return null
  const t = Math.floor(ms / 1000)
  const day = etDateLabel(t)
  try {
    if (sessionISO(day) && etMinuteOfDay(t) >= SUCCESSOR_FROM_MINUTE) return day
    return prevSessionISO(day)
  } catch { return null }
}

/** Is a build newer than the one held (as of `heldAsof`, the newest main file's) due at `ms`? No seed held: false (the
 *  first seed has its own path: the page load's ingest). */
export function successorDue(heldAsof, ms) {
  if (typeof heldAsof !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(heldAsof)) return false
  const want = expectedAsof(ms)
  return !!want && heldAsof < want
}
