// app/src/data/barStore/status.js — Snapshot.status: derivation + the legal transitions.
//
// ⭐ ONE FRESHNESS FUNCTION. Intraday currentness is `utils/marketSession.intradayBarCurrentness`
// (session frontier in EXPECTED BUCKETS, one-bucket tolerance, `verifiedThrough` as the only
// proof beyond it); the daily paint frontier is `expectedDailyTailForPaintET`. This module
// only MAPS their answers onto the store's six states — it never measures staleness itself.
//
//   empty        nothing held (and no terminal error)
//   provisional  local copy only (pack / IDB / mem) and its tail is behind the frontier:
//                history may paint, the live edge is BUFFERED
//   context      current enough but not server-verified: a local copy within tolerance, or a
//                legacy server answer (no `verified_through`)
//   current      a server answer that is current AND verified (verified_through or
//                tail_status 'verified'); D/W/M: a server answer whose tail is the paint
//                frontier (P1 does not seal D/W/M yet — bar-contract.md §8)
//   updating     a server answer is held but it is behind / unverified: fast catch-up
//   unavailable  terminal: the server said no data (or an error with nothing to show)

import {
  intradayBarCurrentness, CURRENTNESS, expectedDailyTailForPaintET,
} from '../../utils/marketSession'
import { STATUS, isDateTf, unixToDateLabel } from './types'
import { deviceCopyFresh, deviceDayProven } from '../deviceStore/fresh'

/**
 * ⭐ (2026-12-19, the `daily-hold` route) THE DAILY PAINT'S ONE EXEMPTION: does the entry hold a device D copy, and no server
 * answer, whose newest row is before the paint frontier and that is PROVABLY the server's whole daily now
 * (deviceStore/fresh.deviceDayProven: the pack's as-of session is the frontier, or the server's own "no row today" said in
 * the last NO_DAY_ROW_FRESH_S)? Read off the entry as it is: its rows, its stamp (`deviceThrough`, null after a kill) and the
 * words of the device copy it holds (reducer `deviceSeedAsof` / `deviceNoDayRow`, gone when another copy lands). Every
 * daily-paint rule asks THIS, never its own copy of it: deriveStatus below, prefetch.dailyCopyRefused and deviceRefusalOf,
 * the chart's local daily verdict (useBarSnapshotBars), the typed warm. `nowMs`: the SERVER'S time. False on any doubt.
 */
export function deviceDayProvenOf(s, nowMs) {
  if (!s || s.restSeen || s.deviceRows !== true || String(s.tf) !== 'D' || s.developing) return false
  const n = s.bars?.length || 0
  if (!n) return false
  try {
    return deviceDayProven({ tailISO: unixToDateLabel(s.bars[n - 1].t), through: s.deviceThrough ?? null,
      seedAsof: s.deviceSeedAsof ?? null, noDayRow: s.deviceNoDayRow ?? null }, nowMs)
  } catch { return false }
}

/**
 * ⭐ (2026-12-05) THE DEVICE'S STAMP IS A PROOF OF ABSENCE. A device copy says what it is COMPLETE up to (`deviceThrough`:
 * the close of the seed's session, or the newest minute its live overlay applied). A name that did not trade in the last
 * buckets of the session (or at all that day) ends before the frontier, and the tail's age alone read 'behind': the copy
 * was provisional, the switch refused it ('status:provisional') and waited for the server to say the same bars. While the
 * copy is fresh by its own stamp (deviceStore/fresh.deviceCopyFresh, the ONE rule the device's paint already answers to)
 * nothing newer exists, exactly what the server's `verified_through` says of its own answer. Only an entry that holds
 * the device's rows and no server answer, and an extended-hours judgement only of an extended-hours copy (`deviceExt`).
 * INTRADAY ONLY: a daily copy behind its paint frontier keeps the chart's own daily age rule (the caller below).
 */
function _deviceProves(s, ctx, nowMs) {
  const extended = ctx.session === 'eth'
  if (s.restSeen || s.deviceRows !== true || (extended && s.deviceExt !== true)) return false
  try { return deviceCopyFresh(s.deviceThrough, s.tf, nowMs, { extended }) } catch { return false }
}

/**
 * @param {import('./types').Snapshot} s
 * @param {{nowMs?:number, session?:'rth'|'eth'}} [ctx]
 * @returns {string} a STATUS value
 */
export function deriveStatus(s, ctx = {}) {
  const nowMs = ctx.nowMs ?? Date.now()
  const hasBars = (s.bars && s.bars.length > 0) || !!s.developing
  if (s.error === 'no_data' && !hasBars) return STATUS.UNAVAILABLE
  if (!hasBars) return STATUS.EMPTY   // a non-terminal error is retried, not a state
  const tailT = s.developing ? s.developing.t : s.bars[s.bars.length - 1].t
  // The held window predates the server's current history; a full read is in flight.
  if (s.restSeen && s.pendingHistoryRev != null) return STATUS.UPDATING
  // ⭐ (review of #2721) the switch painted this copy without a bucket that has closed (its hold ran out): it is not current
  if (s.awaitingClosed != null) return STATUS.UPDATING
  // ⛔ (2026-12-10) it holds bars the server's answer lacked (reducer `keptFrom`): asked again, never called current
  if (s.keptFrom != null) return STATUS.UPDATING

  if (isDateTf(s.tf)) {
    let behind = false
    // (2026-12-19) ...unless the device's copy is provably the server's whole daily now (deviceDayProvenOf): nothing is behind
    if (s.tf === 'D') behind = unixToDateLabel(tailT) < expectedDailyTailForPaintET(nowMs) && !deviceDayProvenOf(s, nowMs)
    if (!s.restSeen) return behind || !s.bars.length ? STATUS.PROVISIONAL : STATUS.CONTEXT   // (no bar but the forming one: below)
    return behind ? STATUS.UPDATING : STATUS.CURRENT
  }

  const c = intradayBarCurrentness({
    tf: s.tf, tailT, nowMs,
    session: ctx.session === 'eth' ? 'extended' : 'rth',
    verifiedThrough: s.verifiedThrough,
    serverStatus: s.tailStatus,
    verifiedAt: s.verifiedAt,   // (2026-12-09) the after-close lag guard (marketSession TAIL_LAG_WINDOW_MS)
    pending: true,
  })
  const settled = c === CURRENTNESS.CURRENT || c === CURRENTNESS.NO_EXPECTATION
  // ⛔ (2026-12-10) THE LIVE FEED'S CANDLE DOES NOT MAKE A SAVED COPY CURRENT: with bars missing between the copy's newest and
  // it (`liveGapFrom`), or with no bar but it, the copy is behind, however new that candle is
  if (!s.restSeen) return (settled && s.liveGapFrom == null && s.bars.length > 0) || _deviceProves(s, ctx, nowMs) ? STATUS.CONTEXT : STATUS.PROVISIONAL
  if (!settled) return STATUS.UPDATING
  // (Rows a TICK closed never downgrade this status — that flapped at every tick bucket roll. They
  // are the client's observation until the next poll replaces them: `tickClosedTail` below; the
  // delta re-reads them because `deltaFrom` starts at or before every unsealed row.)
  const verified = s.verifiedThrough != null || s.tailStatus === 'verified'
  return verified ? STATUS.CURRENT : STATUS.CONTEXT
}

/** Does the tail hold a closed row a tick produced, after the newest server (REST) row?
 *  (A REST answer replaces such rows — rest outranks tick.) */
export function tickClosedTail(s) {
  const bars = s.bars || []
  for (let i = bars.length - 1; i >= 0; i--) {
    const src = bars[i].src
    if (src === 'rest') return false
    if (src === 'tick') return true
  }
  return false
}

/**
 * Legal status transitions. Self-transitions are always legal; any state may go to
 * `empty` (invalidate). The rule the table encodes: once a server answer is held, the
 * entry never goes back to a local-only state (`provisional`) — only an invalidate resets
 * it — and `unavailable` is left only by data arriving.
 */
export const TRANSITIONS = Object.freeze({
  empty: Object.freeze(['provisional', 'context', 'current', 'updating', 'unavailable']),
  provisional: Object.freeze(['context', 'current', 'updating', 'unavailable', 'empty']),
  context: Object.freeze(['provisional', 'current', 'updating', 'unavailable', 'empty']),
  current: Object.freeze(['context', 'updating', 'unavailable', 'empty']),
  updating: Object.freeze(['context', 'current', 'unavailable', 'empty']),
  // (2026-12-06) `provisional`: a no-data state the build's proof claimed ahead of the server (reducer applyAbsent, never
  // `restSeen`) is left by a LOCAL copy's rows too; a server-held `unavailable` still never returns to local-only
  unavailable: Object.freeze(['provisional', 'context', 'current', 'updating', 'empty']),
})

export function isLegalTransition(from, to) {
  if (from === to) return true
  return !!TRANSITIONS[from] && TRANSITIONS[from].includes(to)
}
