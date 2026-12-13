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
 *
 * ⛔ THE READS WERE OFF BY DEFAULT UNTIL PARITY WAS READ (review of #3716, the lead's ruling 2026-12-02): the packs are
 * built from the WORKER's store, and what a chart receives comes from the web / bars-api stores; an uncorrected W / M
 * row older than the overlay's back window (8 weeks / 3 months) on the worker would differ. So the FILES are kept and
 * downloaded when the manifest names them (PACK_TFS, so the flip costs no download), and the page asks W / M of the
 * device only when DEVICE_WM_READS_DEFAULT is true or this browser's localStorage `uct.deviceWM` is '1' ('0' forces off):
 * the per-browser key is how the published packs are tried on one machine before the default flips. Flip the default
 * only after `python tools/ffseed_wm_parity.py --packs` has been read against the first published W / M packs.
 * ⭐ (2026-12-10) The packs published now hold only the server's bars the D copy does not give, proven per ticker against what
 * BARS-API serves (api/services/ffseed_wm_exceptions.py): an answer is the D copy's own weeks / months with those laid over
 * (resample.composeServed). ON only after a sweep of those packs with the key set showed no W / M candle changing or wrong.
 */
export const DEVICE_WM_STORAGE_KEY = 'uct.deviceWM'
export const DEVICE_WM_READS_DEFAULT = true
/** Does this page ask the device for W / M? `read`: the storage read (tests); '1' on, '0' off, anything else the default. */
export function resolveDeviceWmReads({ dflt = DEVICE_WM_READS_DEFAULT, read = null } = {}) {
  let v = null
  try { v = read ? read(DEVICE_WM_STORAGE_KEY) : (globalThis.localStorage?.getItem(DEVICE_WM_STORAGE_KEY) ?? null) } catch { v = null }
  if (v === '1') return true
  if (v === '0') return false
  return dflt === true
}
/** Read once per page load (a worker has no localStorage and never needs it: it reads PACK_TFS / FILE_TFS). */
export const DEVICE_WM_FROM_PACKS = resolveDeviceWmReads()
/** The timeframes held as a pack with no live rollup (held whatever the read switch says). */
export const PACK_TFS = Object.freeze(['W', 'M'])
/** Every timeframe the engine keeps a FILE for, in ingest order: the stored ones as before, W and M LAST.
 *  ⛔ LAST, and a W / M pack without room never holds anything else up (review of #3718): while the W / M reads are
 *  off nobody reads those two files, and placed before the intraday packs a W / M "no room" broke the ingest loop and
 *  set the marker that blocks every non-D download, so an unread pack could stop 5m / 60m and their nightly deltas
 *  (engine.js ingestAll, _noRoom). */
export const FILE_TFS = Object.freeze([...STORED_TFS, ...PACK_TFS])
/**
 * ⭐ THE FIRST SEED OF A TIMEFRAME ON SCREEN SKIPS THE DOWNLOAD JITTER (2026-12-04; workerCore DOWNLOAD_JITTER_MS). These
 * are the timeframes that may, held or not (a held copy that no longer serves: workerCore's second exception): every
 * file but D. The full-depth D pack (~147 MB) is the download the jitter was ruled for; D has its own, narrower rule
 * below (FIRST_SEED_D).
 */
export const FIRST_SEED_TFS = Object.freeze(FILE_TFS.filter((tf) => tf !== 'D'))
/**
 * ⭐ D TOO, ON A DEVICE THAT HOLDS NO GENERATION OF IT (2026-12-13; workerCore THE FIRST SEED). D was left out of the first
 * seed on the premise that "a new member's D / W / M charts already paint from the IndexedDB bars pack
 * (lib/barsPackClient.js PACK_DAILY)". Measured, they do not: a fresh signed-in profile on production (rig
 * v3-20261213T0135Z-c, 15 min) held every other pack by 78 s and D at 543 s, and 30 of its 56 slow switches were D / W / M
 * charts read from the network: D 'no-file', W / M 'no-daily' (their packs were held, but answer only beside the D copy
 * of their build: resample.composeServed / composeExceptions). The bars pack is ingested only after the first chart paint
 * and idle, its ~300 rows per symbol do not cover a view (barStore/coverRows.js), and a saved copy whose deep history is
 * due holds the switch for the network (hooks/useSymbolHandoff.js dailyHoldWhy 'deep-device'): in that run the W / M
 * switches that held one (`pre: held:idb`) waited on `route:daily-hold:deep-device` and painted from the network.
 * So a D chart on screen, or a W / M chart (FIRST_SEED_NEEDS_D: the page names D for it, client.js), downloads D at once on
 * a device holding NO generation of D: after every smaller first seed, yielding to any named while it downloads (its
 * bytes are kept and it resumes), and never with its ext pack (xD waits the jitter). A HELD D, of any build, waits the
 * jitter exactly as ruled: the returning browsers at the bell all hold one. No paint rule changes: D lands sooner, and
 * every read answers as the same file always did (W / M stay null until it lands, never part-built from the pack alone).
 * `localStorage['uct.deviceStore.firstSeedD'] = '0'`: this browser's pages name D for nothing (client.js FIRST_SEED_D_KEY).
 */
export const FIRST_SEED_D = 'D'
/** The timeframes whose device answer needs the D copy (their packs answer only beside it): a page naming one names D. */
export const FIRST_SEED_NEEDS_D = PACK_TFS
/** Every timeframe a page may name as on screen (the ingest ask's `inView`): the first-seed ones, then D. */
export const IN_VIEW_TFS = Object.freeze([...FIRST_SEED_TFS, FIRST_SEED_D])
/**
 * ⭐ THE EXT PACKS (2026-12-04): EVERY SYMBOL THE BUILD PUBLISHES, ON THE DEVICE. The build writes, per stored timeframe,
 * a second pack of the barspack-universe symbols the device packs do not hold (api/services/ffseed.py `ext_universe`,
 * the manifest's `ext[tf]`; W and M have none). The engine keeps it as a SECOND FILE OF THE SAME TIMEFRAME under its own
 * slot ('x' + tf: `x5.<gen>.pack`), with every rule of a main pack (verify, commit marker, generations, backoff, the
 * split guard, today's overlay); a read looks in the main pack first, then in the ext pack.
 * ⛔ MAIN FIRST, ALWAYS: every ext slot comes after every main file in ingest order (and D's, the largest, last), an
 * ext pack is downloaded only beside a main pack of the SAME build, its "no room" is its own record (never the marker
 * the main downloads read), and a main pack short of room removes the ext packs (engine.js).
 */
export const EXT_TFS = STORED_TFS
/** The engine's slot (file-name prefix and key) of `tf`'s ext pack. */
export const extSlot = (tf) => `x${tf}`
export const isExtSlot = (slot) => typeof slot === 'string' && slot.charCodeAt(0) === 120 && EXT_TFS.includes(slot.slice(1))
/** The timeframe a slot holds ('x5' -> '5'; a main slot is its timeframe). */
export const tfOfSlot = (slot) => (isExtSlot(slot) ? slot.slice(1) : String(slot))
/** The ext slots in ingest order: the stored order, D's last. */
export const EXT_SLOTS = Object.freeze([...EXT_TFS.filter((tf) => tf !== 'D'), 'D'].map(extSlot))
/** Every file slot, in ingest order: every main file, then the ext packs. */
export const SLOTS = Object.freeze([...FILE_TFS, ...EXT_SLOTS])
/**
 * ⭐ THE EXTENDED-HOURS PACKS (2026-12-10, extHours.js): the newest rows of both sessions at these timeframes, kept under
 * their own slots ('e5': `e5.<gen>.pack`; 'e60' is the extended clock grid, the store's '60e') with every rule of a pack.
 * They come from their own manifest (engine.ingestEth), never the main one, and like an ext pack they never hold a main
 * pack up: their "no room" is their own record and a main pack short of room removes them. A page reads one by its slot.
 */
export const ETH_TFS = Object.freeze(['5', '60', '15', '30', '1'])
export const ethSlot = (tf) => `e${tf}`
export const isEthSlot = (slot) => typeof slot === 'string' && slot.charCodeAt(0) === 101 && ETH_TFS.includes(slot.slice(1))
export const ETH_SLOTS = Object.freeze(ETH_TFS.map(ethSlot))
/**
 * ⭐ THE EXTENDED-HOURS EXT PACKS (2026-12-13): the extended-hours rows of the ext universe (api/services/ffseed_eth.py THE EXT
 * PACKS, their manifest's `ext`), as an ext pack mirrors a main one: a SECOND FILE beside 'e5' under its own slot ('y5':
 * `y5.<gen>.pack`). A page still asks for 'e5'; the engine reads the extended-hours pack first, then this one, and only
 * while the page's ext packs are on. ⛔ THE MAIN ONES FIRST: these come after them, and give up their room first.
 */
export const ethExtSlot = (tf) => `y${tf}`
export const isEthExtSlot = (slot) => typeof slot === 'string' && slot.charCodeAt(0) === 121 && ETH_TFS.includes(slot.slice(1))
export const ETH_EXT_SLOTS = Object.freeze(ETH_TFS.map(ethExtSlot))
/** A slot beside the main files: an ext pack's or an extended-hours pack's (or an extended-hours ext pack's). */
export const isSideSlot = (slot) => isExtSlot(slot) || isEthSlot(slot) || isEthExtSlot(slot)
/** The timeframe a slot's FILE is written in ('e5', 'y5' and 'x5' -> '5'). */
export const packTfOf = (slot) => (isEthSlot(slot) || isEthExtSlot(slot) ? slot.slice(1) : tfOfSlot(slot))
/** Every slot a file may be held under. */
export const ALL_SLOTS = Object.freeze([...SLOTS, ...ETH_SLOTS, ...ETH_EXT_SLOTS])
/** The timeframes the WORKER and its page client answer for: the ones it holds a file for. A W / M read is answered
 *  only from its own pack (workerCore: never the engine's D derivation; review of #2549, P2-L2). */
export const WORKER_SERVED_TFS = FILE_TFS
/** Every store cache-tf the PAGE asks the device store for (persist.js, prefetch.js, source.js): the stored ones, plus
 *  W and M under DEVICE_WM_FROM_PACKS. */
export const SERVED_TFS = Object.freeze(DEVICE_WM_FROM_PACKS ? [...STORED_TFS, ...PACK_TFS] : [...STORED_TFS])
const _SERVED = new Set(SERVED_TFS)
const _WORKER = new Set(WORKER_SERVED_TFS)

/**
 * ⭐ W AND M FROM THE D COPY, FOR THE TICKERS THE BUILD NAMES (2026-12-10; manifest `wm_from_d`, api/services/
 * wm_from_daily.py `device_symbols`). The server's own W / M for those tickers ARE its daily resampled, checked row for row, so
 * the derivation of DEVICE_WM_FROM_FULL_D (resample.deriveServed) is exact there. ONE SWITCH, the server's
 * (BARS_WM_FROM_D, off): no list in the manifest, nothing here changes. A browser's `uct.deviceWM` = '0' turns it off.
 * The client sets it when the leader's list arrives (client.js `_refreshWm`).
 */
let _wmNamed = false
export function setDeviceWmNamed(on) { _wmNamed = on === true }
/** Is `cacheTf` a W / M the device answers only for the tickers the build names? */
export function wmNamedTf(cacheTf) { return _wmNamed && (cacheTf === 'W' || cacheTf === 'M') && !_SERVED.has(cacheTf) }
/** Does the page ask the device store for the store cache-tf `cacheTf` ('60e': no; W / M: from their packs under
 *  DEVICE_WM_FROM_PACKS, or from the D copy for the tickers the build names)? */
export function deviceServesTf(cacheTf) { return _SERVED.has(String(cacheTf)) || wmNamedTf(String(cacheTf)) }
/** Does the worker answer a read of `tf` (the stored timeframes only)? */
export function workerServesTf(tf) { return _WORKER.has(String(tf)) || isEthSlot(String(tf)) }
