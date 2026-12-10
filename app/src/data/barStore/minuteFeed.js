// app/src/data/barStore/minuteFeed.js — the universe minute feed INTO THE REGISTRY (2026-11-23, first slice).
//
// THE PROBLEM. A row a list warmed a minute ago holds the server's answer as of then. A minute boundary later that
// copy is one closed 1m bar behind the clock, `prefetch._behindClock` refuses it, and the switch asks the server
// before it paints: 80-200 ms with the old symbol on screen. No round trip fits a key press, so the copy has to be
// current BEFORE the press.
//
// WHAT THIS DOES. stream-ingest already publishes every symbol's closed 1m bar once a minute (the universe minute
// frame: api/services/minute_frame_publisher.py, served by the edge under /api/hist/live1m). The page reads that one
// file a minute and appends the minute that just closed to every REGULAR-SESSION 1-MINUTE key the registry already
// holds, as the reducer's existing PUSH_FINAL. `_behindClock` reads only the newest bar, so a fed copy is current at
// the next press by construction; nothing in the switch changes.
//
// ⛔ CONTIGUITY, THE ONE RULE THAT MAKES AN APPEND HONEST (strict, owner ruling 2026-11-23): A FRAME NEVER SHOWS A
// COPY MISSING A CLOSED BAR AS IF IT WERE CURRENT. The reducer cannot see a hole made by finals (its live-gap check
// runs only when a LIVE action opens a forming bucket), so the guard lives here, and it is one sentence:
//
//     the walk goes minute by minute from the copy's newest CLOSED row, and STOPS at the first minute the feed
//     holds no bar of this symbol for.
//
// No bar is never read as "the minute was empty": a complete frame without the symbol may be a quiet name, or a
// bar the vendor delivers late (it then rides a later frame as a LATE record, and the walk continues from it). A
// stopped key stays behind the clock exactly as today, the switch asks, and the server's answer (which says what
// that minute was) lets the feed carry on from its tail. Quiet names therefore are NOT kept current by this slice.
// Everything else that must not be appended is the same sentence, because its bars are simply NOT KEPT:
//   - a frame that never arrived here, that the publisher never wrote, or that the decoder refused: no bars;
//   - the own minute of a frame the publisher flagged INCOMPLETE (the vendor socket was down): dropped, though
//     the frame carried it (the consumer reports it as a gap: lib/minuteFrames/consumer.js, the device store's code);
//   - a minute before the key was held (only held symbols are read from a frame), or older than RING_MINUTES;
//   - a minute outside the regular session.
// A FORMING bar the copy holds (the server's partial bar of the minute it answered in) is closed by the feed's own
// bar for that minute, or the walk stops there like at any other minute without one: stepping past it would make
// the reducer close that stale partial bar as if it were complete.
//
// THE SERVER KEEPS THE LAST WORD. A fed row is a push FINAL: it ranks below a REST seal, never enters a sealed span,
// and carries as its revision the EARLIEST instant it can have been observed (the end of its minute; for a LATE or
// REPLACE record the start of the frame's minute). So an answer whose rows were written after that minute closed
// wins over it, an answer built BEFORE the minute closed (a partial bar still in flight) does not replace the closed
// bar with a partial one, and a REPLACE replaces what an earlier frame fed. (The server's `series_rev` is the series'
// LAST WRITE, not the answer's build time: an answer built later can still carry an older one. Its UNSEALED row for
// that minute then waits behind the fed bar, normally the same values from the same vendor bar; its SEALED row, 45 s
// after the minute, always wins. Rail F14b.)
//
// LATE AND REPLACE RECORDS, as the device store applies them: the rollup (lib/minuteFrames/rollup.js) hands every
// record to the sink as the 1m bar of ITS minute, an identical repeat dropped. A record for a minute at or before a
// key's newest closed row is offered to the reducer as a closed row (it replaces a fed row, fills a minute the copy
// lacks outside the sealed spans, and loses to the server's row). Prices are stored at the server's grain
// (deviceStore/price.js), so a fed bar is bit-identical to the row /api/bars answers.
//
// ⭐ 5m-60m: A HELD COPY IS ROLLED FORWARD AT ITS BUCKET'S ROLL, FROM THE SAME KEPT MINUTES (2026-12-09, perf/minute-rollup-roll).
// The rig's misses at a 5m / 15m / 60m roll: a held copy answered from REST was one closed bucket behind at the roll, and
// the switch asked for its tail (prefetch._behindClock, +51..85 ms) although this page already held every minute of the
// bucket that had just closed. A regular 5m, 15m, 30m or session-grid 60m key (ROLL_TFS) is now brought forward by the
// SAME walk, bucket by bucket instead of minute by minute, and the same sentence stops it:
//
//     the walk goes bucket by bucket from the copy's newest CLOSED row, and STOPS at the first bucket ANY minute of which
//     the feed holds no bar of this symbol for.
//
// So a bucket is fed only when EVERY minute of it is a bar a usable frame carried (published, not INCOMPLETE, not
// refused, no gap: the rules above, which decide what is KEPT); a minute with no bar is never read as a minute without
// a trade (a quiet name's bucket stops the walk: the switch asks, as today). A bucket is the key's OWN (reducer bucketOf /
// bucketEnd on the key's grid: 09:30-10:30 ... 15:30-16:00 on the session 60m grid, 12:30-13:00 on a half day), and its
// bar is the SERVER's aggregation of those minutes: open of the first, the highest high, the lowest low, close of the
// last, the volume summed (api/services/bars_live_ingest.bucket_row for 5m, bars_fetch._resample_derived for 15m from
// 5m and 30m / 60m from 15m). Rail: the real publisher's day frames, replayed through this walk, give exactly the bars
// GET /api/bars serves of the same minutes, the real route over a real store filled by the live tier's own ingest
// (minuteFeed.rollup.test.js P1, tests/fixtures/minute_frames/day_<name>.served.json, tests/test_minute_rollup_served.py).
// A bucket's revision is that of its newest minute, a forming bar the copy holds for it is closed by the rolled bar
// (as for 1m), and a LATE or REPLACE record for a minute inside a bucket at or before the copy's newest closed row is
// offered as that whole bucket again, rolled from the kept minutes, so the server's rank decides exactly as for 1m.
// Not rolled: a bucket the walk cannot reach (the first bucket after the open over a copy whose newest closed row is
// from an earlier session: the overnight is never stepped over), the extended 60m key ('60e'), any other timeframe.
// Nothing in the switch changes: `_behindClock` reads the newest closed row, so a rolled copy is current at the press,
// in the switch's own first paint, by construction; a copy that could not be rolled is behind and asks, as today.
//
// ⛔ THE SERVER'S OWN BAR (review of #4424): A COPY IS ROLLED ONLY WHILE ITS NEWEST SERVER BAR IS THE ROLLUP OF THE KEPT
// MINUTES. The server's 5m-60m bar of a bucket is the stream's only when the live tier wrote it from the stream: a new
// socket epoch backfills from the provider's native 5m, a read of a ticker the stream does not cover (or whose proof
// trails) heals today's rows from it, the derived 15m falls back to the provider's own 15m (and 30m / 60m with it), and
// none of that is marked in the answer (no per-bucket provenance: bars_fetch / bars_live_store, traced 2026-12-09).
// A bar rolled over such a series would be corrected by the next answer: a visible one-bar repaint. So, per key:
//
//     the newest closed row the SERVER answered ('rest') must equal, value for value, the rollup of the kept minutes of
//     its bucket; until that is seen (its minutes not kept: answered before the name was read, before the open) or
//     when it differs (a provider bar), the key is not rolled at all. The verdict is kept for that row's values.
//
// And a minute is rolled only at the server's grain: a vendor price finer than PRICE_DP, or a fractional volume, is
// stored by the live tier AS SENT and served so (tests/test_minute_rollup_served.py), while this page holds it rounded:
// a bucket holding one is never rolled (`onGrain`), and the walk stops there. The page's minutes are never the
// provider's: the tail-only consumer reads only the per-minute files, which a repair never rewrites (it rewrites
// today.bin alone, which this page never reads). Left to the next answer: a server event between the agreed bar and
// the rolled bucket (a new epoch mid-bucket); that answer then disagrees, and the key stops rolling.
//
// NOT IN THIS SLICE (each left exactly as it is today):
//   • extended-hours minutes (only regular-session minutes are fed, and nothing is polled outside the regular session);
//   • D keys, the '60e' key and every timeframe outside ROLL_TFS;
//   • the quiet-name stamp (`fedThrough`): a name that did not trade in the newest minute still reads "behind";
//   • a copy the server has not answered in this page's life (a saved, lake or device copy), a copy the store holds
//     for a full re-read, a windowed (replay) key, a key a chart is on (its own stream and requests keep it current);
//   • a key whose newest closed row is from an earlier session (the first minutes after the open, until its answer);
//   • the device store's own copies: untouched (with it ON this reads the worker's download from the cache, below).
//
// COST, ON: one GET a minute per PAGE (the minute file, `immutable` in the browser cache, so a second tab reads the
// first tab's copy), at low priority, only while the app is visible, the regular session is open AND THERE IS
// SOMETHING TO FEED: at least one idle regular 1m (or ROLL_TFS) key is held (a row a list warmed, a chart the member left). No 1m
// chart anywhere, or only the one a chart is on: no request at all. The first such key starts the polls within
// WANT_RECHECK_MS, at the minute then due; the last one gone stops them at the next look (within a minute). Never head.json,
// never today.bin, never a backlog: back from hidden the run starts again at the minute now due, and every key whose
// walk stops at a minute that was missed is simply behind, as today. A member the edge refuses (401/403), or a feed that is not
// there, backs off (BOUNDED: see `_failed`) and nothing surfaces. OFF: this module is never loaded.

import { createMinuteFrameConsumer } from '../../lib/minuteFrames/consumer'
import { MINUTE_APPLIED_CHANNEL, readAppliedSignal } from '../../lib/minuteFrames/applied'
import { isRthBar } from '../../components/chart/barTime'
import { isAppVisible, onDeskHiddenChange } from '../../lib/deskVisibility'
import { cookieKillsChartSpeed } from '../../lib/chartSpeed'
import { inRegularSession } from '../deviceStore/fresh'
import { serverNow } from '../../lib/serverClock'
import { serverPrice } from '../deviceStore/price'
import { ACTION, parseKey } from './types'
import { bucketOf, bucketEnd } from './reducer'
import { createFrameDecoder } from './minuteFrameDecode'

/** The timeframe fed minute by minute. */
export const FEED_TF = '1'
/** The regular keys ROLLED from the same minutes, a closed bucket at a time (the header: 5m-60m). */
export const ROLL_TFS = Object.freeze(['5', '15', '30', '60'])
/** Minutes of each held symbol kept BEFORE the newest frame's own (the ring holds M - RING_MINUTES .. M): every minute of
 *  the longest bucket rolled (60m) at its last minute's frame, and no more. A copy further behind stops at the first
 *  minute dropped: the server's to heal. */
export const RING_MINUTES = Math.max(...ROLL_TFS.map(Number)) - 1
const _FED = new Set([FEED_TF, ...ROLL_TFS])
/** The appends of one frame give the thread back after this much work (a held 1m copy is up to 20,000 rows, and a
 *  list holds a hundred of them). */
export const DRAIN_SLICE_MS = 4
/** When a minute's frame is asked for, after the minute's end (the consumer's own default: the publisher builds it
 *  5 s after the minute ends), plus the consumer's 0-3 s jitter. */
export const POLL_DELAY_MS = 7000
/**
 * ⭐ WITH THE DEVICE STORE ON (`cacheOnly`): THE PAGE NEVER DOWNLOADS A MINUTE FILE, AND READS IT ONCE, WHEN TOLD.
 * The device store's worker downloads each minute file (the same URL, built by the same consumer) 7-10 s after the
 * minute ends, and the edge answers it `private, max-age=86400, immutable`, so the browser's HTTP cache holds it for
 * every tab of the site. The page asks with `cache: 'only-if-cached'` (and the `mode: 'same-origin'` that mode
 * requires): by the Fetch standard such a request is answered from the cache or fails; it cannot reach the network.
 * WHEN: the worker tells every page the moment it has applied a minute it read as its own file
 * (lib/minuteFrames/applied.js, a BroadcastChannel). The page then reads that one file. It keeps NO schedule of its
 * own in this mode: no timer, no polling, so in steady state no look comes too early (each one that did was a failed
 * request in the browser's console). A read that misses all the same (the cache was cleared, DevTools "Disable
 * cache") is looked for ONCE more after CACHE_RETRY_MS, then the minute is given up like any other and the strict walk
 * stops there; two misses pause the feed (the backoff below).
 * If nobody tells (the worker is not downloading: no seed yet, a seed the split guard refuses, the store stopped on
 * this page; a leader tab still on a build without the message; no BroadcastChannel), the page reads nothing and
 * every key is behind exactly as today.
 */
export const CACHE_RETRY_MS = 500
export const CACHE_RETRIES = 1
/** With nothing to feed (no idle regular 1m key held) the feed looks again this often: a registry read, no request. */
export const WANT_RECHECK_MS = 5_000
/** A minute file that is not there yet is asked again this many times (every 2 s), then given up. */
export const TAIL_RETRIES = 3
/** Answers in a row that were not a frame before the feed pauses (one whole minute: the ask and its retries). */
export const FAIL_LIMIT = TAIL_RETRIES + 1
/** The first pause after FAIL_LIMIT failures; each further one doubles, up to MAX_PAUSE_MS. */
export const FAIL_PAUSE_MS = 2 * 60_000
/** The first pause after the edge REFUSED the member (401/403); doubles the same way. */
export const REFUSED_PAUSE_MS = 10 * 60_000
export const MAX_PAUSE_MS = 60 * 60_000

/** Is a closed bar `a` the same bar as `b`, value for value? */
const _same = (a, b) => a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v

const _perfNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * THE APPLIER: the sink of the minute-frame rollup, and the contiguity rule (see the header). Pure but for the
 * registry it feeds.
 * @param {object} o
 * @param {object} o.registry                  the BarStore's registry (`keys`, `peek`, `feed`)
 * @param {(key:string) => boolean} [o.isActive]  is a chart on this key (BarStore `isActive`)? Such a key is not fed.
 * @param {number} [o.sliceMs] / [o.yieldTo] / [o.elapsed]   the time slicing of one frame's appends
 */
export function createMinuteFeeder({
  registry, isActive = () => false,
  sliceMs = DRAIN_SLICE_MS, yieldTo = () => new Promise((r) => setTimeout(r, 0)), elapsed = _perfNow,
} = {}) {
  if (!registry || typeof registry.feed !== 'function') throw new Error('minuteFeed needs a registry with feed()')
  /** sym -> { one, roll, bars: Map<minute, row>, redo: Set<minute> }: one per symbol with a held regular 1m key
   *  (`one`) or ROLL_TFS keys (`roll`). `bars` = the minutes KEPT for it (see the header: what is not kept cannot be
   *  walked). */
  const syms = new Map()
  /** Map<sym, { one, roll }> of the keys held while the frame in hand is applied (read once per frame). */
  let held = null
  /** The records of the frame in hand: [sym, minute, bar] (filed at its frameDone, when its minute is known). */
  let pend = []
  /** The newest minute a gap reported for the frame in hand covers (null: none). */
  let gapTo = null
  /** The minute of the newest frame applied (null: none): how far a walk may go. */
  let through = null
  let stopped = false
  let busy = false
  let dirty = false
  let done = Promise.resolve()
  const stats = { frames: 0, breaks: 0, appended: 0, rolled: 0, corrected: 0, rejected: 0, disagreed: 0 }

  /** The regular 1m and ROLL_TFS keys the registry holds (those `only` accepts, when given), as Map<sym, {one, roll}>. */
  function _heldNow(only = null) {
    const m = new Map()
    for (const key of registry.keys()) {
      if (!_FED.has(key.slice(key.lastIndexOf('_') + 1))) continue   // (a windowed key ends in its `@to=`; parseKey has the last word)
      const p = parseKey(key)
      if (!p || p.window || (only && !only(key))) continue
      let e = m.get(p.sym)
      if (!e) m.set(p.sym, (e = { one: null, roll: [] }))
      if (p.tf === FEED_TF) e.one = key
      else e.roll.push(key)
    }
    return m
  }

  /** Is the closed row at `t` held (looked for from the tail: a fed minute is always near it)? */
  function _hasRow(s, t) {
    const b = s.bars
    let i = b.length - 1
    while (i >= 0 && b[i].t > t) i--
    return i >= 0 && b[i].t === t
  }

  function _offer(key, sym, tf, row, rev = row.rev) {
    return registry.feed(key, {
      type: ACTION.PUSH_FINAL,
      // marked as the feed's: the reducer clears "the newest bar is forming" for THIS final only, never for a live
      // stream's final on a chart's own key (reducer.applyPush)
      fromFeed: true,
      event: { sym, tf, t: row.t, o: row.o, h: row.h, l: row.l, c: row.c, v: row.v, rev },
    })
  }

  /** May the feed touch the copy `s` of `key` at all? Only a copy the SERVER answered in this page's life (`restSeen`:
   *  never a saved copy, the lake's or the device's rows alone), that the store does not itself hold for a full re-read
   *  (`needsFull`: its history or its price basis changed, or it has a hole a delta cannot reach), and that no chart is
   *  on. Everything else is left exactly as it is (see the header). One clause per rule, each proved by its own mutant
   *  (a rule stated twice cannot be): the ONE rule for 1m and rolled keys alike. */
  const _feedable = (s, key) => !!s && s.restSeen && !s.needsFull && s.bars.length > 0 && !isActive(key)

  /** The revision a closed bar `row` is offered with: a FORMING bar is a partial observation of its bucket, whatever
   *  instant it is stamped with; the fed bar is that bucket CLOSED. So the closed bar outranks a forming bar the copy
   *  holds for the same bucket (review of #2639, L1): stamped at or after the fed revision (a late seal, a clock that runs
   *  ahead), the reducer would otherwise close the bucket with the PARTIAL values and rank the fed bar below them. */
  function _revOver(s, row) {
    const dev = s.developing
    return dev && dev.t === row.t && Number.isFinite(dev.rev) && dev.rev >= row.rev ? dev.rev + 1 : row.rev
  }

  /** Did the closed bar at `t` land: a closed row now, with no forming bar left at or before it? Anything else (the
   *  reducer refused it: a sealed span, a foreign identity) ends this key's feed until its next answer. */
  const _landed = (next, t) => !!next && _hasRow(next, t) && !(next.developing && next.developing.t <= t)

  /** Bring every held key of ONE symbol forward, from what the ring and the chain hold now (idempotent: each reads its
   *  copy). The records of this frame (`redo`) are offered to every key, then forgotten. */
  function _feedSym(sym, st) {
    try {
      if (st.one) { try { _feedKey(sym, st, st.one) } catch { /* one key never stops the rest */ } }
      for (const key of st.roll) { try { _rollKey(sym, st, key) } catch { /* one key never stops the rest */ } }
    } finally { st.redo.clear() }
  }

  /** Bring ONE held 1m key forward. */
  function _feedKey(sym, st, key) {
    let s = registry.peek(key)
    if (!_feedable(s, key)) return
    // 1) minutes at or before the newest closed row (a LATE or REPLACE record, or a minute the answer already
    //    carried): offered as closed rows; the reducer's rank decides (a server row and a sealed span always win).
    const lastT = s.bars[s.bars.length - 1].t
    for (const m of st.redo) {
      if (m * 60 > lastT) continue
      const row = st.bars.get(m)
      if (!row) continue
      const next = _offer(key, sym, FEED_TF, row)
      if (next && next !== s) { stats.corrected++; s = next }
    }
    // 2) THE WALK (CONTIGUITY, the header): minute by minute from the newest closed row, and it STOPS at the first
    //    minute no bar is kept for. Never stepped over: no bar cannot prove the minute was empty.
    if (through == null) return
    s = registry.peek(key)
    if (!s || !s.bars.length) return
    for (let m = s.bars[s.bars.length - 1].t / 60 + 1; m <= through; m++) {
      const row = st.bars.get(m)
      if (!row) return
      const next = _offer(key, sym, FEED_TF, row, _revOver(s, row))
      if (!_landed(next, row.t)) { stats.rejected++; return }
      if (next !== s) stats.appended++
      s = next
    }
  }

  /** The closed bar of the bucket [t, end) of `st`'s symbol, as the SERVER aggregates it (the header: 5m-60m), or null
   *  when ANY minute of it is not kept (no bar never proves a minute was empty) or carried a price finer than the
   *  server's grain (the header: THE SERVER'S OWN BAR). Its revision: its newest minute's. */
  function _bucketRow(st, t, end) {
    let row = null
    for (let m = t / 60; m < end / 60; m++) {
      const b = st.bars.get(m)
      if (!b || !b.onGrain) return null
      if (!row) { row = { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, rev: b.rev }; continue }
      if (b.h > row.h) row.h = b.h
      if (b.l < row.l) row.l = b.l
      row.c = b.c
      row.v += b.v
      if (b.rev > row.rev) row.rev = b.rev
    }
    return row
  }

  /** Is the SERVER's newest closed bar of this copy (its newest 'rest' row) the rollup of the kept minutes of its
   *  bucket, value for value (the header: THE SERVER'S OWN BAR)? Unproven (no such row, or a minute of it not kept) is
   *  NO. The verdict is kept per key for that row's values: its minutes leave the ring long before the next roll. */
  function _agrees(st, key, s) {
    let r = null
    for (let i = s.bars.length - 1; i >= 0 && !r; i--) if (s.bars[i].src === 'rest') r = s.bars[i]
    if (!r) return false
    const was = st.agree.get(key)
    if (was && _same(was.row, r)) return was.ok
    const mine = _bucketRow(st, r.t, bucketEnd(r.t, s))
    if (!mine) return false
    const ok = _same(mine, r)
    st.agree.set(key, { row: { t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v }, ok })
    if (!ok) stats.disagreed++
    return ok
  }

  /** Bring ONE held ROLL_TFS key forward, a closed bucket at a time (the header: 5m-60m). */
  function _rollKey(sym, st, key) {
    let s = registry.peek(key)
    if (!_feedable(s, key)) return
    if (!_agrees(st, key, s)) return                                  // the server's bar is not (shown to be) the stream's
    const tf = s.tf
    // 1) a LATE or REPLACE record for a minute inside a bucket at or before the newest closed row: that bucket again,
    //    whole, as a closed row (the reducer's rank decides, as for 1m)
    const lastT = s.bars[s.bars.length - 1].t
    for (const t of new Set([...st.redo].map((m) => bucketOf(m * 60, s)))) {
      if (t > lastT) continue
      const row = _bucketRow(st, t, bucketEnd(t, s))
      if (!row) continue
      const next = _offer(key, sym, tf, row)
      if (next && next !== s) { stats.corrected++; s = next }
    }
    // 2) THE WALK, bucket by bucket from the newest closed row: it STOPS at the first bucket not every minute of which
    //    is kept (the bucket still forming, a minute missed, a quiet minute, the overnight)
    s = registry.peek(key)
    if (!s || !s.bars.length) return
    for (let t = bucketEnd(s.bars[s.bars.length - 1].t, s); ;) {
      const end = bucketEnd(t, s)
      const row = _bucketRow(st, t, end)
      if (!row) return
      const next = _offer(key, sym, tf, row, _revOver(s, row))
      if (!_landed(next, t)) { stats.rejected++; return }
      if (next !== s) stats.rolled++
      s = next
      t = end
    }
  }

  /** Feed every held key, giving the thread back every `sliceMs` (a press that lands meanwhile on a key not reached
   *  yet finds it behind and asks, as today). One pump at a time; a frame that lands during it runs it once more. */
  function _pump() {
    dirty = true
    if (busy) return
    busy = true            // (a flag, not the promise: a pump that never pauses ends before its promise is even stored)
    done = _drain()
  }
  async function _drain() {
    try {
      while (dirty && !stopped) {
        dirty = false
        let t0 = elapsed()
        for (const [sym, st] of [...syms]) {
          if (stopped) return
          if (syms.get(sym) !== st) continue                    // the key left the registry during a pause
          _feedSym(sym, st)
          if (elapsed() - t0 >= sliceMs) { await yieldTo(); t0 = elapsed() }
        }
      }
    } finally { busy = false }
  }

  /** The rollup's sink (lib/minuteFrames/rollup.js header), fed by the consumer one frame at a time. */
  const sink = {
    upsert(sym, tf, bar) {
      if (tf === FEED_TF && bar && Number.isFinite(bar.t)) pend.push([sym, bar.t / 60, bar])
    },
    /** Minutes this page lacks: a missing frame, an INCOMPLETE one, a refused one, a broken link. */
    gap(info) {
      const to = info?.toMinute
      if (Number.isFinite(to)) gapTo = gapTo == null ? to : Math.max(gapTo, to)
      else gapTo = Infinity
    },
    /** A new trading day: nothing of yesterday is contiguous with it. */
    reset() {
      syms.clear(); held = null; pend = []; gapTo = null; through = null
    },
    /** One frame is applied: keep its records (the header says which), bring the held keys forward. */
    frameDone(info) {
      const M = info?.minute
      if (stopped || !Number.isFinite(M)) { pend = []; held = null; gapTo = null; return }
      // this frame's OWN minute is a gap (INCOMPLETE; a refused frame carries nothing): its own bars are not kept
      const unusable = gapTo != null && gapTo >= M
      if (gapTo != null && stats.frames > 0) stats.breaks++     // (diagnostics only: the first frame always follows a gap)
      gapTo = null
      if (!held) held = _heldNow()                              // (a frame with no accepted record never asked)
      for (const [sym, e] of held) {
        const st = syms.get(sym)
        if (st) { st.one = e.one; st.roll = e.roll }
        else syms.set(sym, { one: e.one, roll: e.roll, bars: new Map(), redo: new Set(), agree: new Map() })
      }
      for (const sym of [...syms.keys()]) if (!held.has(sym)) syms.delete(sym)
      held = null
      for (const [sym, minute, bar] of pend) {
        const st = syms.get(sym)
        if (!st) continue
        if (!isRthBar(minute * 60)) continue                    // NOT KEPT: a minute outside the regular session
        if (unusable && minute === M) continue                  // NOT KEPT: the own minute of an INCOMPLETE frame
        const px = [bar.o, bar.h, bar.l, bar.c].map(serverPrice)
        st.bars.set(minute, {
          t: minute * 60, o: px[0], h: px[1], l: px[2], c: px[3], v: bar.v,
          // the vendor's prices were already at the server's grain, and the volume a whole number: the server's stream
          // row of this minute holds exactly these (it stores the stream's price as sent: the header)
          onGrain: px[0] === bar.o && px[1] === bar.h && px[2] === bar.l && px[3] === bar.c && Number.isInteger(bar.v),
          // the earliest instant this bar can have been observed (the header): the end of its own minute, or for a
          // record that rode a LATER frame the start of that frame's minute
          rev: Math.max(minute + 1, M) * 60_000,
        })
        st.redo.add(minute)
      }
      pend = []
      through = M
      const floor = M - RING_MINUTES                            // NOT KEPT: anything older than RING_MINUTES
      for (const st of syms.values()) for (const k of st.bars.keys()) if (k < floor) st.bars.delete(k)
      stats.frames++
      _pump()
    },
  }

  return {
    sink,
    /** The rollup's `accept`: only the symbols of held regular 1m / ROLL_TFS keys cost anything (a frame is 8,500 records). */
    accept(sym) {
      if (!held) held = _heldNow()
      return held.has(sym)
    },
    /** Is there anything to feed: a regular 1m / ROLL_TFS key that is held and that no chart is on? (The page's gate asks before
     *  every poll: with none, a frame would be downloaded for nothing.) */
    wanted: () => _heldNow((key) => !isActive(key)).size > 0,
    /** The symbols of every held key fed (what a frame is cut down to before it is applied: minuteFrameDecode.js). */
    heldSymbols: () => [..._heldNow().keys()],
    /** Resolves when the appends of every frame applied so far are done (tests). */
    settled: () => done,
    stop() { stopped = true; syms.clear(); pend = []; held = null },
    stats: () => ({ ...stats, symbols: syms.size, through }),
  }
}

function _killedNow() {
  try { return typeof document !== 'undefined' && cookieKillsChartSpeed(document.cookie) } catch { return false }
}

/** Call `cb` when the app may have become visible (the tab, or the desktop desk). Returns the unsubscribe. */
function _onVisible(cb) {
  let offDesk = null
  try { offDesk = onDeskHiddenChange(() => cb()) } catch { /* none */ }
  try { if (typeof document !== 'undefined') document.addEventListener('visibilitychange', cb) } catch { /* none */ }
  return () => {
    try { offDesk?.() } catch { /* gone */ }
    try { if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', cb) } catch { /* none */ }
  }
}

/**
 * THE PAGE'S FEED: the shared minute-frame consumer in its tail-only mode, feeding the applier above, behind the gate
 * that decides whether a poll may go at all (see the header: COST).
 * @param {object} o
 * @param {object} o.store              the BarStore (`registry`, `isActive`)
 * @param {Function} [o.fetchImpl]      fetch(url, init)
 * @param {Function} [o.now]            ms clock: the SERVER'S (lib/serverClock.serverNow), so the minute it asks for is
 *                                      the one the server has published, and the session is the server's
 * @param {Function} [o.visible]        is the app visible (lib/deskVisibility.isAppVisible)?
 * @param {Function} [o.killed]         has the server killed the chart speed switches NOW (a fresh cookie read)?
 * @param {Function} [o.inSession]      is the regular session open at `ms` (deviceStore/fresh.inRegularSession)?
 * @param {Function} [o.onVisible]      (cb) => unsubscribe: when the app may have become visible
 * @param {boolean} [o.cacheOnly]       the device store is on: read the browser's copy only, never the network, and
 *                                      only when the device store's worker says a minute is there (above)
 * @param {Function} [o.makeChannel]    (name) => BroadcastChannel-like | null (cacheOnly: where the worker tells)
 * @param {Function} [o.setTimer] / [o.clearTimer]   cacheOnly: the one retry after a miss
 * @param {object} [o.decoder]          how a minute file is decoded: off the main thread, cut down to the held symbols
 *                                      (minuteFrameDecode.createFrameDecoder, the default)
 * @param {object} [o.consumerOpts] / [o.feederOpts]   tests
 */
export function createPageMinuteFeed({
  store, fetchImpl = (...a) => fetch(...a), now = serverNow, visible = isAppVisible, killed = _killedNow,
  inSession = inRegularSession, onVisible = _onVisible, cacheOnly = false, consumerOpts = {}, feederOpts = {},
  makeChannel = (name) => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null),
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h), decoder = null,
} = {}) {
  let dec = decoder
  const feeder = createMinuteFeeder({
    registry: store.registry, isActive: (key) => !!store.isActive?.(key), ...feederOpts,
  })
  const pollDelayMs = consumerOpts.pollDelayMs ?? POLL_DELAY_MS
  const retries = cacheOnly ? CACHE_RETRIES : TAIL_RETRIES
  /** Answers in a row that were not a frame before the feed pauses: one whole minute of asking (the ask and its retries). */
  const failLimit = retries + 1
  /** The backoff: answers in a row that were not a frame, pauses in a row, and until when the feed is paused. */
  const back = { fails: 0, pauses: 0, until: 0 }
  const st = { requests: 0, answered: 0, refused: 0, stopped: null, waiting: false, told: 0 }
  let consumer = null
  let offVisible = null
  let channel = null         // cacheOnly: where the device store's worker tells (lib/minuteFrames/applied.js)
  let retryTimer = null      // cacheOnly: the one look after a miss
  let reading = Promise.resolve()

  /**
   * ⛔ BOUNDED, AND QUIET. An answer that is not a frame (the minute is not out, the edge is down, the network failed)
   * counts; FAIL_LIMIT in a row (one whole minute of asking) pause the feed for FAIL_PAUSE_MS, then twice that, up to
   * MAX_PAUSE_MS. A REFUSAL (401/403: the member is not entitled, or the edge cookie is gone) pauses at once, for
   * REFUSED_PAUSE_MS, doubling the same way: at most a handful of requests a session, and nothing is shown. While
   * paused every key is behind exactly as today. One frame clears it all.
   */
  function _failed(refused) {
    back.fails++
    if (!refused && back.fails < failLimit) return
    back.fails = 0
    back.pauses++
    back.until = now() + Math.min(MAX_PAUSE_MS, (refused ? REFUSED_PAUSE_MS : FAIL_PAUSE_MS) * 2 ** (back.pauses - 1))
  }

  async function watchedFetch(url, init) {
    st.requests++
    let r
    // ⛔ cacheOnly: the browser may answer this from its HTTP cache or not at all (see CACHE_RETRY_MS)
    const req = cacheOnly ? { ...init, cache: 'only-if-cached', mode: 'same-origin' } : init
    try { r = await fetchImpl(url, req) } catch (e) { _failed(false); throw e }
    if (r.ok) { st.answered++; back.fails = 0; back.pauses = 0; back.until = 0 }
    else if (r.status === 401 || r.status === 403) { st.refused++; _failed(true) }
    else _failed(false)
    return r
  }

  /** cacheOnly: read ONE minute file from the cache; after a miss, once more, then the minute is given up. */
  function _read(sig, left) {
    reading = consumer.askMinute(sig.day, sig.seq).then((r) => r?.current === true, () => false).then((got) => {
      if (got || left <= 0 || st.stopped) return
      retryTimer = setTimer(() => { retryTimer = null; if (!st.stopped) _read(sig, left - 1) }, CACHE_RETRY_MS)
    })
  }

  /** cacheOnly: the device store's worker says a minute file is in the cache. Read it, if a poll may go now; a minute
   *  told while it may not (hidden, outside the session, paused, nothing to feed) is skipped, and the walk stops there. */
  function _told(msg) {
    const sig = readAppliedSignal(msg)
    if (!sig || !consumer) return
    st.told++
    let ok = false
    try { ok = api.gate(sig.minute * 60_000) } catch { ok = false }   // the gate fails closed here too
    if (!ok) return
    if (retryTimer != null) { clearTimer(retryTimer); retryTimer = null }   // a newer minute: the older one is given up
    _read(sig, CACHE_RETRIES)
  }

  const api = {
    feeder,
    /** May a poll go now? The consumer asks before every step (its `isVisible`); false = look again later: when the
     *  next minute file is due (hidden, outside the session, paused: so the first poll after it is never a minute
     *  late), or after WANT_RECHECK_MS when the only reason is that there is nothing to feed yet. A throw from
     *  anything it reads counts as "no" (the consumer's tail mode fails closed). */
    gate(minuteMs = null) {
      st.waiting = false
      if (st.stopped) return false
      if (killed()) { api.stop('killed'); return false }        // the server's kill, on a page left open: for good
      const t = now()
      if (t < back.until) return false
      if (!visible()) return false
      // regular session only: the minute now due (it ended `pollDelayMs` ago), or the minute the caller names (the
      // one the device store's worker just told of), must be a regular-session minute
      if (!inSession(minuteMs ?? t - pollDelayMs - 60_000)) return false
      // ...and only while there is something to feed (the header: COST). Last, so `waiting` means exactly that.
      if (!feeder.wanted()) { st.waiting = true; return false }
      return true
    },
    start() {
      if (consumer || st.stopped) return
      consumer = createMinuteFrameConsumer({
        sink: feeder.sink, fetchImpl: watchedFetch, now, isVisible: api.gate,
        tailOnly: true, tailRetries: retries, pollDelayMs,
        recheckMs: () => (st.waiting ? WANT_RECHECK_MS : null),
        rollup: { tfs: [FEED_TF], accept: feeder.accept },
        // ⭐ (#4424) decoded OFF the main thread and cut down to the held symbols (minuteFrameDecode.js: measured there)
        decode: (u8) => { if (!dec) dec = createFrameDecoder(); return dec.decode(u8, feeder.heldSymbols()) },
        ...consumerOpts,
      })
      if (cacheOnly) {
        // TOLD when to read (the device store's worker): the consumer is never started, so it keeps no schedule
        try { channel = makeChannel(MINUTE_APPLIED_CHANNEL) } catch { channel = null }
        if (channel) channel.onmessage = (e) => _told(e?.data)
        return
      }
      offVisible = onVisible(() => { if (!st.stopped && visible()) consumer?.wake() })
      consumer.start()
    },
    stop(reason = 'stopped') {
      if (st.stopped) return
      st.stopped = reason
      try { consumer?.stop() } catch { /* ignore */ }
      try { offVisible?.() } catch { /* ignore */ }
      offVisible = null
      if (retryTimer != null) { try { clearTimer(retryTimer) } catch { /* ignore */ } retryTimer = null }
      try { if (channel) { channel.onmessage = null; channel.close() } } catch { /* ignore */ }
      channel = null
      try { dec?.stop() } catch { /* ignore */ }
      feeder.stop()
    },
    /** cacheOnly: resolves when the read a message started has settled (tests). */
    settledRead: () => reading,
    running: () => !!consumer && !st.stopped,
    /** Numbers only (a measurement harness reads them: window.__uctMinuteFeed.status()). */
    status: () => {
      const c = consumer?.status?.()
      return {
        running: !!consumer && !st.stopped, stopped: st.stopped, cacheOnly, requests: st.requests, answered: st.answered,
        told: st.told, listening: !!channel,
        refused: st.refused, pausedUntil: back.until, pauses: back.pauses, waiting: st.waiting,
        lastSeq: c?.lastSeq ?? null, lastAppliedAt: c?.lastAppliedAt ?? 0, bytes: c?.bytes ?? 0, ...feeder.stats(), decode: dec?.stats?.() ?? null,
      }
    },
  }
  return api
}
