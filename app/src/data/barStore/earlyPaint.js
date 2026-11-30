// app/src/data/barStore/earlyPaint.js
//
// ─── ⭐⛔ (2026-11-29, REPEAT-VISIT INSTANT OPEN, step 2) A SAVED COPY IS A FIRST FRAME ONLY WHEN IT IS PROVABLY COMPLETE ──
//
// With the board's first frame taken from the device (lib/boardSnapshot.js, step 1) a returning member's charts mount
// before the preferences answer, and each one's saved copy (persist.hydrate: memory, IndexedDB, the device store) is in
// the store well before the server answers. The lead's rule is BINDING: a stale or short chart is a FAIL, even under an
// UPDATING badge. So a chart's FIRST frame from a copy no server has answered in this life may be that copy only when
// it is provably complete for the view right now:
//   (a) the view's session is CLOSED and the copy is complete through that session's close: its sealed rows reach it
//       (`complete_through`, the END of its newest final row), or the server's proof does (`verified_through`), stamped at
//       least TAIL_LAG_WINDOW_MS past it (prefetch `proofStampedPast`: a proof stamped at the close can predate the store
//       holding the last bucket);
//   (b) the session is RUNNING, the copy is complete through the bucket that last closed (the same proof, against the
//       start of the forming bucket), AND the live tail applies the forming bar (the push feed carries this key);
//   and in both, it covers the view's default visible range (DEFAULT_VISIBLE_BARS rows, or the whole history), and no
//   basis change is pending (a delta that named another history_rev / cache_key / adj_basis: the reducer has already
//   reset the basis and asked for a full read: `pendingHistoryRev`, or `invalidatedFor` one of the reasons only a full read
//   repairs). ⚠️ Not `needsFull` alone: every local copy without restored seals carries it (reducer initialState).
// A device-store copy keeps the ONE device refusal (prefetch `deviceRefusalOf`) as its proof of completeness: the two can
// never disagree. Anything else waits for the server's answer (the `since=` delta) and paints once, complete. The
// existing depth hold (network.lakeSeed `awaited`) still applies on top.
//
// PURE: the snapshot, the view and the clock are arguments (the market clock is PINNED in tests).
// OFF unless armed: it arms with the board snapshot (lib/boardSnapshot `boardSnapshotEnabled`).

import { parseKey, isIntradayTf } from './types'
import { bucketOf } from './reducer'
import { closedSessionCloseUnix, deviceRefusalOf, proofStampedPast, sessionRunningAt, FULL_READ_FOR } from './prefetch'
import { DEFAULT_VISIBLE_BARS } from '../../components/chart/defaultVisibleBars'
import { boardSnapshotEnabled } from '../../lib/boardSnapshot'

export const EARLY_PAINT_REFUSAL = Object.freeze({
  NOT_LOCAL: 'not-local',          // (not this rule's: a server answer, or nothing held)
  NOT_INTRADAY: 'not-intraday',    // D / W / M keep the daily paint authority (useBarSnapshotBars `_dailyLocalRefused`)
  BASIS: 'basis',                  // a basis change is pending: the copy is no longer the server's history
  DEVICE: 'device',                // the device refusal said no
  SHORT_DEPTH: 'short-depth',      // fewer rows than the view shows, and more history exists
  UNPROVEN_CLOSE: 'unproven-close',     // (a) not proven through the closed session's close
  UNPROVEN_BUCKET: 'unproven-bucket',   // (b) not proven through the bucket that last closed
  NO_LIVE_TAIL: 'no-live-tail',    // (b) nothing will apply the forming bar
})

// what a basis change leaves on the entry (reducer applyRest / applyLocal / the split rule): a full read is due
const BASIS_RESETS = new Set([...FULL_READ_FOR, 'basis'])

/** Does the copy's own evidence reach `edgeSec`: its final rows (complete_through is a row END), or a server proof
 *  stamped well past it? */
export function savedCopyReaches(s, edgeSec) {
  if (!s || !Number.isFinite(edgeSec)) return false
  if (Number.isFinite(s.completeThrough) && s.completeThrough >= edgeSec) return true
  return proofStampedPast(s, edgeSec)
}

/**
 * Why `s` (a store snapshot) may NOT be a chart's first frame now, or null when it may.
 * @param {object} s
 * @param {{ extended?: boolean, nowMs: number, pushes?: boolean, deviceThrough?: number|null, killed?: boolean,
 *           historyComplete?: boolean }} o
 *   `pushes`: the live feed will apply this key's forming bar (store.live.pushes); `deviceThrough`: the device copy's stamp
 *   (persist.deviceThroughOf); `historyComplete`: the store holds the key's whole history (fewer rows is then all there is).
 */
export function earlyPaintRefusal(s, { extended = false, nowMs, pushes = false, deviceThrough = null, killed = false, historyComplete = false } = {}) {
  if (!s || s.restSeen || !(s.bars?.length)) return EARLY_PAINT_REFUSAL.NOT_LOCAL
  const p = parseKey(s.key)
  if (!p || p.window || !isIntradayTf(p.tf)) return EARLY_PAINT_REFUSAL.NOT_INTRADAY
  // ⛔ a basis change resets the basis (reducer applyRest: needsFull / pendingHistoryRev): never the old basis as a frame
  if (s.pendingHistoryRev != null || BASIS_RESETS.has(s.invalidatedFor)) return EARLY_PAINT_REFUSAL.BASIS
  const minRows = DEFAULT_VISIBLE_BARS[String(p.tf)] ?? 65
  if (s.bars.length < minRows && !historyComplete) return EARLY_PAINT_REFUSAL.SHORT_DEPTH
  const device = s.deviceRows === true
  if (device && deviceRefusalOf(s, { extended, through: deviceThrough, nowMs, killed })) return EARLY_PAINT_REFUSAL.DEVICE
  const ext = p.session ? p.session === 'eth' : !!extended
  const sec = Math.floor(nowMs / 1000)
  if (!sessionRunningAt(sec, ext)) {
    // (a) closed: complete through the close the view last had
    if (device) return null   // deviceRefusalOf: complete through the last closed session (deviceStore/fresh.js)
    const close = closedSessionCloseUnix(sec, ext)
    return close != null && savedCopyReaches(s, close) ? null : EARLY_PAINT_REFUSAL.UNPROVEN_CLOSE
  }
  // (b) running: complete through the bucket that last closed (the forming bucket's start), and the forming bar applied
  if (!device && !savedCopyReaches(s, bucketOf(sec, s))) return EARLY_PAINT_REFUSAL.UNPROVEN_BUCKET
  if (!pushes) return EARLY_PAINT_REFUSAL.NO_LIVE_TAIL
  return null
}

/** Is the rule armed (with the board snapshot)? */
export function earlyPaintArmed() {
  try { return boardSnapshotEnabled() } catch { return false }
}
