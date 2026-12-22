// app/src/lib/minuteFrames/rollup.js — rolls the universe's closed 1m bars into every timeframe
// a chart shows, with the SAME bucketing the charts and the server use, and hands each changed
// bar to a pluggable sink (the device store's append API, later; `createMemorySink` today).
//
// THE BUCKETS ARE NOT RE-ENCODED HERE. They come from the chart's own helpers:
//   1, 5, 15, 30   barTime.bucketStartUnix (a floor; identical on both 60m grids)
//   60             the SESSION grid (09:30, 10:30 ... 15:30 half bar; the 09:00 pre-market stub
//                  ends at 09:30; half-day aware): bucketStartUnix / liveBuckets.bucketEndUnix
//                  with grid 'session' == server bar_rollup.tv_bucket_bounds(t, '60', 'rth')
//   60e            the CLOCK grid (04:00 ... 19:00) == tv_bucket_bounds(t, '60', 'eth'); the
//                  store's cache key for the extended view (barTime.seriesCacheTf)
//   D              the ET date (store `t` = barStore/types.dateLabelToUnix of the label). Open,
//                  high, low and close from REGULAR-SESSION minutes only (barTime.isRthBar, the
//                  TradingView daily candle the charts draw; liveFeed.foldMinute uses the same
//                  rule); volume per `dailyVolume` (below).
// tests/fixtures/minute_frames/rollup_day.json holds the SERVER's buckets for sample days
// (written by tests/test_minute_frames.py from bar_rollup) and rollup.test.js must match it.
//
// EXACT, OR SAID SO. A minute is merged into its bucket exactly (open from its earliest minute,
// close from its latest, high/low max/min, volume summed), late minutes included. A REPLACE
// (the vendor corrected a minute already applied) is exact when the old minute is still held
// (`recentMinutes`) and was not the bucket's only high or low; otherwise the bucket is reported
// to the sink as STALE (its value can no longer be vouched for). Minutes the device never got
// (a gap, an incomplete frame) mark every bucket that spans them PARTIAL.
//
// SINK (all methods but `upsert` optional):
//   upsert(sym, tf, bar, final)  bar = { t, o, h, l, c, v, partial? }  t = unix seconds of the
//                                bucket start (D: UTC midnight of the ET date, as the store keys
//                                D); final = the bucket is closed. Same (sym, tf, t) = replace.
//   stale(sym, tf, t)            the rollup can no longer vouch for that bucket
//   gap(info)                    { day, fromMinute, toMinute, reason }: minutes this device lacks
//   proven(sym, ranges)          (2026-12-21) the publisher PROVED `sym`'s minutes in `ranges` ([[from, to]], unix
//                                minutes inside a gap): its rows for them were applied (`applyProven`), so its
//                                buckets there are whole again (deviceStore/live.js rebuilds the ones no longer held)
//   reset({ day })               a new trading day starts (the consumer calls it)
//
// ⭐ A HOLE PROVEN SYMBOL BY SYMBOL (2026-12-21; api/services/minute_frame_publisher.py "...AND PUBLISHES IT AS IT
// PROVES IT"). The publisher's repair patches a NEVER-PUBLISHED minute one batch of symbols at a time: their vendor rows
// (or none: proven quiet). `applyProven` merges those rows exactly as a late minute (the buckets still held), and from
// then on a bucket of that symbol is partial only for a gap NOT proven for it. Regular-session timeframes only (1 5 15
// 30 60): D and the 60e clock grid stay partial until the whole repair (their volume and extended minutes are not in
// a patch), and every other symbol keeps the gap.

//
// ⭐ THE REPLAY IS LAZY (2026-12-21; consumer.js `lazyReplay`). Rolled one row at a time, a day file at 14:30 ET (~1.5 M
// rows of ~12k symbols, ~6 upserts a row) held the worker ~19 s. After `lazy()` a row is QUEUED by symbol (the `accept`
// check once per queue), and a gap among them is queued as a marker in every queue (a symbol with nothing queued is
// marked at once, as before). A symbol's queue is applied when it is asked for (`ensure`: the reader's spelling, any
// case, '.' or '-'), proven (`applyProven`), or drained (`drain`; empty, rows apply as they come again). Applied, its
// rows go in the order they came, each gap marker where it fell (the buckets a row opens see only the gaps marked before
// it), and the buckets the frames' ends closed since are closed (final): a symbol's state depends on its own rows, the
// gaps and the frame ends alone, so it is exactly what one frame at a time made. `advanceTo` closes no bucket of a
// symbol with rows queued (they come first). While a queue is applied each bucket's upsert is held back and handed over
// once, its newest state (when the bucket is let go of, before a gap marker, at the end): the sink keeps the newest bar
// of a (sym, tf, t) and any partial flag, so it holds what it would have.
//
// ⭐ ...AND A SYMBOL'S DAY CAN ARRIVE AFTER ITS NEWEST MINUTES (2026-12-21; consumer.js "THE DAY SNAPSHOT"). A device
// that reads the day as a snapshot has the frames' chain at once and each symbol's rows only when its SHARD lands.
// `hold(fn)`: while `fn(sym)` says a symbol's earlier rows are still to come, nothing of it is applied: its rows queue
// (lazy stays on), `ensure` REFUSES it (throws `{ loading: true }`: the reader must not see a day without its morning),
// `drain` passes it by, and a proof (`applyProven`) is not taken. `preload(sym, rows, g)` then puts those earlier rows
// (the queue's own layout, the gaps `0..g-1` already marked among them) AHEAD of what queued meanwhile, with the gaps
// marked since in between, so the symbol's queue reads exactly as if every frame had been applied in order.

import { bucketStartUnix, isRthBar, etDateLabel, etMinuteOfDay } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { KIND_REPLACE } from './codec'

export const ROLLUP_TFS = Object.freeze(['1', '5', '15', '30', '60', '60e', 'D'])
/** The timeframes a symbol's proven hole makes whole again (see the header): the regular-session grids. */
export const PROVABLE_TFS = Object.freeze(['1', '5', '15', '30', '60'])
const _PROVABLE = new Set(PROVABLE_TFS)
const SESSION_END_MIN = 20 * 60
/** LAZY: a queued row's first number when it marks a gap (a unix minute is never negative). */
const GAP_ROW = -1

/** Is unix minute `m` inside one of `ranges` ([[from, to]])? */
const inRanges = (ranges, m) => !!ranges && ranges.some(([a, b]) => m >= a && m <= b)
/** Sorted minutes -> [[from, to]] runs. */
function runsOf(minutes) {
  const out = []
  for (const m of minutes) { const last = out[out.length - 1]; if (last && m === last[1] + 1) last[1] = m; else out.push([m, m]) }
  return out
}

function dateLabelToUnix(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 1000
}

/** [start, end) unix seconds of the `tf` bucket holding the minute that starts at `t`. D: the
 *  ET date's store key and the end of that date's 04:00-20:00 session. */
export function bucketOf(t, tf) {
  if (tf === '1') return [t, t + 60]
  // ⭐ (2026-12-21, the catch-up's replay) a frame's rows all share ONE minute, so every symbol asks the same (t, tf): the
  // last answer per timeframe is kept (frozen: every caller only reads it). D's ET date went through Intl per row.
  const memo = _BUCKET_MEMO[tf]
  if (memo && memo.t === t) return memo.r
  const r = Object.freeze(_bucketOf(t, tf))
  if (memo) { memo.t = t; memo.r = r } else _BUCKET_MEMO[tf] = { t, r }
  return r
}
const _BUCKET_MEMO = Object.create(null)
const _D_BY_HOUR = new Map()

function _bucketOf(t, tf) {
  if (tf === '60' || tf === '60e') {
    const grid = tf === '60' ? 'session' : 'clock'
    return [bucketStartUnix(t, 60, { grid }), bucketEndUnix(t, 60, { grid })]
  }
  if (tf === 'D') {
    // The session end (20:00 ET) of t's ET date. Wall-clock arithmetic is exact here: no US
    // session minute (04:00-20:00) shares a day with a DST switch's hour (02:00).
    // (2026-12-21) The same for every second of one UTC hour (ET is a whole number of hours from UTC, so the hour's ET
    // date and its wall-clock offset are one): kept by the hour, as a lazy replay walks one symbol's day at a time.
    const hour = Math.floor(t / 3600)
    let r = _D_BY_HOUR.get(hour)
    if (!r) {
      if (_D_BY_HOUR.size >= 4096) _D_BY_HOUR.clear()
      r = Object.freeze([dateLabelToUnix(etDateLabel(t)), t - etMinuteOfDay(t) * 60 - (t % 60) + SESSION_END_MIN * 60])
      _D_BY_HOUR.set(hour, r)
    }
    return r
  }
  const n = Number(tf)
  const start = bucketStartUnix(t, n)
  return [start, start + n * 60]
}

function newAgg(t, end) {
  return { t, end, o: NaN, h: -Infinity, l: Infinity, c: NaN, v: 0, first: Infinity, last: -Infinity,
    final: false, partial: false, stale: false, held: null }
}

/**
 * @param {object} opts
 * @param {object} opts.sink                see the header
 * @param {string[]} [opts.tfs]             timeframes to keep (default ROLLUP_TFS)
 * @param {'auto'|'av'|'all'|'rth'} [opts.dailyVolume]  D volume: the vendor's accumulated day
 *        volume when frames carry it ('av'), the sum of every 04:00-20:00 minute ('all': what
 *        the vendor's daily bar counts), or regular-session minutes only ('rth'). 'auto' = av
 *        when present, else all.
 * @param {number} [opts.recentMinutes]     minutes of each symbol kept to settle corrections
 * @param {(sym:string) => boolean} [opts.accept]  symbols to roll up (default: every one). A symbol it
 *        refuses holds no state at all here, and reaches the sink not at all: the device store
 *        keeps only the symbols its seed holds, so the other several thousand cost nothing.
 * @param {Object<string, (sym:string) => boolean>} [opts.only]  a timeframe kept for some symbols alone: tf -> is `sym` one
 *        (asked once per symbol, at its first minute)
 */
export function createMinuteRollup({ sink, tfs = ROLLUP_TFS, dailyVolume = 'auto', recentMinutes = 15, accept = null, only = null } = {}) {
  if (!sink || typeof sink.upsert !== 'function') throw new Error('rollup needs a sink with upsert()')
  const higher = tfs.filter((tf) => tf !== '1')
  const emit1 = tfs.includes('1')
  const tfsOf = (sym) => (only ? higher.filter((tf) => !only[tf] || only[tf](sym)) : higher)
  /** sym -> { recent: Map<minute, [o,h,l,c,v,av]>, b: { tf: { cur, prev } } } */
  const syms = new Map()
  /** tf -> Map<end, Set<sym>> of open (not final) current buckets */
  const open = new Map(higher.map((tf) => [tf, new Map()]))
  /** [fromMinute, toMinute] ranges this device lacks, for the current day */
  let gaps = []
  /** sym -> [[fromMinute, toMinute]] of gap minutes PROVEN for it (applyProven; see the header) */
  const provenBy = new Map()
  const stats = { minutes: 0, repeats: 0, replaced: 0, late: 0, stale: 0, closed: 0, proven: 0 }
  /** LAZY (see the header): on, every row is queued by symbol (sym -> { rows: flat [minute, kind, o, h, l, c, v, av]
   *  and GAP_ROW markers, g0: the gaps marked before its first row }), and applied when the symbol is asked for (`ensure`)
   *  or drained. `queuedBy`: the queued symbols by their upper-case spelling. `boundary`: the newest frame end closed. */
  let lazy = false
  const queues = new Map()
  const queuedBy = new Map()
  let boundary = -Infinity
  /** HELD (see the header): `held(sym)` true = its earlier rows are still to come (`preload`). Null: nothing is. */
  let held = null
  const isHeld = (sym) => held !== null && held(sym) === true

  /** LAZY (see the header): a symbol's queue being applied sees only the gaps marked before its row (null: every gap). */
  let gapsSeen = null
  const gapsNow = () => (gapsSeen == null || gapsSeen >= gaps.length ? gaps : gaps.slice(0, gapsSeen))
  const gapOverlaps = (start, end) => gapsNow().some(([a, b]) => a * 60 < end && (b + 1) * 60 > start)
  /** Does a gap NOT proven for `sym` touch [start, end) of `tf`? (Every gap for a timeframe no patch makes whole.) */
  function gapOverlapsFor(sym, tf, start, end) {
    const mine = _PROVABLE.has(tf) ? provenBy.get(sym) : null
    if (!mine) return gapOverlaps(start, end)
    for (const [a, b] of gapsNow()) {
      const lo = Math.max(a, start / 60), hi = Math.min(b, end / 60 - 1)
      for (let m = lo; m <= hi; m++) if (!inRanges(mine, m)) return true
    }
    return false
  }

  function stateOf(sym) {
    let s = syms.get(sym)
    if (!s) { s = { recent: new Map(), b: {}, tfs: tfsOf(sym) }; syms.set(sym, s) }
    return s
  }

  /** LAZY (see the header): while one symbol's queue is applied, the buckets whose upsert is held back, each once (its
   *  `held`: [sym, tf]). Null: every upsert goes at once. */
  let heldBack = null

  function emit(sym, tf, a) {
    if (heldBack) { if (!a.held) { a.held = [sym, tf]; heldBack.add(a) } return }
    _emitNow(sym, tf, a)
  }

  /** A held-back bucket's upsert, now (its newest state: see the header). */
  function _release(a) {
    const [sym, tf] = a.held
    a.held = null
    heldBack.delete(a)
    _emitNow(sym, tf, a)
  }

  /** Every held-back upsert, now. */
  function _releaseAll() {
    if (!heldBack) return
    for (const a of [...heldBack]) _release(a)
  }

  function _emitNow(sym, tf, a) {
    if (tf === 'D' && !Number.isFinite(a.o)) return          // no regular-session minute yet
    const bar = { t: a.t, o: a.o, h: a.h, l: a.l, c: a.c, v: a.v }
    if (a.partial) bar.partial = true
    sink.upsert(sym, tf, bar, a.final)
  }

  function markOpen(tf, sym, a) {
    const m = open.get(tf)
    let set = m.get(a.end)
    if (!set) { set = new Set(); m.set(a.end, set) }
    set.add(sym)
  }

  function unmarkOpen(tf, sym, a) {
    const set = open.get(tf).get(a.end)
    if (set) { set.delete(sym); if (!set.size) open.get(tf).delete(a.end) }
  }

  /** The bucket aggregate for (sym, tf) holding minute-start `t`, creating it when it is newer
   *  than the current one. Null when it is older than the two held (too late to merge). */
  function aggFor(sym, s, tf, t) {
    const bk = bucketOf(t, tf), start = bk[0], end = bk[1]
    let slot = s.b[tf]
    if (!slot) { slot = { cur: null, prev: null }; s.b[tf] = slot }
    if (slot.cur && slot.cur.t === start) return slot.cur
    if (slot.prev && slot.prev.t === start) return slot.prev
    if (!slot.cur || start > slot.cur.t) {
      if (slot.cur && !slot.cur.final) {                     // a newer bucket began: this one is done
        slot.cur.final = true
        unmarkOpen(tf, sym, slot.cur)
        emit(sym, tf, slot.cur)
        stats.closed++
      }
      if (slot.prev && slot.prev.held) _release(slot.prev)   // (lazy) a bucket let go of is never merged again
      slot.prev = slot.cur
      slot.cur = newAgg(start, end)
      if (gapOverlapsFor(sym, tf, start, end)) slot.cur.partial = true
      markOpen(tf, sym, slot.cur)
      return slot.cur
    }
    return null
  }

  /** How a minute's volume reaches a bucket: 'sum' (every intraday tf), or for D one of
   *  'av' | 'all' | 'rth' (see dailyVolume). */
  function volMode(tf, av) {
    if (tf !== 'D') return 'sum'
    if (dailyVolume !== 'auto') return dailyVolume
    return av != null && Number.isFinite(av) ? 'av' : 'all'
  }

  function mergeNew(sym, s, tf, minute, row) {
    const t = minute * 60
    const a = aggFor(sym, s, tf, t)
    if (!a) { stats.stale++; sink.stale?.(sym, tf, bucketOf(t, tf)[0]); return }
    const [o, h, l, c, v, av] = row
    if (tf !== 'D' || isRthBar(t)) {
      if (minute < a.first) { a.first = minute; a.o = o }
      if (minute > a.last) { a.last = minute; a.c = c }
      if (h > a.h) a.h = h
      if (l < a.l) a.l = l
    }
    const mode = volMode(tf, av)
    if (mode === 'av') { if (av > a.v) a.v = av }
    else if (mode !== 'rth' || isRthBar(t)) a.v += v
    emit(sym, tf, a)
  }

  function mergeReplace(sym, s, tf, minute, row, old) {
    const t = minute * 60
    const [start] = bucketOf(t, tf)
    const slot = s.b[tf]
    const a = slot && ((slot.cur && slot.cur.t === start) ? slot.cur : (slot.prev && slot.prev.t === start) ? slot.prev : null)
    if (!a) { stats.stale++; sink.stale?.(sym, tf, start); return }
    const [o, h, l, c, v, av] = row
    let exact = true
    if (tf !== 'D' || isRthBar(t)) {
      if (h >= a.h) a.h = h
      else if (old[1] >= a.h) exact = false                      // the old minute may have been the high
      if (l <= a.l) a.l = l
      else if (old[2] <= a.l) exact = false
      if (minute === a.first) a.o = o
      if (minute === a.last) a.c = c
    }
    const mode = volMode(tf, av)
    if (mode === 'av') { if (av > a.v) a.v = av }
    else if (mode !== 'rth' || isRthBar(t)) a.v += v - old[4]
    if (!exact) {
      a.stale = true
      stats.stale++
      sink.stale?.(sym, tf, a.t)
    }
    emit(sym, tf, a)
  }

  /** A new queue for `sym` (lazy): `g0` gaps are marked before its first row. */
  function _newQueue(sym, g0) {
    // (its timeframes as its first minute settles them, as one frame at a time does: stateOf)
    const q = { rows: [], g0, tfs: syms.has(sym) ? null : tfsOf(sym) }
    queues.set(sym, q)
    const k = String(sym).toUpperCase()
    const list = queuedBy.get(k)
    if (list) list.push(sym); else queuedBy.set(k, [sym])
    return q
  }

  /** One closed minute of one symbol. `kind` = the frame block's (codec KIND_*). LAZY (see the header): queued. */
  function applyMinute(sym, minute, o, h, l, c, v, av = null, kind = 0) {
    if (lazy) {
      let q = queues.get(sym)
      if (!q) {
        if (accept && !accept(sym)) return
        q = _newQueue(sym, gaps.length)
      }
      q.rows.push(minute, kind, o, h, l, c, v, av == null ? NaN : av)
      return
    }
    if (accept && !accept(sym)) return
    _apply(sym, minute, o, h, l, c, v, av, kind)
  }

  function _apply(sym, minute, o, h, l, c, v, av, kind) {
    const s = stateOf(sym)
    const row = [o, h, l, c, v, av]
    const old = s.recent.get(minute)
    if (old) {
      if (old[0] === o && old[1] === h && old[2] === l && old[3] === c && old[4] === v) { stats.repeats++; return }
      stats.replaced++
      s.recent.set(minute, row)
      if (emit1) sink.upsert(sym, '1', { t: minute * 60, o, h, l, c, v }, true)
      for (const tf of s.tfs) mergeReplace(sym, s, tf, minute, row, old)
      return
    }
    if (kind === KIND_REPLACE) {
      // A correction of a minute this device no longer holds (or never applied): the 1m bar is
      // exact, the buckets around it cannot be vouched for.
      stats.replaced++
      if (emit1) sink.upsert(sym, '1', { t: minute * 60, o, h, l, c, v }, true)
      for (const tf of s.tfs) { stats.stale++; sink.stale?.(sym, tf, bucketOf(minute * 60, tf)[0]) }
      return
    }
    stats.minutes++
    if (s.newest != null && minute < s.newest) stats.late++
    s.recent.set(minute, row)
    if (s.newest == null || minute > s.newest) s.newest = minute
    if (s.recent.size > recentMinutes) {
      const floor = s.newest - recentMinutes
      for (const k of s.recent.keys()) if (k <= floor) s.recent.delete(k)
    }
    if (emit1) sink.upsert(sym, '1', { t: minute * 60, o, h, l, c, v }, true)
    for (const tf of s.tfs) mergeNew(sym, s, tf, minute, row)
  }

  /** Apply every record of a decoded frame (codec.decodeFrame), then close what its minute ended. */
  function applyFrame(f) {
    for (const blk of f.blocks) {
      for (let r = blk.start; r < blk.end; r++) {
        const av = f.av ? f.av[r] : null
        applyMinute(f.symbols[f.sym[r]], blk.minute, f.o[r], f.h[r], f.l[r], f.c[r], f.v[r],
          av != null && !Number.isNaN(av) ? av : null, blk.kind)
      }
    }
    advanceTo((f.minute + 1) * 60)
  }

  /** Close (emit final) every open bucket that ends at or before unix second `at`. (LAZY: not one of a symbol with rows
   *  still queued: they come before this close, so its queue is applied first and closes it: _drainOne.) */
  function advanceTo(at) {
    if (at > boundary) boundary = at
    for (const tf of higher) {
      const m = open.get(tf)
      for (const end of [...m.keys()]) {
        if (end > at) continue
        const set = m.get(end)
        for (const sym of set) {
          if (queues.has(sym)) continue
          const slot = syms.get(sym)?.b[tf]
          const a = slot?.cur
          if (a && a.end === end && !a.final) { a.final = true; emit(sym, tf, a); stats.closed++ }
          set.delete(sym)
        }
        if (!set.size) m.delete(end)
      }
    }
  }

  /** ⭐ A HOLE PROVEN FOR ONE SYMBOL (see the header): the publisher's patch proved `sym`'s minutes in `ranges`, and
   *  `rows` ([[minute, o, h, l, c, v]]) are its vendor bars in them (a proven minute with no row: it did not trade).
   *  Only minutes inside a gap held here and not proven for it yet are taken (applying a patch twice changes nothing).
   *  `olds` (Map minute -> [o, h, l, c, v]): rows this device applied for those minutes from an EARLY file before the
   *  hole (consumer.js): a patch row REPLACES one exactly as a correction does; a minute the early file gave a bar and
   *  the patch gives none cannot be taken back here, so then NOTHING is taken for `sym` (its hole stays; the whole repair
   *  re-syncs it). Returns how many minutes were proven. */
  function applyProven(sym, rows, ranges, olds = null) {
    if (accept && !accept(sym)) return 0
    if (isHeld(sym)) return 0          // (held) its day is not all here: the proof is asked again once it is
    _drainOne(sym)                     // (lazy) its queued rows first: the proof is of the state they make
    const mine = provenBy.get(sym) || []
    const fresh = []
    for (const [a, b] of ranges || []) {
      for (let m = a; m <= b; m++) if (inRanges(gaps, m) && !inRanges(mine, m) && !fresh.includes(m)) fresh.push(m)
    }
    if (!fresh.length) return 0
    fresh.sort((x, y) => x - y)
    const got = new Map()
    for (const r of rows || []) if (fresh.includes(r[0])) got.set(r[0], r.slice(1, 6))
    const held = syms.get(sym)
    for (const m of fresh) if (((olds && olds.has(m)) || (held && held.recent.has(m))) && !got.has(m)) return 0
    provenBy.set(sym, [...mine, ...runsOf(fresh)])
    const s = stateOf(sym)
    for (const m of fresh) {
      const row = got.get(m)
      if (!row) continue
      const [o, h, l, c, v] = row
      const old = (olds && olds.get(m)) || s.recent.get(m) || null
      if (s.recent.has(m) || (s.newest != null && m > s.newest - recentMinutes)) s.recent.set(m, [o, h, l, c, v, null])
      if (s.newest == null || m > s.newest) s.newest = m
      if (emit1) sink.upsert(sym, '1', { t: m * 60, o, h, l, c, v }, true)
      for (const tf of s.tfs) if (_PROVABLE.has(tf)) mergeProven(sym, s, tf, m, [o, h, l, c, v, null], old)
    }
    // its held buckets are whole now unless another gap, not proven for it, touches them
    for (const tf of s.tfs) {
      if (!_PROVABLE.has(tf)) continue
      const slot = s.b[tf]
      for (const a of [slot?.cur, slot?.prev]) {
        if (a && a.partial && !gapOverlapsFor(sym, tf, a.t, a.end)) { a.partial = false; emit(sym, tf, a) }
      }
    }
    stats.proven += fresh.length
    sink.proven?.(sym, runsOf(fresh))
    return fresh.length
  }

  /** One proven minute into the `tf` bucket holding it, when that bucket is held (as a late minute, or as a correction
   *  of `old`); a bucket newer than the held one begins. An older one is not held any more: nothing here (the device
   *  store rebuilds it from its 1m bars, deviceStore/live.js). */
  function mergeProven(sym, s, tf, minute, row, old) {
    const t = minute * 60
    const [start] = bucketOf(t, tf)
    const slot = s.b[tf]
    const held = slot && ((slot.cur && slot.cur.t === start) || (slot.prev && slot.prev.t === start))
    if (old && held) { mergeReplace(sym, s, tf, minute, row, old); return }
    if (held || !slot || !slot.cur || start > slot.cur.t) mergeNew(sym, s, tf, minute, row)
  }

  /** Minutes [fromMinute, toMinute] are missing for the whole universe: every bucket spanning
   *  them is PARTIAL from now on, and the sink is told once. */
  function markGap(fromMinute, toMinute, info = {}) {
    gaps.push([fromMinute, toMinute])
    const gi = gaps.length - 1
    for (const [sym, s] of syms) {
      const q = queues.get(sym)
      if (q) q.rows.push(GAP_ROW, gi, 0, 0, 0, 0, 0, 0)     // (lazy) where it falls among the rows still queued
      else _markGapOn(s, gi)
    }
    for (const [sym, q] of queues) if (!syms.has(sym)) q.rows.push(GAP_ROW, gi, 0, 0, 0, 0, 0, 0)
    sink.gap?.({ fromMinute, toMinute, ...info })
    return gi
  }

  /** ⭐ HELD (see the header): `sym`'s EARLIER rows, ahead of whatever queued for it meanwhile. `rows`: the queue's own
   *  layout ([minute, kind, o, h, l, c, v, av] flat, a marker row [GAP_ROW, gap index, 0...] where each of the gaps
   *  `0..marked-1` fell among them, every one of those gaps named). The gaps marked since then and before the first row
   *  already queued go in between. ⛔ Only for a symbol nothing has been applied of (it was held). */
  function preload(sym, rows, marked) {
    if (accept && !accept(sym)) return false
    if (syms.has(sym)) throw new Error(`preload after ${sym} was applied`)
    let q = queues.get(sym)
    const upTo = q ? q.g0 : gaps.length
    for (let gi = marked; gi < upTo; gi++) rows.push(GAP_ROW, gi, 0, 0, 0, 0, 0, 0)
    if (q) { for (let i = 0; i < q.rows.length; i++) rows.push(q.rows[i]) } else q = _newQueue(sym, 0)
    q.rows = rows
    q.g0 = 0
    lazy = true
    return true
  }

  /** Gap `gi` marks `s`'s held buckets that span it PARTIAL. */
  function _markGapOn(s, gi) {
    const [fromMinute, toMinute] = gaps[gi]
    const lo = fromMinute * 60, hi = (toMinute + 1) * 60
    for (const tf of higher) {
      const slot = s.b[tf]
      for (const a of [slot?.cur, slot?.prev]) if (a && a.t < hi && a.end > lo) a.partial = true
    }
  }

  /** ⭐ LAZY: `sym`'s queued rows (and the gaps marked among them), applied now in the order they came, exactly as they
   *  would have been one frame at a time (see the header). Its upserts go to the sink once per bucket, its newest state. */
  function _drainOne(sym) {
    const q = queues.get(sym)
    if (!q) return
    queues.delete(sym)
    const k = String(sym).toUpperCase()
    const list = queuedBy.get(k)
    if (list) { const i = list.indexOf(sym); if (i >= 0) list.splice(i, 1); if (!list.length) queuedBy.delete(k) }
    const r = q.rows
    if (q.tfs && !syms.has(sym)) syms.set(sym, { recent: new Map(), b: {}, tfs: q.tfs })
    heldBack = new Set()
    gapsSeen = q.g0
    try {
      for (let i = 0; i < r.length; i += 8) {
        if (r[i] === GAP_ROW) {
          // every upsert before the gap as it was then, so the sink hears the flags it heard one frame at a time
          _releaseAll()
          gapsSeen = r[i + 1] + 1
          const s = syms.get(sym)
          if (s) _markGapOn(s, r[i + 1])
          continue
        }
        const av = r[i + 7]
        _apply(sym, r[i], r[i + 2], r[i + 3], r[i + 4], r[i + 5], r[i + 6], Number.isNaN(av) ? null : av, r[i + 1])
      }
      gapsSeen = null
      // what the frames' boundaries closed since (advanceTo: the bucket is final, its values the same)
      const s = syms.get(sym)
      if (s) {
        for (const tf of s.tfs) {
          const a = s.b[tf]?.cur
          if (a && !a.final && a.end <= boundary) { a.final = true; unmarkOpen(tf, sym, a); emit(sym, tf, a); stats.closed++ }
        }
      }
      _releaseAll()
    } catch (e) {
      // ⛔ its rows are half applied and the rest are gone: never vouched for again today (every bucket STALE)
      heldBack = null
      for (const tf of [...(emit1 ? ['1'] : []), ...(syms.get(sym)?.tfs || higher)]) { try { sink.stale?.(sym, tf, NaN) } catch { /* fail closed as far as it goes */ } }
      throw e
    } finally {
      gapsSeen = null
      heldBack = null
    }
  }

  /** The queued symbol(s) the reader names `name` (its spelling: case, '.' or '-'), applied now (see the header). */
  function ensure(name) {
    if (typeof name !== 'string') return
    // ⛔ HELD (see the header): its day is not all here, so nothing of it may be read (fail closed: the reader's own
    // spelling is asked, and each queued spelling of it)
    if (isHeld(name)) throw Object.assign(new Error(`${name}: its day is still loading`), { loading: true })
    if (!queues.size) return
    const N = name.toUpperCase()
    for (const k of new Set([N, N.replace(/-/g, '.'), N.replace(/\./g, '-')])) {
      const list = queuedBy.get(k)
      if (list) {
        for (const sym of [...list]) {
          if (isHeld(sym)) throw Object.assign(new Error(`${sym}: its day is still loading`), { loading: true })
          _drainOne(sym)
        }
      }
    }
  }

  /** Apply queued symbols until `more()` says stop; when none is left, rows are applied as they come again. Returns how
   *  many symbols are still queued. */
  function drain(more = () => true) {
    for (const sym of queues.keys()) {
      if (isHeld(sym)) continue          // (held) its earlier rows are still to come
      _drainOne(sym)
      if (!more()) break
    }
    if (!queues.size && held === null) lazy = false
    return queues.size
  }

  /** How many queued symbols may be applied now (not held). */
  function drainable() {
    if (held === null) return queues.size
    let n = 0
    for (const sym of queues.keys()) if (!isHeld(sym)) n++
    return n
  }

  function reset() {
    queues.clear()
    queuedBy.clear()
    lazy = false
    held = null
    boundary = -Infinity
    syms.clear()
    for (const m of open.values()) m.clear()
    gaps = []
    provenBy.clear()
  }

  return {
    applyMinute, applyFrame, advanceTo, markGap, reset, applyProven, ensure, drain, preload, drainable,
    /** LAZY ON (see the header): from now on every row is queued by symbol until `drain` (or `ensure`) applies it. */
    lazy() { lazy = true },
    /** HELD (see the header): `fn(sym)` true = nothing of `sym` is applied yet (lazy stays on). Null: none is held any
     *  more; the queues drain and rows apply as they come again. */
    hold(fn) { held = typeof fn === 'function' ? fn : null; if (held) lazy = true; else if (!queues.size) lazy = false },
    /** How many symbols have rows queued. */
    queued: () => queues.size,
    /** The gap minutes proven for `sym` ([[from, to]]; see the header). */
    provenOf: (sym) => (provenBy.get(sym) || []).map((r) => [...r]),
    stats: () => {
      let symbols = syms.size
      for (const sym of queues.keys()) if (!syms.has(sym)) symbols++
      return { ...stats, symbols, queued: queues.size, gaps: gaps.map((g) => [...g]) }
    },
    /** The held buckets of one symbol (tests and diagnostics). */
    peek: (sym, tf) => { if (!isHeld(sym)) _drainOne(sym); const sl = syms.get(sym)?.b[tf]; return sl ? { cur: sl.cur && { ...sl.cur }, prev: sl.prev && { ...sl.prev } } : null },
  }
}
