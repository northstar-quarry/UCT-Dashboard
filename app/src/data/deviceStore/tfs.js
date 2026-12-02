// app/src/data/deviceStore/tfs.js — the timeframes the on-device bar store holds (ONE owner; the
// engine, the client, the BarStore's source and the BarStore's own gate (persist.js) all read these).

/** Stored timeframes (one file each), in INGEST order: most opened and smallest first, 1m last.
 *  '60' is the RTH session grid (the store key `SYM_60`); the extended clock grid ('60e') is not seeded. */
export const STORED_TFS = Object.freeze(['D', '5', '60', '15', '30', '1'])
/** Timeframes the ENGINE can derive from a stored one: tf → the stored tf it comes from. */
export const DERIVED_TFS = Object.freeze({ W: 'D', M: 'D' })
/**
 * ⭐ W AND M FROM A FULL-DEPTH D COPY (zero-network PR 3.3, 2026-11-28). The review of #2537 (H1) kept W and M off the
 * device: derived from a ~350-session D window that, on a weekday, held no bar for today, the copy was shallow and lacked
 * the period in progress, yet read current and fresh. Both causes are now facts the copy carries, and the lift is ONLY
 * where both hold (resample.deriveServed, read by source.js): the D copy is the symbol's WHOLE served series (the
 * full-depth pack, engine `whole`) AND the period in progress is known (resample.periodKnown: the copy holds today's
 * row, or no session has begun since its last one). Anything else answers null exactly as before (`why` names the rule).
 * The derivation is resample.js over utils/resampleBars, held to the server's W / M field for field by
 * tools/ffseed_wm_parity.py. False: W and M are never asked of the device at all (the H1 behaviour).
 *
 * ⛔ OFF, ON THE PARITY TOOL'S EVIDENCE (2026-11-27 20:49 ET, 200 symbols, production): the server's W / M are NOT its
 * D resampled. `/api/bars?tf=W|M` serves the STORED W / M rows (the vendor's own weekly / monthly aggregates) with only
 * the periods from the stored tail onward re-derived from the stored daily (bars_fetch._wm_overlay, `wm_drv`). So the
 * derive matches the server where the server derives: the NEWEST week equalled the server's for 200 of 200 symbols. The
 * history does not: W equal on every bar for 18 of 200 symbols (150,242 of 191,733 bars), M for 2 of 200 (35,696 of
 * 48,060), the differences mostly volume (the vendor's weekly volume against a sum of truncated daily volumes), the old
 * adjustment history, and a few recent weeks where the server's own D and W disagree (BRK-B 2026-11-13, XLK 2026-11-20).
 * Correctness first: a W / M that differs from the server's is never painted. The way to zero-network W / M is to SEED
 * the stored W / M rows (their own packs, the serve path's read) and derive only the period in progress, which this
 * tool then holds to the server's answer; until then this stays false and nothing of W / M changes for a member.
 */
export const DEVICE_WM_FROM_FULL_D = false
/**
 * ⭐ W AND M AS THEIR OWN PACKS (2026-12-02): the fix the block above names. The nightly build seeds the SERVED weekly /
 * monthly rows (api/services/ffseed.py `wm_full_window`: the stored rows, the periods from the one holding the as-of
 * session onward being the stored daily's derivation; a symbol whose tail is not is left out of the pack). The device
 * holds those two files like any other pack and answers a W / M with:
 *   the pack's rows as they are, while no session has begun since the pack's as-of session;
 *   after that, the pack's rows BEFORE the period holding its as-of session, and that period onward derived from the
 *   device's D copy (the same daily rows the server derives them from), only when that copy's period in progress is
 *   known (resample.composeServed; any doubt answers null and the chart reads the network as before).
 * No live rollup feeds these files (they are not STORED_TFS: live.js, liveFeed.js); today reaches them through D.
 * A browser that holds no W / M pack (an older build, a manifest without them) answers null exactly as before.
 * false: no W / M is asked of the device and neither file is downloaded.
 */
export const DEVICE_WM_FROM_PACKS = true
/** The timeframes held as a pack with no live rollup. */
export const PACK_TFS = Object.freeze(DEVICE_WM_FROM_PACKS ? ['W', 'M'] : [])
/** Every timeframe the engine keeps a FILE for, in ingest order (D first, then the two small ones, 1m last). */
export const FILE_TFS = Object.freeze([STORED_TFS[0], ...PACK_TFS, ...STORED_TFS.slice(1)])
/** The timeframes the WORKER and its page client answer for: the ones it holds a file for. A W / M read is answered
 *  only from its own pack (workerCore: never the engine's D derivation; review of #2549, P2-L2). */
export const WORKER_SERVED_TFS = FILE_TFS
/** Every store cache-tf the PAGE asks the device store for (persist.js, prefetch.js, source.js). */
export const SERVED_TFS = Object.freeze([...STORED_TFS, ...PACK_TFS])
const _SERVED = new Set(SERVED_TFS)
const _WORKER = new Set(WORKER_SERVED_TFS)

/** Does the page ask the device store for the store cache-tf `cacheTf` ('60e': no; W / M: under DEVICE_WM_FROM_FULL_D)? */
export function deviceServesTf(cacheTf) { return _SERVED.has(String(cacheTf)) }
/** Does the worker answer a read of `tf` (the stored timeframes only)? */
export function workerServesTf(tf) { return _WORKER.has(String(tf)) }
