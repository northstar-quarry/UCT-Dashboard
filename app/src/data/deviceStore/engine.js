// app/src/data/deviceStore/engine.js — the on-device bar store's core: ONE file per timeframe, its
// index in memory, synchronous symbol reads, and the ingest (download → verify → atomic commit).
//
// Environment-agnostic: it runs inside the leader's dedicated worker against OPFS (io.opfsIO) and in
// tests against memory (io.memoryIO). No DOM, no main thread.
//
// ⭐ FILES (one directory, io.STORE_DIR):
//   <tf>.<gen>.pack   the timeframe's first-frame seed pack exactly as the edge serves it (codec.js;
//                     docs/charts/first-frame-seed-format.md, `UFFSEED1`)
//   <tf>.<gen>.ok     the COMMIT MARKER: {v, tf, gen, build, sha256, bytes, src?, via?}. Written only
//                     after the whole file is on disk, flushed and verified (a download: its sha256
//                     matched the manifest and its trailer parsed; a delta: every record read back).
//                     A generation without one does not exist for a reader. `bytes` is the file's
//                     size; `src` = {sha256, bytes} the manifest's FULL pack this generation stands for
//                     (absent on a download: the file itself); `via` 'delta' for one rebuilt from a delta.
//   <tf>.<gen>.prog   the download's identity ({build, sha256, bytes, url}): a reload mid-download
//                     resumes THAT build from the bytes already on disk (HTTP Range), re-hashing them.
// ⭐ THE EXT PACK (2026-12-04, tfs.js EXT_TFS): a stored timeframe's SECOND file, `x<tf>.<gen>.pack` (+ .ok / .prog), the
// symbols of the build that the main pack does not hold (the manifest's `ext[tf]`). Inside this module it is one more
// SLOT ('x5'), kept, verified, committed, backed off and replaced by exactly the code of a main pack; what differs:
//   - a read looks in the main pack, then in the ext pack (_lookup); the answer is marked `ext` and its rule 'ext:<rule>';
//   - it is downloaded only beside a main pack of the SAME build, and after every main file (ingestAll, tfs.SLOTS);
//   - its "no room" is its own record (never the marker a main download reads), and a main pack that finds no room
//     removes the ext packs and asks again (_evictSide): if both do not fit, main wins;
//   - a manifest that names no ext pack for a timeframe whose main pack is that build's removes the one held.
// A new build is a new generation: the old one keeps serving until the new one is committed, then is
// closed and deleted. A crash at any point leaves either the old committed generation or the new one.
//
// ⭐ READ: index row → ONE positioned read into a reused buffer → inflate + decodeBody (codec.js) →
// Float64 columns. W and M are derived from D (resample.js) for the engine's own reads and diagnostics only: the
// worker never answers a W / M read (tfs.WORKER_SERVED_TFS); the PAGE derives them from the D copy it reads
// (source.js, resample.deriveServed: only from a whole copy whose period in progress is known, PR 3.3). Symbols are keyed as /api/bars names them
// (upper case; class shares with '-', e.g. BRK-B); a '.' spelling in a file is found too. A symbol the
// file does not hold reads null: no device copy, the chart asks the network.
//
// ⭐ THE DAILY DELTA (format doc section 10, delta.js). When the held generation of a timeframe IS the
// manifest entry's `delta.base`, ingest() downloads `<tf>.delta.ffs` (a few MB) instead of the pack: the
// whole delta in memory, exactly its manifest `bytes`, its sha256 checked; parsed; every record of the new
// build rebuilt from the held one (delta.js applyDelta, which computes and does not prove) and written as a
// NEW generation `<tf>.<gen>.pack` in the pack format (no .prog: an unmarked delta generation is never
// resumed, only removed); then the whole file is READ BACK through the reader (trailer, every record decoded
// against the new build's bars/first/last/column CRC: THE check, format section 10 apply step 4, and its only
// copy) and only then marked .ok and swapped in. ANY doubt falls back to the full pack, the held generation
// serving throughout: no held copy, another base, a malformed entry, a download that fails, is short, long
// or wrong, a trailer that names another build or base, a symbol set that is not the manifest's, a record
// that does not decode or check, a write or read-back that fails.
//
// ⭐ WHAT A MEMBER'S BROWSER PAYS WHEN THINGS GO WRONG IS BOUNDED (review of #2537; INGEST_STATE_FILE keeps the records
// across page loads, beside the packs, so removing the store's directory removes them too):
//   M5  ROOM FIRST. No pack is downloaded (nor a delta applied: it writes a new full-size generation) unless the
//       origin's free quota (navigator.storage.estimate) holds the pack plus HEADROOM_MARGIN_BYTES: the quota is
//       shared with IndexedDB (the bar caches, the Notebook's offline outbox), and the seed must never be what makes
//       those fail. A write the disk refuses (QuotaExceededError, or fewer bytes written than given) removes the
//       partial generation at once (never resumed), and either refusal records "no room" for NO_ROOM_RETRY_MS: until
//       then this browser is asked nothing (the leader does not even fetch the manifest, workerCore). One attempt per
//       period, never a loop on a browser that cannot hold the seed (a private window, a tiny quota, a full disk).
//       ⭐ (2026-12-12, P5) the room measured back ends a record early (_roomBack), and a DISK refusal in a browser waits
//       6 h, 12 h, 24 h, 48 h, then NO_ROOM_RETRY_MS (DISK_REFUSAL_FIRST_RETRY_MS, per pack, reset by its next write).
//       Any other write failure removes the partial too, without the marker.
//       ⭐ MAIN WINS ON A REFUSED WRITE TOO (2026-12-08): a main pack (or its delta) whose write the disk refuses first
//       removes the ext packs (_evictSide) and tries once more; only a second refusal records "no room". In a browser
//       that is the real full-disk signal: Chrome's estimate() is not the disk (M5b).
//   M5b THE PC'S OWN FREE DISK (2026-12-08, owner: "make sure they have the space and can handle it on their PCs").
//       ⛔ estimate().quota IS NOT THE DISK'S FREE SPACE. Chrome reports usage + 10 GiB to every page (the static
//       reported quota, chromium storage/browser/quota/quota_manager_impl.cc CalculateReportedQuota, feature
//       kStaticStorageQuota, on by default); before that it was 60% of the disk's TOTAL size. Firefox (min(10% of the
//       disk's total, 10 GiB)) and Safari (~60% of the total) also count the total, on purpose (fingerprinting). So M5
//       guards the origin's quota and never the PC. Where the real free bytes ARE known (`setDisk`, the desktop app),
//       no download (nor delta) may leave fewer than diskFloorOf(total) free: Chrome's own "should remain available",
//       min(2 GiB, 10% of the disk) (chromium storage/browser/quota/quota_settings.cc + quota_features.cc), below
//       which Chrome starts evicting sites' data (quota_temporary_storage_evictor.cc `diskspace_shortage`). An ext pack
//       needs EXT_FLOOR_EXTRA_BYTES more, so it never takes the room the main packs' next generation needs, and held ext
//       packs go (_evictSide) once the free disk is under the main floor. A floor refusal records NOTHING: the measure
//       costs nothing, so every next ingest asks again, and the full set comes back as soon as the room does.
//       Unknown free disk (every browser) changes nothing: the PC is then guarded by the browser's own eviction of
//       best-effort data (the store asks persist() only for a member who set it ON by hand: client.js) and by the
//       refused write above.
//   M7  A PACK THAT FAILS ITS CHECKS (sha256, size, trailer, build, the probe record) is discarded whole, as before,
//       and recorded with its build: tried again after BAD_PACK_RETRY_MS[0], then [1], then never again for that
//       build + sha256 (BAD_PACK_MAX_TRIES). A new build clears it. A bad object at the edge costs a member at most
//       three downloads per build, not one per page load. The record also names the CLIENT that failed it (`codeId`:
//       the worker chunk's own path, which carries the bundle's content hash; review of #2537 head 107dea1ee1, P-5):
//       a deploy that changes the engine tries the build again, so "never again" (which lasts until the next build,
//       a whole weekend from Friday night) never holds a fixed client to a broken one's failures.
//   L3  Pack and delta downloads are `cache: 'no-store'`: the edge serves them `private, max-age=31536000, immutable`,
//       which would keep a second copy of every pack in the HTTP cache. The edge's own copy (its Cache API, keyed by
//       a URL the Worker builds) does not depend on the request's cache mode. They are also `priority: 'low'` (review
//       of #2537 head 107dea1ee1, P-4): default ON starts ~80 MB in a desktop member's first charting minute, and the
//       charts' own bars and stream requests go first. A hint to the browser's scheduler, not a bandwidth cap; a
//       browser that does not know the member ignores it, and the edge never sees it.

import { decodeRecord, trailerLengthOf, parseTrailer, PACK_TAIL_BYTES, DeviceFormatError, SEED_FIELDS, SEED_MAGIC, isWhole } from './codec'
import { parseDelta, applyDelta, newSetOf } from './delta'
import { createSha256 } from './sha256'
import { deriveFromDaily } from './resample'
import { isoOfYmd, nextSessionISO, absentClaimUntil } from './sessions'
import { closeMinuteOf, deviceCopyFresh } from './fresh'
import { etDateLabel, etMinuteOfDay, fromChartTime } from '../../components/chart/barTime'

import { STORED_TFS, DERIVED_TFS, FILE_TFS, PACK_TFS, EXT_TFS, SLOTS, extSlot, isExtSlot, tfOfSlot,
  ETH_TFS, ALL_SLOTS, ethSlot, isEthSlot, isSideSlot, packTfOf, ethExtSlot, isEthExtSlot } from './tfs'
import { _closeMismatch } from '../../utils/barsMerge'
import { pieceFileOf, PIECE_TFS, PIECES_MAX, PIECES_MAX_BYTES, PIECE_TTL_MS, PIECE_WANTED } from './piece'

export { STORED_TFS, DERIVED_TFS, SERVED_TFS } from './tfs'

// (a slot: a timeframe, or 'x' + a stored timeframe for its EXT pack, tfs.js)
// (...or 'e' + an intraday one for its extended-hours pack, 'y' + one for that pack's EXT pack)
const NAME_RE = /^(x?(?:1|5|15|30|60|D)|[ey](?:1|5|15|30|60)|W|M)\.(\d+)\.(pack|ok|prog)$/
const packName = (tf, gen) => `${tf}.${gen}.pack`
const okName = (tf, gen) => `${tf}.${gen}.ok`
const progName = (tf, gen) => `${tf}.${gen}.prog`
const REHASH_CHUNK = 1 << 20
const BUSY_RETRIES = 6
const BUSY_WAIT_MS = 120

export class IngestError extends Error {
  /** `status`: the HTTP status a download answered, when that is the failure (DUAL-PUBLISH: a 404 takes `entry.v1`). */
  constructor(message, status = null) { super(message); this.name = 'IngestError'; this.status = status }
}
/** The disk refused a write (quota, or a short write): M5. */
export class NoRoomError extends IngestError {
  constructor(message) { super(message); this.name = 'NoRoomError' }
}
/** The downloaded object is not the manifest's (size, sha256): M7. */
class BadPackError extends IngestError {
  constructor(message) { super(message); this.badPack = true }
}
/** No response, or no next chunk, for DOWNLOAD_STALL_MS: the request was aborted, its bytes kept (DOWNLOAD_STALL_MS). */
export class StallError extends IngestError {
  constructor(message) { super(message); this.name = 'StallError'; this.stalled = true }
}
/** What `_orStall` answers when the watchdog fired first. */
const STALLED = Symbol('stalled')

/** M5: free quota a pack download must leave untouched (see the header). 256 MiB: the seed is ~80 MB and replacing a
 *  timeframe briefly holds two generations, so a browser needs ~340 MB free to take a first seed; the bars pack's
 *  IndexedDB caches and the Notebook's offline outbox keep a quarter gigabyte to grow into. A normal desktop profile
 *  has gigabytes (Chrome: up to 60% of the disk); a private window or a nearly full disk does not, and stays off. */
export const HEADROOM_MARGIN_BYTES = 256 * 1024 * 1024
/** M5: how long a "no room" stands before this browser tries once more. A wrong "no room" costs a member the speed
 *  feature for a few days; a wrong retry costs up to a whole pack of download and disk churn: at most ~10 a month. */
export const NO_ROOM_RETRY_MS = 3 * 24 * 3_600_000
/** ⭐ (2026-12-12, P5 follow-up of #5113) A DISK REFUSAL IN A BROWSER BACKS OFF BY DOUBLING, not a flat NO_ROOM_RETRY_MS:
 *  the 1st refusal of a pack (why 'write', or 'main': an ext pack evicted for main) waits this long, each next
 *  consecutive one twice the last (6 h, 12 h, 24 h, 48 h), capped at NO_ROOM_RETRY_MS. Counted per pack (`strikes`,
 *  INGEST_STATE_FILE), reset by that pack's next successful write. At most one wasted download per step, and a member
 *  whose disk was briefly full is back within hours. Only where the PC's free disk is unknown (every browser): the
 *  desktop app's measure ends such a record (_roomBack) and it keeps the flat NO_ROOM_RETRY_MS. */
export const DISK_REFUSAL_FIRST_RETRY_MS = 6 * 3_600_000
/** The wait after the `strikes`-th consecutive disk refusal of a pack in a browser (DISK_REFUSAL_FIRST_RETRY_MS). */
export function diskRefusalRetryMs(strikes) {
  const n = Math.max(1, Math.floor(Number(strikes)) || 1)
  return Math.min(NO_ROOM_RETRY_MS, DISK_REFUSAL_FIRST_RETRY_MS * 2 ** Math.min(n - 1, 16))
}
/** M5b: the free disk a download must leave, where it is known: Chrome's own `should_remain_available` (2 GiB, or 10%
 *  of a disk smaller than 20 GiB). EXT_FLOOR_EXTRA_BYTES more for an ext pack: main matters most. */
export const DISK_FLOOR_BYTES = 2 * 1024 ** 3
export const DISK_FLOOR_RATIO = 0.1
export const EXT_FLOOR_EXTRA_BYTES = 1024 ** 3
/** M5b: the floor for a disk of `total` bytes (unknown: the fixed 2 GiB), for a main pack or (`ext`) an ext pack. */
export function diskFloorOf(total, ext = false) {
  const t = Number(total)
  const base = Number.isFinite(t) && t > 0 ? Math.min(DISK_FLOOR_BYTES, Math.floor(t * DISK_FLOOR_RATIO)) : DISK_FLOOR_BYTES
  return base + (ext ? EXT_FLOOR_EXTRA_BYTES : 0)
}
/** A pack download stops reading its body while the worker's page is busy (`busy()`, a chart read just asked): at most
 *  this long per pause, then at least one chunk before the next one (it always finishes). */
export const DOWNLOAD_PAUSE_MAX_MS = 10_000
export const DOWNLOAD_PAUSE_STEP_MS = 100
/**
 * ⭐ (2026-12-26) THE NO-PROGRESS WATCHDOG. A download whose response or next chunk does not arrive for this long, while
 * the engine is WAITING for it (never during a busy pause above: the body is then not being read on purpose), is a stall:
 * its request is aborted, what arrived stays on disk (.prog, as for a network cut) and the same ingest asks again from
 * there, at most DOWNLOAD_RETRIES times. Before it, a body that stopped arriving without an error held `reader.read()`
 * forever, so that ingest never ended, and the leader runs ONE ingest at a time: every later pack (and the next build)
 * waited for a page reload (rig c-d5t: a pack of a timeframe on screen missing 5 to 15 minutes; 1 browser of 56 never got D).
 * 45 s: far past any healthy gap between chunks of a `priority: 'low'` download, short enough that a stalled first seed
 * is asked again within a minute.
 */
export const DOWNLOAD_STALL_MS = 45_000
/** ...and how many times one ingest of a pack asks again after a stall, a body that ended short, or a resumed file whose
 *  sha256 failed (then from byte 0), before the failure stands. */
export const DOWNLOAD_RETRIES = 2
/** M7: wait after the 1st and the 2nd failure of a pack (same build + sha256); the 3rd is the last try for that build. */
export const BAD_PACK_RETRY_MS = Object.freeze([3_600_000, 6 * 3_600_000])
export const BAD_PACK_MAX_TRIES = 3
/** The records of M5 and M7, beside the packs: {v: 1, noRoom: {at, until, tf, why, need?, free?} | null,
 *  bad: {tf: {build, sha256, tries, at, until, error}}}. */
export const INGEST_STATE_FILE = 'ingest.json'

/**
 * ⭐ DUAL-PUBLISH (2026-12-19, api/services/ffseed.py V2_DIR). The builder publishes a D / W / M pack holding a series from
 * before 1970 TWICE: format version 1 (clipped at 1970, PARTIAL) at the old keys, named under `tfs` / `ext` as always, for a
 * tab still running the version 1 reader; and format version 2 (whole, codec.tBaseOf) at `<build>/v2/`, named under the
 * manifest's `v2` field. This reader takes version 2: `manifest` with each `v2` entry laid over its timeframe's, the
 * version 1 entry kept on it as `v1`, which `ingest` takes when the version 2 file answers 404 (never the network). A
 * manifest with no `v2` field is returned as it came.
 */
export function v2Overlay(manifest) {
  const v2 = manifest && typeof manifest.v2 === 'object' ? manifest.v2 : null
  if (!v2) return manifest
  const out = { ...manifest }
  for (const side of ['tfs', 'ext']) {
    const over = v2[side]
    if (!over || typeof over !== 'object') continue
    const was = manifest[side] && typeof manifest[side] === 'object' ? manifest[side] : {}
    out[side] = { ...was }
    for (const [tf, e] of Object.entries(over)) {
      if (!e || typeof e !== 'object') continue
      out[side][tf] = was[tf] && typeof was[tf] === 'object' ? { ...e, v1: was[tf] } : e
    }
  }
  return out
}

const _isQuota = (e) => e?.name === 'QuotaExceededError' || e?.code === 22
/** One write, all of it, or a typed failure: NoRoomError for a quota refusal or a short write; any other failure is
 *  the original error marked `writeFailed` (its partial is removed, never resumed). */
function _put(h, u8, at) {
  let n
  try { n = h.write(u8, at) } catch (e) {
    if (_isQuota(e)) throw new NoRoomError(`write refused: ${e?.message || e}`)
    try { e.writeFailed = true } catch { /* not an object */ }
    throw e
  }
  if (n !== u8.length) throw new NoRoomError(`short write: ${n} of ${u8.length} bytes`)
}
function _flush(h) {
  try { h.flush() } catch (e) {
    if (_isQuota(e)) throw new NoRoomError(`flush refused: ${e?.message || e}`)
    try { e.writeFailed = true } catch { /* not an object */ }
    throw e
  }
}
const _writeFailed = (e) => e instanceof NoRoomError || e?.writeFailed === true
/** navigator.storage.estimate() where there is one (a worker has it too), else null: "cannot tell" never blocks. */
const _estimate = async () => {
  const st = typeof navigator !== 'undefined' ? navigator.storage : null
  return st && typeof st.estimate === 'function' ? st.estimate() : null
}
/** The newest as-of session ('YYYY-MM-DD') any row of a timeframe file holds, or null. */
function _asofMaxOf(index) {
  let m = 0
  const a = index?.asof
  if (a && typeof a.length === 'number') for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]
  return m > 0 ? isoOfYmd(m) : null
}
/** Slots whose "no room" is their own record and blocks nothing else: the W / M packs, the ext and extended-hours packs. */
const _ownRoom = (slot) => PACK_TFS.includes(String(slot)) || isSideSlot(slot)
const _emptyState = () => ({ v: 1, noRoom: null, packNoRoom: {}, bad: {}, strikes: {} })
/** A state file's contents, kept only where well-formed (anything else is forgotten: the safe direction is to try).
 *  ⭐ CAPPED WHEN READ (review of #2563, LOW-4): a record written while the clock ran ahead never locks this browser
 *  out past its schedule counted from `nowMs` (this load): "no room" at most NO_ROOM_RETRY_MS, a bad pack at most its
 *  try's wait. ("Never again for this build", after the last try, is not a time and is kept.) */
function _stateOf(j, nowMs) {
  const out = _emptyState()
  const n = j?.noRoom
  if (n && Number.isFinite(n.until) && Number.isFinite(n.at)) out.noRoom = { ...n, until: Math.min(n.until, nowMs + NO_ROOM_RETRY_MS) }
  for (const [tf, p] of Object.entries(j?.packNoRoom || {})) {
    if (_ownRoom(tf) && p && Number.isFinite(p.until) && Number.isFinite(p.at)) out.packNoRoom[tf] = { ...p, until: Math.min(p.until, nowMs + NO_ROOM_RETRY_MS) }
  }
  for (const [slot, n] of Object.entries(j?.strikes || {})) {
    if (ALL_SLOTS.includes(slot) && Number.isSafeInteger(n) && n > 0) out.strikes[slot] = n
  }
  for (const [tf, b] of Object.entries(j?.bad || {})) {
    if (ALL_SLOTS.includes(tf) && b && typeof b.build === 'string' && typeof b.sha256 === 'string' && Number.isSafeInteger(b.tries)
        && b.tries > 0 && (b.until === null || Number.isFinite(b.until))) {
      const wait = BAD_PACK_RETRY_MS[Math.min(b.tries, BAD_PACK_RETRY_MS.length) - 1]
      out.bad[tf] = { ...b, until: b.until === null ? null : Math.min(b.until, nowMs + wait) }
    }
  }
  return out
}

const _enc = new TextEncoder()
const _dec = new TextDecoder()
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const _clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
/** A delta's apply and read-back hand the worker back this often (ms of work), so the leader keeps answering
 *  every tab's reads from the held generation while it runs. */
const DELTA_SLICE_MS = 12
/** One macrotask turn, so queued messages (other tabs' reads) run. A MessageChannel turn, not setTimeout(0):
 *  browsers clamp nested timeouts to >= 4 ms (measured on the dev PC's Node: 15 ms a setTimeout(0) turn,
 *  0.2 ms a MessageChannel one). */
const _turn = () => new Promise((resolve) => {
  if (typeof MessageChannel !== 'function') { setTimeout(resolve, 0); return }
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); resolve() }
  port2.postMessage(0)
})
const SHA_RE = /^[0-9a-f]{64}$/
/** The manifest FULL pack a committed generation stands for (an older marker: the file itself). */
const _srcOf = (ok) => (ok?.src && Number.isSafeInteger(ok.src.bytes) && typeof ok.src.sha256 === 'string'
  ? { sha256: ok.src.sha256, bytes: ok.src.bytes } : { sha256: ok?.sha256 ?? null, bytes: ok?.bytes ?? null })

/**
 * @param {object} o
 * @param {object} o.io            io.js interface
 * @param {Function} [o.fetchFn]   fetch (tests inject)
 * @param {Function} [o.onEvent]   ({type:'gen', tf, build, gen}) after a commit
 * @param {number} [o.flushEvery]  bytes between flushes while downloading
 * @param {number} [o.deltaSliceMs] ms of delta work between yields to the worker's other messages
 */
/** The splits list of the manifest, as the engine keeps it: {session, symbols: Set} or null. */
export const SPLITS_FILE = 'splits.json'
function _splitsOf(m) {
  const sp = m?.splits
  if (!sp || typeof sp.session !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(sp.session) || !sp.symbols || typeof sp.symbols !== 'object') return null
  return { session: sp.session, symbols: new Set(Object.keys(sp.symbols).map((x) => x.toUpperCase().replace(/\./g, '-'))) }
}
/** A kept list ({session, symbols: Set} or null) as it is written to disk (SPLITS_FILE, a generation's marker). */
const _splitsFile = (sp) => (sp ? { session: sp.session, symbols: [...sp.symbols] } : null)
/** ...and read back: a malformed one is no list (null), never a throw (a marker read must not fail on it). */
function _splitsOfFile(j) {
  return _splitsOf({ splits: j && Array.isArray(j.symbols) ? { session: j.session, symbols: Object.fromEntries(j.symbols.map((x) => [String(x), 1])) } : null })
}
/**
 * ⭐ (2026-12-18) EACH HELD PACK CARRIES THE SPLIT LIST OF THE MANIFEST IT CAME FROM. `entry.splits` is that manifest's
 * raw `splits` field (_entryAt puts it on every entry of a manifest; a malformed or null one is NO list: fail closed); the list is
 * kept with the generation (`L.splits`, and its marker's `splits`), so a pack is judged by the list of its OWN build,
 * never by a newer one. Why: the nightly build publishes latest.json without W / M, and the W / M packs follow about
 * 15 minutes later (api/services/ffseed_wm_exceptions.py). In between, the engine-wide list was the NEW build's (its
 * session one later than the held W / M packs' next session), so every held W / M pack answered 'split' (2026-12-18,
 * 03:22 to 03:50Z: 17 to 19 W / M switches a run went to the server) though its own list cleared it.
 * `undefined`: no list of its own is kept, and the engine-wide list decides (_spOf), exactly as before: an entry that did
 * not come from a manifest (a direct `ingest` call), or one of a manifest with no `splits` field (an extended-hours
 * manifest that names none is read beside the main one's). That fallback is never less safe than a list of its own:
 * a list of another session fails closed.
 */
const _entrySplits = (entry) => (entry?.splits === undefined ? undefined : _splitsOf({ splits: entry.splits }))
/**
 * ⭐ (2026-12-29) THE DAILY MARK `day_ok` (api/services/ffseed_day_ok.py). About 950 copies of a night's D packs end before
 * the pack's own session: the ticker did not trade in it. The manifest's D entry names those whose newest row the SERVER
 * holds too, asked once the packs were out: such a copy IS the server's whole daily, and the daily paint takes it
 * (fresh.deviceDayProven). The list is kept with the generation it names, and in its marker: a Set of the pack's own
 * spellings, or null (no list, or anything but a list of names: the copy waits for the server's answer, as ever).
 */
function _dayOkOf(entry) {
  const a = entry?.day_ok
  return Array.isArray(a) && a.length && a.every((s) => typeof s === 'string' && s) ? new Set(a) : null
}
const _sameSplits = (a, b) => a === b || (!!a && !!b && a.session === b.session && a.symbols.size === b.symbols.size && [...a.symbols].every((s) => b.symbols.has(s)))

/**
 * (2026-12-06) THE ABSENT LIST of the manifest, as the engine keeps it: {asof, tfs: Set, symbols: string[]} or null.
 * `absent: {asof, tfs, symbols}` names the symbols the nightly build PROVED have no intraday bars at the provider (about
 * one in ten of its universe), as of its session `asof`, for the timeframes `tfs`. A malformed field is no list at all.
 * (2026-12-08) `reasons: {reason: symbols[]}` (optional): symbols the server answers with ANOTHER no-data reason, by that
 * reason, exactly as its answer spells it (`delisted`: a registered dead entity, api/services/ffseed.py _absent_reasons).
 * Kept as `reasons`, apart from `symbols`. A reason that is not a plain word, or a malformed list, is dropped; a symbol
 * named in two lists is claimed by neither (the build never does that: a list that does is not believed).
 */
export const ABSENT_FILE = 'absent.json'
/** (2026-12-10) the tickers whose W / M a device builds from its D copy (manifest `wm_from_d`; tfs.js setDeviceWmNamed) */
export const WM_FILE = 'wm-from-d.json'
/** The list in a manifest's `wm_from_d`, or null: anything but a non-empty list of names is none. */
function _wmOf(m) {
  const a = m?.wm_from_d?.symbols
  return Array.isArray(a) && a.length && a.every((s) => typeof s === 'string' && s) ? a : null
}
function _absentOf(m) {
  const a = m?.absent
  if (!a || typeof a.asof !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.asof) || !Array.isArray(a.tfs) || !Array.isArray(a.symbols)) return null
  const up = (list) => list.filter((x) => typeof x === 'string' && x).map((x) => x.toUpperCase())
  const lists = [['', up(a.symbols)]]
  if (a.reasons && typeof a.reasons === 'object' && !Array.isArray(a.reasons)) {
    for (const r of Object.keys(a.reasons).sort()) if (/^[a-z][a-z_]*$/.test(r) && Array.isArray(a.reasons[r])) lists.push([r, up(a.reasons[r])])
  }
  const seen = new Map()
  for (const [, l] of lists) for (const s of new Set(l)) seen.set(s, (seen.get(s) || 0) + 1)
  const once = (l) => l.filter((s) => seen.get(s) === 1)
  const symbols = once(lists[0][1])
  const reasons = {}
  for (const [r, l] of lists.slice(1)) { const k = once(l); if (k.length) reasons[r] = k }
  // (2026-12-08) `allSession: {reason: symbols[]}` (optional): the symbols of a reason list the build vouches may hold
  // through the END of the next session (its whole reference, api/services/ffseed.py _absent_reasons); only symbols that
  // list itself names. Every other reason symbol ends where the plain list does.
  const allSession = {}
  if (a.allSession && typeof a.allSession === 'object' && !Array.isArray(a.allSession)) {
    for (const r of Object.keys(reasons)) {
      if (!Array.isArray(a.allSession[r])) continue
      const named = new Set(reasons[r])
      const k = [...new Set(up(a.allSession[r]))].filter((s) => named.has(s))
      if (k.length) allSession[r] = k
    }
  }
  const tfs = new Set(a.tfs.map(String))
  return (symbols.length || Object.keys(reasons).length) && tfs.size ? { asof: a.asof, tfs, symbols, reasons, allSession } : null
}

/** `codeId`: the client code running this engine (deviceStore.worker.js passes its own chunk's path; '' unknown). */
export function createDeviceEngine({ io, fetchFn = (...a) => fetch(...a), onEvent = null, flushEvery = 8 << 20, now = () => Date.now(), deltaSliceMs = DELTA_SLICE_MS,
  // `spare`: async () => bytes: gives up what the store keeps beside its packs (today's frames: workerCore), the first to go
  estimate = _estimate, headroomBytes = HEADROOM_MARGIN_BYTES, codeId = '', spare = null,
  busy = null, pauseMaxMs = DOWNLOAD_PAUSE_MAX_MS, pauseStepMs = DOWNLOAD_PAUSE_STEP_MS, pauseWait = (ms) => _sleep(ms),
  // the no-progress watchdog (DOWNLOAD_STALL_MS; 0: none) and its timer
  stallMs = DOWNLOAD_STALL_MS, stallTimer = (fn, ms) => setTimeout(fn, ms), stallClear = (t) => clearTimeout(t) } = {}) {
  if (!io) throw new Error('device engine: no io')
  /** Diagnostics: how many downloads the watchdog ended (DOWNLOAD_STALL_MS), and the last ({at, slot, have}). */
  let stalls = 0
  let lastStall = null
  /** Diagnostics: how many times an ingest asked again within itself (_writeAny, DOWNLOAD_RETRIES). */
  let retries = 0
  /** `p`, or STALLED when it has not settled within stallMs (then `onStall` runs: abort the request). A rejection of `p`
   *  after that is swallowed (the request it belongs to is gone). Only ever awaited while the engine WAITS for the network
   *  (a response, a chunk), never across a busy pause. */
  async function _orStall(p, onStall) {
    if (!(stallMs > 0)) return p
    Promise.resolve(p).catch(() => {})
    let t = null
    const r = await Promise.race([p, new Promise((resolve) => { t = stallTimer(() => resolve(STALLED), stallMs) })])
      .finally(() => { try { stallClear(t) } catch { /* gone */ } })
    if (r === STALLED) { try { onStall?.() } catch { /* the stall stands */ } }
    return r
  }
  /** An AbortController that also aborts when `outer` does (the caller's signal), and its unlink. */
  function _linked(outer) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    if (!ctl || !outer) return { ctl, signal: ctl?.signal ?? outer ?? null, unlink: () => {} }
    const on = () => { try { ctl.abort() } catch { /* done */ } }
    if (outer.aborted) on()
    else outer.addEventListener?.('abort', on, { once: true })
    return { ctl, signal: ctl.signal, unlink: () => { try { outer.removeEventListener?.('abort', on) } catch { /* gone */ } } }
  }
  /** A stall of `slot`'s download (at `have` bytes): counted, the request aborted, its reader cancelled. */
  function _stalled(slot, have, ctl, reader, what) {
    stalls++
    lastStall = { at: now(), slot: String(slot), have, what }
    try { ctl?.abort() } catch { /* gone */ }
    try { reader?.cancel?.().catch?.(() => {}) } catch { /* gone */ }
    return new StallError(`${what}: ${slot} sent nothing for ${stallMs} ms (at ${have} bytes)`)
  }
  /** M5 / M7 records (INGEST_STATE_FILE), read at open(). */
  let state = _emptyState()
  /** M5b: the PC's real free disk where the host can tell (setDisk: {free, total, at}), less what downloads since then
   *  were allowed to write (`spent`); null: unknown (every browser). */
  let disk = null
  let spent = 0
  /** Diagnostics: the last room verdict ({at, slot, verdict: 'ok' | 'headroom' | 'disk-floor', ...}). */
  let lastRoom = null
  /** Diagnostics (P5): how many times a re-check found the room back and ended a "no room" record. */
  let roomBacks = 0
  /** ⭐ THE SPLIT GUARD (review of #2189). The seed is split-adjusted AS OF its session (`asof`); a split
   *  executing on a LATER session puts the server (and today's raw minutes) on another basis than the
   *  seed, and a joined copy would paint a fake cliff the server's answer then resets. The manifest names
   *  the symbols whose split executes on the session after `asof` (`splits: {session, symbols}`); a copy
   *  is used on a later date only when that list covers the session after its `asof` and does not name
   *  the symbol. No list, or one for another session: no device copy past `asof` (fail closed).
   *  (2026-12-18) A held pack reads the list of ITS OWN manifest (`L.splits`, _entrySplits; a held piece too). This
   *  engine-wide list, the latest manifest's, is only the FALLBACK for a generation committed before packs kept a list
   *  (its marker has no `splits`): exactly the rule such a pack was read by before, so no held copy becomes LESS usable
   *  by the change. Such a pack takes its own list as soon as a manifest of its build is read again (_noteSplits), and
   *  is gone with the next build of its timeframe. */
  let splits = null
  /** The split list the held file (or piece) `L` is judged by: its own, or (none kept: an older generation) the engine's. */
  const _spOf = (L) => (L?.splits === undefined ? splits : L.splits)
  /** (2026-12-06) THE ABSENT LIST (_absentOf, ABSENT_FILE): the symbols the build proved have no intraday bars. Handed out
   *  only by `absentFor`, under its guards; no read of a pack ever looks at it. */
  let absent = null
  /** (2026-12-10) the manifest's `wm_from_d` list, or null (WM_FILE) */
  let wmNamed = null
  /** tf → { gen, build, handle, index, bytes, scratch, bad } */
  const live = new Map()
  /** (2026-12-12, piece.js) ONE symbol's window from the edge, held like a one-row pack: `${tf}|${SYM}` → the held piece
   *  ({index, handle, ..., build, proven, splits, at}), insertion order, at most PIECES_MAX / PIECES_MAX_BYTES. Read ONLY
   *  where no held file can answer (_lookup → _orPiece); memory only, never written to disk. */
  const pieces = new Map()
  let pieceBytes = 0
  /** live.js overlay of today's bars (attachLive), or null */
  let overlay = null
  /** every symbol any held timeframe file names (the overlay keeps only these), rebuilt lazily */
  let names = null
  const inflight = new Map()   // tf → ingest promise
  let opening = null
  const tfOpening = new Map()  // stored tf → the promise of its own open (openTf)

  // A handle the previous leader's worker still held is released when that worker goes away; the new
  // leader may get there a moment first.
  async function _open(name, opts) {
    for (let i = 0; ; i++) {
      try { return await io.open(name, opts) } catch (e) {
        if (e?.name !== 'NoModificationAllowedError' || i >= BUSY_RETRIES) throw e
        await _sleep(BUSY_WAIT_MS)
      }
    }
  }
  async function _readJson(name) {
    const h = await _open(name)
    try {
      const b = new Uint8Array(h.size())
      h.read(b, 0)
      return JSON.parse(_dec.decode(b))
    } finally { h.close() }
  }
  async function _writeJson(name, obj) {
    const h = await _open(name, { create: true })
    try {
      const b = _enc.encode(JSON.stringify(obj))
      h.truncate(0)
      h.write(b, 0)
      h.flush()
    } finally { h.close() }
  }
  /** names → Map tf → Map gen → Set(kind) */
  function _scan(names) {
    const by = new Map()
    for (const n of names) {
      const m = NAME_RE.exec(n)
      if (!m) continue
      const [, tf, g, kind] = m
      if (!by.has(tf)) by.set(tf, new Map())
      const gens = by.get(tf)
      const gen = Number(g)
      if (!gens.has(gen)) gens.set(gen, new Set())
      gens.get(gen).add(kind)
    }
    return by
  }
  function _indexOf(h, tf) {
    const size = h.size()
    if (size < PACK_TAIL_BYTES + 2) throw new DeviceFormatError('pack: too small')
    const tail = new Uint8Array(PACK_TAIL_BYTES)
    h.read(tail, size - PACK_TAIL_BYTES)
    const tlen = trailerLengthOf(tail, size)
    const tb = new Uint8Array(tlen)
    const dataEnd = size - PACK_TAIL_BYTES - tlen
    h.read(tb, dataEnd)
    return parseTrailer(tb, dataEnd, { tf: packTfOf(tf) })
  }
  /** Open the newest valid generation of one stored timeframe (`gens`: _scan's map for it). */
  async function _openTf(tf, gens) {
    if (!gens) return
    const ready = [...gens.keys()].filter((g) => gens.get(g).has('ok') && gens.get(g).has('pack')).sort((a, b) => b - a)
    for (const gen of ready) {
      let h = null
      try {
        const ok = await _readJson(okName(tf, gen))
        h = await _open(packName(tf, gen))
        if (h.size() !== ok.bytes) throw new DeviceFormatError('pack: size does not match its marker')
        const index = _indexOf(h, tf)
        // (2026-12-18) the generation's own split list, kept in its marker; a marker without one (written before packs
        // kept a list) leaves it undefined: the engine-wide list then decides, as it did (_spOf)
        const sp = Object.prototype.hasOwnProperty.call(ok, 'splits') ? _splitsOfFile(ok.splits) : undefined
        _install(tf, { gen, build: ok.build, handle: h, index, bytes: ok.bytes, src: _srcOf(ok), via: ok.via === 'delta' ? 'delta' : 'full', proven: ok.proven === true, splits: sp, dayOk: _dayOkOf({ day_ok: ok.dayOk }) })
        h = null
        return
      } catch { /* unreadable: the next older generation */ } finally { if (h) h.close() }
    }
  }
  function _install(tf, entry) {
    names = null
    const old = live.get(tf)
    live.set(tf, { ...entry, scratch: new Uint8Array(4096), bad: 0, asofMax: _asofMaxOf(entry.index) })
    if (old && old.handle !== entry.handle) { try { old.handle.close() } catch { /* gone */ } }
  }
  async function _removeGen(tf, gen) {
    // marker first: a crash between the two leaves an unmarked pack (never read; removed next time)
    for (const name of [okName(tf, gen), progName(tf, gen), packName(tf, gen)]) {
      try { await io.remove(name) } catch { /* busy or gone: the next ingest retries */ }
    }
  }
  /** Does a copy adjusted as of `asof` pass the split guard today for SOME symbol (_basisHolds without a symbol), under
   *  the list `sp` (the held file's own: _spOf)? */
  function _dayHolds(asof, sp) {
    const today = etDateLabel(Math.floor(now() / 1000))
    if (today <= asof) return true
    const next = nextSessionISO(asof)
    return !!sp && sp.session === next && today <= next
  }
  /** May the seed copy of `sym` (adjusted as of `asof`) be used today, under the list `sp` (the held file's own: _spOf)?
   *  See the split guard above. */
  function _basisHolds(sym, asof, sp) {
    const today = etDateLabel(Math.floor(now() / 1000))
    if (today <= asof) return true                       // still the as-of day: the seed's own basis
    const next = nextSessionISO(asof)
    if (!sp || sp.session !== next || today > next) return false
    return !sp.symbols.has(sym.replace(/\./g, '-'))
  }
  /**
   * ⛔ A SEED COPY THAT STOPS BEFORE ITS AS-OF SESSION'S LAST BUCKET IS NOT COMPLETE THROUGH THAT SESSION
   * (2026-11-21). The file says `asof`, and the builder checks only that the newest row is OF that day
   * (api/services/ffseed.py build_tf `stale`): it packs whatever intraday rows the worker's store holds. Measured
   * on the published build 20261121T0137Z (as of Friday 2026-11-20): 3,535 of 3,541 30m rows stopped short, 3,530 of them by 13:00 ET
   * of that day (60m and 15m alike, 5m mostly ~12:10), their last row a bucket caught while it was forming; the
   * build before it was the same for Thursday. Stamped through the end of the as-of day, such a copy passed
   * fresh.js, and with today's bars appended it read current mid-session: a chart with a hole in yesterday.
   * For an intraday copy (D is one bar a day: never short), by its LAST row:
   *   'cut'     it is not the last bucket of its own session (the page's completeness rule,
   *             marketSession.classifyIntradayTail): the copy stops mid-session, and that row is the one the
   *             store caught while its bucket was forming. It is not handed out (_lookup).
   *   'behind'  it is the last bucket of an EARLIER session than `asof` (the builder leaves such a symbol out as
   *             stale; a file that carries one anyway holds nothing of its as-of session): its rows are whole
   *             buckets, but the copy is not complete through `asof`.
   *   null      the last bucket of `asof`'s session: the copy is whole.
   */
  function _shortOfClose(seed, tf, asof, proven = false) {
    const mins = Number(tf)
    if (proven || !Number.isFinite(mins) || mins <= 0 || !seed.t.length) return null
    const last = seed.t[seed.t.length - 1]
    const day = etDateLabel(last)
    if (etMinuteOfDay(last) < closeMinuteOf(day) - mins) return 'cut'
    return day !== asof ? 'behind' : null
  }
  /**
   * ⭐ A PROVEN PACK'S LAST ROW IS WHOLE WHEREVER IT ENDS (2026-12-05). 'cut' above reads "the last row is not the
   * session's last bucket" as "caught while forming", which was true of every build until the post-close pass
   * (api/services/ffseed_intraday.py): since then a 5m / 15m / 30m / 60m pack holds a symbol only when the provider
   * was asked for its whole session after the close and no other record shows a later trade, and the manifest says
   * so (`complete.proven`). A thin symbol's last trade of the day is seldom in the closing bucket: measured on build
   * 20261205T0442Z, 2,220 of the 5m ext pack's 5,654 symbols (and 66 of the main pack's 3,527) end before it, and
   * every one read 'seed-short' here, so the page waited on the network for a copy it already held whole.
   * The manifest's word is kept in the generation's marker (a reload reads it before any manifest), and an
   * already-held pack of that build is marked when the manifest is next read (_noteProven). 1m has no such proof.
   * 'behind' too: the builder leaves a symbol whose rows end before the as-of session out of a proven pack (`stale`)
   * unless the pass proved that session QUIET for it (no trade: ffseed_intraday `quiet`), so in a proven pack rows
   * that end on an earlier session are complete through the as-of day as well.
   */
  const _provenOf = (entry) => entry?.complete?.proven === true
  async function _noteProven(tf, cur, entry) {
    if (!cur || cur.proven || !_provenOf(entry) || cur.build !== entry.build) return
    cur.proven = true
    try {
      const ok = await _readJson(okName(tf, cur.gen))
      if (ok && ok.build === cur.build) await _writeJson(okName(tf, cur.gen), { ...ok, proven: true })
    } catch { /* memory holds it; the next manifest read marks it again */ }
  }
  /** (2026-12-18) A held generation of the manifest's OWN build takes that manifest's split list (_entrySplits): one
   *  committed before packs kept a list gets its own here, and a republished manifest of the same build (the W / M step
   *  adds its packs to it) carries a list of that same as-of session, never a newer one's. Kept in
   *  the marker like `proven`; another build's manifest never touches it. */
  async function _noteSplits(tf, cur, entry) {
    const sp = _entrySplits(entry)
    if (!cur || sp === undefined || cur.build !== entry.build || (cur.splits !== undefined && _sameSplits(cur.splits, sp))) return
    cur.splits = sp
    try {
      const ok = await _readJson(okName(tf, cur.gen))
      if (ok && ok.build === cur.build) await _writeJson(okName(tf, cur.gen), { ...ok, splits: _splitsFile(sp) })
    } catch { /* memory holds it; the next manifest read marks it again */ }
  }
  /** (2026-12-29) A held generation takes the daily mark's list of the manifest's entry it IS (_dayOkOf): the list comes some
   *  20 minutes after the packs (each ticker is asked for once they are out), is told again over a weekend, and goes when
   *  the entry carries none. Another build's manifest never touches it. */
  async function _noteDayOk(tf, cur, entry) {
    const next = _dayOkOf(entry)
    const was = cur?.dayOk ?? null
    if (!cur || cur.build !== entry.build || was === next || (was && next && was.size === next.size && [...next].every((s) => was.has(s)))) return
    cur.dayOk = next
    try {
      const { dayOk: _old, ...ok } = await _readJson(okName(tf, cur.gen))
      if (ok.build === cur.build) await _writeJson(okName(tf, cur.gen), { ...ok, ...(next ? { dayOk: [...next] } : {}) })
    } catch { /* memory holds it; the next manifest read marks it again */ }
  }
  /** The key `sym` is held under in L ('BRK-B' or its 'BRK.B' spelling), or null. */
  function _rowName(L, sym) {
    const S = sym.toUpperCase()
    if (L.index.row.has(S)) return S
    if (S.includes('-') && L.index.row.has(S.replace(/-/g, '.'))) return S.replace(/-/g, '.')
    if (S.includes('.') && L.index.row.has(S.replace(/\./g, '-'))) return S.replace(/\./g, '-')
    return null
  }
  /** (2026-12-30) The first day ('YYYY-MM-DD') of `sym`'s WHOLE daily series: the index of the D pack held, else of its ext pack
   *  (no row is decoded). Null when neither holds it whole. */
  function _firstDailyDay(sym) {
    for (const L of [live.get('D'), live.get(extSlot('D'))]) {
      const name = L ? _rowName(L, sym) : null
      if (name == null) continue
      if (!isWhole(L.index, name)) return null
      const i = L.index.row.get(name)
      return new Date((L.index.first[i] + (L.index.rowBase?.[i] || 0)) * 1000).toISOString().slice(0, 10)
    }
    return null
  }
  /** The ONE decision behind read() and why(): the columns, and the rule that decided them. */
  function _lookup(sym, tf, { ext = true } = {}) {
    // ⭐ W / M: THEIR OWN PACK when one is held (tfs.PACK_TFS, 2026-12-02): the rows as the file holds them, marked
    // `pack` with the row's as-of session; the PAGE joins today's periods from its D copy (source.js). No pack held:
    // the derivation below, which no door serves to a page any more (workerCore answers a W / M only when `pack`).
    const from = PACK_TFS.includes(String(tf)) && live.has(String(tf)) ? null : DERIVED_TFS[tf]
    if (from) {
      const r = _lookup(sym, from, { ext })
      // the period in progress only when today's FORMING D bar is in the copy (forming.js): without it the
      // week / month so far would be built from days that are not the whole period's yet
      const forming = r.out?.forming === 'D'
      const w = r.out ? deriveFromDaily(r.out, tf, { through: r.out.through, forming }) : null
      if (w) { w.through = r.out.through; if (forming) w.forming = 'D' }
      return { out: w, why: r.why }
    }
    // ⭐ THE MAIN PACK FIRST, THEN THE EXT PACK (tfs.EXT_TFS): a symbol the main pack holds is answered from it exactly as
    // before the ext pack existed. `ext` false (a page's measurement switch, client.EXT_PACKS_KEY): the ext pack is not
    // looked at. Not in the main pack: 'missing' when the ext pack is held (or not asked) and does not hold it either,
    // 'no-ext-file' when no ext pack of this timeframe is held.
    // ⭐ AN EXTENDED-HOURS PACK (tfs.ETH_TFS), asked for by its slot: that file, then (2026-12-13) its EXT pack (tfs.ethExtSlot)
    // for a symbol it does not hold, exactly as a main pack and its ext pack (`ext` false: never the ext pack). The answer of the
    // ext pack is marked `ext` and its rule reads 'ext:<rule>'. Neither file holds it: 'missing'; neither file held: 'no-file'.
    if (isEthSlot(tf)) {
      const L = live.get(tf)
      const Y = ext ? live.get(ethExtSlot(tf.slice(1))) : null
      if ((!L && !Y) || typeof sym !== 'string') return { out: null, why: 'no-file' }
      const name = L ? _rowName(L, sym) : null
      if (name != null) return _serveEth(L, name, tf)
      const inY = Y ? _rowName(Y, sym) : null
      if (inY == null) return { out: null, why: 'missing' }
      const r = _serveEth(Y, inY, tf)
      if (r.out) r.out.ext = true
      return { out: r.out, why: `ext:${r.why}` }
    }
    const M = live.get(String(tf))
    const X = ext && EXT_TFS.includes(String(tf)) ? live.get(extSlot(tf)) : null
    if ((!M && !X) || typeof sym !== 'string') return _orPiece(sym, tf, 'no-file')
    const inMain = M ? _rowName(M, sym) : null
    if (inMain != null) return _serve(M, inMain, tf)
    const inExt = X ? _rowName(X, sym) : null
    if (inExt == null) return _orPiece(sym, tf, X ? 'missing' : !ext || !EXT_TFS.includes(String(tf)) ? 'missing-ext-off' : 'no-ext-file')
    const r = _serve(X, inExt, tf)
    if (r.out) r.out.ext = true
    return { out: r.out, why: `ext:${r.why}` }
  }
  /** The held piece of `sym` at `tf` (piece.js), while it is younger than PIECE_TTL_MS; else null. */
  function _pieceOf(sym, tf) {
    if (!pieces.size || typeof sym !== 'string') return null
    const P = pieces.get(`${tf}|${sym.toUpperCase()}`)
    return P && now() - P.at < PIECE_TTL_MS ? P : null
  }
  /**
   * ⭐ NO HELD FILE CAN ANSWER: THE EDGE'S PIECE, WHEN ONE IS HELD (2026-12-12, piece.js). `why` is the held files' answer:
   * 'no-file' (no file of `tf` held), 'no-ext-file' (the main pack lacks the symbol and no ext pack of `tf` is held) or
   * 'missing-ext-off' (the same, the page's ext packs switched off: it reads 'missing', as before). A HELD ext pack that
   * lacks the symbol ('missing') is the build's own word that it is not published: never a piece. The piece is served by
   * `_serve`, every rule of a held pack's row included; the answer is marked `piece` (and `ext` when it came from the ext
   * pack), carries the piece's build, and its rule reads 'piece:<rule>'.
   */
  function _orPiece(sym, tf, why) {
    const held = why === 'missing-ext-off' ? 'missing' : why
    if (why === 'missing' || !PIECE_TFS.includes(String(tf))) return { out: null, why: held }
    const P = _pieceOf(sym, String(tf))
    if (!P) return { out: null, why: held }
    const r = _serve(P, P.sym, String(tf))
    if (r.out) { r.out.piece = true; r.out.build = P.build; if (P.pack === 'ext') r.out.ext = true }
    return { out: r.out, why: `piece:${r.why}` }
  }
  /** The copy of `S`, a row of the held file `L` (a main or an ext pack of `tf`, or a held piece), and the rule that decided
   *  it. A piece and a pack each carry their own manifest's next-session split list (`L.splits`, _spOf). */
  function _serve(L, S, tf) {
    const i = L.index.row.get(S)
    const asof = isoOfYmd(L.index.asof[i])
    if (!_basisHolds(S, asof, _spOf(L))) return { out: null, why: 'split' }
    let seed
    try { seed = _decodeRow(L, i) } catch { L.bad++; return { out: null, why: 'bad' } }
    if (!seed) return { out: null, why: 'bad' }
    // ⭐ WHOLE (the full-depth daily pack, codec.isWhole): the copy starts at the series' first served bar, so nothing
    // older exists for a history join to add (source.js `wholeFrom`; the bar store skips the deep join). Today's
    // overlay only appends, so the flag survives _append below.
    const whole = isWhole(L.index, S)
    // RTH_WHOLE (codec.rthWholeOf): the copy is every regular-session bar the server can serve of the symbol. Said only
    // of a copy handed out complete (never a cut or behind one below); today's overlay only appends, so it survives.
    const rthWhole = L.index.rthWhole?.has(S) === true
    // ⭐ RTH_LISTED (2026-12-30): ...and the symbol's whole DAILY series begins on the day of that copy's first bar: it was
    // listed that day, so nothing older exists anywhere. ⛔ `rthWhole` alone says no more than what the SERVER can serve
    // (about 13 months at 5m); the history lake may hold older bars. All 7,226 names of the packs of 2026-12-30 against the
    // lake's own index: older bars for 1,124 of 2,583 names at 5m and 1 to 2% at 15m, 30m and 1h; of the names listed that
    // day 49 of 1,311 and under 1%. No D pack held, or the symbol not whole in one: not said.
    // (2027-01-01) `listedOn`: that day itself, or null, said of every intraday copy, named or not (persist.heldFromListing)
    const listedOn = tf === 'D' || PACK_TFS.includes(String(tf)) ? undefined : _firstDailyDay(S)
    const rthListed = rthWhole && seed.t.length > 0 && listedOn === etDateLabel(seed.t[0])
    // SERIES_FROM (codec.seriesFromOf): the server's stated oldest row of the series (source.js `seriesFrom`). Said only of a
    // copy handed out complete, like `rthWhole`; today's overlay only appends, so it survives.
    const seriesFrom = L.index.seriesFrom?.get(S)
    // the seed is complete through the end of its as-of day (built after that day's 20:00 ET close)
    seed.through = Date.UTC(+asof.slice(0, 4), +asof.slice(5, 7) - 1, +asof.slice(8, 10)) / 1000 + 86400
    // ...unless its rows stop before that session's last bucket (_shortOfClose). Then:
    //  - A LAST ROW THAT STOPS MID-SESSION IS NOT HANDED OUT (review of #2407). That row was caught while its
    //    bucket was forming, and in the store an incoming local row replaces a held one: it would overwrite a
    //    complete bucket the lake or the pack holds, whatever its stamp says;
    //  - the copy is complete, at most, to where its last row starts, so every rule that reads `through` refuses it;
    //  - today is NEVER appended to it (the join would hide the missing hours behind a current tail).
    const short = _shortOfClose(seed, String(tf), asof, L.proven === true)
    if (short === 'cut') {
      const n = seed.t.length - 1
      if (n <= 0) return { out: null, why: 'seed-short' }
      const cut = {}
      for (const c of ['t', 'o', 'h', 'l', 'c', 'v']) cut[c] = seed[c].slice(0, n)
      cut.through = seed.t[n]
      return { out: cut, why: 'seed-short' }
    }
    if (short === 'behind') {
      seed.through = seed.t[seed.t.length - 1]
      return { out: seed, why: 'seed-short' }
    }
    if (whole) seed.whole = true
    if (rthWhole) seed.rthWhole = true
    if (rthListed) seed.rthListed = true
    if (listedOn !== undefined) seed.listedOn = listedOn
    if (Number.isSafeInteger(seriesFrom)) seed.seriesFrom = seriesFrom
    // ⭐ (2026-12-29) THE DAILY MARK (_dayOkOf): the server's whole daily through `asof`, a day this ticker did not trade.
    // ⛔ ONLY WITH THE PACK'S OWN ROWS: today's row makes a copy of its own (_append), which carries none; a seed whose basis
    // the server's row disputes loses it (prev-close, below).
    if (L.dayOk?.has(S)) seed.dayOk = asof
    if (PACK_TFS.includes(String(tf))) {
      seed.pack = true
      seed.asof = asof
      // ENDED (codec.endedOf): the series' daily ended on this session, before the as-of one (resample.composeServed)
      const endedOn = L.index.ended?.get(S)
      if (Number.isSafeInteger(endedOn)) seed.endedOn = endedOn
      return { out: seed, why: 'seed-only:pack' }
    }
    if (!overlay) return { out: seed, why: _seedOnlyWhy(seed.through, String(tf), false, 'no-overlay') }
    // TODAY, to the last COMPLETE minute (live.js): appended only where the overlay vouches for every
    // bar and continues this symbol's window across exactly one night.
    const add = overlay.read(S, String(tf), asof)
    if (!add) return { out: seed, why: _seedOnlyWhy(seed.through, String(tf), false, overlay.why ? overlay.why(S, String(tf), asof) : 'refused') }
    // ⛔ A SPLIT THE SEED DOES NOT KNOW (review of PR 3.4, MEDIUM). The server's day row comes with the snapshot's
    // prevDay close, the prior session's close on TODAY's basis. Off the seed's last close by the client's own seam
    // rule (utils/barsMerge._closeMismatch, > 2%: the one rule, asked, not restated)
    // (the same session, on the seed's basis), the basis moved overnight (a split the vendor listed late): the
    // post-split row is never joined to pre-split history; the copy stays the seed, and the server answers.
    if (add.prevClose != null && seed.c.length && _closeMismatch({ c: add.prevClose }, { c: seed.c[seed.c.length - 1] })) {
      delete seed.dayOk
      return { out: seed, why: 'seed-only:prev-close' }
    }
    const out = add.cols ? _append(seed, add.cols) : seed
    out.through = Math.max(seed.through, add.through)
    if (whole) out.whole = true
    if (rthWhole) out.rthWhole = true
    if (rthListed) out.rthListed = true
    if (listedOn !== undefined) out.listedOn = listedOn
    if (Number.isSafeInteger(seriesFrom)) out.seriesFrom = seriesFrom
    // today's forming bar is the copy's last row (forming.js): said so, for W / M and the reader
    if (add.forming && add.cols) out.forming = add.forming
    // (2026-12-14) the server's daily set has no row dated today for it, as of `through` (live.js `noDayRow`): for W / M
    if (typeof add.noDayRow === 'string' && !add.cols) out.noDayRow = add.noDayRow
    return { out, why: 'ok' }
  }
  /**
   * ⭐ (2026-12-20) THE SEED ALONE, AND NOTHING NEWER EXISTS: 'ok', NOT A REFUSAL. The overlay adds nothing to a read when it
   * holds no day (live.js 'no-day': no minute frame applied since the feed's last reset, the hours between the extended
   * close and 04:00 ET, a weekend, a holiday), when no overlay is attached ('no-overlay'), or for any of its other rules.
   * That is a refusal only while bars newer than the seed exist. A copy the device rule's own clock rule passes
   * (fresh.deviceCopyFresh on the copy's `through`, the server's clock: workerCore passes it as `now`) is complete through
   * the last closed session (outside it) and holds every bar the server holds for that view, so its rule reads 'ok' and the
   * diagnostics (diag.js `why`, the sweep's miss ledger) never name it a device miss. The nightly sweeps of 2026-12-17/18
   * read 'ext:seed-only:no-day' for 37-41% of their misses, every one a copy the device rule painted (`pre` 'paints'): the
   * same switches the market-hours sweep files as 'copy-bypassed(prepare)'. ⛔ The ANSWER is unchanged (the seed, its own
   * `through`): only the word. ⛔ Fails closed: no clock, a copy short of the last close, or any time inside the session
   * (no seed alone is ever within DEVICE_FRESH_MS of now), and the rule's own word stays ('seed-only:<rule>').
   * `extended`: an extended-hours slot (_serveEth), judged at the extended close; `tf` the store timeframe.
   */
  function _seedOnlyWhy(through, tf, extended, rule) {
    let whole = false
    try { whole = deviceCopyFresh(through, tf, now(), { extended }) === true } catch { whole = false }
    return whole ? 'ok' : `seed-only:${rule}`
  }
  /** The copy of `S` in an extended-hours pack `L`: the pack's rows of both sessions, complete through the extended close of
   *  their as-of day, then today's (live.js, the same slot). Under the split guard (its own manifest's list, _spOf); only a proven pack. */
  function _serveEth(L, S, slot) {
    const i = L.index.row.get(S)
    const asof = isoOfYmd(L.index.asof[i])
    if (!_basisHolds(S, asof, _spOf(L))) return { out: null, why: 'split' }
    if (L.proven !== true) return { out: null, why: 'unproven' }
    let seed
    try { seed = _decodeRow(L, i) } catch { L.bad++; return { out: null, why: 'bad' } }
    if (!seed) return { out: null, why: 'bad' }
    const through = fromChartTime(Date.UTC(+asof.slice(0, 4), +asof.slice(5, 7) - 1, +asof.slice(8, 10)) / 1000 + 20 * 3600)
    const add = overlay ? overlay.read(S, slot, asof) : null
    const out = add?.cols ? _append(seed, add.cols) : seed
    out.through = Math.max(through, add?.through ?? 0)
    if (add?.forming && add.cols) out.forming = add.forming
    const seriesFrom = L.index.seriesFrom?.get(S)
    if (Number.isSafeInteger(seriesFrom)) out.seriesFrom = seriesFrom
    return { out, why: add ? 'ok' : _seedOnlyWhy(out.through, String(slot).slice(1), true, !overlay ? 'no-overlay' : overlay.why ? overlay.why(S, slot, asof) : 'refused') }
  }
  /** The seed's columns followed by the overlay's bars that are newer than its last one. */
  function _append(seed, add) {
    const last = seed.t.length ? seed.t[seed.t.length - 1] : -Infinity
    let k = 0
    while (k < add.t.length && add.t[k] <= last) k++
    const m = add.t.length - k
    if (!m) return seed
    const n = seed.t.length
    const out = {}
    for (const c of ['t', 'o', 'h', 'l', 'c', 'v']) {
      const a = new Float64Array(n + m)
      a.set(seed[c], 0)
      a.set(add[c].subarray(k), n)
      out[c] = a
    }
    return out
  }
  function _decodeRow(L, i) {
    const len = L.index.len[i]
    if (L.scratch.length < len) L.scratch = new Uint8Array(Math.max(len, L.scratch.length * 2))
    const buf = L.scratch.subarray(0, len)
    if (L.handle.read(buf, L.index.off[i]) !== len) return null
    return decodeRecord(L.index, i, buf)
  }

  const api = {
    /**
     * Open every committed generation (newest valid one per timeframe). Idempotent.
     * ⭐ (2026-11-21, the cold switch) EVERY TIMEFRAME OPENS AT ONCE: one listing, then each timeframe's marker,
     * pack and trailer read in parallel (they were read one after another, 1m last, and a page's first read
     * waited for all six). A read waits only for its own timeframe (openTf).
     */
    open() {
      if (opening) return opening
      const listing = (async () => {
        const all = await io.list()
        if (all.includes(SPLITS_FILE)) {
          try { const j = await _readJson(SPLITS_FILE); splits = _splitsOf({ splits: j && { session: j.session, symbols: Object.fromEntries((j.symbols || []).map((x) => [x, 1])) } }) } catch { splits = null }
        }
        if (all.includes(WM_FILE)) {
          try { wmNamed = _wmOf({ wm_from_d: await _readJson(WM_FILE) }) } catch { wmNamed = null }
        }
        if (all.includes(ABSENT_FILE)) {
          try { absent = _absentOf({ absent: await _readJson(ABSENT_FILE) }) } catch { absent = null }
        }
        if (all.includes(INGEST_STATE_FILE)) {
          try { state = _stateOf(await _readJson(INGEST_STATE_FILE), now()) } catch { state = _emptyState() }
        }
        return _scan(all)
      })()
      for (const tf of ALL_SLOTS) tfOpening.set(tf, listing.then((by) => _openTf(tf, by.get(tf)), () => {}))
      opening = Promise.all([listing, ...tfOpening.values()]).then(() => api.info())
      return opening
    },

    /** Resolves once the timeframe `tf` serves from (a derived W/M: its D) is open; opens the store if needed. */
    openTf(tf) {
      const o = api.open()
      const own = tfOpening.get(String(tf))
      const from = DERIVED_TFS[tf] ? tfOpening.get(DERIVED_TFS[tf]) : null
      if (own && from) return Promise.all([own, from])
      return own || from || o
    },

    /** Resolves once `tf`'s EXT pack is open (a read waits for it only for a symbol its main pack does not hold). */
    openExt(tf) {
      const o = api.open()
      // (an extended-hours slot's ext pack: 'e5' -> 'y5')
      return tfOpening.get(isEthSlot(String(tf)) ? ethExtSlot(String(tf).slice(1)) : extSlot(DERIVED_TFS[tf] || tf)) || o
    },
    /** Does the MAIN pack of `tf` hold `sym`? (workerCore: such a read never waits for the ext pack's open.) */
    inMain(sym, tf) {
      const L = live.get(String(tf))
      return !!L && typeof sym === 'string' && _rowName(L, sym) != null
    },

    /**
     * SYNCHRONOUS read of (sym, tf): {t, o, h, l, c, v} Float64Arrays, or null (not held, or a record
     * that fails its checks: counted in info().bad, never thrown at the caller).
     */
    read: (sym, tf, o) => _lookup(sym, tf, o).out,

    /**
     * Diagnostics: why read(sym, tf) answers what it does. 'ok' (seed and today's overlay, or the seed alone while it holds
     * every bar there is: complete through the last closed session, _seedOnlyWhy), 'seed-only:<rule>'
     * (the seed alone: the overlay is absent or refused, live.js why()), 'seed-short' (the seed alone and not
     * complete through its as-of session, _shortOfClose: without its last row when it stops mid-session, null when
     * that was its only row), or the rule that made it null:
     * no-file (that timeframe is not held) | missing (not in the seed) | split (the split guard) | bad (the
     * row failed its checks) | no-ext-file (not in the main pack, and no ext pack of the timeframe is held).
     * A symbol answered from the EXT pack: the same rule behind 'ext:' ('ext:ok', 'ext:seed-only:<rule>', 'ext:split').
     */
    why: (sym, tf, o) => _lookup(sym, tf, o).why,

    /** The manifest's splits list (see SPLITS_FILE); kept on disk so a reload keeps the guard. */
    async setSplits(manifest) {
      const sp = _splitsOf(manifest)
      splits = sp
      try { await _writeJson(SPLITS_FILE, sp ? { session: sp.session, symbols: [...sp.symbols] } : null) } catch { /* memory still holds it */ }
    },

    /** (2026-12-06) The manifest's absent list (see ABSENT_FILE); kept on disk so a reload keeps it. A manifest without
     *  the field (the build could not prove it, or the feature is off) clears the one held: never yesterday's list.
     *  Tells the page (`{type: 'absent'}`) only when the list held changed. */
    async setAbsent(manifest) {
      const a = _absentOf(manifest)
      const sameList = (x, y) => x.length === y.length && x.every((s, i) => s === y[i])
      const rk = (v) => Object.keys(v.reasons)
      const same = (!a && !absent) || (!!a && !!absent && a.asof === absent.asof && sameList(a.symbols, absent.symbols)
        && a.tfs.size === absent.tfs.size && [...a.tfs].every((t) => absent.tfs.has(t))
        && sameList(rk(a), rk(absent)) && rk(a).every((r) => sameList(a.reasons[r], absent.reasons[r]))
        && sameList(Object.keys(a.allSession), Object.keys(absent.allSession || {}))
        && Object.keys(a.allSession).every((r) => sameList(a.allSession[r], absent.allSession[r])))
      absent = a
      if (same) return
      const file = a ? { asof: a.asof, tfs: [...a.tfs], symbols: a.symbols, ...(rk(a).length ? { reasons: a.reasons } : {}),
        ...(Object.keys(a.allSession).length ? { allSession: a.allSession } : {}) } : null
      try { await _writeJson(ABSENT_FILE, file) } catch { /* memory still holds it */ }
      try { onEvent?.({ type: 'absent' }) } catch { /* listener */ }
    },

    /** (2026-12-10) The manifest's `wm_from_d` list, kept as the absent list is: none in the manifest clears the one held. */
    async setWmNamed(manifest) {
      const a = _wmOf(manifest)
      if (a === wmNamed || (a && wmNamed && a.length === wmNamed.length && a.every((s, i) => s === wmNamed[i]))) return
      wmNamed = a
      try { await _writeJson(WM_FILE, a ? { symbols: a } : null) } catch { /* memory still holds it */ }
      try { onEvent?.({ type: 'wm' }) } catch { /* listener */ }
    },
    /** The tickers whose W / M a page may build from its D copy, or null. */
    wmNamed: () => wmNamed,

    /**
     * (2026-12-06) THE SYMBOLS PROVED TO HAVE NO BARS AT `tf`, as this engine can vouch for them NOW:
     * {asof, until, symbols} or null. ⛔ FAIL CLOSED, every guard or nothing:
     *   - `tf` is one the list covers (the build's `absent.tfs`: never 1m, D, W or M);
     *   - the MAIN pack of `tf` is held and its newest as-of session IS the list's `asof` (the list and the pack are of one
     *     build's session: a list beside an older or newer pack, or beside none, claims nothing);
     *   - now is before the claim's own end, ONE predicate (sessions.absentClaimUntil of `asof` and the list's reason):
     *       - the plain list: before the session after `asof` OPENS (04:00 ET of that date or earlier). The proof is
     *         through `asof`; from the next session's first minute the symbol may trade, and a claim then would paint
     *         "no data" ahead of the server's candles (2026-12-08: six listed through 12/07 traded on 12/08). From then
     *         until the next build's list lands, such a symbol waits on the server exactly as any symbol in no pack does;
     *       - (2026-12-08) a STRUCTURAL reason (`delisted`, `no_provider_data`): through the END of that session, which
     *         no trade in it can undo (the server answers it so all session); the next build's list replaces it;
     *   - a symbol the main pack or the held ext pack of `tf` holds, in either spelling, is never listed (the build drops
     *     those itself; held here too, against a list and a pack that disagree).
     * `until` (epoch ms): the plain list's bound, so a page that asks nothing again stops claiming no later than this
     * engine would (a page on code before the per-reason bound holds EVERY symbol to it). `untilBy` {reason: ms}: each
     * reason list's own bound (only with `reasons`).
     */
    absentFor(tf) {
      const T = String(tf)
      if (!absent || !absent.tfs.has(T)) return null
      const M = live.get(T)
      if (!M || M.asofMax !== absent.asof) return null
      const until = absentClaimUntil(absent.asof, '')
      if (until == null) return null
      const t = now()
      const X = EXT_TFS.includes(T) ? live.get(extSlot(T)) : null
      const unheld = (s) => _rowName(M, s) == null && (!X || _rowName(X, s) == null)
      const symbols = until > t ? absent.symbols.filter(unheld) : []
      // (2026-12-08) the reason lists under the same guards, apart (`reasons`: a page that does not read it claims none).
      // A symbol the build vouched for all session (`allSession`) to its reason's own bound; every other one to the
      // plain list's. `allSession` / `untilBy` name the long-held ones and that bound.
      const reasons = {}
      const untilBy = {}
      const allSession = {}
      for (const r of Object.keys(absent.reasons || {})) {
        const long = new Set((absent.allSession || {})[r] || [])
        const u = absentClaimUntil(absent.asof, r)
        const k = absent.reasons[r].filter((s) => unheld(s) && (until > t || (long.has(s) && u > t)))
        if (!k.length) continue
        reasons[r] = k
        const kl = u > until ? k.filter((s) => long.has(s)) : []
        if (kl.length) { allSession[r] = kl; untilBy[r] = u }
      }
      const anyReason = Object.keys(reasons).length > 0
      if (!symbols.length && !anyReason) return null
      const anyLong = Object.keys(allSession).length > 0
      return { asof: absent.asof, until, symbols, ...(anyReason ? { reasons } : {}), ...(anyLong ? { untilBy, allSession } : {}) }
    },
    /** (2026-12-06) `absentFor` of every timeframe the list covers, as the page keeps it: {tfs: {tf: {asof, until,
     *  symbols}}} (a timeframe that claims nothing is left out), or null with no list. */
    absentAll() {
      if (!absent) return null
      const tfs = {}
      for (const tf of absent.tfs) { const a = api.absentFor(tf); if (a) tfs[tf] = a }
      return { tfs }
    },

    /**
     * M2: does any held timeframe still pass the split guard today, for some symbol? Its newest as-of session is today
     * or later, or today is the next session and the manifest's split list covers it (_basisHolds without a symbol).
     * False: every read() answers null ('split') until a newer seed lands, so the leader stops the minute feed.
     */
    serves() {
      for (const L of live.values()) if (L.asofMax && _dayHolds(L.asofMax, _spOf(L))) return true
      return false
    },
    /** (2026-12-09) The newest as-of session ('YYYY-MM-DD') any held MAIN timeframe file holds, or null (none held):
     *  what the leader compares with the build it expects (successor.js). ⭐ (2026-12-23, review of #6190 F2) D counts
     *  only when no other main file is held: an evening D (api/services/ffseed_dfirst.py) is as of the session while
     *  every other pack is of the session before, and counting it would end the 3-minute look for the night's build at
     *  the evening D. (Not the oldest file: a timeframe the newest build refused stays held, older, and the look would
     *  then never end.) */
    heldAsof() {
      let m = null
      let d = null
      for (const [slot, L] of live) {
        if (isSideSlot(slot) || !L.asofMax) continue
        if (slot === 'D') d = L.asofMax
        else if (m == null || L.asofMax > m) m = L.asofMax
      }
      return m ?? d
    },
    /**
     * Is a generation of `slot` held that NO LONGER passes the split guard today (every read of it answers 'split')?
     * The usual morning: the copy is of the build before last night's (the member was away when it was published), so
     * it is neither of today nor of the session before today. workerCore downloads its successor with no jitter
     * (DOWNLOAD_JITTER_MS, the second exception). False when none is held.
     */
    expired(slot) {
      const L = live.get(String(slot))
      return !!L?.asofMax && !_dayHolds(L.asofMax, _spOf(L))
    },

    /** M5: this browser has no room for timeframe `tf` (until the marker expires): {status: 'no-room', ...} or null.
     *  Without `tf`: is EVERY download blocked (workerCore then asks nothing, not even the manifest)?
     *  ⭐ A "no room" for D blocks ONLY D (review of zero-network PR 3.1): the full-depth D pack is ~130 MB, by far the
     *  likeliest to find no room, and a marker that stopped every timeframe held the intraday packs and their nightly
     *  deltas (tens of KB) for three days too. The intraday seed keeps flowing; D tries again when its marker expires. */
    ingestBlocked(tf) {
      // a W / M pack's own "no room" blocks that pack alone (see _noRoom)
      const own = _ownRoom(tf) ? state.packNoRoom?.[String(tf)] : null
      if (own && now() < own.until) return { status: 'no-room', ...own }
      const n = state.noRoom
      if (!n || !(now() < n.until)) return null
      if (n.tf === 'D' && String(tf) !== 'D') return null
      return { status: 'no-room', ...n }
    },

    /** P5 (_roomBack): the "no room" records whose room is back go, measured now (no network). True when one went.
     *  workerCore asks it before a manifest (re-)check the marker would stop. */
    recheckRoom() { return _recheckRoom() },

    /** Diagnostics: the M5 / M7 records (a copy). */
    ingestState() { return JSON.parse(JSON.stringify(state)) },

    /** M5b: the PC's real free disk as the host measured it now ({free, total} bytes, and `at`: the host's measure time),
     *  or null (unknown). A malformed measure is unknown, the safe direction for the member's speed (M5 and the refused write still hold). */
    setDisk(d) {
      // ⛔ a NUMBER or nothing (review of #4332): Number(null) / Number('') / Number(false) is 0, a "full disk" that would
      // evict every ext pack
      const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
      const free = num(d?.free), total = num(d?.total)
      // ⭐ (2026-12-08) `at`: when the HOST measured (the desktop shell's statfs time, ms). A measure no newer than the
      // one applied (another window's cached answer, or an older one arriving late) is IGNORED: it predates bytes this
      // engine already counted in `spent`, so applying it would hand that room out twice. No `at`: applied as before.
      const measuredAt = num(d?.at)
      if (measuredAt !== null && disk?.measuredAt != null && measuredAt <= disk.measuredAt) return
      disk = free !== null && free >= 0 ? { free, total: total !== null && total > 0 ? total : null, at: now(), measuredAt } : null
      spent = 0
    },
    /** Diagnostics (workerCore `info`.space): what is held, the free-space verdict and the records that keep a pack away. */
    space() {
      const held = { main: {}, ext: {} }
      let bytes = 0
      let packs = 0
      for (const [slot, L] of live) { (isSideSlot(slot) ? held.ext : held.main)[tfOfSlot(slot)] = L.bytes; bytes += Number(L.bytes) || 0; packs++ }
      const d = _diskNow()
      return {
        packs, bytes, held,
        disk: d ? { free: d.free, total: d.total, floor: diskFloorOf(d.total), extFloor: diskFloorOf(d.total, true), at: d.at } : null,
        // ⛔ a browser never tells a page the disk's free space (M5b): `disk` null says exactly that
        diskKnown: !!d,
        lastRoom: lastRoom ? { ...lastRoom } : null,
        roomBacks,
        noRoom: state.noRoom ? { ...state.noRoom } : null,
        packNoRoom: JSON.parse(JSON.stringify(state.packNoRoom || {})),
      }
    },

    /** Diagnostics (workerCore `info`.downloads): the no-progress watchdog's stalls (DOWNLOAD_STALL_MS) and the ingests'
     *  own retries (DOWNLOAD_RETRIES). */
    downloads() { return { stalls, retries, lastStall: lastStall ? { ...lastStall } : null, stallMs } },

    /** Attach (or detach, null) today's overlay (live.js), read by every read() after this. */
    attachLive(o) { overlay = o || null },
    /** The name a held file uses for `sym` ('BRK-B' or 'BRK.B' spelling), or null when none holds it. */
    /** Is an extended-hours pack held (tfs.ETH_TFS)? */
    ethHeld() { return ETH_TFS.some((tf) => live.has(ethSlot(tf))) },
    /** The tickers the held ones (and their ext packs: a read can be answered from them) hold, NOW: a list of its own
     *  (live.js keeps it for the day). */
    ethNames() {
      const out = new Set()
      for (const tf of ETH_TFS) {
        for (const k of live.get(ethSlot(tf))?.index.row.keys() || []) out.add(k)
        for (const k of live.get(ethExtSlot(tf))?.index.row.keys() || []) out.add(k)
      }
      return out
    },
    seedName(sym) {
      if (!names) { names = new Set(); for (const L of live.values()) for (const k of L.index.row.keys()) names.add(k) }
      if (typeof sym !== 'string') return null
      const S = sym.toUpperCase()
      if (names.has(S)) return S
      const a = S.includes('.') ? S.replace(/\./g, '-') : (S.includes('-') ? S.replace(/-/g, '.') : null)
      return a && names.has(a) ? a : null
    },

    /** The stored timeframes of `manifest` whose build this engine does not hold (a download, delta or full, is due):
     *  workerCore jitters the start of those (DOWNLOAD_JITTER_MS). A malformed entry counts as due (ingest refuses it). */
    due(manifest, { ext = true } = {}) {
      manifest = v2Overlay(manifest)
      const out = []
      for (const slot of SLOTS) {
        const x = isExtSlot(slot)
        if (x && !ext) continue
        const e = x ? manifest?.ext?.[tfOfSlot(slot)] : manifest?.tfs?.[slot]
        if (!e || (x && !manifest?.tfs?.[tfOfSlot(slot)])) continue
        // (2026-12-23) an entry naming its OWN build (an evening D, api/services/ffseed_dfirst.py) is judged at it, as
        // `_entryAt` hands it to the ingest: never "due" forever beside a manifest of the build before
        if (!_isCurrent(live.get(slot), { build: manifest.build, ...e })) out.push(slot)
      }
      return out
    },

    has(sym, tf) {
      const L = live.get(String(tf)) || live.get(DERIVED_TFS[tf])
      return !!L && typeof sym === 'string' && L.index.row.has(sym.toUpperCase())
    },
    /**
     * (2026-12-12, piece.js) Hold ONE symbol's window from the edge: `entry` the piece's X-Ffseed-Entry header, `body` its
     * bytes, `proven` the manifest's `complete.proven` for the pack it came from, `splits` that manifest's next-session list
     * (none: no copy past the piece's as-of day, the split guard's fail-closed rule). True when held. A read consults it
     * only where no held file can answer (_orPiece), so it never stands over a pack's row.
     */
    holdPiece(tf, sym, { entry, body, proven = false, splits: sp = null } = {}) {
      const P = pieceFileOf(tf, sym, { entry, body, proven })
      if (!P) return false
      P.splits = _splitsOf({ splits: sp })
      P.at = now()
      const k = `${P.tf}|${P.sym}`
      const old = pieces.get(k)
      if (old) { pieces.delete(k); pieceBytes -= old.bytes }
      pieces.set(k, P)
      pieceBytes += P.bytes
      while (pieces.size > PIECES_MAX || (pieceBytes > PIECES_MAX_BYTES && pieces.size > 1)) {
        const [k0, P0] = pieces.entries().next().value
        pieces.delete(k0)
        pieceBytes -= P0.bytes
      }
      return true
    },
    /** Would a read of `sym` at `tf` take a piece: no held file can answer it ('no-file', 'no-ext-file', or the page's ext
     *  packs off) and no fresh piece of it is held? A held ext pack that lacks it: no. */
    pieceWanted(sym, tf, { ext = true } = {}) {
      if (typeof sym !== 'string' || !PIECE_TFS.includes(String(tf)) || _pieceOf(sym, String(tf))) return false
      const r = _lookup(sym, String(tf), { ext })
      if (r.out) return false
      return PIECE_WANTED.includes(r.why) || (r.why === 'missing' && !(ext && live.get(extSlot(tf))) && !live.get(String(tf))?.index.row.has(sym.toUpperCase()))
    },
    /** Diagnostics: the pieces held now. */
    piecesHeld() { return pieces.size },
    buildOf(tf, ext = false) {
      if (isEthSlot(String(tf))) return (ext ? live.get(ethExtSlot(String(tf).slice(1))) : live.get(String(tf)))?.build ?? null
      return (ext ? live.get(extSlot(tf)) : (live.get(String(tf)) || live.get(DERIVED_TFS[tf])))?.build ?? null
    },
    info() {
      // (`ext`: the ext packs held, by timeframe; `tfs` is the main files only, as before)
      const tfs = {}
      const ext = {}
      const eth = {}
      const ethExt = {}
      for (const [slot, L] of live) (isEthSlot(slot) ? eth : isEthExtSlot(slot) ? ethExt : isExtSlot(slot) ? ext : tfs)[tfOfSlot(slot)] = { build: L.build, asof: L.index.asof, gen: L.gen, count: L.index.count, bytes: L.bytes, comp: L.index.comp, bad: L.bad, via: L.via ?? 'full', whole: L.index.whole === true, partial: L.index.partial?.size ?? 0 }
      return Object.keys(ethExt).length ? { tfs, ext, eth, ethExt } : Object.keys(eth).length ? { tfs, ext, eth } : { tfs, ext }
    },

    /**
     * Download, verify and commit one timeframe file. `entry` = {tf, build, url, bytes, sha256,
     * encoding?: 'identity' | 'gzip', symbols?, bars?, delta?: {base, url, bytes, sha256}} (the manifest's
     * per-tf entry plus its build). Resolves {tf, status: 'current' | 'ingested', via: 'delta' | 'full', ...}
     * (`delta`: why an offered delta was not used), 'no-room' (M5: no download without room, or the disk refused
     * a write: {why: 'headroom' | 'write', until, need?, free?}) or 'backoff' (M7: this build failed its checks
     * recently: {build, tries, until}, until null once its tries are spent); rejects on a failure (a download the
     * NETWORK cut stays on disk and resumes on the next call; a file that fails its checks is discarded whole and
     * recorded; a write that fails is discarded whole). The delta is tried first when the held generation is its
     * base, the full pack on any doubt (see the header). One ingest per timeframe at a time.
     */
    ingest(entry, opts = {}) {
      const tf = String(entry?.tf)
      const run = inflight.get(tf)
      if (run) return run
      // (an ext pack's `tf` is its slot, 'x5'; what it answers names the timeframe and says `ext`)
      // DUAL-PUBLISH (v2Overlay): the version 2 file gone (404) is the version 1 one, from the same manifest
      const fb = entry?.v1 && typeof entry.v1 === 'object' ? { build: entry.build, tf: entry.tf, splits: entry.splits, ...entry.v1 } : null
      const p = _ingestAny(entry, opts)
        .catch((e) => {
          if (!fb || e?.status !== 404) throw e
          return _ingestAny(fb, opts).then((r) => (r && typeof r === 'object' ? { ...r, v1: true } : r))
        })
        .then(_pub).finally(() => { if (inflight.get(tf) === p) inflight.delete(tf) })
      inflight.set(tf, p)
      return p
    },

    /** Every timeframe of a manifest (`latest.json`: {v, kind, build, tfs: {tf: entry}}), ONE AT A TIME,
     *  in tfs.SLOTS order: every main file, then the EXT packs the manifest names under `ext` (each only beside a main
     *  pack of this build: 'waits-main' otherwise). `only`: just these slots (workerCore's first seed), under every same
     *  rule. `ext` false: no ext pack is asked for or removed (a page's measurement switch). */
    async ingestAll(manifest, { signal = null, base = null, only = null, ext = true } = {}) {
      manifest = v2Overlay(manifest)
      await api.open()
      if (api.ingestBlocked()) await _recheckRoom()      // P5: unless the room is back
      const blocked = api.ingestBlocked()
      if (blocked) return [blocked]                       // M5: nothing at all until the marker expires (or the room is back)
      // M5b: the PC's free disk is already under the main floor: the ext packs go first, main stays
      const d = _diskNow()
      if (d && d.free < diskFloorOf(d.total)) {
        await _evictSide('disk', SPARE)
        if (_diskNow().free < diskFloorOf(d.total)) await _evictSide('disk', isEthExtSlot)
        if (_diskNow().free < diskFloorOf(d.total)) await _evictSide('disk', isEthSlot)
        if (_diskNow().free < diskFloorOf(d.total)) await _evictSide('disk', isExtSlot)
      }
      await api.setSplits(manifest)
      await api.setAbsent(manifest)   // (2026-12-06) beside the splits: the list of this manifest, or none
      await api.setWmNamed(manifest)
      const out = []
      for (const tf of SLOTS) {
        const x = isExtSlot(tf)
        if (x && !ext) continue
        const e = x ? manifest?.ext?.[tfOfSlot(tf)] : manifest?.tfs?.[tf]
        if (x && !e) {
          // the build publishes no ext pack for this timeframe: one held beside a main pack of THIS build is an older
          // build's (its symbols would read 'split' from the next session on) and goes
          const held = live.get(tf)
          if (!only && held && held.build !== manifest.build && live.get(tfOfSlot(tf))?.build === manifest.build) await _dropSlot(tf)
          continue
        }
        if (!e || typeof e !== 'object' || (only && !only.includes(tf))) continue
        if (signal?.aborted) break
        try { out.push(await api.ingest(_entryAt(manifest, e, tf, base), { signal })) } catch (err) {
          out.push(_pub({ tf, status: 'error', error: String(err?.message || err) }))
        }
        // M5: after an intraday no-room the next timeframe would not fit either; after D's (the big one) it may
        const last = out[out.length - 1]
        // (W / M come last and block nothing: a W without room still lets M try)
        // (nor does an ext pack's: its record is its own)
        if (last?.status === 'no-room' && last.tf !== 'D' && !PACK_TFS.includes(last.tf) && last.ext !== true) break
      }
      return out
    },

    /** The extended-hours packs of THEIR manifest (tfs.ETH_TFS), one at a time, then (2026-12-13) their EXT packs (the
     *  manifest's `ext`, tfs.ethExtSlot), each only beside an extended-hours pack of the same timeframe held at this build
     *  ('waits-main' otherwise), as an ext pack beside its main one. `ext` false (the page's ext packs off): none asked for
     *  or removed. One the manifest no longer names goes, once its timeframe's extended-hours pack is this build's (the
     *  build stopped publishing them: its rows would stay a session behind). Nothing of a main or ext pack moves. */
    async ingestEth(manifest, { base = null, ext = true } = {}) {
      await api.open()
      const out = []
      for (const tf of ETH_TFS) {
        const e = manifest?.tfs?.[tf]
        if (!e || typeof e !== 'object') continue
        if (api.ingestBlocked()) break
        try { out.push(await api.ingest(_entryAt(manifest, e, ethSlot(tf), base))) } catch (err) {
          out.push({ tf: ethSlot(tf), status: 'error', error: String(err?.message || err) })
        }
      }
      if (!ext) return out
      for (const tf of ETH_TFS) {
        const slot = ethExtSlot(tf)
        const e = manifest?.ext?.[tf]
        const mainHere = live.get(ethSlot(tf))?.build === manifest?.build
        if (!e || typeof e !== 'object') {
          if (mainHere && live.has(slot)) await _dropSlot(slot)
          continue
        }
        if (api.ingestBlocked()) break
        if (!mainHere) { out.push({ tf: slot, status: 'waits-main' }); continue }
        try { out.push(await api.ingest(_entryAt(manifest, e, slot, base))) } catch (err) {
          out.push({ tf: slot, status: 'error', error: String(err?.message || err) })
        }
      }
      return out
    },

    close() {
      for (const L of live.values()) { try { L.handle.close() } catch { /* gone */ } }
      live.clear()
      opening = null
      tfOpening.clear()
    },
  }

  /** A manifest's entry `e` as `ingest` takes it, its urls against the manifest's (`base`). A malformed delta url is
   *  refused in ingest. */
  function _entryAt(manifest, e, tf, base) {
    const url = base ? new URL(e.url, base).href : e.url
    let delta = e.delta
    if (delta && typeof delta === 'object' && typeof delta.url === 'string' && delta.url && base) {
      try { delta = { ...delta, url: new URL(delta.url, base).href } } catch { delta = { ...delta, url: '' } }
    }
    // (2026-12-18) the manifest's split list rides on each of its entries, to be kept with the pack it commits (_entrySplits).
    // A manifest with no `splits` field at all leaves it undefined: its packs stay on the engine's list, as before.
    // (DUAL-PUBLISH) a version 1 entry kept beside a version 2 one (v2Overlay): its urls against the manifest's too
    const v1 = e.v1 && typeof e.v1 === 'object' ? _entryAt(manifest, e.v1, tf, base) : undefined
    // (2026-12-23) THE CHAIN (`_chainStep`): its steps' urls against the manifest's too, each step its own build
    const chain = Array.isArray(e.chain)
      ? e.chain.filter((s) => s && typeof s === 'object' && !Array.isArray(s.chain)).map((s) => _entryAt(manifest, s, tf, base))
      : undefined
    // (2026-12-23) an entry naming its OWN build may carry its own split list (an evening D: the next session's list,
    // while the manifest's is the held build's); otherwise the manifest's, as before
    const splits = e.build !== undefined && e.build !== manifest?.build && Object.prototype.hasOwnProperty.call(e, 'splits') ? e.splits : manifest?.splits
    return { build: manifest.build, ...e, tf, url, delta, splits, v1, chain }
  }
  /** What an ingest answers, as a caller reads it: an ext slot's result names its timeframe and says `ext`. */
  const _pub = (r) => (r && isExtSlot(r.tf) ? { ...r, tf: tfOfSlot(r.tf), ext: true } : r)
  const _genEvent = (slot, build, gen) => {
    try { onEvent?.({ type: 'gen', tf: tfOfSlot(slot), build, gen, ...(isExtSlot(slot) ? { ext: true } : {}) }) } catch { /* listener */ }
  }
  /** Close and delete every generation of one slot (an ext pack that lost its room, or that the build dropped). */
  async function _dropSlot(slot) {
    const held = live.get(slot)
    if (held) { try { held.handle.close() } catch { /* gone */ } live.delete(slot); names = null }
    let gens
    try { gens = _scan(await io.list()).get(slot) } catch { gens = null }
    for (const g of gens?.keys() || []) await _removeGen(slot, g)
    if (held) _genEvent(slot, null, null)
  }
  /** ⛔ IF BOTH DO NOT FIT, MAIN WINS: a main pack found no room, so every ext pack (held or partly downloaded) goes, each
   *  with its own "no room" record (no ext download for NO_ROOM_RETRY_MS: never a nightly download-and-evict loop).
   *  True when something was removed (the caller asks the room again). `forTf` 'disk': the PC's free disk fell under
   *  the main floor (M5b). The records expire on the usual schedule, and the next ingest after that asks again: the
   *  full set comes back once there is room (never a one-way downgrade). */
  // ⛔ (2026-12-10) THE EXTENDED-HOURS PACKS GO FIRST, and on their own: they are an addition (the server answers those charts
  // without them), the ext packs are every ticker outside the main universe. `which`: the slots to give up.
  // ⛔ ...and before any pack, for any pack: today's frames (`SPARE`), which only save a load a download
  const SPARE = 'spare'
  // (2026-12-13) the extended-hours EXT packs (tfs.ethExtSlot) before every other: an extended-hours pack gives them up too
  const _givesUpFor = (tf) => [SPARE, ...(isEthExtSlot(tf) ? [] : isEthSlot(tf) ? [isEthExtSlot] : isExtSlot(tf) ? [isEthExtSlot, isEthSlot] : [isEthExtSlot, isEthSlot, isExtSlot])]
  async function _evictSide(forTf, which) {
    if (which === SPARE) {
      let freed = 0
      try { freed = spare ? Number(await spare()) || 0 : 0 } catch { freed = 0 }
      spent -= freed
      return freed > 0
    }
    let all
    try { all = _scan(await io.list()) } catch { return false }
    let any = false
    const at = now()
    for (const slot of ALL_SLOTS) {
      if (!which(slot) || !(live.has(slot) || all.get(slot)?.size)) continue
      const held = Number(live.get(slot)?.bytes) || 0
      spent -= held   // M5b: what a held pack gave back to the disk
      await _dropSlot(slot)
      const d = _diskNow()
      const strikes = d ? 0 : _strike(slot)   // (a browser: the doubling backoff, DISK_REFUSAL_FIRST_RETRY_MS)
      state.packNoRoom = { ...(state.packNoRoom || {}), [slot]: { at, until: at + (strikes ? diskRefusalRetryMs(strikes) : NO_ROOM_RETRY_MS), tf: slot, why: 'main', for: forTf,
        ...(held ? { bytes: held } : {}), ...(d ? { diskFree: d.free } : {}), ...(strikes ? { strikes } : {}) } }
      any = true
    }
    if (any) await _saveState()
    return any
  }

  function _checkEntry(entry) {
    const tf = String(entry?.tf)
    if (!ALL_SLOTS.includes(tf) || typeof entry.url !== 'string' || !entry.url || !entry.build
        || !Number.isSafeInteger(entry.bytes) || entry.bytes <= PACK_TAIL_BYTES || !SHA_RE.test(entry.sha256 || '')) {
      throw new IngestError(`ingest: bad manifest entry for ${tf}`)
    }
    return tf
  }
  /** Is the held generation `cur` already the manifest entry's build? (A delta-built one stands for the
   *  manifest's full pack: its `src`, not its own size.) */
  const _isCurrent = (cur, entry) => !!cur && cur.build === entry.build && (cur.src?.bytes ?? cur.bytes) === entry.bytes

  /** Why the offered delta cannot be used on `cur` ('bad-entry' | 'not-smaller' | 'no-base' | 'other-base'), or
   *  null. A delta is held whole in memory, so one no smaller than the pack is never worth it (and a manifest's
   *  `bytes` never sizes more memory than the pack itself would take on disk). */
  function _deltaRefusal(entry, cur) {
    const d = entry.delta
    if (!d || typeof d !== 'object' || typeof d.url !== 'string' || !d.url || typeof d.base !== 'string' || !d.base
        || !Number.isSafeInteger(d.bytes) || d.bytes <= PACK_TAIL_BYTES || !SHA_RE.test(d.sha256 || '') || d.base === entry.build) return 'bad-entry'
    if (d.bytes >= entry.bytes) return 'not-smaller'
    if (!cur) return 'no-base'
    // exactly the build it applies to, by the marker AND by the file's own trailer
    if (cur.build !== d.base || (cur.index.build != null && cur.index.build !== d.base)) return 'other-base'
    return null
  }

  /** THE CHAIN's step for `entry` on the held generation `cur` (see _ingestOnce), or null: only when the entry's own delta
   *  is refused as 'other-base', and a step of the SAME timeframe, of exactly the build that delta is from, offers a delta
   *  this engine can apply to `cur` (_deltaRefusal null). A step carries no chain of its own (one hop). */
  function _chainStep(entry, cur) {
    if (!cur || !Array.isArray(entry?.chain) || !entry.delta || _deltaRefusal(entry, cur) !== 'other-base') return null
    for (const s of entry.chain) {
      if (!s || typeof s !== 'object' || s.chain != null || String(s.tf) !== String(entry.tf)) continue
      if (s.build !== entry.delta.base || s.build === entry.build || s.delta == null) continue
      if (_deltaRefusal(s, cur) === null) return s
    }
    return null
  }

  async function _saveState() {
    try { await _writeJson(INGEST_STATE_FILE, state) } catch { /* memory still holds it: one try per page load */ }
  }
  /** The "no room" answers a refusal of THIS attempt produced (_noRoom), never one a stored record answers (_ingestAny). */
  const _fresh = new WeakSet()
  /** M5: the browser has no room (`why` 'headroom' | 'write'): recorded for NO_ROOM_RETRY_MS. The status to answer. */
  async function _noRoom(tf, why, extra = {}) {
    const at = now()
    // ⛔ A W / M PACK WITHOUT ROOM IS ITS OWN RECORD (review of #3718): never the marker every other download reads.
    const own = _ownRoom(tf)
    // (P5) the PC's free disk as known at the refusal, where it is (the desktop app): _roomBack asks it to have grown
    const d = _diskNow()
    // ...and where it is not, a DISK refusal backs off by doubling (DISK_REFUSAL_FIRST_RETRY_MS)
    const strikes = why === 'write' && !d ? _strike(tf) : 0
    const until = at + (strikes ? diskRefusalRetryMs(strikes) : NO_ROOM_RETRY_MS)
    const rec = { at, until, tf, why, ...extra, ...(d ? { diskFree: d.free } : {}), ...(strikes ? { strikes } : {}) }
    if (own) state.packNoRoom = { ...(state.packNoRoom || {}), [tf]: rec }
    else state.noRoom = rec
    await _saveState()
    const out = { tf, status: 'no-room', why, until, ...extra }
    _fresh.add(out)
    return out
  }
  /** The no-room record `_noRoom` just wrote for `tf` goes (a main pack that found room after _evictSide). */
  function _clearNoRoom(tf) {
    // (the refusal it undoes is not one more strike: the retry's own refusal counts instead)
    const n = state.strikes?.[tf]
    if (n) { const s = { ...state.strikes }; if (n > 1) s[tf] = n - 1; else delete s[tf]; state.strikes = s }
    if (_ownRoom(tf)) { if (state.packNoRoom?.[tf]) { const p = { ...state.packNoRoom }; delete p[tf]; state.packNoRoom = p } } else state.noRoom = null
  }
  /** ⭐ (2026-12-12, ROADMAP-100 section 4 P5) A "NO ROOM" ENDS WHEN THE ROOM IS BACK, NOT DAYS LATER. Is the room that
   *  refused the record `rec` (of `slot`) there now? Asked by recheckRoom, at each manifest (re-)check that a record would
   *  stop: the free-space measure only (no network, no write). The record names which measure can answer:
   *    'headroom'       the estimate refused it: the estimate now holding what it asked (`need`: the pack plus
   *                     HEADROOM_MARGIN_BYTES) ends it. Still short, or cannot tell: the record (the backoff) holds.
   *    'write' | 'main' the DISK refused it while the estimate said yes (Chrome's quota is not the disk, M5b), so the
   *                     estimate can never end it (it would loop: download, refused, record). Only the PC's own free
   *                     disk can (`setDisk`, the desktop app), measured AFTER the record, holding the pack (`bytes`; a
   *                     record without it: HEADROOM_MARGIN_BYTES) above its floor (diskFloorOf) AND grown by the pack
   *                     since the refusal (`diskFree`, where it was known then): a measure that said "room" while the
   *                     disk refused never ends it alone (it would loop). In a browser (disk unknown) these keep their schedule.
   *  The download's own room check (_room) still runs after: this only lets it ask. */
  async function _roomBack(rec, slot) {
    if (!rec || !(now() < rec.until)) return false
    if (rec.why === 'headroom') {
      if (!Number.isFinite(rec.need)) return false
      let est = null
      try { est = await estimate() } catch { est = null }
      const free = Number(est?.quota) - Number(est?.usage)
      return Number.isFinite(free) && free >= rec.need
    }
    if (rec.why !== 'write' && rec.why !== 'main') return false
    const d = _diskNow()
    if (!d || !(d.at > rec.at)) return false
    const bytes = Number.isFinite(rec.bytes) && rec.bytes > 0 ? rec.bytes : headroomBytes
    if (d.free - bytes < diskFloorOf(d.total, isSideSlot(slot))) return false
    return !Number.isFinite(rec.diskFree) || d.free > rec.diskFree + bytes
  }
  /** P5: every standing "no room" record whose room is back (_roomBack) goes; true when one went. */
  async function _recheckRoom() {
    let cleared = false
    if (state.noRoom && await _roomBack(state.noRoom, state.noRoom.tf)) { state.noRoom = null; cleared = true }
    for (const [slot, rec] of Object.entries(state.packNoRoom || {})) {
      if (await _roomBack(rec, slot)) { const p = { ...state.packNoRoom }; delete p[slot]; state.packNoRoom = p; cleared = true }
    }
    if (cleared) { roomBacks++; await _saveState() }
    return cleared
  }
  /** One more consecutive disk refusal of `slot` (DISK_REFUSAL_FIRST_RETRY_MS): the count now. */
  function _strike(slot) {
    const n = (state.strikes?.[slot] || 0) + 1
    state.strikes = { ...(state.strikes || {}), [slot]: n }
    return n
  }
  /** `slot` wrote a pack: its consecutive disk refusals are over. */
  async function _clearStrikes(slot) {
    if (!state.strikes?.[slot]) return
    const s = { ...state.strikes }
    delete s[slot]
    state.strikes = s
    await _saveState()
  }
  const _isBusy = () => { try { return busy() === true } catch { return false } }
  /** M5b: the PC's free disk now, as far as this engine knows it (the host's measure less what it let downloads write). */
  function _diskNow() {
    return disk ? { free: Math.max(0, disk.free - spent), total: disk.total, at: disk.at } : null
  }
  /** M5: is there room for `bytes` more plus the margin? `ok` when the browser cannot tell. M5b: and, where the PC's free
   *  disk is known, do `bytes` more leave its floor free (diskFloorOf; an ext slot's is higher)? `why` 'headroom' |
   *  'disk-floor' when not. */
  async function _room(bytes, slot = null) {
    let est = null
    try { est = await estimate() } catch { est = null }
    const quota = Number(est?.quota), usage = Number(est?.usage)
    let out
    if (!Number.isFinite(quota) || !Number.isFinite(usage)) out = { ok: true, free: null, need: null }
    else {
      const free = quota - usage
      const need = bytes + headroomBytes
      out = free >= need ? { ok: true, free, need } : { ok: false, why: 'headroom', free, need }
    }
    const d = _diskNow()
    if (out.ok && d) {
      const floor = diskFloorOf(d.total, isSideSlot(slot))
      if (d.free - bytes < floor) out = { ok: false, why: 'disk-floor', free: d.free, need: bytes + floor, floor }
    }
    lastRoom = { at: now(), slot, bytes, verdict: out.ok ? 'ok' : out.why, quotaFree: Number.isFinite(quota - usage) ? quota - usage : null,
      ...(d ? { diskFree: d.free, floor: diskFloorOf(d.total, isSideSlot(slot)) } : {}) }
    return out
  }
  /** M5 (review of #2563, LOW-4): the bytes of THIS build's resumable partial download of `tf` already on disk (its
   *  .prog names exactly this entry), so the room check asks only for the rest. 0 for none, and for a gzip pack (it
   *  restarts from zero). */
  async function _resumableBytes(tf, entry) {
    if (entry.encoding === 'gzip') return 0
    try {
      for (const [g, kinds] of _scan(await io.list()).get(tf) || []) {
        if (kinds.has('ok') || !kinds.has('prog') || !kinds.has('pack')) continue
        const p = await _readJson(progName(tf, g))
        if (p.build !== entry.build || p.sha256 !== entry.sha256 || p.bytes !== entry.bytes || p.url !== entry.url) continue
        const h = await _open(packName(tf, g))
        try { return Math.max(0, Math.min(h.size(), entry.bytes)) } finally { h.close() }
      }
    } catch { /* none readable: count nothing */ }
    return 0
  }
  /** M5: every uncommitted generation of `tf` (a partial, an unmarked delta generation) goes: no room to finish it. */
  async function _dropUncommitted(tf) {
    let gens
    try { gens = _scan(await io.list()).get(tf) } catch { return }
    const cur = live.get(tf)
    for (const [g, kinds] of gens || []) if (g !== cur?.gen && !kinds.has('ok')) await _removeGen(tf, g)
  }
  /** M7: the status to answer while this build of `tf` is backed off, or null (go). A record of another build or
   *  sha256, or written by another client (`codeId`; a record from before it was kept names none: ''), is cleared: a
   *  new build is never held to an old one's failures, nor a new client to an old client's. */
  async function _backoffFor(tf, entry) {
    const b = state.bad[tf]
    if (!b) return null
    if (b.build !== entry.build || b.sha256 !== entry.sha256 || (b.code ?? '') !== String(codeId)) { delete state.bad[tf]; await _saveState(); return null }
    const base = { tf, status: 'backoff', build: b.build, tries: b.tries, error: b.error ?? null }
    if (b.tries >= BAD_PACK_MAX_TRIES) return { ...base, until: null }
    if (now() < b.until) return { ...base, until: b.until }
    return null
  }
  /** M7: this build of `tf` failed its checks once more. */
  async function _noteBad(tf, entry, e) {
    const prev = state.bad[tf]
    const tries = prev && prev.build === entry.build && prev.sha256 === entry.sha256 ? prev.tries + 1 : 1
    const at = now()
    state.bad[tf] = { build: entry.build, sha256: entry.sha256, code: String(codeId), tries, at, until: tries >= BAD_PACK_MAX_TRIES ? null : at + BAD_PACK_RETRY_MS[tries - 1], error: String(e?.message || e).slice(0, 200) }
    await _saveState()
  }
  async function _clearBad(tf) {
    if (!state.bad[tf]) return
    delete state.bad[tf]
    await _saveState()
  }

  /** ⭐ MAIN WINS ON A REFUSED WRITE TOO (M5, 2026-12-08): a main pack whose write the disk refused takes the ext packs'
   *  room (_evictSide) and tries ONCE more; only the second refusal stands as "no room". ⛔ ONLY A REFUSAL OF THIS
   *  ATTEMPT (`_fresh`, review of #4332): a "no room" a stored record answers (ingestBlocked) is never retried, or every
   *  ingest on a full disk would evict the ext packs, clear the record and download again. */
  async function _ingestAny(entry, opts = {}) {
    let r = await _ingestOnce(entry, opts)
    const tf = String(entry?.tf)
    for (const which of _givesUpFor(tf)) {
      if (!_fresh.has(r) || r.why !== 'write') return r
      if (!(await _evictSide(tf, which))) continue
      _clearNoRoom(tf)
      await _saveState()
      r = await _ingestOnce(entry, opts)
    }
    return r
  }

  async function _ingestOnce(entry, opts = {}) {
    const tf = _checkEntry(entry)
    await api.open()
    const cur = live.get(tf)
    if (_isCurrent(cur, entry)) { await _noteProven(tf, cur, entry); await _noteSplits(tf, cur, entry); await _noteDayOk(tf, cur, entry); return { tf, status: 'current', build: cur.build, via: cur.via ?? 'full' } }
    // ⭐ (2026-12-23) THE CHAIN: the night's D delta is from the EVENING build (api/services/ffseed_dfirst.py); a device still on
    // the build before takes the evening entry first, by ITS delta, then this one by its own. One step, never a full pack
    // of the step: a step whose delta cannot apply here is not taken, and the entry goes on as before (its full pack).
    const step = _chainStep(entry, cur)
    if (step) {
      const s = await _ingestOnce(step, { ...opts, deltaOnly: true })
      if (s?.status === 'ingested' && live.get(tf)?.build === step.build) {
        const r = await _ingestOnce({ ...entry, chain: undefined }, opts)
        return r?.status === 'ingested' ? { ...r, chain: step.build } : r
      }
    }
    // ⛔ AN EXT PACK ONLY BESIDE ITS TIMEFRAME'S MAIN PACK OF THE SAME BUILD: never before it, never instead of it
    if (isExtSlot(tf) && live.get(tfOfSlot(tf))?.build !== entry.build) return { tf, status: 'waits-main', build: entry.build }
    if (api.ingestBlocked(tf)) await _recheckRoom()    // P5: a record whose room is back goes
    const blocked = api.ingestBlocked(tf)
    if (blocked) return { ...blocked, tf }
    const backoff = await _backoffFor(tf, entry)
    if (backoff) return backoff
    // ⭐ ROOM FIRST (M5): both paths write a new generation the size of the full pack; a full download that RESUMES
    // needs only the rest of it (LOW-4 of the review of #2563)
    const deltaFirst = entry.delta != null && !_deltaRefusal(entry, cur)
    const want = entry.bytes - (deltaFirst ? 0 : await _resumableBytes(tf, entry))
    let room = await _room(want, tf)
    // a MAIN pack short of room takes the extended-hours packs', then the ext packs' (an ext pack the former's), asking again
    for (const which of _givesUpFor(tf)) if (!room.ok && await _evictSide(tf, which)) room = await _room(want, tf)
    if (!room.ok) {
      await _dropUncommitted(tf)
      // M5b: under the PC's free-disk floor: nothing recorded, the next ingest measures again
      if (room.why === 'disk-floor') return { tf, status: 'no-room', why: 'disk-floor', need: room.need, free: room.free, floor: room.floor }
      return _noRoom(tf, 'headroom', { need: room.need, free: room.free })
    }
    // M5b: the disk this download may take; all of it goes back when nothing lands (a refusal, a failure, a throw), and
    // a new generation gives back the old one's bytes (it is deleted)
    spent += want
    let r
    try { r = await _writeAny(tf, entry, cur, opts) } catch (e) { spent -= want; throw e }
    if (r?.status === 'ingested') { if (cur) spent -= Number(cur.bytes) || 0; await _clearStrikes(tf) } else spent -= want
    return r
  }

  /** The write half of _ingestOnce, room granted: the delta first where it applies, else (or on any doubt) the full pack. */
  async function _writeAny(tf, entry, cur, opts) {
    let why = null
    if (entry.delta != null) {
      why = _deltaRefusal(entry, cur)
      if (!why) {
        try {
          const r = await _ingestDelta(tf, entry, cur, opts)
          await _clearBad(tf)
          return r
        } catch (e) {
          // the disk refused the delta's generation: the full pack would not fit either (no 80 MB fallback)
          if (e instanceof NoRoomError || _isQuota(e)) return _noRoom(tf, 'write', { error: String(e?.message || e).slice(0, 200), bytes: entry.bytes })
          why = `failed: ${String(e?.message || e).slice(0, 200)}`
        }
      }
    }
    // (2026-12-23) a CHAIN step (_ingestOnce) is taken by its delta or not at all: never its full pack
    if (opts.deltaOnly) return { tf, status: 'not-taken', delta: why ?? 'no-delta' }
    let r
    // ⭐ (2026-12-26) ONE INGEST ASKS AGAIN (DOWNLOAD_RETRIES) after a stall (DOWNLOAD_STALL_MS), a body that ended short the
    // first time, or a file put together across resumes that failed its sha256 (then from byte 0): each resumes from the
    // bytes on disk, so a dead connection costs a member a minute, not the rest of the page load. Never after the
    // caller's own abort (a D first seed yielding: workerCore asks again itself), nor after any other failure.
    const tries = { short: 0 }
    for (let k = 0; ; k++) {
      try { r = await _ingest(entry, opts, tries); break } catch (e) {
        // a quota refusal anywhere in the download (its .prog / .ok files included) is "no room" too, never a loop
        if (_isQuota(e)) return _noRoom(tf, 'write', { error: String(e?.message || e).slice(0, 200), bytes: entry.bytes })
        const again = e?.stalled === true || e?.short === true || e?.retryWhole === true
        if (!again || k >= DOWNLOAD_RETRIES || opts.signal?.aborted) throw e
        if (e.short === true) tries.short++
        retries++
      }
    }
    return why && r.status === 'ingested' ? { ...r, delta: why } : r
  }

  /** The delta file, whole, in memory: exactly `d.bytes`, sha256 `d.sha256`, or IngestError. */
  async function _fetchDelta(tf, d, outer) {
    // (the no-progress watchdog, DOWNLOAD_STALL_MS: a stalled delta throws, and the full pack is the fallback as on any doubt)
    const { ctl, signal, unlink } = _linked(outer)
    try {
      const res = await _orStall(fetchFn(d.url, { signal, credentials: 'same-origin', cache: 'no-store', priority: 'low' }), () => {})   // L3
      if (res === STALLED) throw _stalled(tf, 0, ctl, null, 'delta')
      if (res.status !== 200) throw new IngestError(`delta: ${tf} answered ${res.status}`, res.status)
      if (!res.body) throw new IngestError('delta: no body')
      const buf = new Uint8Array(d.bytes)
      const hasher = createSha256()
      let have = 0
      const reader = res.body.getReader()
      let sliceT0 = _clock()   // the download hands the worker back too (see the full pack's loop)
      try {
        for (;;) {
          const got = await _orStall(reader.read())
          if (got === STALLED) throw _stalled(tf, have, ctl, reader, 'delta')
          const { value, done } = got
          if (done) break
          if (signal?.aborted) throw new IngestError('delta: aborted')
          if (have + value.length > d.bytes) throw new IngestError('delta: longer than the manifest says')
          buf.set(value, have)
          hasher.update(value)
          have += value.length
          if (_clock() - sliceT0 >= deltaSliceMs) { await _turn(); sliceT0 = _clock() }
        }
      } finally {
        try { reader.releaseLock() } catch { /* done */ }
      }
      if (have !== d.bytes) throw new IngestError(`delta: ${tf} is ${have} bytes, the manifest says ${d.bytes}`)
      if (hasher.hex() !== d.sha256) throw new IngestError(`delta: ${tf} sha256 mismatch`)
      return buf
    } finally { unlink() }
  }

  /**
   * The delta path (see the header): download + verify the delta, rebuild the new build's pack from the held
   * generation `cur` into a NEW generation, read it all back, then commit it exactly like a download. Throws on
   * any doubt, having removed its own unmarked generation; `cur` keeps serving throughout.
   */
  async function _ingestDelta(tf, entry, cur, { signal = null } = {}) {
    const d = entry.delta
    const bytes = await _fetchDelta(tf, d, signal)
    const dt = parseDelta(bytes, { tf: packTfOf(tf) })
    if (dt.build !== entry.build) throw new IngestError(`delta: ${tf} builds ${dt.build}, the manifest says ${entry.build}`)
    if (dt.base !== d.base || dt.base !== cur.build) throw new IngestError(`delta: ${tf} applies to ${dt.base}, held ${cur.build}`)
    // the new build's symbol set, before a byte is written: what the manifest says the full pack holds
    const want = newSetOf(dt)
    if (!want.count) throw new IngestError('delta: an empty build')
    if (Number.isSafeInteger(entry.symbols) && entry.symbols !== want.count) throw new IngestError(`delta: ${want.count} symbols, the manifest says ${entry.symbols}`)
    if (Number.isSafeInteger(entry.bars) && entry.bars !== want.bars) throw new IngestError(`delta: ${want.bars} bars, the manifest says ${entry.bars}`)

    const gens = _scan(await io.list()).get(tf) ?? new Map()
    const gen = Math.max(0, cur.gen, ...gens.keys()) + 1
    let h = await _open(packName(tf, gen), { create: true })
    let committed = false
    let t0 = _clock()
    const pace = async () => {
      if (signal?.aborted) throw new IngestError('delta: aborted')
      if (_clock() - t0 >= deltaSliceMs) { await _turn(); t0 = _clock() }
    }
    try {
      h.truncate(0)
      // 1. the records, in symbol order (delta.js computes them; step 3 proves them)
      const L = cur
      let rb = new Uint8Array(4096)
      const readBase = (i) => {
        const len = L.index.len[i]
        if (rb.length < len) rb = new Uint8Array(Math.max(len, rb.length * 2))
        const b = rb.subarray(0, len)
        if (L.handle.read(b, L.index.off[i]) !== len) throw new IngestError('delta: the held file is short')
        return b
      }
      const symbols = Object.create(null)
      let at = 0
      for (const { sym, blob, entry: e } of applyDelta({ index: L.index, read: readBase }, dt, bytes)) {
        e[0] = at
        _put(h, blob, at)
        at += blob.length
        symbols[sym] = e
        await pace()
      }
      // 2. the trailer (format section 3; `via`/`base` are extra keys, which readers ignore)
      const tr = {
        asof: dt.asof, base: dt.base, basis: dt.basis, build: dt.build, comp: dt.comp, depth: dt.depth,
        fields: [...SEED_FIELDS], grid: dt.grid, kind: 'ffseed', symbols, tf: dt.tf, tunit: dt.tunit, v: dt.tBase?.size ? 2 : 1, via: 'delta',
        // the new build's whole / partial, exactly as its full pack says them (delta.parseDelta: the delta carries them)
        ...(dt.whole ? { whole: true, partial: [...dt.partial].sort() } : {}),
        ...(dt.rthWhole.size ? { rth_whole: [...dt.rthWhole].sort() } : {}),
        ...(dt.seriesFrom?.size ? { series_from: Object.fromEntries([...dt.seriesFrom].sort((a, b) => (a[0] < b[0] ? -1 : 1))) } : {}),
        // ...and its `t_base` (a version-3 delta, codec.tBaseOf): the pack is then version 2
        ...(dt.tBase?.size ? { t_base: Object.fromEntries([...dt.tBase].sort((a, b) => (a[0] < b[0] ? -1 : 1))) } : {}),
      }
      const tb = _enc.encode(JSON.stringify(tr))
      const tail = new Uint8Array(PACK_TAIL_BYTES)
      const tv = new DataView(tail.buffer)
      tv.setUint32(0, tb.length % 4294967296, true)
      tv.setUint32(4, Math.floor(tb.length / 4294967296), true)
      tail.set(_enc.encode(SEED_MAGIC), 8)
      _put(h, tb, at)
      _put(h, tail, at + tb.length)
      const size = at + tb.length + tail.length
      _flush(h)
      if (h.size() !== size) throw new IngestError(`delta: the new file is ${h.size()} bytes, ${size} were written`)

      // 3. ⭐ THE CHECK, its only copy: READ IT BACK through the reader, the trailer then every record, as a
      //    chart will read them. decodeRecord holds each to the new build's bars/first/last and column CRC.
      const index = _indexOf(h, tf)
      if (index.whole !== (dt.whole === true) || index.partial.size !== dt.partial.size || [...dt.partial].some((x) => !index.partial.has(x))) {
        throw new IngestError('delta: the new file reads back another whole / partial')
      }
      if (index.rthWhole.size !== dt.rthWhole.size || [...dt.rthWhole].some((x) => !index.rthWhole.has(x))) {
        throw new IngestError('delta: the new file reads back another rth_whole')
      }
      const sfWant = dt.seriesFrom ?? new Map()
      if (index.seriesFrom.size !== sfWant.size || [...sfWant].some(([k, v]) => index.seriesFrom.get(k) !== v)) {
        throw new IngestError('delta: the new file reads back another series_from')
      }
      const tbWant = dt.tBase ?? new Map()
      if (index.tBase.size !== tbWant.size || [...tbWant].some(([k, v]) => index.tBase.get(k) !== v)) {
        throw new IngestError('delta: the new file reads back another t_base')
      }
      let buf = new Uint8Array(4096)
      for (const [sym, e] of Object.entries(symbols)) {
        const j = index.row.get(sym)
        if (j == null) throw new IngestError(`delta: ${sym} is missing from the new file`)
        for (let k = 0; k < SEED_FIELDS.length; k++) {
          if (index[SEED_FIELDS[k]][j] !== e[k]) throw new IngestError(`delta: ${sym} reads back another ${SEED_FIELDS[k]}`)
        }
        if (buf.length < e[1]) buf = new Uint8Array(Math.max(e[1], buf.length * 2))
        const b = buf.subarray(0, e[1])
        if (h.read(b, e[0]) !== e[1]) throw new IngestError(`delta: ${sym} reads back short`)
        decodeRecord(index, j, b)               // inflate + decodeBody: the column CRC of the new build
        await pace()
      }

      // 4. commit, exactly like a download: marker, swap, the older generations removed
      const src = { sha256: entry.sha256, bytes: entry.bytes }
      const sp = _entrySplits(entry)
      const dayOk = _dayOkOf(entry)
      await _writeJson(okName(tf, gen), { v: 1, tf, gen, build: entry.build, sha256: null, bytes: size, src, via: 'delta', base: dt.base, delta: { sha256: d.sha256, bytes: d.bytes }, ...(_provenOf(entry) ? { proven: true } : {}), ...(sp !== undefined ? { splits: _splitsFile(sp) } : {}), ...(dayOk ? { dayOk: [...dayOk] } : {}) })
      _install(tf, { gen, build: entry.build, handle: h, index, bytes: size, src, via: 'delta', proven: _provenOf(entry), splits: sp, dayOk })
      committed = true
      h = null
    } catch (e) {
      if (h) { try { h.close() } catch { /* gone */ } h = null }
      if (!committed) await _removeGen(tf, gen)
      throw e
    }
    for (const g of gens.keys()) if (g !== gen) await _removeGen(tf, g)
    _genEvent(tf, entry.build, gen)
    return { tf, status: 'ingested', build: entry.build, count: want.count, via: 'delta', bytes: d.bytes }
  }

  /** `tries`: what earlier attempts of THIS ingest saw (_writeAny's retries): {short} bodies that ended short. */
  async function _ingest(entry, { signal: outer = null, onProgress = null } = {}, tries = { short: 0 }) {
    const tf = _checkEntry(entry)
    await api.open()
    const cur = live.get(tf)
    if (_isCurrent(cur, entry)) { await _noteProven(tf, cur, entry); await _noteSplits(tf, cur, entry); await _noteDayOk(tf, cur, entry); return { tf, status: 'current', build: cur.build, via: cur.via ?? 'full' } }

    const gens = _scan(await io.list()).get(tf) ?? new Map()
    // A partial download of THIS file (a reload mid-ingest) resumes; any other uncommitted generation
    // (an older build's partial, an unmarked pack) is garbage.
    let gen = null
    for (const [g, kinds] of gens) {
      if (kinds.has('ok') || !kinds.has('prog')) continue
      try {
        const p = await _readJson(progName(tf, g))
        if (p.build === entry.build && p.sha256 === entry.sha256 && p.bytes === entry.bytes && p.url === entry.url) { gen = g; break }
      } catch { /* unreadable: garbage */ }
    }
    for (const g of gens.keys()) if (g !== gen && g !== cur?.gen) await _removeGen(tf, g)
    if (gen == null) {
      gen = Math.max(0, ...gens.keys()) + 1
      await _writeJson(progName(tf, gen), { build: entry.build, sha256: entry.sha256, bytes: entry.bytes, url: entry.url })
    }

    let h = await _open(packName(tf, gen), { create: true })
    // (the watchdog's own abort, linked to the caller's signal: DOWNLOAD_STALL_MS)
    const { ctl, signal, unlink } = _linked(outer)
    let resumedFrom = 0
    try {
      let have = h.size()
      let hasher = createSha256()
      if (have > entry.bytes) { h.truncate(0); have = 0 }
      // a resume re-hashes what is already on disk (the hasher's state is not persisted)
      // ⭐ (2026-12-13) in slices, handing the worker back like the download below: a resumed D (a reload mid-download, or
      // its first seed yielding to a smaller one: workerCore) held every chart read of the leader for its whole partial
      if (have > 0) {
        const chunk = new Uint8Array(Math.min(REHASH_CHUNK, have))
        let t0 = _clock()
        for (let at = 0; at < have;) {
          const n = h.read(chunk.subarray(0, Math.min(chunk.length, have - at)), at)
          if (n <= 0) { have = at; break }
          hasher.update(chunk.subarray(0, n))
          at += n
          if (_clock() - t0 >= deltaSliceMs) { await _turn(); t0 = _clock() }
        }
      }
      resumedFrom = have
      if (have < entry.bytes) {
        const gz = entry.encoding === 'gzip'
        // a gzip FILE cannot resume mid-stream (the inflater's state is gone): start it over
        if (gz && have > 0) { h.truncate(0); have = 0; hasher = createSha256(); resumedFrom = 0 }
        const headers = have > 0 ? { Range: `bytes=${have}-` } : {}
        const res = await _orStall(fetchFn(entry.url, { headers, signal, credentials: 'same-origin', cache: 'no-store', priority: 'low' }))   // L3
        if (res === STALLED) throw _stalled(tf, have, ctl, null, 'ingest')
        // a resume past the object's end: the object at the edge is SHORTER than the manifest says (M7)
        if (have > 0 && res.status === 416) throw new BadPackError(`ingest: ${tf} has no bytes from ${have}, the manifest says ${entry.bytes}`)
        if (have > 0 && res.status === 200) { h.truncate(0); have = 0; hasher = createSha256(); resumedFrom = 0 }   // range ignored
        else if (have > 0 && res.status === 206) {
          const m = /bytes\s+(\d+)-/i.exec(res.headers?.get?.('content-range') || '')
          if (!m || Number(m[1]) !== have) throw new IngestError('ingest: resume answered another range')
        } else if (!res.ok) throw new IngestError(`ingest: ${tf} answered ${res.status}`, res.status)
        let stream = res.body
        if (!stream) throw new IngestError('ingest: no body')
        if (gz) stream = stream.pipeThrough(new DecompressionStream('gzip'))
        const reader = stream.getReader()
        let since = 0
        let writeErr = null
        // ⭐ (2026-12-05) THE DOWNLOAD HANDS THE WORKER BACK, like the delta's apply. A body that arrives faster than it is
        // hashed and written resolves `reader.read()` in microtasks, so the worker's queued messages (a chart's READ of
        // the generation it holds) waited for the whole file. Measured on the cloud rig (first-seed A/B, 632 switches a
        // side): the same medians, and the slowest switch of a pass +350 ms to +2.8 s while a pack downloaded.
        let sliceT0 = _clock()
        try {
          for (;;) {
            // ⭐ (2026-12-08) A CHART READ PAUSES THE DOWNLOAD: while the page is busy (`busy`, a chart read just asked)
            // the body is not read, so the browser stops pulling it (stream backpressure) and the member's own bars and
            // stream requests have the connection. At most pauseMaxMs a pause, then one chunk: it always finishes, and
            // what arrived stays on disk for the resume (.prog).
            if (busy) for (let k = 0; k * pauseStepMs < pauseMaxMs && _isBusy(); k++) await pauseWait(pauseStepMs)
            // ⭐ (2026-12-26) ...and only the wait for a chunk is watched (DOWNLOAD_STALL_MS), never the pause above
            const got = await _orStall(reader.read())
            if (got === STALLED) throw _stalled(tf, have, ctl, reader, 'ingest')
            const { value, done } = got
            if (done) break
            if (signal?.aborted) throw new IngestError('ingest: aborted')
            if (have + value.length > entry.bytes) throw new BadPackError('ingest: longer than the manifest says')
            try { _put(h, value, have) } catch (e) { writeErr = e; throw e }
            hasher.update(value)
            have += value.length
            since += value.length
            if (since >= flushEvery) { try { _flush(h) } catch (e) { writeErr = e; throw e } since = 0 }
            onProgress?.(tf, have, entry.bytes)
            if (_clock() - sliceT0 >= deltaSliceMs) { await _turn(); sliceT0 = _clock() }
          }
        } finally {
          // what arrived before a network cut is kept for the resume (flushed); a write failure is not
          if (!writeErr) { try { _flush(h) } catch (e) { writeErr = e } }
          try { reader.releaseLock() } catch { /* done */ }
        }
        if (writeErr) throw writeErr
        // the body ENDED (no network error) short of the manifest's size. ⭐ (2026-12-26) The FIRST time in an ingest it is
        // read as a cut (an edge or proxy that closed the response early ends it cleanly too): its bytes stay and the ingest
        // asks for the rest (_writeAny). Again in the same ingest, or a resume the edge answers 416 (above): the object at
        // the edge is not the manifest's (M7, discarded whole and recorded).
        if (have !== entry.bytes) {
          if (!(tries.short > 0)) throw Object.assign(new IngestError(`ingest: ${tf} ended at ${have} bytes, the manifest says ${entry.bytes}`), { short: true })
          throw new BadPackError(`ingest: ${tf} is ${have} bytes, the manifest says ${entry.bytes}`)
        }
      }
      if (have !== entry.bytes) throw new IngestError(`ingest: ${tf} is ${have} bytes, the manifest says ${entry.bytes}`)
      // never resumed: the bytes on disk are wrong somewhere (discarded whole and recorded below).
      // ⭐ (2026-12-26) A file put together across RESUMES (a reload, a stall, a yield) that fails is discarded whole but
      // NOT recorded: the ingest takes it once more from byte 0 (_writeAny), and only a failure of a file downloaded in
      // one go counts against the build (M7). The watchdog makes resumes common, and a range the edge answered from
      // another copy of the object would otherwise cost a member an hour of that pack.
      if (hasher.hex() !== entry.sha256) throw Object.assign(new BadPackError(`ingest: ${tf} sha256 mismatch`), resumedFrom > 0 ? { retryWhole: true } : {})
      // A whole, verified file that is still not USABLE is discarded whole too (never resumed): its
      // trailer must parse for this tf, it must be the build the manifest named (a stale edge copy, a
      // mixed-up URL), and ONE record must decode (a store that answers null for every symbol is never
      // swapped in over a good one).
      let index
      try {
        index = _indexOf(h, tf)
        if (index.build != null && index.build !== entry.build) throw new IngestError(`ingest: ${tf} holds build ${index.build}, the manifest says ${entry.build}`)
        if (index.count) decodeRecord(index, 0, _probe(h, index))
      } catch (e) {
        try { e.badPack = true } catch { /* not an object */ }
        throw e
      }
      // (2026-12-18) the generation keeps its manifest's split list in its marker (a reload reads it before any manifest)
      const sp = _entrySplits(entry)
      const dayOk = _dayOkOf(entry)
      await _writeJson(okName(tf, gen), { v: 1, tf, gen, build: entry.build, sha256: entry.sha256, bytes: entry.bytes, ...(_provenOf(entry) ? { proven: true } : {}), ...(sp !== undefined ? { splits: _splitsFile(sp) } : {}), ...(dayOk ? { dayOk: [...dayOk] } : {}) })
      _install(tf, { gen, build: entry.build, handle: h, index, bytes: entry.bytes, src: { sha256: entry.sha256, bytes: entry.bytes }, via: 'full', proven: _provenOf(entry), splits: sp, dayOk })
      h = null
      try { await io.remove(progName(tf, gen)) } catch { /* harmless */ }
      for (const g of gens.keys()) if (g !== gen) await _removeGen(tf, g)
      await _clearBad(tf)
      _genEvent(tf, entry.build, gen)
      return { tf, status: 'ingested', build: entry.build, count: index.count, via: 'full' }
    } catch (e) {
      // ⛔ DISCARDED WHOLE, NEVER RESUMED: a file that is not the manifest's (M7: recorded, backed off) and a file the
      // disk refused to write (M5: no partial kept in a quota shared with IndexedDB; "no room" recorded on a refusal)
      if (e?.badPack === true || _writeFailed(e) || _isQuota(e)) {
        if (h) { try { h.close() } catch { /* gone */ } h = null }
        await _removeGen(tf, gen)
        if (e?.badPack === true && e.retryWhole !== true) await _noteBad(tf, entry, e)
        else if (e instanceof NoRoomError || _isQuota(e)) return _noRoom(tf, 'write', { error: String(e?.message || e).slice(0, 200), bytes: entry.bytes })
      }
      throw e
    } finally {
      unlink()
      if (h) h.close()
    }
  }

  function _probe(h, index) {
    const len = index.len[0]
    const b = new Uint8Array(len)
    h.read(b, index.off[0])
    return b
  }

  return api
}
