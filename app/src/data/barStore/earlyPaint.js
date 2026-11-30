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
//       start of the forming bucket), the push feed carries this key, AND the forming bar is current: the feed has
//       already delivered the key (its frames are bucket-to-date aggregates), or the copy's own forming row was taken
//       within TAIL_LAG_WINDOW_MS of now (review of #3364, F2);
//   and in both, it covers the view's default visible range (DEFAULT_VISIBLE_BARS rows, or the whole history), and no
//   basis change is pending (a delta that named another history_rev / cache_key / adj_basis: the reducer has already
//   reset the basis and asked for a full read: `pendingHistoryRev`, or `invalidatedFor` one of the reasons only a full read
//   repairs). ⚠️ Not `needsFull` alone: every local copy without restored seals carries it (reducer initialState).
// A device-store copy keeps the ONE device refusal (prefetch `deviceRefusalOf`), AND is held to the same edge as every
// other copy through its own stamp (review of #3364, F1: the device refusal proves only the REGULAR close). Custom
// timeframes are left out (F3). Anything else waits for the server's answer (the `since=` delta) and paints once, complete. The
// existing depth hold (network.lakeSeed `awaited`) still applies on top.
//
// PURE: the snapshot, the view and the clock are arguments (the market clock is PINNED in tests).
// OFF unless armed: it arms with the board snapshot (lib/boardSnapshot `boardSnapshotEnabled`).

import { parseKey, isIntradayTf } from './types'
import { bucketOf } from './reducer'
import { closedSessionCloseUnix, deviceRefusalOf, proofStampedPast, sessionRunningAt, FULL_READ_FOR, TAIL_LAG_WINDOW_MS } from './prefetch'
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
  CUSTOM_TF: 'custom-tf',          // a custom timeframe view: its rows are a resample (review of #3364, F3)
})

// what a basis change leaves on the entry (reducer applyRest / applyLocal / the split rule): a full read is due
const BASIS_RESETS = new Set([...FULL_READ_FOR, 'basis'])

/** Does the copy's own evidence reach `edgeSec`: its final rows (complete_through is a row END), a server proof stamped
 *  well past it, or (a device-store copy) the device's own stamp (`deviceThrough`: the second it is complete through)?
 *  ⛔ (review of #3364, F1) THE SAME EDGE FOR EVERY COPY: a device copy is checked against the view's own close or bucket
 *  too, never only through the regular close (deviceRefusalOf): an extended view needs its pre/after-hours rows. */
export function savedCopyReaches(s, edgeSec, { deviceThrough = null } = {}) {
  if (!s || !Number.isFinite(edgeSec)) return false
  if (Number.isFinite(s.completeThrough) && s.completeThrough >= edgeSec) return true
  if (s.deviceRows === true && Number.isFinite(deviceThrough) && deviceThrough >= edgeSec) return true
  return proofStampedPast(s, edgeSec)
}

/**
 * Why `s` (a store snapshot) may NOT be a chart's first frame now, or null when it may.
 * @param {object} s
 * @param {{ extended?: boolean, nowMs: number, pushes?: boolean, delivered?: boolean, formingStampMs?: number|null,
 *           deviceThrough?: number|null, killed?: boolean, historyComplete?: boolean, custom?: boolean }} o
 *   `pushes`: the live feed carries this key (store.live.pushes); `delivered`: it has ALREADY delivered this key without a
 *   break (store.live.pushState != null): its frames are bucket-to-date aggregates (server bar_broadcaster, from the
 *   minute map; liveBarMerge I6), so the next one makes the forming bar whole; `formingStampMs`: when the copy's forming
 *   row was taken (its saved time / device stamp); `deviceThrough`: the device copy's stamp (persist.deviceThroughOf);
 *   `historyComplete`: the store holds the key's whole history; `custom`: the view is a custom timeframe resampled from
 *   this key (left out: see CUSTOM_TF).
 */
export function earlyPaintRefusal(s, {
  extended = false, nowMs, pushes = false, delivered = false, formingStampMs = null, deviceThrough = null, killed = false,
  historyComplete = false, custom = false,
} = {}) {
  if (!s || s.restSeen || !(s.bars?.length)) return EARLY_PAINT_REFUSAL.NOT_LOCAL
  const p = parseKey(s.key)
  if (!p || p.window || !isIntradayTf(p.tf)) return EARLY_PAINT_REFUSAL.NOT_INTRADAY
  // ⛔ (review of #3364, F3) a custom view's bars are its resample of these rows: their count against the BASE timeframe's
  // default says nothing about the view's (a 240 view of 65 hourly rows is ~16 bars). Left out of early paint: the answer.
  if (custom) return EARLY_PAINT_REFUSAL.CUSTOM_TF
  // ⛔ a basis change resets the basis (reducer applyRest: needsFull / pendingHistoryRev): never the old basis as a frame
  if (s.pendingHistoryRev != null || BASIS_RESETS.has(s.invalidatedFor)) return EARLY_PAINT_REFUSAL.BASIS
  const minRows = DEFAULT_VISIBLE_BARS[String(p.tf)] ?? 65
  if (s.bars.length < minRows && !historyComplete) return EARLY_PAINT_REFUSAL.SHORT_DEPTH
  const device = s.deviceRows === true
  if (device && deviceRefusalOf(s, { extended, through: deviceThrough, nowMs, killed })) return EARLY_PAINT_REFUSAL.DEVICE
  const ext = p.session ? p.session === 'eth' : !!extended
  const sec = Math.floor(nowMs / 1000)
  if (!sessionRunningAt(sec, ext)) {
    // (a) closed: complete through the close the VIEW last had (the extended close for an extended view)
    const close = closedSessionCloseUnix(sec, ext)
    return close != null && savedCopyReaches(s, close, { deviceThrough }) ? null : EARLY_PAINT_REFUSAL.UNPROVEN_CLOSE
  }
  // (b) running: complete through the bucket that last closed (the forming bucket's start)...
  const bucket = bucketOf(sec, s)
  if (!savedCopyReaches(s, bucket, { deviceThrough })) return EARLY_PAINT_REFUSAL.UNPROVEN_BUCKET
  if (!pushes) return EARLY_PAINT_REFUSAL.NO_LIVE_TAIL
  // ...⛔ (review of #3364, F2) AND THE FORMING BAR IS CURRENT, not merely its bucket's start (a 60m forming row can be most
  // of an hour old): the feed has already delivered this key (its next frame is the bucket to date), or the copy's own
  // forming row was taken within TAIL_LAG_WINDOW_MS of now
  if (delivered) return null
  const tail = s.developing?.t ?? s.bars[s.bars.length - 1].t
  const freshForming = tail === bucket && Number.isFinite(formingStampMs) && nowMs - formingStampMs >= 0
    && nowMs - formingStampMs <= TAIL_LAG_WINDOW_MS
  return freshForming ? null : EARLY_PAINT_REFUSAL.UNPROVEN_BUCKET
}

/** (b)(i), review of #3364: has the live tail DELIVERED the forming bar? The feed is delivering this key without a break
 *  (`delivering`: store.live.pushState != null), AND a developing frame of the FORMING bucket has been merged into the
 *  key's developing bar (`frame`: store.live.mergedFrame), AND the server said that frame's symbol was SEEDED (a failed
 *  or missing seed leaves frames built only "since subscribe": bar_broadcaster `seeded`). Pure. */
export function liveTailDelivered(s, { delivering = false, frame = null, nowMs } = {}) {
  if (!delivering || !frame || frame.seeded !== true || !s) return false
  return frame.t === bucketOf(Math.floor(nowMs / 1000), s)
}

/** Is the rule armed (with the board snapshot)? */
export function earlyPaintArmed() {
  try { return boardSnapshotEnabled() } catch { return false }
}
