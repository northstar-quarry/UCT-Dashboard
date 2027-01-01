// app/src/data/deviceStore/source.js — the BarStore's view of the on-device bar store.
//
// persist.js holds one of these (null while the switch is off) and asks it, for a key whose mem record
// is empty, for a LOCAL copy:
//   peek(sym, cacheTf) → {n, rows, through, savedAt, formingT} | null   SYNCHRONOUS (the client's recently-read cache)
//   read(sym, cacheTf, {urgent}?) → Promise<the same | null>   one worker round trip; never rejects.
//                       `urgent`: the member's own ask goes ahead of every background read (client.js, TWO LANES)
// `rows` are the cache's row shape ({t,o,h,l,c,v}, t unix seconds), what the reducer's local-copy
// action ingests. Only the keys the seed holds: 1/5/15/30/60 (the RTH session grid: '60e' is not in
// the seed) and D, plus W and M FROM THEIR OWN PACKS (tfs.DEVICE_WM_FROM_PACKS, 2026-12-02): the client is asked for the
// W / M pack's rows and, once a session has begun since that pack's as-of session, for the D copy too; and
// resample.composeServed joins them (the pack's rows, the periods from the as-of one onward from the daily). Anything it
// cannot vouch for answers null, and `why` names the rule. With DEVICE_WM_FROM_PACKS off, W / M are not served at all
// (every door answers null, 'tf', as for H1 of #2537).
// `formingT`: the time of the copy's last row when that row is the bucket IN PROGRESS (the copy's `forming`,
// live.js / engine.js), else null. The store files that row as the developing bar whatever the clock says (M1).
//
// ⭐ LAZY: this file is tiny and imported statically by persist.js; the client (and through it the
// worker) is a dynamic import, started on the first ask. Until it has loaded, peek answers null and
// read waits for it.

import { deviceStoreEnabled, deviceStoreOffReason, deviceStoreKeyState, deviceStoreOffDs } from './switch'
import { SERVED_TFS, PACK_TFS, wmNamedTf, isEthSlot } from './tfs'
import { composeServed, deriveServed, sessionBegunSince } from './resample'
import { deviceFilesMayExist, deviceFilesStaleConfirmed, removeDeviceFiles, whenIdle } from './residue'
import { afterFirstChartPaint } from '../../lib/firstChartPaint'
import { serverNow } from '../../lib/serverClock'
import { batchPhase } from './readSchedule'

const _TFS = new Set(SERVED_TFS)
const _PACK = new Set(PACK_TFS)

let _clientP = null
let _client = null
/** The client chunk could not be loaded (offline, a deploy that removed the chunk, a blocked worker URL): a MISS, never
 *  an error. This page's store then has no client, every read answers null and the chart asks the server, as with the
 *  store off. COUNTED (TERM-033, lib/swallowedFetch.census.test.js), so a page whose store never loaded says so instead
 *  of reading like a store that holds nothing. One lazy load per page: a failed one is not retried until the next load. */
let _loadFailures = 0
const _clientUnavailable = () => { _loadFailures += 1; return null }
/** Diagnostics: how many times this page failed to load the device client (0 or 1). */
export function deviceClientLoadFailures() { return _loadFailures }
/** (TERM-033, 2026-12-02) A W / M read that FAILED (the client's getBars or the join threw): a MISS, never an error, so the
 *  chart asks the server, as for a key the device does not hold. COUNTED, as the client's load is, so a page whose W / M
 *  reads fail says so instead of reading like a device that holds nothing. */
let _readFailures = 0
const _readFailed = () => { _readFailures += 1; return null }
/** Diagnostics: how many W / M device reads failed on this page. */
export function deviceReadFailures() { return _readFailures }
function _load() {
  if (!_clientP) {
    _clientP = import('./client')
      .then((m) => { _client = m.getDeviceClient().start(); return _client })
      .catch(_clientUnavailable)
  }
  return _clientP
}

/**
 * ⭐ (2026-12-08) THE SWITCH-SPEED REPORT'S `ds` FOR A CHART OF `tf` (the chart's own timeframe code), as one name of
 * lib/switchSpeed SWITCH_DS: why this page's device store is off (switch.deviceStoreOffDs), 'no-worker' (the client chunk
 * failed to load), 'unserved' (the device never serves this timeframe), 'starting' (the client not loaded yet), else the
 * client's own facts (client.dsOf: no-opfs, no-quota, seeding, gap, ready, held:no-room, held:expired). THIS function is
 * field data only: it is read by no decision, starts nothing, asks no worker in the call (hooks/useSymbolHandoff hands it
 * to lib/switchSpeed, which reads it in a frame). ⛔ The client's word itself IS read by one decision: `packsHere` below.
 */
export function deviceStoreDs(tf) {
  const off = deviceStoreOffDs()
  if (off) return off
  if (_loadFailures > 0) return 'no-worker'
  if (!_TFS.has(String(tf))) return 'unserved'
  const c = _client
  if (!c) return 'starting'
  return typeof c.dsOf === 'function' ? c.dsOf(String(tf)) : 'unknown'
}

/** Columns → the cache's row shape. */
export function columnsToRows(cols) {
  const n = cols?.t?.length || 0
  const rows = new Array(n)
  for (let i = 0; i < n; i++) rows[i] = { t: cols.t[i], o: cols.o[i], h: cols.h[i], l: cols.l[i], c: cols.c[i], v: cols.v[i] }
  return rows
}

/** A seed build id ('YYYYMMDDTHHMMZ', the build's UTC time) → epoch ms, or null. */
export function buildTimeMs(build) {
  const m = typeof build === 'string' ? /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/.exec(build) : null
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null
}

// A device copy's saved time is the moment it is COMPLETE up to (`through`, live.js / engine.js), the
// age every local-copy rule reads (the daily paint gate in particular); the build time only when an older
// worker sends no stamp.
// ⭐ THE ROWS ARE BUILT WHEN THEY ARE READ, ONCE (2026-11-22). The bar store asks for a held key's copy on every
// warm of that key (persist.refreshDevice: the rows around the selection and the rows on screen, on every linked
// timeframe, on every press), and nearly every time it drops the copy after one look at `through`: no newer than
// the one it holds. Building one object per bar first cost 20 ms of main-thread work around a next-row press and
// made the press 4 ms slower with the store on (devgates4). `n` is the row count, for a caller that needs no row.
// `rows` is READ-ONLY (a getter with no setter: assigning to it throws in a module) and is built once per hit;
// every peek / read makes a new hit over the cached columns.
// ⛔ THE FORMING MARKER TRAVELS (review of #2537, M1). A copy may end with the bucket in progress (forming.js), in
// progress relative to the newest minute the DEVICE applied (`through`), not to the clock. Dropped here, the store
// judged that bucket by the clock alone: read just after the bucket's end, before the frame of its last minute had
// landed (~7-10 s), it was filed as a CLOSED bar one minute short, and the server's answer then changed the candle.
// So the hit names the bar the marker describes, by its time (`formingT`), and persist hands it to the reducer.
const _hit = (cols, eth = false) => {
  const n = cols?.t?.length || 0
  if (!n) return null
  const through = Number.isFinite(cols.through) ? cols.through : null
  const formingT = cols.forming ? cols.t[n - 1] : null
  let rows = null
  return {
    // `lastT`: the time of the copy's newest row, read without building rows (persist.flushJoins: a copy whose newest row
    // is no newer than an answer's newest has nothing that answer could keep, whatever its stamp says; review of #2620)
    // `wholeFrom` (zero-network PR 3.2): the copy is the symbol's WHOLE served series (the full-depth daily pack,
    // engine.js `whole`), and this is its first bar's time: nothing older exists, so the bar store asks no deep history
    // join for an entry that still starts there (persist.deviceWhole, network.deepPending). null: not known whole.
    wholeFrom: cols.whole === true ? cols.t[0] : null,
    // `rthWholeFrom` (2026-12-07): the copy is every regular-session bar the server can serve of the symbol (engine.js
    // `rthWhole`), and this is its first bar's time: a regular-hours view paints it at once however short. null: not known.
    rthWholeFrom: cols.rthWhole === true ? cols.t[0] : null,
    // `rthListed` (2026-12-30): ...and the symbol was listed on that very day (engine.js): nothing older exists, so the bar speaks
    // for ANY copy held that starts there, not only for the device's own (persist.heldFromListing).
    rthListed: cols.rthWhole === true && cols.rthListed === true,
    // `listedOn` (2027-01-01): the first day of the symbol's whole daily series; null: not known; undefined: this copy does not say
    listedOn: cols.listedOn,
    // `seriesFrom` (2026-12-09): the server's stated oldest row of the series (the pack trailer's `series_from`, the same
    // statement as an /api/bars full answer's): the bar store holds the whole series while its rows reach back to it
    // (reducer `wholeFrom`, persist._deviceHit). null: no claim.
    seriesFrom: Number.isSafeInteger(cols.seriesFrom) ? cols.seriesFrom : null,
    // `dayOk` (2026-12-29, D only): the as-of session of a copy the build's list names (engine.js `_dayOkOf`): its rows are the
    // server's whole daily through that day, which the ticker did not trade (fresh.deviceDayProven). null: not named.
    dayOk: typeof cols.dayOk === 'string' ? cols.dayOk : null,
    // `historyRev` (2026-12-10): the server's history_rev a W / M copy's bars were proven at (resample.composeServed), or null:
    // the bar store's entry then holds it, and an answer of another history replaces the copy (reducer histRose).
    historyRev: Number.isSafeInteger(cols.historyRev) ? cols.historyRev : null,
    // `noDayRow` (2026-12-29): the day the server's daily set holds no row of for this ticker (live.js), or null (barStore/quietDaily)
    noDayRow: typeof cols.noDayRow === 'string' ? cols.noDayRow : null,
    n, through, savedAt: through != null ? through * 1000 : buildTimeMs(cols.build), formingT, lastT: cols.t[n - 1],
    // `builtAt` (2026-12-13): when the copy's pack was built (epoch ms), or null: a saved copy of an older history than this
    // gives the device copy the bars the two share (barStore reducer `deviceBuiltSince`)
    builtAt: buildTimeMs(cols.build),
    // `of` (2026-12-06): the frozen columns this hit reads (the client's copies are frozen objects, kept while the copy is
    // the same): the IDENTITY of the copy, for a caller that remembers what a copy did (persist._deviceHit). Never read.
    of: cols,
    // `eth` (2026-12-10): the rows of BOTH sessions, from an extended-hours pack (tfs.ETH_TFS; asked for by its slot)
    ...(eth ? { eth: true } : {}),
    get rows() { return rows || (rows = columnsToRows(cols)) },
  }
}

/** A source over any client-shaped object ({peekBars, getBars}); `load` resolves it. `now`: W / M's clock (the period in
 *  progress, resample.periodKnown, and whether a W / M row is still forming): the SERVER'S (lib/serverClock.serverNow). */
export function createDeviceSource({ load = _load, current = () => _client, now = serverNow, tfs = _TFS, packTfs = _PACK, wholePacks = false } = {}) {
  // ⭐ ONE JOIN PER (PACK COPY, D COPY) AND MINUTE: the store peeks a held key on every warm and press. The client's
  // copies are frozen objects, so the pack copy itself is the key; the answer is kept while the D copy is the same
  // object and for the minute it was made in (the period rules move at most at a minute's edge).
  const joined = new WeakMap()      // W / M pack cols → { minute, d, cols }
  /** Does this W / M pack copy need the D copy now (an exceptions pack always; a whole one once a session has begun since its
   *  as-of session)? */
  const _needsDaily = (w) => w?.whole !== true || (typeof w?.asof === 'string' && sessionBegunSince(w.asof, now()))
  /** The W / M the page gets from the pack copy `w` and the D copy `d` (resample.composeServed), or null. */
  // ⛔ (2026-12-10) ...never from a pack of WHOLE series (`wholePacks`, tests only): those were built from the worker's own W / M
  // rows, which are not what members are served, and a device may still hold the last one (build 20261210T0144Z).
  const _oldPack = (w) => w?.whole === true && !wholePacks
  const _join = (w, d, tf) => {
    if (!w || _oldPack(w)) return null
    const at = now()
    const minute = Math.floor(at / 60_000)
    let hit = null
    try { hit = joined.get(w) } catch { hit = null }
    if (hit && hit.minute === minute && hit.d === d) return hit.cols
    const out = composeServed(w, d, tf, at).cols
    try { joined.set(w, { minute, d, cols: out }) } catch { /* not cacheable */ }
    return out
  }
  // ⭐ (2026-12-10) W / M FROM THE D COPY, for a ticker the build names (tfs.wmNamedTf, client.wmFromDaily): the server's own
  // W / M there are its daily resampled, so the same resample of the same daily is its answer (resample.deriveServed: a
  // whole D copy whose period in progress is known, anything else null). Kept per D copy and minute, as `_join`.
  const derived = new WeakMap()     // D cols → { minute, W, M }
  const _derive = (d, tf) => {
    if (!d) return null
    const at = now()
    const minute = Math.floor(at / 60_000)
    let hit = null
    try { hit = derived.get(d) } catch { hit = null }
    if (!hit || hit.minute !== minute) { hit = { minute }; try { derived.set(d, hit) } catch { /* not cacheable */ } }
    if (!(tf in hit)) hit[tf] = deriveServed(d, tf, at).cols
    return hit[tf]
  }
  const _named = (c, sym) => { try { return typeof c?.wmFromDaily === 'function' && c.wmFromDaily(sym) === true } catch { return false } }
  return {
    peek(sym, tf) {
      const T = String(tf)
      if (sym && wmNamedTf(T) && !tfs.has(T)) {
        const c = current()
        try { return _named(c, sym) ? _hit(_derive(c.peekBars(sym, 'D'), T)) : null } catch { return null }
      }
      const eth = isEthSlot(T)
      if (!sym || !(eth || tfs.has(T))) return null
      const c = current()
      if (!c) { load(); return null }
      try {
        if (!packTfs.has(T)) return _hit(c.peekBars(sym, T), eth)
        const w = c.peekBars(sym, T)
        if (!w) return null
        return _hit(_join(w, _needsDaily(w) ? c.peekBars(sym, 'D') : null, T))
      } catch { return null }
    },
    // `newerThan`: a copy no newer than this `through` is not the answer (client.getBars; review of #2558, P4-L2)
    // (2026-12-23, readSchedule) `handNow`: the caller wants the client's cache filled, nothing more (prefetch.deviceAhead): its
    // answer is handed over the moment it lands, never held for an idle page (client.getBars). Not said: the asks as before.
    read(sym, tf, { urgent = false, newerThan = null, handNow = false } = {}) {
      const HN = handNow === true ? { handNow: true } : null
      if (sym && wmNamedTf(String(tf)) && !tfs.has(String(tf))) {
        const c = current()
        if (!_named(c, sym)) return Promise.resolve(null)
        const o = { ...(urgent === true ? { urgent: true } : {}), ...(Number.isFinite(newerThan) ? { newerThan } : {}), ...HN }
        return Promise.resolve().then(() => c.getBars(sym, 'D', o)).then((d) => _hit(_derive(d, String(tf)))).catch(_readFailed)
      }
      const eth = isEthSlot(String(tf))
      if (!sym || !(eth || tfs.has(String(tf)))) return Promise.resolve(null)
      const newer = Number.isFinite(newerThan)
      const opts0 = urgent === true ? (newer ? { urgent: true, newerThan } : { urgent: true }) : (newer ? { newerThan } : null)
      const opts = HN ? { ...(opts0 || {}), ...HN } : opts0
      const T = String(tf)
      if (!packTfs.has(T)) {
        // (review of #6215) inside a board's batch's synchronous phase a client already running is asked IN THIS CALL (the read
        // goes in the batch's own message, posted in this task); everywhere else, and a client not loaded yet, as before
        let c0 = null
        try { c0 = batchPhase() === 'sync' ? current() : null } catch { c0 = null }
        if (c0) {
          try { return Promise.resolve(opts ? c0.getBars(sym, T, opts) : c0.getBars(sym, T)).then((cols) => _hit(cols, eth), () => null) } catch { return Promise.resolve(null) }
        }
        return Promise.resolve(current() || load())
          .then((c) => (c ? (opts ? c.getBars(sym, T, opts) : c.getBars(sym, T)) : null))
          .then((cols) => _hit(cols, eth), () => null)
      }
      // W / M: the pack copy (it does not move within a build: never asked `newerThan`), then the D copy only when a
      // session has begun since the pack's as-of session; `newerThan` is held against the JOIN's own `through`
      const lane = urgent === true ? { urgent: true, ...HN } : HN
      return Promise.resolve(current() || load())
        .then(async (c) => {
          if (!c) return null
          const w = await (lane ? c.getBars(sym, T, lane) : c.getBars(sym, T))
          if (!w) return null
          const d = _needsDaily(w) ? await (opts ? c.getBars(sym, 'D', opts) : c.getBars(sym, 'D')) : null
          const cols = _join(w, d, T)
          if (cols && newer && !(cols.through > newerThan)) return null
          return _hit(cols)
        })
        .catch(_readFailed)
    },
    /** (2026-12-30, ./aheadMemory) The typed text's first completions into the page's memory: `list` = [{syms, tf}]. A client not loaded
     *  yet reads none. W / M are read as `peek` joins them: their own pack's copy and the daily one. */
    readAhead(list) {
      const c = current()
      if (typeof c?.readAhead !== 'function') return
      const by = new Map()
      const put = (T, syms) => { if (syms.length) by.set(T, [...new Set([...(by.get(T) || []), ...syms])]) }
      for (const { syms, tf } of list) {
        const T = String(tf)
        if (wmNamedTf(T) && !tfs.has(T)) { put('D', syms.filter((s) => _named(c, s))); continue }
        if (!(isEthSlot(T) || tfs.has(T))) continue
        put(T, syms)
        if (packTfs.has(T)) put('D', syms)
      }
      c.readAhead([...by].map(([tf, syms]) => ({ tf, syms })))
    },
    /** The typing is over (client.endAhead). */
    endAhead(o) { current()?.endAhead?.(o) },
    /** (2026-12-06) SYNCHRONOUS: did the nightly build prove `sym` has no bars at `tf` (client.isAbsent)? False on any
     *  doubt: a timeframe the device does not serve, no client yet (it is started, as for a peek), a client without the
     *  list, a throw. The bar store's provisional no-data state asks this (barStore/persist.js `_deviceAbsent`). */
    absent(sym, tf) {
      const T = String(tf)
      if (!sym || !tfs.has(T)) return false
      const c = current()
      if (!c) { load(); return false }
      try { return typeof c.isAbsent === 'function' && c.isAbsent(sym, T) === true } catch { return false }
    },
    /** (2026-12-08) SYNCHRONOUS: the server's no-data reason for a symbol `absent` vouches for, when the list names one
     *  (client.absentReason: `delisted`), else null. Null on any doubt, exactly as `absent` is false. */
    absentReason(sym, tf) {
      const T = String(tf)
      if (!sym || !tfs.has(T)) return null
      const c = current()
      if (!c) return null
      try {
        const r = typeof c.absentReason === 'function' ? c.absentReason(sym, T) : null
        return typeof r === 'string' && r ? r : null
      } catch { return null }
    },
    /** Diagnostics: the client's worker requests in flight (client.inFlight), 0 before it loaded. */
    inFlight() {
      const c = current()
      try { return c?.inFlight ? c.inFlight() : 0 } catch { return 0 }
    },
    /** Diagnostics (2026-12-09): what the worker still owes the page and in which order (client.pendingOps), null before
     *  the client loaded or from a client without the read. */
    pendingOps(max) {
      const c = current()
      try { return typeof c?.pendingOps === 'function' ? c.pendingOps(max) : null } catch { return null }
    },
    /** Diagnostics (2026-12-19): where the answered worker ops' time went (client.opTimes), [] before the client loaded or
     *  from a client without the read. */
    opTimes(o) {
      const c = current()
      try { return typeof c?.opTimes === 'function' ? c.opTimes(o) : [] } catch { return [] }
    },
    /** Diagnostics: which file the page's cached device copy of (sym, tf) came from (client.packOf): 'main' | 'ext' | null. */
    packOf(sym, tf) {
      const c = current()
      try { return c?.packOf ? c.packOf(sym, String(tf)) : null } catch { return null }
    },
    /** (2026-12-29) What the device's copies of `syms` end on (client.tails), or null; never loads the store. */
    tails(syms, tf) {
      try { return Promise.resolve(current()?.tails?.(syms, String(tf)) ?? null) } catch { return Promise.resolve(null) }
    },
    /** Diagnostics: the leader's minute feed, timed (client.liveTiming), or null; never loads the store. */
    liveTiming() {
      const c = current()
      // ⛔ (TERM-033) a failed ask answers `{error}`, never the `null` of "no feed yet": a reader takes only a `through`
      const failed = (e) => ({ error: String(e?.message || e || 'error') })
      try { return c?.liveTiming ? Promise.resolve(c.liveTiming()).catch(failed) : Promise.resolve(null) } catch (e) { return Promise.resolve(failed(e)) }
    },
    /** (2026-12-10) May this browser's device hold W / M copies at all? False only on the client's own word that it does not:
     *  no worker, no engine, no room, or the pack not downloaded yet. Not loaded yet, or it has not said: true.
     *  ⛔ A PAINT RULE READS THIS (barStore/persist `_wmHere` -> `wmRefuses` / `wmHere`: the switch's dailyCopyRefused,
     *  useBarSnapshotBars): while it is true an OLD saved W / M copy stays off the screen until the device's or the
     *  server's answer. So a word added to client.dsOf must be placed here on purpose. 'held:expired' (2026-12-29, review of
     *  #6721): the pack IS held, and until that word existed such a pack read 'ready' or 'gap': yes, exactly as before,
     *  or every morning the old saved candles would paint and then change. ('held:no-room' has answered no since it was
     *  split from those two on 2026-12-12: unchanged here.) source.weekMonth.test.js WS1c / WS1d. */
    packsHere(tf) {
      if (_loadFailures > 0) return false
      try {
        const d = current()?.dsOf?.(String(tf))
        return d == null || d === 'starting' || d === 'ready' || d === 'gap' || d === 'held:expired'
      } catch { return true }
    },
    /** Diagnostics: the worker's rule for (sym, tf) (client.why); 'no-client' when the store never loaded; 'tf' for a
     *  timeframe the device does not serve (W / M: asked nothing, loads nothing). */
    why(sym, tf) {
      if (!tfs.has(String(tf)) && !isEthSlot(String(tf))) return Promise.resolve('tf')
      const T = String(tf)
      return Promise.resolve(current() || load())
        .then(async (c) => {
          if (!c?.why) return 'no-client'
          const w = await c.why(sym, T)
          // W / M: the pack copy's rule, then the join's (resample.composeServed) when the pack copy is there
          if (!packTfs.has(T) || w !== 'ok' && !String(w || '').startsWith('seed-only')) return w
          const p = await c.getBars(sym, T)
          if (!p) return w
          if (_oldPack(p)) return 'wm-old-pack'
          return composeServed(p, _needsDaily(p) ? await c.getBars(sym, 'D') : null, T, now()).why
        })
        .then((w) => w ?? 'no-engine', () => 'error')
    },
  }
}

/** navigator.storage, or null (no navigator / no StorageManager). */
function _navStorage() {
  try { return (typeof navigator !== 'undefined' && navigator.storage) || null } catch { return null }
}

let _offLooked = false
/** What an off page does with the packs, by why it is off (switch.deviceStoreOffReason; review of #2563): 'delete',
 *  'stale' (delete only once the store has not run here for 30 days), or null (keep). */
const _CLEANUP = Object.freeze({ 'device-purge': 'delete', 'member-off': 'delete', 'default-off': 'stale' })

/**
 * ⭐ OFF IS NOT ALWAYS "CLEAN UP" (review of #2537 M9, policy from the review of #2563 MEDIUM-1 / MEDIUM-2). A page whose
 * store is off looks ONCE, by WHY it is off:
 *   the member's own '0', the server's purge            -> the packs are removed
 *   off BY DEFAULT (no key)                             -> kept, unless the store has not run here for 30 days
 *   the chart-speed kill, the device kill (=0), any other stored value, an unreadable key -> kept, unused
 * so a default that reads OFF on one load and ON on the next (#2537: the window's width, the connection) or a kill
 * lifted after an hour costs no download. The whole cost for a browser that never ran the store: the switch's own read
 * (it was there before), one latched document.cookie read for both kills, and ONE localStorage read (the marker,
 * residue.deviceFilesMayExist): nothing scheduled, nothing imported, OPFS never asked. A removal runs after the page's
 * first chart paint, at idle, from the page (no client, no worker); a removal that fails is tried on the next load.
 */
function _offCleanup({ offReason, afterPaint, idle, storage, now }) {
  if (_offLooked) return
  _offLooked = true
  let rule = null
  let keyStored = false
  try {
    rule = _CLEANUP[(offReason || deviceStoreOffReason)()] || null
    if (!rule) return
    const k = deviceStoreKeyState()
    keyStored = k === 'on' || k === 'off' || k === 'not-a-choice'
  } catch { return }
  if (!deviceFilesMayExist(keyStored)) return
  if (rule === 'stale' && !deviceFilesStaleConfirmed((now || serverNow)())) return   // (the server's day: review of #4330)
  // (the defaults are taken only here, on the rare path: a page that never needs them never touches them)
  const paint = afterPaint || afterFirstChartPaint
  const whenFree = idle || whenIdle
  try { paint(() => whenFree(() => { removeDeviceFiles(storage === undefined ? _navStorage() : storage) })) } catch { /* the next load */ }
}

/** The app's source, or null while the switch is off (then nothing of the store ever loads, and the packs an earlier
 *  page load downloaded may be removed: _offCleanup). `offReason` / `afterPaint` / `idle` / `storage` / `now`: tests. */
export function deviceSource({ enabled = deviceStoreEnabled, offReason = null, afterPaint = null, idle = null, storage = undefined, now = null } = {}) {
  if (enabled()) return createDeviceSource()
  _offCleanup({ offReason, afterPaint, idle, storage, now })
  return null
}
