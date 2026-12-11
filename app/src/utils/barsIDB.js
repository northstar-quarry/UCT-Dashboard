/**
 * barsIDB — Browser IndexedDB cache for OHLCV bar data.
 *
 * Gives charts instant renders on second visit (0 ms, no network request).
 * After the server responds with fresh/delta bars, we update IDB and the
 * chart reflects the latest data — identical to how TradingView works.
 *
 * Key format:  "{SYM}_{tf}"  (e.g. "AAPL_D", "NVDA_5"; "NVDA_60e" = the extended-
 *               hours 60m series on the clock grid — barTime.seriesCacheTf)
 * Value shape: { bars: [...], lastT: <last bar's t value>, savedAt: <ms> }
 */

import { classifyIntradayTail } from './marketSession'
import { serverNow, serverStampNow } from '../lib/serverClock'
import { isOnSixtyMinGrid, logicTfOf, etDateLabel } from '../components/chart/barTime'
import { mergeDelta, mergeMonotonic, _closeMismatch } from './barsMerge'
import {
  hashRows,
  RECORD_LAYOUT_COLUMNAR, isChunkedLayout, CHUNK_ROWS, chunkable, dailyChunkable, chunkIdOf, chunkKey, chunkRangeLo, chunkRangeHi,
  rowsChunkable, chunkMeta, groupByChunk, manifestReadable, chunksNeeded,
} from './barsIDBChunks'
import { encodeColumns, decodeColumns, hashCols, timeKindOf } from './barsColumns'

const DB_NAME    = 'uct_bars_v1'
// Stay at v2. The v3 bump caused a deadlock: existing v2 connections held by
// the page blocked the upgrade, idbGet hung forever, and charts never loaded.
// The cross-ticker corruption (e.g. "BE_D" with BearingPoint 2003 history) is
// now mitigated by DAILY_MAX_AGE_MS — stale entries get refetched within 24h.
const DB_VERSION = 2
const STORE      = 'bars'

// LOGICAL cache version — NOT the IndexedDB schema version (bumping
// DB_VERSION deadlocks, see above). Stored in every record; on mismatch
// idbGet treats the entry as absent, so bumping this one integer cleanly
// invalidates ALL cached bars after any change to bar-fetch/merge logic
// (e.g. the 2026-05-16 freshness fixes) with zero deadlock risk.
//
// Bumped to 4 on 2026-05-23: the FMP timezone bug (commit 87b7d88) wrote
// every browser's IDB with timestamp-shifted bars that survive across
// server-side wipes (server merge can only ADD newer bars, never overwrite
// the shifted-ts rows already in IDB). Bumping the version invalidates
// every browser's local cache on next page load, forcing a clean refetch
// from the now-correct server data. Without this, users keep seeing the
// "noon cutoff" symptom in their browser indefinitely even after the
// backend is fixed.
//
// Bumped to 5 on 2026-07-14: the intraday gap-fill fixes (delta gap-fill +
// on-demand deep-fill) completed the SERVER's stored history, but browsers
// hold pre-fix IDB caches with interior HOLES, and the `since=` delta refresh
// only ADDS newer bars — it never backfills an old missing interior bar (e.g.
// NVDA 30m 07-08 14:30). So every browser kept showing the gap even though the
// server now has the bar. This bump invalidates those stale caches → one clean
// full refetch → complete data.
//
// Bumped 5→6 (2026-08-19): stale WRONG-SCALE daily bars — a server-side ticker-reuse
// cutoff / split self-heal applied at serve time (WYFI cached ~$220 vs the correct
// ~$27, HIVE ~$43 vs ~$2.78) — were stuck in caches indefinitely: the pack importer
// never-downgrades a deep-enough entry, and an up-to-date browser only takes the tail
// delta, so the corrected pack never overwrote the old values. This forces one clean
// full re-ingest of the (correct, sanitized) pack. Paired with the heal-on-mismatch
// guard in _importBatch (below) so FUTURE corrections self-heal without another bump.
//
// Bumped 6→7 (2026-08-31): today's bars.db corruption incident forced a resync-from-R2
// that RE-BASED many tickers' served prices (SOXL cached ~$293 vs the correct ~$111 —
// a serve-time re-adjustment applied AFTER browsers cached the old basis). Same failure
// mode as the 5→6 WYFI/HIVE case: the pack never-downgrades a deep-enough entry and an
// up-to-date browser only takes the tail delta, so the wrong basis rendered a blank /
// broken chart. This bump clears every poisoned entry in one clean refetch. Paired this
// time with a heal-on-mismatch guard in the RENDER path too (StockChart _idbBasisMismatch),
// not just the pack importer — so a chart rendering straight from IDB before any pack
// re-ingest also self-heals a future re-basis without another bump.
//
// ⛔ NOT bumped for the 2026-11-10 60m grid move (TradingView 09:30, 10:30 …
// 15:30; was 09:30 then clock hours). A bump would drop EVERY timeframe in
// every browser at once — the 2026-05-24 herd below. Old-layout 60m entries
// are discarded individually on read instead (`_hasOldSixtyMinGrid`).
const CACHE_LOGIC_VERSION = 7

// Intraday freshness is judged by BAR-DATA age against the last CLOSED trading session
// (weekend/holiday-aware) via marketSession.classifyIntradayTail — NOT a flat wall-clock
// age. The old flat gates (a 2-day save-time bound + a 26h bar-age wall) wrongly evicted
// a pre-seeded intraday pack holding Friday's 15:55 bar on a Monday (65h old but the last
// closed session), which is exactly what blocked intraday-instant. The classifier
// replaces both in idbGet below, and only its 'gapped' verdict evicts; anti-spike safety stays on the writer side
// (classifyLiveBar contiguity + provisionalStaleRef).
// Max age for daily/weekly/monthly. Without this, corrupted historical bars
// (wrong company, pre-split, etc.) persist indefinitely because delta fetches
// only ask for bars newer than the last cached timestamp.
//
// 48h (was 24h, 2026-08-14): the Universe Bars Pack (idbImportPack) pre-seeds
// D/W/M for the whole universe once per day, stamping savedAt at ingest. A
// user who opens the app daily always has entries <24h old; 48h just adds a
// full day of margin for a session that spans a day boundary before the next
// pack re-ingest. This is safe because D/W/M ALWAYS full-refetch on chart open
// (no `since=`), so the server replaces the entry within ~1s of a view
// regardless of the age bound — the bound only backstops entries never opened.
const DAILY_MAX_AGE_MS = 48 * 60 * 60 * 1000  // 48 hours
// Render cap for INTRADAY series handed to the chart. A dwell-warm/backfill (and the
// intraday pack + since-fetch merges) can grow a 5m entry to ~20k bars (≈a year of 5m),
// and rendering + re-merging that many candles on EVERY ticker switch is the 5-10s
// intraday stall (idbGet itself is 1-4ms — the cost is downstream in the chart). The
// chart only needs the recent window for the first paint; deep scroll-back re-fetches on
// pan. idbGet slices to the last INTRADAY_MAX_BARS. Daily/Weekly/Monthly are uncapped
// (they render fine and their history is bounded).
const INTRADAY_MAX_BARS = 3000

let _db = null
// how many times another connection asked this one to close (a schema upgrade elsewhere): the layout migration stops on it
let _versionChanges = 0

async function _open() {
  if (_db) return _db
  return new Promise((resolve, reject) => {
    // Hard timeout so a blocked / hung upgrade can never freeze the chart.
    // If IDB is unavailable, callers fall back to network-only — slower, but
    // the app stays usable.
    const timeout = setTimeout(() => reject(new Error('IDB open timeout')), 3000)
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = (e) => {
      const db = e.target.result
      // Any upgrade drops the store — cached bars are pure derived data, so
      // a clean rebuild is always safe and avoids carrying forward corruption.
      if (db.objectStoreNames.contains(STORE)) {
        db.deleteObjectStore(STORE)
      }
      db.createObjectStore(STORE, { keyPath: 'key' })
    }
    req.onsuccess = (e) => {
      clearTimeout(timeout)
      _db = e.target.result
      // When another tab opens this DB at a higher version, close our handle
      // so the upgrade can proceed. Without this, version bumps deadlock.
      _db.onversionchange = () => { _versionChanges++; try { _db.close() } catch { /* already closed */ }; _db = null }
      resolve(_db)
    }
    req.onerror   = (e) => { clearTimeout(timeout); reject(e.target.error) }
    req.onblocked = ()  => { clearTimeout(timeout); reject(new Error('IDB blocked')) }
  })
}

function _key(sym, tf) {
  return `${sym.toUpperCase()}_${tf}`
}

// ── layout 2 (chunked intraday tails, barsIDBChunks.js): the store-side helpers ──
/** Every chunk record of `key`, as one key range (a delete with it removes them all, listed or orphaned). */
function _chunkRange(key) {
  return typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.bound(chunkRangeLo(key), chunkRangeHi(key)) : null
}
function _deleteChunks(store, key) {
  const r = _chunkRange(key)
  if (r) { try { store.delete(r) } catch { /* best-effort: an orphan chunk is never read (only listed ids are) */ } }
}
/** The manifest's fields a reader sees, with `bars` assembled. */
function _withoutChunkFields(m, bars) {
  const { chunks: _c, wseq: _w, ...rest } = m
  return { ...rest, bars }
}
/** ⛔ (review of #3512, C1) a chunk record is the one its manifest lists only if its rows ARE the listed ones: the row
 *  count, the first and last time, and the content hash. Anything else (a staged chunk of another writer under a colliding
 *  key, a torn or foreign record) reads as ABSENT, so the whole series is refetched, never served mixed. */
export function _chunkMatches(r, c) {
  const b = r && r.bars
  if (!Array.isArray(b) || b.length !== c.n || !b.length) return false
  if (b[0]?.t !== c.t0 || b[b.length - 1]?.t !== c.t1) return false
  return c.h == null || hashRows(b) === c.h
}
/**
 * ⚡ (2026-12-02, layout 3) THE ROWS OF A CHUNK RECORD, or null when it is not the chunk its manifest lists. A record
 * holding `bars` is a row chunk (`_chunkMatches`); any other is a columnar one (barsColumns.js): its content hash is
 * taken from the columns (no row built for a chunk that will be refused), then the rows are materialised and held to
 * the listed count and first and last time. One reader for both, so a manifest may list both (a layout 2 record that
 * a write or the migration is turning into layout 3, one chunk at a time).
 */
export function _chunkRows(r, c) {
  if (!r) return null
  if (Array.isArray(r.bars)) return _chunkMatches(r, c) ? r.bars : null
  if (r.n !== c.n) return null
  if (c.h != null && hashCols(r) !== c.h) return null
  const rows = decodeColumns(r)
  if (!rows || rows.length !== c.n || rows[0].t !== c.t0 || rows[rows.length - 1].t !== c.t1) return null
  return rows
}
/** The record a chunk is stored as: its columns when the plan encoded them (`p.cols`), its rows otherwise. */
const _chunkRecord = (key, p) => (p.cols ? { key: chunkKey(key, p.id, p.g), ...p.cols } : { key: chunkKey(key, p.id, p.g), bars: p.rows })
/** Read every chunk of manifest `m` in `store`'s transaction; `done(rows)`,
 *  rows ascending, or `done(null)` when a listed chunk is missing or holds another row count (never half a series). */
function _readChunks(store, key, m, done) {
  const want = m.chunks
  if (!want.length) { done([]); return }
  const got = new Array(want.length)
  let left = want.length, failed = false
  want.forEach((c, i) => {
    let req
    try { req = store.get(chunkKey(key, c.id, c.g)) } catch { failed = true; if (--left === 0) done(null); return }
    req.onsuccess = () => {
      const rows = _chunkRows(req.result, c)
      if (!rows) failed = true
      else got[i] = rows
      if (--left === 0) done(failed ? null : (got.length === 1 ? got[0] : [].concat(...got)))
    }
    req.onerror = () => { failed = true; if (--left === 0) done(null) }
  })
}
function _readChunksById(store, key, m, ids, done) {
  const want = m.chunks.filter((c) => ids.includes(c.id))
  const out = new Map()
  if (!want.length) { done(out); return }
  let left = want.length, failed = false
  for (const c of want) {
    const req = store.get(chunkKey(key, c.id, c.g))
    req.onsuccess = () => {
      const rows = _chunkRows(req.result, c)
      if (!rows) failed = true
      else out.set(c.id, rows)
      if (--left === 0) done(failed ? null : out)
    }
    req.onerror = () => { failed = true; if (--left === 0) done(null) }
  }
}

/**
 * A 60m entry written before the 2026-11-10 grid move (09:30, 10:00, 11:00 …)
 * carries off-grid bucket starts; merging a new-grid delta into it would put
 * 10:00 AND 10:30 candles side by side. Such an entry is treated as absent →
 * ONE full 60m refetch for that chart, spread over chart opens (no herd).
 * Probes both ends (an entry is wholly one layout: a mixed one is discarded
 * the first time it is read).
 */
export function _hasOldSixtyMinGrid(bars, tf) {
  const _t = String(tf)
  if ((_t !== '60' && _t !== '60e') || !Array.isArray(bars) || !bars.length) return false
  // '60' holds the session grid, '60e' the clock grid: an entry on the OTHER grid
  // (or a mixed one) is absent, never merged into.
  const _ext = _t === '60e'
  const n = bars.length
  const idx = []
  for (let i = Math.max(0, n - 120); i < n; i++) idx.push(i)
  for (let i = 0; i < Math.min(40, n); i++) idx.push(i)
  for (const i of idx) {
    const t = bars[i]?.t
    if (typeof t === 'number' && !isOnSixtyMinGrid(t, _ext)) return true
  }
  return false
}

/**
 * ⛔ AN INTRADAY ENTRY HOLDING AN INTERIOR GAP OVER 7 DAYS IS A SPLICE (2026-11-27). Before
 * #2951 the server could answer "the N bars before X" by walking through a hole nobody had
 * fetched: MSFT 15m `to=2016-06-30` carried one 2008 row before 998 June-2016 rows, AAPL 60m
 * stitched 2008/2012/2016/2020 islands. The server now cuts an answer at such a gap
 * (`bars_fetch._contiguous_tail`); an entry cached from the old answers is treated as ABSENT,
 * so that chart refetches ONCE, on its own open (no herd: CACHE_LOGIC_VERSION is NOT bumped,
 * see above). 7 days = the server's `BARS_SPLICE_GAP_DAYS` (the longest market closure on
 * record leaves a gap just under it). Cost: a name with a genuine multi-week halt in its
 * cached window refetches on each open instead of reading IDB.
 */
export const SPLICE_GAP_S = 7 * 86400

export function _hasSplicedGap(bars, tf) {
  if (!['1', '5', '15', '30', '60'].includes(logicTfOf(String(tf))) || !Array.isArray(bars)) return false
  let prev = null
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i]?.t
    if (typeof t !== 'number') continue
    if (prev !== null && t - prev > SPLICE_GAP_S) return true
    prev = t
  }
  return false
}

// Detect mid-session gaps in cached intraday bar series. mergeDelta can only
// ADD bars and cannot fill a gap older than the latest cached timestamp, so
// any gap that slipped in (FMP-shifted ts, dropped write, network failure
// mid-write, etc.) is permanent until the cache is fully refetched.
// Returning a stale signal here forces idbGet's caller to do a full no-since
// refetch, healing the IDB from the authoritative server.
//
// Active only for tf in {15, 30, 60}: 1m/5m series legitimately gap on
// illiquid tickers and a strict check would force a refetch on every chart
// open. For 15/30/60min, missing bars on a liquid ticker are nearly always
// real bugs.
//
// Deliberately NOT paired with a CACHE_LOGIC_VERSION bump: a bump would
// invalidate every browser's IDB simultaneously, and the resulting
// thundering herd of full-fetches (5000 bars × N mounted charts) can
// saturate SQLite's 2s busy_timeout on the web pod and trigger a deploy-
// window outage (verified 2026-05-24 incident, reverted in dd5ce85).
// Without the bump, this detector heals affected users gradually on each
// chart open instead of all at once.
// ⭐ (2026-11-10) RETURNS WHERE THE HOLE STARTS (unix sec of the bar before it), or null.
// The caller no longer discards the cache on a hole — see idbGet.
/** The largest same-ET-day spacing (sec) an intraday `tf` series may show without a hole. */
function _maxOkGapSec(tf) {
  return { '1': 900, '5': 600, '15': 3600, '30': 5400, '60': 7200 }[tf]
}
const _etDay = etDateLabel   // one shared formatter (barTime): this runs per overnight gap of a whole series

/**
 * P4 — the deep-history segment's hole rule (persist.js hydrate). Scans the WHOLE series
 * (a `@hist` segment is read once, after first paint) for interior holes — the same rule as
 * `_intradayGapStart` (a same-ET-day spacing wider than the tf's limit) — and returns the
 * index of the first row after the NEWEST one (0 = contiguous). The rows from there on are
 * the run that reaches the tail; anything older would be drawn across a gap as if
 * contiguous, so it is not handed to the store (scroll-back re-reads it).
 */
export function _newestInteriorHoleEnd(bars, tf) {
  tf = logicTfOf(tf)
  const max = _maxOkGapSec(tf)
  if (!max || !Array.isArray(bars) || bars.length < 2) return 0
  for (let i = bars.length - 1; i >= 1; i--) {
    const a = bars[i - 1]?.t, b = bars[i]?.t
    if (typeof a !== 'number' || typeof b !== 'number') return i
    if (b - a <= max) continue
    if (_etDay(a) !== _etDay(b)) continue
    return i
  }
  return 0
}

export function _intradayGapStart(bars, tf) {
  tf = logicTfOf(tf)
  if (!['1','5','15','30','60'].includes(tf)) return null
  if (!bars || bars.length < 2) return null

  // Max acceptable in-session gap. Tuned to catch a real interior hole without
  // false-flagging normal spacing or the 30-min open-bar adjustment on hourly
  // (09:30 → 10:00 = 1800s). 1/5min added 2026-07-30: the delta-merge can leave
  // an interior hole with a FRESH tail (a dropped/ts-shifted delta write), which
  // the tail-age freshness gate is blind to — so the 30s poll re-issues a `since=`
  // delta that can never backfill it, and only a TF-switch (full refetch) healed
  // it. Detecting the hole here forces a full no-`since` refetch on load instead.
  // 5min uses 600s (≥2 missing bars); 1min uses 900s (a clear multi-bar hole, not
  // the routine sub-minute sparseness of a thin ticker). Real halts / genuinely
  // sparse names just cost one harmless full refetch on open (idbGet runs per
  // mount, not per render — no refetch loop).
  const MAX_OK_GAP_SEC = _maxOkGapSec(tf)

  // Scan only the recent window. Old corruption is rarely user-visible and
  // a full-array scan adds avoidable latency on the hot cache-hit path.
  const start = Math.max(1, bars.length - 200)
  for (let i = start; i < bars.length; i++) {
    const gap = bars[i].t - bars[i - 1].t
    if (gap <= MAX_OK_GAP_SEC) continue
    // Cross-ET-day gaps are legit session boundaries (overnight, weekend,
    // holiday closure). Only same-day gaps over the threshold are bugs.
    if (_etDay(bars[i - 1].t) !== _etDay(bars[i].t)) continue
    return bars[i - 1].t
  }
  return null
}

/**
 * Read cached bars for (sym, tf).
 * Returns { bars, lastT, savedAt } or null if not found / stale.
 */
export { INTRADAY_MAX_BARS }

/** The bars idbPut persists: intraday capped to the newest INTRADAY_MAX_BARS (what
 *  idbGet reads back); D/W/M untouched. */
export function _capForWrite(tf, bars) {
  if (Array.isArray(bars) && ['1','5','15','30','60'].includes(logicTfOf(String(tf))) && bars.length > INTRADAY_MAX_BARS) {
    return bars.slice(bars.length - INTRADAY_MAX_BARS)
  }
  return bars
}

/**
 * ⛔ ONE OWNER (W-L 2026-11-11, review of #1095): would `idbGet` hand this stored entry
 * back at all? Every rule that makes a stored entry read as ABSENT lives here, and both
 * the reader (`idbGet`) and the compare-and-write (`idbPutMonotonic`, which may only MERGE
 * into an entry that passes) call it — a write can never keep alive what a read refuses.
 */
export function _entryReadable(entry, tf, nowMs = Date.now(), { history = false } = {}) {
  if (!entry || !entry.bars?.length) return false
  // Logic-version invalidation: a stale schema/logic record is treated as absent.
  if (entry.v !== CACHE_LOGIC_VERSION) return false
  const isIntraday = ['1','5','15','30','60'].includes(logicTfOf(tf))
  // A deep-history SEGMENT (`@hist`) is old by definition: tail currentness is the tail
  // entry's question, not its. Version + grid rules still apply.
  // It EXPIRES HISTORY_SEGMENT_MAX_AGE_MS after the record was CREATED (merges carry
  // `createdAt` forward), so rows a server-side purge removed (the #1062 off-grid class)
  // can never be kept alive by being merged into forever.
  if (history) {
    const born = Number.isFinite(entry.createdAt) ? entry.createdAt : (entry.savedAt || 0)
    return isIntraday && (nowMs - born) <= HISTORY_SEGMENT_MAX_AGE_MS && !_hasOldSixtyMinGrid(entry.bars, tf)
      && !_hasSplicedGap(entry.bars, tf)
  }
  if (isIntraday) {
    // Only a GAPPED tail is discarded (a BEHIND one is a sound repair base — see idbGet).
    if (classifyIntradayTail(entry.lastT, logicTfOf(tf), serverNow()) === 'gapped') return false
  } else if ((nowMs - (entry.savedAt || 0)) > DAILY_MAX_AGE_MS) {
    // D/W/M: save-time bound catches corrupted historical bars delta can't heal
    // (wrong company / pre-split); refetched within DAILY_MAX_AGE_MS.
    return false
  }
  // 60m grid move (2026-11-10): an old-layout entry is refetched, per chart, never in bulk.
  if (_hasOldSixtyMinGrid(entry.bars, tf)) return false
  // A pre-#2951 splice (an interior gap over 7 days): refetched per chart, never in bulk.
  if (isIntraday && _hasSplicedGap(entry.bars, tf)) return false
  return true
}

export async function idbGet(sym, tf) {
  try {
    const db = await _open()
    return await new Promise((resolve) => {
      const tx  = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).get(_key(sym, tf))
      // (2026-11-30) a chunked record (layout 2, barsIDBChunks.js) is its manifest plus its chunks, read in THIS
      // transaction (one write whole, never half of one); a layout 1 record is read as before
      req.onsuccess = () => {
        const m = req.result
        if (_isManifest(m)) {
          _readChunks(tx.objectStore(STORE), m.key, m, (bars) => onEntry(bars ? _withoutChunkFields(m, bars) : null))
          return
        }
        onEntry(m)
      }
      const onEntry = (entry) => {
        // Every "reads as absent" rule (version, gapped intraday tail, D/W/M age, the
        // retired 60m grid) is `_entryReadable` — shared with the monotonic writer. The
        // comments below explain each rule where it used to live.
        if (!_entryReadable(entry, tf)) return resolve(null)
        const isIntraday = ['1','5','15','30','60'].includes(logicTfOf(tf))
        // (rule history, enforced in `_entryReadable`:)
        if (isIntraday) {
          // Bar-data freshness vs the last CLOSED session (weekend/holiday-aware). A
          // pre-seeded pack ending at the prior session is FRESH (today's bars fill via
          // the live feed / a since-fetch); a series missing a whole closed session — or
          // the current session's recent closed bars — is stale → full refetch. Subsumes
          // the old 26h bar-age + 2-day save-time gates. lastT for intraday is unix secs.
          // ⛔⛔ ONLY 'gapped' MAY BE DISCARDED HERE, AND THIS GATE IS WHY THE
          // SESSION TAIL EXISTED ON PAPER ONLY. `isIntradayTailStale` is true for
          // BEHIND as well as GAPPED, so a cache that was merely a few hours short
          // was nulled at this layer — StockChart never saw it, never classified
          // it, and fell back to a full refetch. Caught by the browser harness
          // (tools/intraday_tail_harness.py): FRESH sent `since=`, BEHIND did not.
          // A BEHIND entry is structurally SOUND; handing it back is what lets the
          // chart paint history instantly and ask only for the gap.
        } else {
          // D/W/M: save-time bound catches corrupted historical bars delta can't heal
          // (wrong company / pre-split); refetched within DAILY_MAX_AGE_MS.
        }
        // RENDER CAP (intraday): hand back only the recent window so a bloated ~20k-bar
        // entry can't stall the chart. Freshness above used entry.lastT (the true tail,
        // unaffected by slicing the FRONT), so it stays correct. Run the gap guard on the
        // CAPPED window — a gap deep in the pruned history is irrelevant (deep scroll-back
        // re-fetches), and this also stops a deep-history gap from nulling the whole entry
        // into a slow full refetch.
        let bars = entry.bars
        if (isIntraday && bars.length > INTRADAY_MAX_BARS) {
          bars = bars.slice(bars.length - INTRADAY_MAX_BARS)
        }
        // Mid-session gap guard: a `since=<tail>` delta cannot heal an interior hole.
        // ⛔⛔ BUT A HOLE IS NOT A REASON TO THROW THE CACHE AWAY (2026-11-10). On a thin
        // name a same-day hole is usually LEGITIMATE (no prints for 20 minutes), and
        // nulling the entry made every open of that name a cold full refetch with nothing
        // on screen — forever, because the hole comes straight back from the server. Keep
        // the bars (the tail may well be current and paintable) and report where the hole
        // starts: the chart asks `since=<repairFromT-1>`, which returns every row after
        // it — the hole's bars if they exist, an empty stretch if the name simply did not
        // trade. `lastT` stays the TRUE tail so currentness is judged on what we hold.
        // 60m grid move (2026-11-10): an old-layout entry is refetched (`_entryReadable`).
        const repairFromT = _intradayGapStart(bars, tf)
        const out = (bars === entry.bars && repairFromT == null)
          ? entry
          : { ...entry, bars, lastT: bars[bars.length - 1]?.t, ...(repairFromT != null ? { repairFromT } : {}) }
        resolve(out)
      }
      req.onerror = () => resolve(null)
    })
  } catch {
    return null
  }
}

/**
 * Delete ALL intraday entries (*_1/_5/_15/_30/_60). One-time cleanup to drop the
 * bloated ~20k-bar 5m series (and any leftover intraday pack) that stalled the chart;
 * daily/weekly/monthly are left intact. Best-effort; never throws.
 */
export async function idbDeleteIntraday() {
  let db
  try { db = await _open() } catch { return }
  return new Promise((resolve) => {
    let tx
    try { tx = db.transaction(STORE, 'readwrite') } catch { return resolve() }
    const store = tx.objectStore(STORE)
    const req = store.getAllKeys()
    req.onsuccess = () => {
      for (const k of req.result || []) {
        if (/_(1|5|15|30|60|60e)(@hist)?(#\d+(\.[0-9a-z]+)?)?$/.test(String(k))) { try { store.delete(k) } catch { /* ignore */ } }
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  })
}

/**
 * Write bars for (sym, tf) to IDB.
 * lastT = last bar's `t` value (used as the `since` param on next fetch).
 */
export async function idbPut(sym, tf, bars) {
  if (!bars?.length) return
  // ⛔ WRITE WHAT idbGet CAN READ BACK (2026-11-10). idbGet hands the chart only the
  // newest INTRADAY_MAX_BARS, so persisting a 9k-32k scroll-back series bought nothing
  // on the next open — yet every 30s poll merge rewrote all of it (a multi-MB
  // structured clone per poll), and the deep warmer, comparing a 3000-bar read against
  // a 30000 target, re-downloaded deep history on every pass. Persist the window that
  // is read; deep scroll-back is a network fetch by design.
  bars = _capForWrite(tf, bars)
  try {
    const db  = await _open()
    const lastT = bars[bars.length - 1]?.t
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite')
      // a whole record replaces a chunked one: its chunks go with it (layout 2, barsIDBChunks.js)
      _deleteChunks(tx.objectStore(STORE), _key(sym, tf))
      tx.objectStore(STORE).put({
        key: _key(sym, tf),
        bars,
        lastT,
        savedAt: serverStampNow(),   // (the server's clock: barsMemCache.memPut, review of #4330)
        v: CACHE_LOGIC_VERSION,
      })
      tx.oncomplete = resolve
      tx.onerror    = () => resolve()
    })
  } catch {
    // IDB writes are best-effort — never let them crash the chart
  }
}

// ── MONOTONIC WRITES — ONE OWNER FOR "A WRITE NEVER MOVES A CACHE BACKWARDS" ──
// ⛔⛔ (W-L 2026-11-11, review of #1095) A background warmer reads an entry, awaits the
// network, and writes. Meanwhile the chart may have written a NEWER series under the same
// key; a blind put then rolled the cache back to the warmer's older base + tail. Every
// background writer goes through these instead: the answer lands on WHATEVER IS STORED NOW
// by the one write rule (barsMerge `mergeMonotonic`): answer wins overlaps, a full answer
// is authoritative over its own range, deeper history survives only across a clean seam,
// the stored tail is never moved backwards — and only onto an entry `_entryReadable`
// accepts (anything the reader would refuse is replaced, never merged into).
// (P2 seam: StockChart's own idbPut/memPut writers still put blindly — they are the
// newest writer by construction today, but should move onto these too.)


/** Compare-and-write in ONE readwrite transaction (no read/await/write gap). Returns the
 *  series now stored (capped as idbPut caps it), or null when nothing was written. */
// `meta`: the BarStore's provenance envelope (data/barStore/persist.js — seals, history_rev,
// cache_key, adj_basis). Stored only by the writer that passes it; every other write (idbPut,
// a monotonic write without it, a pack import, a pack delta) puts a record WITHOUT it, so a
// series another writer changed never carries a stale seal claim. On the `@hist` segment it is
// the segment's own STAMP (cache_key / history_rev / adj_basis of the rows written).
// ⛔ P4: a stamp describes EVERY row of the record. A stamped write onto a record stamped
// differently (another history / basis / row series) — or onto an unstamped one, when the
// write names a basis or is the @hist segment — REPLACES it (never merges its rows under the
// new stamp); if that record was written after this request began, nothing is written.
const _stampKey = (m) => (m ? `${m.cacheKey ?? ''}|${m.historyRev ?? ''}|${m.adjBasis ?? ''}` : null)
export async function idbPutMonotonic(sym, tf, bars, { delta = false, startedAt = null, segment = 'tail', meta: metaIn = null, returnRows = true } = {}) {
  if (!bars?.length) return null
  // `segment: 'history'` writes the deep-history record (`<key>@hist`, see below) by the
  // SAME rule; only its key and its cap differ.
  const history = segment === 'history'
  const meta = metaIn
  if (history && !['1','5','15','30','60'].includes(logicTfOf(String(tf)))) return null
  try {
    const db = await _open()
    // ⚡ (2026-11-30) an intraday TAIL is written CHUNKED (layout 2, barsIDBChunks.js): the write reads the manifest and
    // only the chunks the rule needs, merges outside the transaction, and puts only the chunks that changed
    if (chunkable(tf) && rowsChunkable(bars)) return await _putChunked(db, sym, tf, bars, { delta, startedAt, meta, returnRows, history })
    // ⚡ (2026-12-02, no record read whole) a D / W / M record of MORE THAN CHUNK_ROWS rows is written chunked too. An
    // answer that long goes straight to the chunked write; a shorter one (a delta, a young listing) is merged by the
    // whole-record write, which hands over (writing nothing) when what is stored is already a manifest or the merged
    // series is longer than CHUNK_ROWS. A record of CHUNK_ROWS rows or fewer stays one record: one read, as before.
    if (!history && dailyChunkable(tf) && rowsChunkable(bars, tf)) {
      if (bars.length > CHUNK_ROWS) return await _putChunked(db, sym, tf, bars, { delta, startedAt, meta, returnRows, history })
      const whole = await _putWhole(db, sym, tf, bars, { delta, startedAt, meta, history, chunkOver: CHUNK_ROWS })
      if (whole !== _GO_CHUNKED) return whole
      return await _putChunked(db, sym, tf, bars, { delta, startedAt, meta, returnRows, history })
    }
    return await _putWhole(db, sym, tf, bars, { delta, startedAt, meta, history })
  } catch {
    return null
  }
}
/** `_putWhole`'s answer when it wrote nothing because the record belongs to the chunked write (`chunkOver`). */
const _GO_CHUNKED = Object.freeze({ chunked: true })

/** The layout 1 write: the record holds `bars` whole (D/W/M, the `@hist` segment, rows a chunk cannot hold). */
function _putWhole(db, sym, tf, bars, { delta, startedAt, meta, history, chunkOver = Infinity }) {
  return new Promise((resolve) => {
    let out = null
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const key = history ? _histKey(sym, tf) : _key(sym, tf)
    const req = store.get(key)
    req.onsuccess = () => {
      const e = req.result
      // (`chunkOver`, D / W / M) a stored manifest is the chunked write's to merge into: nothing is written here
      if (Number.isFinite(chunkOver) && _isManifest(e)) { out = _GO_CHUNKED; return }
      // ⛔ An entry idbGet would read as ABSENT (`_entryReadable`: other logic version,
      // gapped intraday tail, D/W/M past DAILY_MAX_AGE_MS — the wrong-company / pre-split
      // guard — or the retired 60m grid) is NOT a base: a full answer REPLACES it, a
      // delta writes nothing. Merging into it would keep its bad bars and re-stamp
      // savedAt, so the age eviction would never fire again.
      // (a layout 2 manifest has no `bars` here: it reads as absent, and its chunks go with it)
      let cur = _entryReadable(e, tf, Date.now(), { history }) ? e.bars : null
      const curIsNewer = !!cur && Number.isFinite(startedAt) && Number.isFinite(e.savedAt) && e.savedAt > startedAt
      if (cur && meta && (history || meta.adjBasis != null || e.meta) && _stampKey(e.meta) !== _stampKey(meta)) {
        if (curIsNewer || delta) { out = null; return }
        cur = null                                    // another stamp: replace, never merge
      }
      const next = mergeMonotonic(cur, bars, { delta, curIsNewer })
      if (next && next === cur && meta) store.put({ ...e, meta })   // same rows, newer provenance
      if (!next?.length || next === cur) { out = cur; return }
      const capped = history ? _capHistoryForWrite(next) : _capForWrite(tf, next)
      // (`chunkOver`) the merged series has outgrown one record: the chunked write stores it (nothing is written here)
      if (capped.length > chunkOver) { out = _GO_CHUNKED; return }
      const born = history ? { createdAt: (cur && Number.isFinite(e.createdAt)) ? e.createdAt : (cur ? (e.savedAt || Date.now()) : Date.now()) } : {}
      if (_isManifest(e)) _deleteChunks(store, key)
      store.put({ key, bars: capped, lastT: capped[capped.length - 1]?.t, savedAt: serverStampNow(), v: CACHE_LOGIC_VERSION, ...born, ...(meta ? { meta } : {}) })
      out = capped
    }
    tx.oncomplete = () => resolve(out)
    tx.onerror = () => resolve(null)
    tx.onabort = () => resolve(null)
  })
}

/** How many times a chunked write reads again when another writer committed between its read and its commit. */
export const CHUNKED_WRITE_ATTEMPTS = 3
const _tailGappedFor = (tf) => (lastT) => classifyIntradayTail(lastT, logicTfOf(String(tf)), serverNow()) === 'gapped'
// (a columnar CHUNK record also says layout 3: a manifest is the one that lists chunks)
const _isManifest = (x) => !!x && isChunkedLayout(x.layout) && Array.isArray(x.chunks) && !Array.isArray(x.bars)

/** Read the manifest (or a layout 1 record) and the chunks `need(m)` names, in ONE readonly transaction. */
function _readForWrite(db, key, need) {
  return new Promise((resolve) => {
    const out = { e: undefined, chunks: null }
    const tx = db.transaction(STORE, 'readonly')
    const store = tx.objectStore(STORE)
    const req = store.get(key)
    req.onsuccess = () => {
      const e = req.result
      out.e = e
      if (!_isManifest(e)) return
      const ids = need(e)
      if (!ids || !ids.length) { out.chunks = new Map(); return }
      _readChunksById(store, key, e, ids, (m) => { out.chunks = m })
    }
    tx.oncomplete = () => resolve(out)
    tx.onerror = () => resolve(null)
    tx.onabort = () => resolve(null)
  })
}

/**
 * The chunked write (layout 2; the layout is barsIDBChunks.js). The rule is barsMerge `mergeMonotonic`, applied to the
 * region of the series the answer touches: the stored chunks wholly before that region are kept as they are (never
 * read, never written), the region's merged rows are grouped into chunks, and a chunk whose rows hash the same as the
 * stored one is not written again. The stored series is capped at chunk granularity: whole oldest chunks go while the
 * rest still holds INTRADAY_MAX_BARS (idbGet hands out the newest INTRADAY_MAX_BARS, as before).
 * Returns the series now stored, capped as `_capForWrite` caps (`returnRows`, the default: the chunks before the region
 * are read too), or with `returnRows: false` (the persist layer, which ignores it) the region written; null when nothing
 * was written.
 */
async function _putChunked(db, sym, tf, bars, { delta, startedAt, meta, returnRows, history = false }) {
  const key = history ? _histKey(sym, tf) : _key(sym, tf)
  const tailGapped = _tailGappedFor(tf)
  for (let attempt = 0; attempt < CHUNKED_WRITE_ATTEMPTS; attempt++) {
    // 1) what is stored: the manifest, and only the chunks the rule needs (a layout 1 record is read whole, once: this
    //    write turns it into chunks)
    const read = await _readForWrite(db, key, (m) => {
      if (!_manifestOk(m, tailGapped, history, _daily(tf, history))) return []
      if (returnRows) return m.chunks.map((c) => c.id)
      const curIsNewer = Number.isFinite(startedAt) && Number.isFinite(m.savedAt) && m.savedAt > startedAt
      return chunksNeeded(m, bars, tf, { delta, curIsNewer })
    })
    if (!read) return null
    // 2) the merge, OUTSIDE any transaction AND in a task of its own: a promise settled in an IndexedDB callback runs its
    //    continuation in that callback's task, the very task the write was moved out of (a hidden page has no input to
    //    make room for, and its timers are throttled: it goes on at once)
    await _yieldToPage()
    const step = _planChunkedWrite(read.e, read.chunks, bars, tf, { delta, startedAt, meta, tailGapped, history })
    if (!step.write) return step.out
    // 3) a write of more than one chunk STAGES them, one transaction and one task each, under this write's generation:
    //    no structured clone of a whole series in one task (a new symbol's first write, a deep segment). Nothing lists
    //    them until the commit, so no reader can see them early
    if (step.puts.length > 1) {
      for (const p of step.puts) {
        const ok = await _stageChunk(db, key, p)
        if (!ok) { await _dropStaged(db, key, step.puts); return null }
        await _yieldToPage()
      }
      step.staged = true
    }
    // 4) the commit: the manifest must still be the one read (another writer committed in between: read again)
    const res = await _commitChunked(db, key, read.e, step)
    if (res !== true && step.staged) await _dropStaged(db, key, step.puts)
    if (res === 'conflict') continue
    if (!res) return null
    if (returnRows) return step.rows
    // the caller reads only the stored series' first and last time (persist: the @hist segment's bounds)
    return [{ t: step.manifest.firstT }, { t: step.manifest.lastT }]
  }
  return null
}
// ⛔ (review of #3512, C1) A GENERATION IS UNIQUE ACROSS TABS: the time, this page's own random id, a fresh random part and
// a per-page counter. Two tabs writing one key in the same millisecond never stage under the same chunk keys (time and a
// counter alone collided: one tab's manifest could list a chunk holding the other's rows).
const _rand36 = (n) => {
  try {
    const a = new Uint32Array(n)
    globalThis.crypto.getRandomValues(a)
    return [...a].map((x) => x.toString(36)).join('')
  } catch { return Array.from({ length: n }, () => Math.floor(Math.random() * 2 ** 32).toString(36)).join('') }
}
const _TAB_GEN_ID = _rand36(1)
let _genSeq = 0
let _genOverride = null
const _nextGen = () => (_genOverride ? _genOverride() : `${Date.now().toString(36)}${_TAB_GEN_ID}${_rand36(1)}${(++_genSeq).toString(36)}`)
// ⛔ (review of #3740, F3) A MANIFEST'S WRITE COUNT NEVER STARTS AGAIN AT 1. The commit's conflict check compares it
// (`m${wseq}`): counted from 1 after a record that was not a manifest (none: `idbDelete`; a whole record an older tab
// wrote), a write that read manifest A could commit over a NEW manifest B that happens to carry A's count (an ABA), and
// list chunks cut from A's rows under B's. A count that starts at a random point is told apart from every earlier one.
// (Still a number: code from before layout 3 adds 1 to it.)
const _firstWseq = () => {
  try {
    const a = new Uint32Array(1)
    globalThis.crypto.getRandomValues(a)
    return 2 + (a[0] % 0x3fffffff)
  } catch { return 2 + Math.floor(Math.random() * 0x3fffffff) }
}
/** Test seam: the generation a write stages under (null: the real one). */
export function __setGenForTests(fn) { _genOverride = fn }
export function __nextGenForTests() { return _nextGen() }
/** Put one staged chunk in a transaction of its own. */
function _stageChunk(db, key, p) {
  return new Promise((resolve) => {
    let tx
    try { tx = db.transaction(STORE, 'readwrite') } catch { resolve(false); return }
    tx.objectStore(STORE).put(_chunkRecord(key, p))
    tx.oncomplete = () => resolve(true)
    tx.onerror = () => resolve(false)
    tx.onabort = () => resolve(false)
  })
}
/** A write that did not commit removes what it staged (best-effort: an orphan is never listed, so never read). */
function _dropStaged(db, key, puts) {
  return new Promise((resolve) => {
    let tx
    try { tx = db.transaction(STORE, 'readwrite') } catch { resolve(); return }
    const store = tx.objectStore(STORE)
    for (const p of puts) { try { store.delete(chunkKey(key, p.id, p.g)) } catch { /* gone */ } }
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  })
}
// a macrotask turn (the platform's scheduler.yield, else a MessageChannel message: a timer would be clamped, and a hidden
// tab throttles timers)
let _yieldPort = null
const _yieldToPage = () => {
  try { if (typeof document !== 'undefined' && document.hidden) return Promise.resolve() } catch { /* no document */ }
  try { if (typeof globalThis.scheduler?.yield === 'function') return globalThis.scheduler.yield() } catch { /* not there */ }
  if (typeof MessageChannel !== 'function') return Promise.resolve()
  if (!_yieldPort) {
    const ch = new MessageChannel()
    const waiting = []
    ch.port1.onmessage = () => { const r = waiting.shift(); if (r) r() }
    _yieldPort = { post: (r) => { waiting.push(r); ch.port2.postMessage(0) } }
  }
  return new Promise((r) => _yieldPort.post(r))
}
/** Is this record a D / W / M one (the daily manifest rule, no row cap)? */
const _daily = (tf, history) => !history && dailyChunkable(tf)
/** `ageless`: the pack delta's question (it re-stamps whatever is seeded at this version, as it does a layout 1 record). */
const _manifestOk = (m, tailGapped, history, daily = false, ageless = false) => manifestReadable(m, {
  version: CACHE_LOGIC_VERSION, tailGapped, history, nowMs: Date.now(), maxAgeMs: HISTORY_SEGMENT_MAX_AGE_MS,
  daily, dailyMaxAgeMs: ageless ? Infinity : DAILY_MAX_AGE_MS,
})

/** The merge and the chunk diff of one chunked write (no IndexedDB). `loaded`: id -> rows of the chunks read. */
export function _planChunkedWrite(e, loaded, bars, tf, { delta = false, startedAt = null, meta = null, tailGapped = _tailGappedFor(tf), history = false, gen = _nextGen(), ageless = false } = {}) {
  const layout2 = _isManifest(e)
  const daily = _daily(tf, history)
  let m = layout2 && _manifestOk(e, tailGapped, history, daily, ageless) ? e : null
  // a layout 1 record (the migration) is judged by the reader's own rules, on its whole rows
  let legacyRows = (!layout2 && _entryReadable(e, tf, Date.now(), { history })) ? e.bars : null
  if (legacyRows && !rowsChunkable(legacyRows, tf)) legacyRows = null
  if (m && !loaded) return { write: false, out: null }          // a listed chunk was missing: never merge into half a series
  const stamp = m ? m.meta : legacyRows ? e.meta : undefined
  const savedAt = m ? m.savedAt : legacyRows ? e.savedAt : undefined
  const curIsNewer = (!!m || !!legacyRows) && Number.isFinite(startedAt) && Number.isFinite(savedAt) && savedAt > startedAt
  if ((m || legacyRows) && meta && (history || meta.adjBasis != null || stamp) && _stampKey(stamp) !== _stampKey(meta)) {
    if (curIsNewer || delta) return { write: false, out: null }
    m = null; legacyRows = null                                   // another stamp: replace, never merge
  }
  // the @hist segment's birth is carried by every merge, so merging into it never renews its age bound
  const prevBorn = m ? m.createdAt : legacyRows ? e.createdAt : undefined
  const prevSaved = m ? m.savedAt : legacyRows ? e.savedAt : undefined
  const createdAt = (m || legacyRows) ? (Number.isFinite(prevBorn) ? prevBorn : (prevSaved || Date.now())) : Date.now()
  const capN = history ? HISTORY_SEGMENT_MAX : daily ? Infinity : INTRADAY_MAX_BARS   // (a D / W / M series has no cap)
  const capRows = (rows) => (history ? _capHistoryForWrite(rows) : _capForWrite(tf, rows))
  const got = (id) => (loaded && loaded.get(id)) || []
  let prefix = []          // manifest chunks kept as they are (wholly before the region)
  let regionStart = -Infinity
  let regionRows
  if (legacyRows) {
    regionRows = mergeMonotonic(legacyRows, bars, { delta, curIsNewer })
  } else if (!m) {
    regionRows = delta ? null : bars
  } else if (curIsNewer) {
    regionRows = mergeMonotonic([].concat(...m.chunks.map((c) => got(c.id))), bars, { curIsNewer: true })
  } else {
    const first = bars[0].t, last = bars[bars.length - 1].t
    regionStart = chunkIdOf(first, tf)
    if (delta) {
      regionRows = mergeDelta([].concat(...m.chunks.filter((c) => c.id >= regionStart).map((c) => got(c.id))), bars)
    } else {
      const firstRows = m.firstT < first ? got(regionStart) : []
      const seam = firstRows.find((b) => b.t === first)
      const mismatch = _closeMismatch(seam, bars[0])
      const before = mismatch ? [] : firstRows.filter((b) => b.t < first)
      const lastId = chunkIdOf(last, tf)
      const after = m.lastT > last
        ? [].concat(...m.chunks.filter((c) => c.id >= lastId).map((c) => got(c.id))).filter((b) => b.t > last)
        : []
      regionRows = (before.length || after.length) ? [...before, ...bars, ...after] : bars
      if (mismatch) regionStart = Infinity                          // deeper history across a bad seam goes (no prefix)
    }
    prefix = regionStart === Infinity ? [] : m.chunks.filter((c) => c.id < regionStart)
  }
  if (!regionRows?.length) return { write: false, out: null }
  // the region's chunks, and which of them differ from what is stored
  const old = new Map((m ? m.chunks : []).map((c) => [c.id, c]))
  const groups = groupByChunk(regionRows, tf)
  const rowsOf = new Map(groups)
  let chunks = [...prefix, ...groups.map(([id, rows]) => chunkMeta(id, rows, tf))]
  // the cap, at chunk granularity: whole oldest chunks go while the rest still holds INTRADAY_MAX_BARS
  let n = chunks.reduce((a, c) => a + c.n, 0)
  while (chunks.length > 1 && n - chunks[0].n >= capN) { n -= chunks[0].n; chunks = chunks.slice(1) }
  const keep = new Set(chunks.map((c) => c.id))
  const same = (c) => old.has(c.id) && old.get(c.id).h === c.h && old.get(c.id).n === c.n
  // a chunk written now is put under this write's generation; one unchanged keeps the key it has (the cached meta objects
  // are shared: copied, never written into)
  // ⚡ (layout 3) a chunk written now is stored as columns where its rows can be rebuilt exactly (`cols: 1`), as rows
  // where they cannot (`cols: 0`); a chunk kept as it is keeps what its manifest said of it (nothing: a layout 2 row
  // chunk, which the migration rewrites)
  const tk = timeKindOf(tf)
  const puts = []
  chunks = chunks.map((c) => {
    if (rowsOf.has(c.id) && (!m || !same(c))) {
      const rows = rowsOf.get(c.id)
      const cols = encodeColumns(rows, tk)
      puts.push({ id: c.id, g: gen, rows, cols })
      return { ...c, g: gen, cols: cols ? 1 : 0 }
    }
    const o = old.get(c.id)
    return o ? { ...c, g: o.g, ...(o.cols != null ? { cols: o.cols } : {}) } : c
  })
  // every stored chunk key the new manifest does not list goes at the commit (a rewritten id's old generation, a dropped id)
  const listed = new Set(chunks.map((c) => chunkKey('', c.id, c.g)))
  const dels = (m ? m.chunks : []).filter((c) => !listed.has(chunkKey('', c.id, c.g))).map((c) => ({ id: c.id, g: c.g }))
  const firstKept = chunks[0].id
  const region = chunkIdOf(regionRows[0].t, tf) >= firstKept ? regionRows : regionRows.filter((b) => chunkIdOf(b.t, tf) >= firstKept)
  const keptPrefix = prefix.filter((c) => keep.has(c.id))
  const prefixLoaded = keptPrefix.every((c) => loaded && loaded.has(c.id))
  const rows = prefixLoaded ? capRows([...[].concat(...keptPrefix.map((c) => got(c.id))), ...region]) : null
  const manifest = {
    layout: RECORD_LAYOUT_COLUMNAR, v: CACHE_LOGIC_VERSION, chunks, n,
    firstT: chunks[0].t0, lastT: chunks[chunks.length - 1].t1, ...(history ? { createdAt } : {}), ...(meta ? { meta } : {}),
  }
  // `replaceAll`: no manifest was merged into, so every chunk of the key not listed goes at the commit
  return { write: true, replaceAll: !m, manifest, puts, dels, rows, region }
}

/** One readwrite transaction: the stored record still the one read (a manifest's `wseq`; a layout 1 record's
 *  `savedAt`; none), then the changed chunks, the dropped chunks' deletes, and the manifest. 'conflict' when another
 *  writer got there first. */
function _commitChunked(db, key, eRead, step) {
  return new Promise((resolve) => {
    let out = null
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const req = store.get(key)
    req.onsuccess = () => {
      const e = req.result
      const was = (x) => (!x ? 'none' : _isManifest(x) ? `m${x.wseq ?? 0}` : `w${x.savedAt ?? ''}`)
      if (was(e) !== was(eRead)) { out = 'conflict'; return }
      // (`recheck`, the layout migration) the manifest is built from the record THIS transaction read, or nothing is put
      let manifest = step.manifest
      if (step.recheck) {
        try { manifest = step.recheck(e) } catch { manifest = null }
        if (!manifest) { out = 'conflict'; return }
      }
      for (const d of step.dels) store.delete(chunkKey(key, d.id, d.g))
      // a key with no manifest merged into (a layout 1 record, none, or one that could not be merged): every chunk
      // record of it that the new manifest does not list goes (orphans of an old layout, a crashed write's staging)
      // ⛔ (review of #3512, C2) EVERY commit sweeps the key's chunk records the new manifest does not list (keys only):
      // a staged chunk of a write that never committed (a closed page, a failed stage) does not outlive the next commit
      {
        const range = _chunkRange(key)
        const listed = new Set(manifest.chunks.map((c) => chunkKey(key, c.id, c.g)))
        if (range) {
          const kr = store.getAllKeys(range)
          kr.onsuccess = () => { for (const k of kr.result || []) if (!listed.has(String(k))) store.delete(k) }
        }
      }
      if (!step.staged) for (const p of step.puts) store.put(_chunkRecord(key, p))
      // (`keepSavedAt`, the layout migration: the same rows in another layout are no newer than they were)
      store.put({ key, ...manifest, savedAt: step.keepSavedAt ? e?.savedAt : serverStampNow(), wseq: _isManifest(e) ? (e.wseq || 0) + 1 : _firstWseq() })
      out = true
    }
    tx.oncomplete = () => resolve(out)
    tx.onerror = () => resolve(null)
    tx.onabort = () => resolve(null)
  })
}

/**
 * Delete the cached entry for (sym, tf). Used by the render-path basis-mismatch
 * heal: when a browser holds a stale WRONG-BASIS series (a serve-time split /
 * re-adjustment applied AFTER this browser cached the old prices), we drop the
 * poisoned entry so the next fetch is a clean full refetch — not a `since=` delta
 * merged onto the wrong basis (which would keep the bad deep history forever).
 * Best-effort; never throws.
 */
export async function idbDelete(sym, tf) {
  try {
    const db = await _open()
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(_key(sym, tf))
      // A poisoned series' deep history is poisoned too (same basis): drop it with it.
      tx.objectStore(STORE).delete(_histKey(sym, tf))
      _deleteChunks(tx.objectStore(STORE), _key(sym, tf))
      _deleteChunks(tx.objectStore(STORE), _histKey(sym, tf))
      tx.oncomplete = resolve
      tx.onerror    = () => resolve()
    })
  } catch {
    // best-effort
  }
}

// ── Intraday DEEP HISTORY segment (2026-11-11) ────────────────────────────────────────
// ⭐ A SEPARATE RECORD, SO THE 3000-BAR TAIL STAYS CHEAP. The tail entry above is written
// on every poll merge and read on every chart open — capping it (INTRADAY_MAX_BARS) is what
// keeps scanning fast. Deep history a member scrolled to (or the background prefetch
// loaded) lives in `<SYM>_<tf>@hist`: written only when history GROWS (a left window
// landed) or when the tail is about to outrun it, read once AFTER first paint and merged
// as a left-prepend. So depth survives a reload instead of being truncated to 3000 on
// write, and the poll path never touches it.
// Invalidation: same CACHE_LOGIC_VERSION and old-60m-grid rules as the tail; deleted with
// the tail by idbDelete (basis heal) and idbDeleteIntraday; and on read it is used ONLY if
// it reaches the tail (`historyReachesTail`) — a gap between the two is never drawn as if
// contiguous, the segment is just ignored and re-fetched.
export const HISTORY_SEGMENT_MAX = 20000
export const HISTORY_SEGMENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
function _histKey(sym, tf) { return `${_key(sym, tf)}@hist` }

/** The bars idbPutHistory persists: the newest HISTORY_SEGMENT_MAX of `bars`. */
export function _capHistoryForWrite(bars) {
  if (!Array.isArray(bars)) return []
  return bars.length > HISTORY_SEGMENT_MAX ? bars.slice(bars.length - HISTORY_SEGMENT_MAX) : bars
}

/** The readable `@hist` record as `{bars, meta}` (meta = its stamp, or null), or null. */
export async function idbGetHistoryEntry(sym, tf) {
  if (!['1','5','15','30','60'].includes(logicTfOf(String(tf)))) return null
  try {
    const db = await _open()
    const key = _histKey(sym, tf)
    // a chunked segment is capped by whole chunks (up to CHUNK_ROWS - 1 over): the reader hands out the newest HISTORY_SEGMENT_MAX
    const entryOf = (e) => (_entryReadable(e, tf, Date.now(), { history: true })
      ? { bars: e.bars.length > HISTORY_SEGMENT_MAX ? e.bars.slice(e.bars.length - HISTORY_SEGMENT_MAX) : e.bars, meta: e.meta ?? null }
      : null)
    for (let attempt = 0; attempt < CHUNKED_WRITE_ATTEMPTS; attempt++) {
      const e = await _getRecord(db, key)
      if (!_isManifest(e)) return entryOf(e)
      // ⚡ (2026-11-30, the score sweep 46530998299: a 167 ms onsuccess in a hover gap) a deep segment (up to 20,000 rows)
      // is read ONE CHUNK PER TRANSACTION AND TASK: no structured clone of the whole segment in one task. Safe across
      // transactions because a listed chunk is never rewritten in place (a write stages under a new generation key and
      // deletes the old one only after its manifest commits): a chunk gone missing means a newer manifest committed, and
      // the read starts again from it.
      const parts = []
      let whole = true
      for (const c of e.chunks) {
        const rows = _chunkRows(await _getRecord(db, chunkKey(key, c.id, c.g)), c)
        if (!rows) { whole = false; break }
        parts.push(rows)
        await _yieldToPage()
      }
      if (whole) return entryOf(_withoutChunkFields(e, [].concat(...parts)))
    }
    return null
  } catch {
    return null
  }
}

/** One record, in a readonly transaction of its own (undefined when absent; null on a failed read). */
function _getRecord(db, key) {
  return new Promise((resolve) => {
    let req
    try { req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key) } catch { resolve(null); return }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(null)
  })
}

export async function idbGetHistory(sym, tf) {
  const e = await idbGetHistoryEntry(sym, tf)
  return e ? e.bars : null
}

/** Persist a deep series' history through THE one write path (`idbPutMonotonic`,
 *  barsMerge `mergeMonotonic`): `bars` is a full, contiguous answer over its range, so it
 *  wins that range, older stored history is kept only across a clean seam, and the record
 *  is capped to the newest HISTORY_SEGMENT_MAX. A series the tail entry holds whole
 *  (≤ INTRADAY_MAX_BARS) writes nothing. */
export async function idbPutHistory(sym, tf, bars, { meta = null, returnRows = true } = {}) {
  if (!Array.isArray(bars) || bars.length <= INTRADAY_MAX_BARS) return null
  return idbPutMonotonic(sym, tf, bars, { segment: 'history', meta, returnRows })
}

/**
 * Bulk-import a "Universe Bars Pack" of D/W/M bars in batched transactions.
 *
 * `entries` = [{ sym, tf, bars }] where `bars` is the SERVER bar shape
 * [{t,o,h,l,c,v}] (t = ISO "YYYY-MM-DD" for D/W/M) — byte-identical to what a
 * normal /api/bars full-fetch produces, so StockChart reads each as `_idbFresh`
 * and paints instantly with zero network. Pre-seeds a brand-new user's cache so
 * their FIRST view of any stock is instant.
 *
 * NEVER DOWNGRADES: an existing current-version entry that holds AT LEAST as
 * many bars as the pack is left untouched. The pack is a shallow ~300-bar view
 * pack; it must never shrink a deeper local series (a user who scrolled back, or
 * a fresher per-session write).
 *
 * Quota-safe: writes in batches, each its own transaction, so a
 * QuotaExceededError aborts only the CURRENT batch — every prior batch is
 * already committed. On abort it stops early and reports what landed; callers
 * fall back to per-ticker fetch for the rest. Never throws.
 *
 * Returns { written, skipped, aborted }.
 */
// Count stored keys ending in `suffix` (e.g. '_D'). A cheap presence probe for the
// pack self-heal: a stamped-but-empty store (an ingest that reported success on failed
// shards, or IDB evicted under storage pressure while the tiny localStorage stamp
// survived) reads far below the universe size, so the client re-ingests instead of
// trusting the stamp and staying cold forever. Returns 0 if the database cannot open; a failed read rejects.
//
// ⛔ THE READ IS IN PIECES ON PURPOSE. One getAllKeys() over the 45-47k keys took 1.1-3.0 s, each of
// the three packs ran one per load, and IndexedDB work queues behind it. A chart's idbGet then outlasted
// StockChart's 600 ms first-paint wait, which abandons a full local cache for a server fetch. Each piece
// is short and a macrotask runs between pieces, so a chart read gets through. The packs share one walk.
// ⛔ (2026-12-11, a CPU-profiled pan on production 7d62dc2b9a: two long frames during a 5m pan, 220 ms inside one piece's
// IDBRequest.onsuccess and 178 ms in `keys.filter(endsWith)` over EVERY key of the store, the walk's last step) ...AND NO
// TASK HOLDS THE WHOLE KEY SPACE. A piece is KEY_WALK_PIECE keys, each counted as it lands (by its trailing `_` segment,
// and the total), and a page turn (a macrotask) runs between pieces: no array of every key is ever built, and no pass over
// all of them runs in one task. Every caller that arrives while the walk runs reads the same counts.
export const KEY_WALK_PIECE = 250
/** The walk in progress, shared by EVERY caller that arrives while it runs (review of #4778: the packs ask spread by their
 *  manifests' network latency, and a walk is ~190 transactions): it counts every key by its trailing `_` segment. */
let _keyWalk = null

// ⛔ (2026-12-11, a pan profiled with heap sampling on production 2c5814b652: 229 ms and 178 ms frames billed to this walk's
// onsuccess, 185 ms self in `_countOf` and 664 MB of garbage in ONE pan) ONLY PRESENCE-SHAPED SEGMENTS ARE COUNTED. The lake's
// history keys (`RAMP_1@hist#000058332.mxfkhz…`) have a trailing segment unique per piece, so the Map held one entry per
// history piece and every caller's `_countOf` looped over all of them, a Map-iterator entry each. A presence segment is
// `_` and 1-8 letters or digits (`_D`, `_5`, `_60`, `_xD`); any other key counts toward the total only, and is never
// sliced. Each suffix's total is computed once per walk and shared by every caller (`memo`).
const PRESENCE_SEG = /^_[A-Za-z0-9]{1,8}$/
let _countOfComputes = 0
let _lastWalkSegments = null
/** (tests) the segments the last walk counted, and how many suffix totals were computed since the module loaded */
export function __keyWalkForTests() { return { segments: _lastWalkSegments ? [..._lastWalkSegments.keys()] : null, computes: _countOfComputes } }

/** The key counts of one walk: '' -> every key, '_<segment>' -> the keys whose last `_` segment it is (presence-shaped only). */
async function _walkKeyCounts(db) {
  const counts = new Map()
  let total = 0
  let after
  for (;;) {
    const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true)
    const piece = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys(range, KEY_WALK_PIECE)
      req.onsuccess = () => resolve(req.result || [])
      req.onerror = () => reject(req.error)
    })
    for (const k of piece) {
      total++
      const s = String(k)
      const i = s.lastIndexOf('_')
      const len = s.length - i
      if (i < 0 || len < 2 || len > 9) continue   // no segment, or too long to be a presence one: never sliced
      const seg = s.slice(i)
      if (PRESENCE_SEG.test(seg)) counts.set(seg, (counts.get(seg) || 0) + 1)
    }
    if (piece.length < KEY_WALK_PIECE) { counts.set('', total); _lastWalkSegments = counts; return { counts, memo: new Map() } }
    after = piece[piece.length - 1]
    await new Promise((r) => setTimeout(r, 0))
  }
}

/** The keys ending in `suffix`, from a walk's counts: every trailing segment that ends in it (exact for a suffix with no `_`
 *  past its first character, every presence suffix: '_D', '_5'). */
function _countOf(walk, suffix) {
  const { counts, memo } = walk
  if (!suffix) return counts.get('') || 0
  if (suffix.indexOf('_', 1) >= 0) return null
  if (memo.has(suffix)) return memo.get(suffix)
  _countOfComputes++
  let n = 0
  for (const [seg, c] of counts) if (seg && seg.endsWith(suffix)) n += c
  memo.set(suffix, n)
  return n
}

export async function idbCountKeys(suffix = '') {
  let db
  try { db = await _open() } catch { return 0 }
  if (!_keyWalk) _keyWalk = _walkKeyCounts(db).finally(() => { _keyWalk = null })
  // A failed walk REJECTS instead of counting 0. "Could not read" is not "empty": a 0 here told every
  // pack sharing the walk to re-download the universe. _packDataPresent's catch reads it as unverified.
  const walk = await _keyWalk
  const n = _countOf(walk, suffix)
  // (a suffix with a `_` inside it: no trailing segment holds it whole. No caller asks one: fail like an unread walk)
  if (n == null) throw new Error(`idbCountKeys: suffix ${suffix} has a '_' past its start`)
  return n
}

export async function idbImportPack(entries, { batchSize = 250, yieldBetween = false, replaceIfNewer = false } = {}) {
  if (!entries?.length) return { written: 0, skipped: 0, aborted: false }
  let db
  try { db = await _open() } catch { return { written: 0, skipped: 0, aborted: true } }
  let written = 0, skipped = 0, aborted = false
  for (let i = 0; i < entries.length && !aborted; i += batchSize) {
    const res = await _importBatch(db, entries.slice(i, i + batchSize), replaceIfNewer)
    written += res.written
    skipped += res.skipped
    if (res.aborted) aborted = true  // quota / tx failure — keep prior batches, stop
    // Yield a MACROTASK between readwrite batches so a chart's idbGet (readonly, SAME
    // 'bars' store) can interleave. IndexedDB serializes readwrite-vs-readonly on a
    // store, so a gap-free batch train write-locks it for seconds and stalls every
    // ticker switch — and because swrUrl is gated on idbGet resolving, that blocks BOTH
    // the instant paint AND the network fallback (the intraday-pack fresh-ingest hang).
    // Callers doing a large fresh ingest (intraday) pass yieldBetween + a small batch so
    // each lock window is tiny; daily keeps its 250-batch, no-yield fast path (it's
    // already-ingested for returning users, so it never runs mid-session).
    if (yieldBetween && i + batchSize < entries.length) {
      await new Promise((r) => setTimeout(r, 0))
    }
  }
  return { written, skipped, aborted }
}

// Detect a cached series that predates a SERVER-SIDE price correction (ticker-reuse
// cutoff / split self-heal). Compare the pack's authoritative last (CLOSED) bar to the
// cached bar at the same timestamp: a material close mismatch means the cache holds the
// pre-correction, wrong-scale values (e.g. WYFI cached ~$220 vs the corrected ~$27).
// Scan only the tail (the shared ts sits at/near the cached series' end) → O(1) per
// ticker on ingest.
const RECENT_BARS = 8
export function _findRecentBarByT(bars, t) {
  if (!bars?.length || t == null) return null
  const ts = String(t)
  for (let i = bars.length - 1, stop = Math.max(0, bars.length - RECENT_BARS); i >= stop; i--) {
    if (String(bars[i].t) === ts) return bars[i]
  }
  return null
}
// _closeMismatch lives in ./barsMerge (one owner for the seam test) and is re-exported.

/**
 * Should a pack import KEEP the cached entry `cur` instead of writing pack entry `e`?
 * Keep a current-version local entry at least as deep as the pack, unless the pack's tail
 * disagrees with it, or (`replaceIfNewer`, the Breadth Pack) the pack's tail is newer or
 * — (2026-10-11) — its per-series content hash differs (a corrected history inside the
 * window with the same length and last bar). Exported for tests.
 */
export const _CACHE_LOGIC_VERSION = CACHE_LOGIC_VERSION

export function _keepLocalOverPack(cur, e, replaceIfNewer = false) {
  const bars = e?.bars || []
  if (!cur || cur.v !== CACHE_LOGIC_VERSION) return false
  const packNewer = replaceIfNewer && String(bars[bars.length - 1]?.t || '') > String(cur?.lastT || '')
  const packDiffers = replaceIfNewer && !!e?.sha && cur?.sha !== e.sha
  if (packNewer || packDiffers) return false
  if (!replaceIfNewer && typeof bars[0]?.t === 'string' && !_wholeThrough(cur, bars)) return false
  // `depth`: how many rows the entry holds, when `bars` is only its newest ones (a chunked entry, `_importBatch`)
  return (cur.depth ?? cur.bars?.length ?? 0) >= bars.length
    && !_closeMismatch(_findRecentBarByT(cur.bars, bars[bars.length - 1]?.t), bars[bars.length - 1])
}

// How many newest bars the pack's nightly delta carries (api/services/barspack.py _DELTA_TAIL).
const PACK_DELTA_BARS = 7
// How many rows newer than the pack's last one a stored copy may hold before the rows read of it fall short of the pack's
// first (`_importBatch`): the pack is built nightly, so a day or two, more over a build that failed.
const PACK_NEWER_ROWS = 10
/**
 * ⛔ (2026-12-10) Is the D / W / M copy `cur` one the pack's nightly delta can keep current, with none of the pack's bars
 * missing? Not when it ENDS BEFORE the delta starts (a member away more than a week): no delta ever joins it again, and
 * kept it would sit there unreadable while counting as present. Not when it holds FEWER bars than the pack over the
 * pack's own dates: a gap (a delta once joined across missing days; a daily the server has since repaired). The bars
 * after its own end are not missing, they are the delta's.
 */
function _wholeThrough(cur, bars) {
  const end = String(cur.lastT)
  if (end < bars[Math.max(0, bars.length - PACK_DELTA_BARS)].t) return false
  const last = bars[bars.length - 1].t
  let want = 0, have = 0
  for (const b of bars) if (b.t <= end) want++
  // (`cur.bars?.length`: this runs inside an IndexedDB callback, where a throw drops the whole import)
  for (let i = (cur.bars?.length ?? 0) - 1; i >= 0 && cur.bars[i].t >= bars[0].t; i--) if (cur.bars[i].t <= last) have++
  return have >= want
}

function _importBatch(db, batch, replaceIfNewer = false) {
  return new Promise((resolve) => {
    let written = 0, skipped = 0
    let tx
    try {
      tx = db.transaction(STORE, 'readwrite')
    } catch {
      return resolve({ written, skipped, aborted: true })
    }
    const store = tx.objectStore(STORE)
    tx.oncomplete = () => resolve({ written, skipped, aborted: false })
    tx.onerror    = () => resolve({ written, skipped, aborted: true })
    tx.onabort    = () => resolve({ written, skipped, aborted: true })
    for (const e of batch) {
      const sym = e?.sym, tf = e?.tf, bars = e?.bars
      if (!sym || !tf || !bars?.length) { skipped++; continue }
      const key = _key(sym, tf)
      const getReq = store.get(key)
      const write = () => {
        if (_isManifest(getReq.result)) _deleteChunks(store, key)   // a whole record replaces a chunked one
        store.put({
          key,
          bars,
          lastT: bars[bars.length - 1]?.t,
          savedAt: serverStampNow(),   // (the server's clock: barsMemCache.memPut, review of #4330)
          v: CACHE_LOGIC_VERSION,
          ...(e.sha ? { sha: e.sha } : {}),
        })
        written++
      }
      getReq.onsuccess = () => {
        const cur = getReq.result
        // (2026-11-30) a CHUNKED local entry (layout 2) is judged by the same rule: its row count (the manifest's), and
        // its last rows, read from its newest chunks
        if (_isManifest(cur)) {
          // the chunks that hold the stored series' newest rows (`_findRecentBarByT` looks no further than RECENT_BARS).
          // ⛔ (2026-12-09) Counted, never "the last two": a chunk is a window of TIME, so a thinly traded ticker's
          // last two can hold one row each. The rows used to be laid out in an array of `cur.n` slots, the search walked
          // past them into an empty one and threw inside this callback, which ABORTS THE IMPORT: the pack it was seeding
          // was dropped and fetched again on every page load.
          // (a D / W / M copy: as many rows as the pack holds, `_wholeThrough`, and a few more for days newer than the pack's)
          const rows = typeof bars[0].t === 'string' ? bars.length + PACK_NEWER_ROWS : RECENT_BARS
          const tail = []
          for (let k = cur.chunks.length - 1, held = 0; k >= 0 && held < rows; k--) { tail.unshift(cur.chunks[k]); held += cur.chunks[k].n }
          const parts = []
          let left = tail.length
          const decide = () => {
            // a listed chunk is missing or altered: no reader serves this entry (`_readChunks`), so the pack replaces it
            if (parts.some((rows) => !rows)) { write(); return }
            if (_keepLocalOverPack({ v: cur.v, lastT: cur.lastT, sha: cur.sha, depth: cur.n, bars: [].concat(...parts) }, e, replaceIfNewer)) skipped++
            else write()
          }
          if (!left) { write(); return }
          tail.forEach((c, i) => {
            const r = store.get(chunkKey(key, c.id, c.g))
            r.onsuccess = () => { parts[i] = _chunkRows(r.result, c); if (--left === 0) decide() }
            r.onerror = () => { parts[i] = null; if (--left === 0) decide() }
          })
          return
        }
        // Never downgrade: keep a current-version local entry that is at least as deep
        // as the pack (deeper scroll-back or a fresher session write) — UNLESS the pack's
        // authoritative tail DISAGREES with the cached values. A stale wrong-scale series
        // (server-side ticker-reuse cutoff / split-heal applied AFTER this browser cached
        // the old prices) is internally consistent, so nothing else catches it and the
        // skip would preserve it — and its wrong DEEP history — forever. On a material
        // close mismatch at the shared session, fall through and REPLACE with the
        // sanitized pack (the discarded deep history re-warms on demand).
        // `replaceIfNewer` (the Breadth Pack): a deeper local entry whose tail is OLDER than the
        // pack's is replaced — breadth has no live tick to keep a cached tail current, so a deep
        // but stale entry would otherwise win forever and the instant paint would be refused.
        if (_keepLocalOverPack(cur, e, replaceIfNewer)) {
          skipped++
          return
        }
        write()
      }
      getReq.onerror = () => { skipped++ }
    }
  })
}

/**
 * Apply a daily pack DELTA (tail of each series) to already-seeded entries.
 *
 * For each { sym, tf, bars }: merge the tail into the existing IDB entry
 * (mergeDelta — new/revised bars win) and RE-STAMP savedAt. Re-stamping every
 * entry present in the delta is what keeps the whole universe from aging out of
 * cache (DAILY_MAX_AGE_MS) — so D/W/M stay instant FOREVER, even for stocks the
 * user never opens, at ~1MB/day instead of re-downloading the full pack.
 *
 * Only maintains entries that already exist at the current logic version — a
 * short tail is too shallow to seed a chart on its own (a never-seeded ticker
 * waits for the full pack). Batched + quota-safe like idbImportPack; never
 * throws. Returns { updated, skipped, aborted }.
 */
// ⚡ THE DAILY DELTA WRITES IN SMALL BATCHES AND YIELDS BETWEEN THEM (2026-11-14).
//
// ⚰️ MEASURED ON PRODUCTION 2026-11-14 (bench member, every IndexedDB transaction traced during a
// 40-chart scan, the pack's new day applying as a delta): 154 transactions of 250 series each
// (250 gets + 250 whole-series puts), each holding the 'bars' store for ~0.4 s, back to back for
// 36 s. Every chart read slower than 100 ms in that scan (7 of 7) was waiting behind one of them,
// up to 273 ms. It runs on every member's first open after each new daily pack.
//
// A chart's read queues behind at most the ONE readwrite transaction in progress when it is asked,
// so the batch size is the read's worst wait: `DELTA_BATCH_SIZE` series (~40 ms) instead of 250
// (~400 ms). Between batches the delta gives the page a turn (a macrotask) so the chart's own work
// runs too. The full ingest has worked this way since 2026-08 (`ingestBatchSize`/`ingestYield`).
// What is written is unchanged: the same merge, the same entries, the same order.
export const DELTA_BATCH_SIZE = 25
const _yieldTurn = () => new Promise((r) => setTimeout(r, 0))

// `onBatch(done)`: called after each batch has COMMITTED, with how many entries are now done (the
// caller keeps it so a page left mid-delta resumes there: barsPackClient `_ingestDelta`).
// ⛔ `joinOnly` (the bar packs): a D / W / M entry that ENDS BEFORE the delta's first bar is left alone. The sessions between
// are in neither, so the merged series would hold a gap, re-stamped as fresh. (A delta holds 7 bars; a member away longer
// is sent the whole pack, which keeps every copy already held, `_keepLocalOverPack`, and the next night's delta came here.)
export async function idbApplyDelta(entries, { batchSize = DELTA_BATCH_SIZE, onBatch = null, joinOnly = false } = {}) {
  if (!entries?.length) return { updated: 0, skipped: 0, aborted: false }
  let db
  try { db = await _open() } catch { return { updated: 0, skipped: 0, aborted: true } }
  let updated = 0, skipped = 0, aborted = false
  for (let i = 0; i < entries.length && !aborted; i += batchSize) {
    if (i > 0) await _yieldTurn()
    const batch = entries.slice(i, i + batchSize)
    const res = await _deltaBatch(db, batch, joinOnly)
    updated += res.updated
    skipped += res.skipped
    if (res.aborted) aborted = true
    else if (onBatch) { try { onBatch(i + batch.length) } catch { /* the caller's bookkeeping never stops the delta */ } }
  }
  return { updated, skipped, aborted }
}

function _deltaBatch(db, batch, joinOnly) {
  return new Promise((resolve) => {
    let updated = 0, skipped = 0
    let tx
    try {
      tx = db.transaction(STORE, 'readwrite')
    } catch {
      return resolve({ updated, skipped, aborted: true })
    }
    const store = tx.objectStore(STORE)
    tx.oncomplete = () => resolve({ updated, skipped, aborted: false })
    tx.onerror    = () => resolve({ updated, skipped, aborted: true })
    tx.onabort    = () => resolve({ updated, skipped, aborted: true })
    for (const e of batch) {
      const sym = e?.sym, tf = e?.tf, bars = e?.bars
      if (!sym || !tf || !bars?.length) { skipped++; continue }
      const key = _key(sym, tf)
      const getReq = store.get(key)
      getReq.onsuccess = () => {
        const cur = getReq.result
        if (joinOnly && typeof bars[0].t === 'string' && bars[0].t > cur?.lastT) { skipped++; return }
        // (2026-11-30) a CHUNKED intraday tail (layout 2) is left to its chart's own writes: an intraday tail is judged
        // by its last bar, not its age
        // ⚡ (2026-12-02) A CHUNKED D / W / M RECORD RECEIVES THE DELTA, in this same transaction: the manifest, and only
        // the chunks from the delta's first day on (the last one, on an ordinary day), are read; the merge is the same
        // `mergeDelta`, on that region; the chunks that changed and the manifest are put, re-stamped. A chunked D record
        // left out of the delta would age out of the cache 48 h after its last write (DAILY_MAX_AGE_MS).
        if (_isManifest(cur)) {
          if (!dailyChunkable(tf) || cur.v !== CACHE_LOGIC_VERSION || !(cur.n > 0) || !Array.isArray(cur.chunks) || !rowsChunkable(bars, tf)) { skipped++; return }
          let ids
          try { ids = chunksNeeded(cur, bars, tf, { delta: true }) } catch { skipped++; return }
          _readChunksById(store, key, cur, ids, (loaded) => {
            if (!loaded) { skipped++; return }                       // a listed chunk is missing: never merge into half a series
            let step
            try { step = _planChunkedWrite(cur, loaded, bars, tf, { delta: true, ageless: true }) } catch { step = null }
            if (!step || !step.write) { skipped++; return }
            for (const d of step.dels) store.delete(chunkKey(key, d.id, d.g))
            for (const p of step.puts) store.put(_chunkRecord(key, p))
            store.put({ key, ...step.manifest, savedAt: serverStampNow(), wseq: (cur.wseq || 0) + 1 })
            updated++
          })
          return
        }
        // Only maintain entries we already seeded at the current version.
        if (!cur || cur.v !== CACHE_LOGIC_VERSION || !cur.bars?.length) { skipped++; return }
        const merged = mergeDelta(cur.bars, bars)
        store.put({
          key,
          bars: merged,
          lastT: merged[merged.length - 1]?.t,
          savedAt: serverStampNow(),   // (the server's clock: barsMemCache.memPut, review of #4330)
          v: CACHE_LOGIC_VERSION,
        })
        updated++
      }
      getReq.onerror = () => { skipped++ }
    }
  })
}


// ── the layout migration (utils/barsIDBMigrate.js) is built from these. It is a module of its own so that it is loaded
// lazily, with the walk that calls it and in the walk's worker: never in the page's entry chunk. ──
// ⛔ THE MIGRATION NEVER TOUCHES THE STORE ITSELF AND NEVER WRITES A RECORD SHAPE OF ITS OWN: it opens, reads, lists,
// stages and commits only through these (the store's own reader and writer helpers), and the manifest it commits is
// built here (`wholeAsChunks`). barsIDB.migrate.test.js holds barsIDBMigrate.js to that.
/** A whole record's rows as the chunked record's parts: the chunk puts (columns where the rows can be rebuilt exactly),
 *  and the manifest's own fields. */
function _wholeAsChunks(rows, tf, gen) {
  const groups = groupByChunk(rows, tf)
  const tk = timeKindOf(tf)
  const puts = groups.map(([id, r]) => ({ id, g: gen, rows: r, cols: encodeColumns(r, tk) }))
  return {
    puts,
    shape: {
      layout: RECORD_LAYOUT_COLUMNAR, v: CACHE_LOGIC_VERSION,
      chunks: groups.map(([id, r], i) => ({ ...chunkMeta(id, r, tf), g: gen, cols: puts[i].cols ? 1 : 0 })),
      n: rows.length, firstT: rows[0].t, lastT: rows[rows.length - 1].t,
    },
  }
}
/** The put that stores a listed chunk's rows again, as columns where they can be rebuilt exactly, under `gen`. */
const _chunkAsColumns = (c, rows, tf, gen) => ({ id: c.id, g: gen, rows, cols: encodeColumns(rows, timeKindOf(tf)) })
/** Manifest `cur` with the chunks of `puts` listed under their new keys and marks; every other field is `cur`'s own. */
function _manifestWithPuts(cur, puts) {
  const byId = new Map(puts.map((p) => [p.id, p]))
  const { key: _k, wseq: _w, savedAt: _s, ...carry } = cur
  return {
    ...carry, layout: RECORD_LAYOUT_COLUMNAR,
    chunks: cur.chunks.map((c) => (byId.has(c.id) ? { ...c, g: byId.get(c.id).g, cols: byId.get(c.id).cols ? 1 : 0 } : c)),
  }
}
/** Up to `n` keys after `after`, ascending (keys only: no record is read). */
function _keysAfter(db, after, n) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys(IDBKeyRange.lowerBound(after, true), n)
    req.onsuccess = () => resolve(req.result || [])
    req.onerror = () => reject(req.error)
  })
}
export const _migrateInternals = {
  open: _open, getRecord: _getRecord, keysAfter: _keysAfter, isManifest: _isManifest, daily: _daily, nextGen: _nextGen,
  capForWrite: _capForWrite, capHistoryForWrite: _capHistoryForWrite, wholeAsChunks: _wholeAsChunks,
  stageChunk: _stageChunk, dropStaged: _dropStaged, commitChunked: _commitChunked,
  chunkRows: _chunkRows, manifestOk: _manifestOk, tailGappedFor: _tailGappedFor,
  chunkAsColumns: _chunkAsColumns, manifestWithPuts: _manifestWithPuts,
  versionChanges: () => _versionChanges,
}

// mergeDelta lives in ./barsMerge (pure, no IndexedDB) and is re-exported here.
export { mergeDelta, mergeMonotonic, _closeMismatch }
