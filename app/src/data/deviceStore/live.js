// app/src/data/deviceStore/live.js — TODAY's bars on the device, to the last COMPLETE minute.
//
// The seed (engine.js) holds every symbol's newest bars as of the LAST CLOSED session. During the
// session that copy is behind, so a never-opened symbol's intraday chart could not paint from it.
// The universe minute frames (lib/minuteFrames: the edge's /api/hist/live1m feed, decoded and
// rolled up to 1/5/15/30/60/D on the chart's own bucket helpers) fill the gap: this module is the
// SINK of that rollup and the overlay the engine's read appends to the seed's window.
//
// ⭐ ONLY WHAT THE SEED HOLDS, THE WAY THE SEED HOLDS IT. Kept: symbols the seed holds (`nameOf`, which
// also maps the feed's spelling, 'BRK.B', onto the seed's, 'BRK-B'; liveFeed also filters the rollup
// itself with it), the seed's timeframes (1 5 15 30 60 D; the '60e' clock grid is not seeded), and
// for intraday only REGULAR-SESSION buckets (barTime.isRthBar on the bucket start: the seed is the
// regular-session view, and on '60' that drops the 09:00 pre-market stub).
//
// ⭐⭐ COMPLETE BUCKETS ONLY, AND A STAMP SAYING HOW FAR (review of #2189). A read returns only buckets
// whose LAST minute has landed: a minute's frame arrives ~7-10 s after the minute ends, and the chart
// treats a bucket whose end has passed as CLOSED, so an unfinished bucket would paint as a closed bar
// the server then rewrites. With it goes `through`: the unix second up to which the copy is complete
// (the end of the newest minute applied). The handoff paints a device copy only while `through` is
// recent (prefetch.devicePaints), and the store records it as the copy's saved time. The forming bucket
// comes from the live stream or the server's answer, as for any other local copy...
// ⭐ ...or, with forming.js on (intraday: ON), from here: the ONE bucket after the last complete one, MARKED
// `forming`. "In progress" is relative to `through`, not the clock: just after a bucket's end, before its last
// minute's frame has landed, it is still the forming bucket here, so the marker travels to the store (source.js
// `formingT`), which files it as the developing bar whatever the clock says, never as a closed bar (review of
// #2537, M1).
// ⛔ D FROM MINUTES IS NEVER A COMPLETE DAY (review of #2537, H2). The rollup's D bucket ends at 20:00 ET, but a
// day rolled up from minutes is not the official daily row (its volume, its open and close), so it is never handed
// out as a complete bar: at most as today's FORMING bar while the regular session is open (forming.js
// DEVICE_FORMING_DAILY, off). Today's official row comes from the server's own row below, or the next seed.
//
// ⭐ ...AND ONE MINUTE FURTHER FOR THE SYMBOLS AN EARLY FILE BROUGHT (2026-12-15, perf/closed-minute-at-boundary). The
// frame of a minute comes the publisher's grace (5 s) after it, so a switch in those seconds found every copy a minute
// short and waited for the server. The minute's EARLY file (lib/minuteFrames/consumer.js, minute_frame_publisher.py: the
// bars that ARRIVED by `early_ms`, ~2.5 s) is applied to the same rollup as the frame's own minute, and the sink hears it
// (`early`) only when it is the minute right after the newest frame applied. A symbol whose 1m series then ENDS on that
// minute holds every minute up to it (the frames through the minute before, its own bar of this one), so ITS copies are
// complete through that minute's end (`_throughOf`): its 1m bar, and the 5m-60m bucket that ends there, are handed out
// closed, the very AM bar the server writes. Every other symbol keeps the frame's stamp: an early file never says a
// symbol did not trade. The frame of the minute then repeats those rows (or replaces one a correction changed, as the
// server does) and the stamp is the frame's again. D keeps the frame's stamp. ⛔ A 1m bar past a copy's stamp is never
// handed out, not even as a forming bar (no 1m bucket is ever in progress).
//
// ⭐ EXACT, OR NOT USED. The overlay is appended to a read only while it can vouch for every bar it
// holds. It cannot after: a bucket the rollup marked PARTIAL (it spans minutes this device lacks) or
// STALE (a correction it could not settle), or a GAP since the day began. A gap is worse than a
// partial bucket: a bucket made ONLY of missing minutes is never emitted at all, so the series would
// silently skip it. A gap inside the regular session makes every intraday series and D unusable; one
// outside it (pre-market / after-hours) only D. Unusable means the read returns the seed alone: behind,
// so the chart asks the server, exactly as before. liveFeed.js re-syncs from the day file when the
// device merely MISSED frames that exist.
//
// ⭐ THE SERVER'S OWN DAY ROW, FROM THE OPEN (PR 3.4) (forming.js DEVICE_DAILY_SERVER_ROW). When the frames carry it
// (codec FLAG_DAILY) and the consumer vouches that this device holds every row (`dailyOk`: it applied the
// epoch's full set and every frame since), today's D bar IS that row: O/H/L/C/V exactly as received (the server's
// check compares the raw row with the served D bar, so no rounding here), `forming: 'D'` until the 20:00 end of
// the D bucket (W / M then form from it, engine.js). Minute gaps and a bad D rollup do not touch it: it is not
// built from minutes. Without a row, or without `dailyOk`, the rollup path decides exactly as before.
//
// ⭐ ...AND ITS WORD THAT THERE IS NO ROW (2026-12-14). The server's daily row for today IS the whole-market snapshot's
// `day` (bars_live_store.daily_rows_from_snapshot, the rows the frames carry: minute_frame_publisher.snapshot_daily_rows),
// and a ticker whose `day` is still zero (no regular-session print yet) gets NO row: its stored daily ends at the previous
// session, /api/bars?tf=D appends nothing (massive.todays_daily_bar: None while `day.o` <= 0), and its W / M are that daily
// resampled (bars_fetch._wm_overlay from the live daily). So from the open, while the consumer vouches for the whole set
// (`dailyOk`) and the set has no row for a symbol, the D answer is "nothing dated today", MARKED `noDayRow` (the day), and
// the copy's W / M may be composed from the days it holds (resample.periodKnown). Only when the minutes agree: no gap in
// the regular session, the open's minute applied, and not one regular-session minute of the symbol (a print the next
// snapshot poll will turn into a row). ⛔ A row is never BUILT from minutes here: no rollup equals the snapshot's `day`
// (forming.js DAILY, 0.87% of symbol-days differ on high / low, the volume is the vendor's), so a symbol that traded
// keeps waiting for the server's row, as before.
//
// ⭐ A PUBLISHER HOLE IS LIFTED SYMBOL BY SYMBOL (2026-12-21). A hole the publisher left (a stream-ingest restart: 12-21
// 10:21 ET, one minute) refused EVERY intraday copy of EVERY symbol until its whole repair landed, ~20 minutes later (the
// repair reads ~12k symbols, strictly). The publisher now patches the hole as it proves it, members' symbols first
// (api/services/minute_frame_publisher.py), and the consumer applies a patch's rows to those symbols alone
// (rollup.applyProven), which tells this sink (`proven`). From then on the regular-session gap rule is asked PER
// SYMBOL (`_gapRthFor`): a symbol whose every regular-session gap minute is proven reads again, its buckets around the
// hole REBUILT here from its 1m bars (the rollup no longer holds the old ones), exactly the minutes the server's bars
// hold. Every other symbol still refuses 'gap'. Unchanged: D's rollup path and the extended reads refuse any gap
// (`gapAny`: a patch carries no extended minute nor the day's volume), and a stale series stays refused. A series is
// refused while PARTIAL (a bucket that spans a gap) or STALE (`bad`); a proof clears `partial` only, and only once the
// symbol has no regular-session gap left unproven.
//
// ⭐ THE REPLAY IS LAZY (2026-12-21; lib/minuteFrames/consumer.js `lazyReplay`). After a catch-up the rollup may still
// QUEUE a symbol's rows (its bars here are not all applied yet) while `through` is already the newest frame's: every read
// (and `why`) first asks `ensure(sym)` (liveFeed: that consumer's rollup.ensure), which applies them, so a read never sees
// a symbol short of the frames `through` names. A symbol whose rows could not be applied is refused ('replay').
// ⭐ ...AND THE DAY CAN COME AS A SNAPSHOT (consumer.js "THE DAY SNAPSHOT"): the frames' chain at once, each symbol's rows
// with its shard. `ensure` then THROWS for a symbol whose shard is not in yet (`loading`): refused here ('loading'), so a
// symbol is never read through a `through` its rows do not reach. Its daily row comes with its shard too (`daily`, not
// `full`), and the consumer's `dailyOk` is the chain's: the same word a device that read every frame has.
//
// ⭐ JOINED ONLY ACROSS ONE NIGHT. A symbol's overlay is appended only when its seed window ends at the
// session right before the overlay's day (the seed entry's `asof`); a seed built after today's close
// already holds today (the overlay is not used), and an older seed would leave a whole session missing
// between the two (never joined).

import { isRthBar, etMinuteOfDay } from '../../components/chart/barTime'
import { bucketOf } from '../../lib/minuteFrames/rollup'
import { serverPrice } from './price'
import { DEVICE_FORMING_INTRADAY, DEVICE_FORMING_DAILY, DEVICE_DAILY_SERVER_ROW } from './forming'
import { prevSessionISO } from './sessions'
import { STORED_TFS, isEthSlot } from './tfs'

const _TFS = new Set(STORED_TFS)
/** The timeframes whose bars OUTSIDE the regular session are kept too, for the extended-hours copies (and the rollup's
 *  '60e', every hour of it: the extended clock grid is its own series). */
const _ETH_TFS = new Set(STORED_TFS.filter((tf) => tf !== 'D' && tf !== '60'))
/** A series starts this small and doubles: a symbol that trades a few minutes costs a few bars. */
export const LIVE_INITIAL_CAP = 8
const COLS = ['t', 'o', 'h', 'l', 'c', 'v']
/** ET minute of the regular open (09:30): the server writes today's daily rows from it (massive._regular_session_has_opened_today). */
const REGULAR_OPEN_MIN = 570

export { prevSessionISO, nextSessionISO, isoOfYmd } from './sessions'

/** Exclusive end (unix s) of the `tf` bucket that starts at `t` (D: `t` is 00:00 UTC of its ET date). */
export function bucketEndOf(t, tf) {
  return tf === 'D' ? bucketOf(t + 43200, 'D')[1] : bucketOf(t, tf)[1]
}

function newSeries() {
  const cap = LIVE_INITIAL_CAP
  // bad: STALE (a correction the rollup could not settle); partial: a bucket that spans a gap (see the header)
  return { n: 0, cap, cols: Object.fromEntries(COLS.map((k) => [k, new Float64Array(cap)])), bad: false, partial: false }
}
const _unusable = (s) => !!s && (s.bad || s.partial)

function grow(s) {
  const cap = s.cap * 2
  for (const k of COLS) { const a = new Float64Array(cap); a.set(s.cols[k].subarray(0, s.n)); s.cols[k] = a }
  s.cap = cap
}

/**
 * @param {object} [o]
 * @param {(sym:string) => string|null} [o.nameOf]  the seed's name for a feed symbol, or null when the
 *   seed does not hold it (only those are kept)
 * @param {boolean} [o.formingIntraday]  hand out the 5/15/30/60 bucket in progress (forming.js; default its constant)
 * @param {boolean} [o.formingDaily]     hand out today's forming D bar (forming.js; default its constant)
 * @param {boolean} [o.dailyServerRow]   today's D bar from the server's own row (from the open: the developing bar) (forming.js
 *   DEVICE_DAILY_SERVER_ROW; the frames' DAILY section, consumer.js)
 * @param {boolean} [o.eth]              keep today's extended-hours bars too (extHours.js; setEth)
 * @param {() => Set<string>} [o.ethNames]  ...of which tickers: those the extended-hours packs hold (engine.ethNames), as
 *   the day's bars start (`ethList`). Nothing can be handed out of any other (an extended copy is the pack's rows, then
 *   today's), and there are six times as many of them (2026-12-10: 9,000 tickers on the device, 1,500 in a pack). None
 *   given: every ticker.
 */
export function createLiveOverlay({ nameOf = (sym) => sym, eth = false, ethNames = null, formingIntraday = DEVICE_FORMING_INTRADAY,
  formingDaily = DEVICE_FORMING_DAILY, dailyServerRow = DEVICE_DAILY_SERVER_ROW } = {}) {
  let day = null                 // 'YYYY-MM-DD' of the bars held
  let lastMinute = null          // unix minute of the newest frame applied (its minute is complete)
  let gapRth = false             // a gap overlapping the regular session since the day began (any symbol: diagnostics)
  let gapAny = false             // any gap since the day began
  let gapOpen = false            // a gap whose minutes were not named: no proof can lift it
  const gapList = []             // [[fromMinute, toMinute]] of today's gaps (see the header)
  const provenOf = new Map()     // SYM (the seed's name) -> [[fromMinute, toMinute]] proven for it (sink.proven)
  let avAll = true               // every frame applied today carried the accumulated day volume (FLAG_AV)
  let earlyMinute = null         // unix minute of an EARLY file applied right after the newest frame (see the header)
  const series = new Map()       // `${tf}|${SYM}` → series
  let ethOn = eth === true       // extended-hours bars are kept (`ethSeries`: those bars alone, and the '60e' series)
  let ethWhole = ethOn           // ...since the day began: only then can one be handed out
  const ethSeries = new Map()
  // ⛔ (review of #4646) THE TICKERS KEPT ARE SETTLED WHEN THE DAY'S BARS START, and they are the only ones handed out. Asked
  // of the packs as they are at each bar, a ticker that joined one mid-day had lost its bars until then, and its copy read
  // as whole: an extended chart without today's pre-market. One that joins later waits for the next start of the day.
  // (A ticker the device knows under two spellings is left out: its bars would be filed under the other one.)
  const _listNow = () => {
    if (!ethNames) return null
    const out = new Set()
    for (const k of ethNames()) if (nameOf(k.replace(/-/g, '.')) === k && nameOf(k.replace(/\./g, '-')) === k) out.add(k)
    return out
  }
  let ethList = null
  const _listed = (name) => ethList === null || ethList.has(name)
  // ⛔ (review of #6720) ...AND THE SAME FOR THE REGULAR COPIES, the other way round: a ticker no held pack named when
  // one of its bars came HAS LOST THAT BAR, and when a pack that names it lands later (a night's files landing while the
  // feed runs) its series starts where it joined, yet read as whole: a chart without this morning's bars, marked
  // complete through now. So every symbol a bar or a day row of which was dropped is remembered (`missed`, the feed's
  // spelling), and a ticker among them is handed out by NO read until the day's bars start again (`reset`, `clear`:
  // the replay the worker runs once the files have landed, workerCore `_startFeedWhenQuiet({ resync })`). A ticker
  // that joined before any of its bars came lost nothing and is not held back.
  const missed = new Set()
  const _miss = (sym) => { if (typeof sym === 'string' && sym) missed.add(sym.toUpperCase()) }
  /** Was a bar of `name` (the seed's spelling: the feed may write BRK.B for BRK-B) dropped since the day's bars started? */
  const _late = (name) => missed.size > 0 && (missed.has(name) || missed.has(name.replace(/-/g, '.')) || missed.has(name.replace(/\./g, '-')))
  /** THE REPLAY IS LAZY (see the header): asked with a symbol's name before any read of it, so the rollup applies the rows
   *  it still queues for it (liveFeed: the consumer's rollup.ensure). Null: nothing is queued anywhere. */
  let ensure = null
  const dailyRows = new Map()    // SYM (the seed's name) → { o, h, l, c, v }: the server's day row (FLAG_DAILY)
  let dailyOk = false            // the consumer vouches: those rows are the server's current ones
  const stats = { upserts: 0, kept: 0, gaps: 0, stale: 0, resets: 0 }

  const keyOf = (sym, tf) => `${tf}|${sym}`
  /** _put's lookup of the symbol it was last handed (see there); forgotten whenever a map of series is emptied. */
  const _last = { into: null, sym: null, by: null }

  function _put(sym, tf, bar, into = series) {
    // ⭐ (2026-12-21, the catch-up's replay: ~6 puts a row, ~9.7 M a day) the rollup hands one symbol's timeframes in a
    // row: its series are looked up by key once per symbol, not built as a string and hashed every put
    let s
    if (_last.into === into && _last.sym === sym) s = _last.by[tf]
    else { _last.into = into; _last.sym = sym; _last.by = Object.create(null) }
    if (!s) {
      const k = keyOf(sym, tf)
      s = into.get(k)
      if (!s) { s = newSeries(); into.set(k, s) }
      _last.by[tf] = s
    }
    const t = bar.t
    const T = s.cols.t
    // bars arrive in time order almost always: check the end first, then search
    let i = s.n
    if (s.n && T[s.n - 1] >= t) {
      let lo = 0, hi = s.n
      while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] < t) lo = m + 1; else hi = m }
      i = lo
    }
    if (!(i < s.n && T[i] === t)) {
      if (s.n === s.cap) grow(s)
      if (i < s.n) for (const k2 of COLS) s.cols[k2].copyWithin(i + 1, i, s.n)
      s.n++
    }
    // ⭐ Prices at the SERVER's grain (price.js: Python's round(x, 4), what /api/bars stores), so a bar painted
    // from here is bit-identical to the server's. Rounding is monotone, so rounding the bucket's O/H/L/C equals
    // rounding every minute first: a max stays a max, a first stays a first. Volume is stored as received.
    s.cols.t[i] = t; s.cols.o[i] = serverPrice(bar.o); s.cols.h[i] = serverPrice(bar.h); s.cols.l[i] = serverPrice(bar.l); s.cols.c[i] = serverPrice(bar.c); s.cols.v[i] = bar.v
    if (bar.partial) s.partial = true
    stats.kept++
  }

  function _ethClear() { _last.into = null; ethSeries.clear(); ethWhole = ethOn; ethList = ethOn ? _listNow() : null }
  _ethClear()

  /** The rollup's sink (lib/minuteFrames/rollup.js header). */
  const sink = {
    upsert(sym, tf, bar) {
      stats.upserts++
      if (ethOn && (tf === '60e' || (_ETH_TFS.has(tf) && !isRthBar(bar.t)))) {
        const name = nameOf(sym)
        if (name && _listed(name)) _put(name, tf, bar, ethSeries)
        return
      }
      if (!_TFS.has(tf)) return
      if (tf !== 'D' && !isRthBar(bar.t)) return
      const name = nameOf(sym)
      if (name) _put(name, tf, bar)
      else _miss(sym)
    },
    stale(sym, tf) {
      const hours = tf === '60e' && ethOn
      if (!hours && !_TFS.has(tf)) return
      const name = nameOf(sym)
      if (!name || (hours && !_listed(name))) return
      stats.stale++
      const into = hours ? ethSeries : series
      let s = into.get(keyOf(name, tf))
      if (!s) { s = newSeries(); into.set(keyOf(name, tf), s) }
      s.bad = true
    },
    gap(info) {
      stats.gaps++
      gapAny = true
      // minutes are unix minutes; an RTH overlap is decided on the ET minute of day of each one
      const from = info?.fromMinute, to = info?.toMinute
      if (Number.isFinite(from) && Number.isFinite(to)) {
        gapList.push([from, to])
        for (let m = from; m <= to; m++) if (isRthBar(m * 60)) { gapRth = true; break }
      } else { gapRth = true; gapOpen = true }
    },
    /** The publisher proved `sym`'s gap minutes in `ranges` and the rollup applied its rows (see the header): its
     *  regular-session buckets around them are rebuilt from its 1m bars, and once none of its regular-session gap
     *  minutes is unproven, its series are no longer partial. */
    proven(sym, ranges) {
      const name = nameOf(sym)
      if (!name || !Array.isArray(ranges) || !ranges.length) return
      stats.proven = (stats.proven || 0) + 1
      provenOf.set(name, [...(provenOf.get(name) || []), ...ranges.map(([a, b]) => [a, b])])
      _rebuild(name, ranges)
      if (_gapRthFor(name)) return
      for (const tf of _TFS) {
        if (tf === 'D') continue                   // (D: the rollup's day still lacks the hole: see the header)
        const s = series.get(keyOf(name, tf))
        if (s) s.partial = false
      }
    },
    reset(info) {
      stats.resets++
      day = info?.day ?? null
      lastMinute = null
      earlyMinute = null
      gapRth = false
      gapAny = false
      gapOpen = false
      gapList.length = 0
      provenOf.clear()
      avAll = true
      _last.into = null
      series.clear()
      _ethClear()
      missed.clear()
      dailyRows.clear()
      dailyOk = false
    },
    /** The server's day rows from a frame's DAILY section (consumer.js): a full set replaces, changes merge. */
    daily(info) {
      if (!dailyServerRow || !info || (day && info.day && info.day !== day)) return
      if (info.full) dailyRows.clear()
      for (const r of info.rows || []) {
        const name = nameOf(r.sym)
        if (name) dailyRows.set(name, { o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, pc: r.pc ?? null })
        else _miss(r.sym)
      }
    },
    /** An EARLY file of the minute after the newest frame was applied to the rollup (consumer.js; see the header). */
    early(info) {
      if (!info || !day || info.day !== day || lastMinute == null || info.minute !== lastMinute + 1) return
      earlyMinute = info.minute
    },
    frameDone(info) {
      if (info?.day && info.day !== day) day = info.day
      if (Number.isFinite(info?.minute) && (lastMinute == null || info.minute > lastMinute)) lastMinute = info.minute
      if (earlyMinute != null && (lastMinute == null || earlyMinute <= lastMinute)) earlyMinute = null
      // ⛔ fail closed: a frame that does not SAY it carried the day volume did not (consumer.js passes withAv)
      if (info?.withAv !== true) avAll = false
      dailyOk = info?.dailyOk === true
    },
  }

  /** Is a regular-session gap minute not proven for `sym` (the seed's name)? (see the header) */
  function _gapRthFor(sym) {
    if (!gapRth) return false
    if (gapOpen) return true
    const mine = provenOf.get(sym)
    for (const [a, b] of gapList) {
      for (let m = a; m <= b; m++) {
        if (isRthBar(m * 60) && !(mine && mine.some(([x, y]) => m >= x && m <= y))) return true
      }
    }
    return false
  }

  /** `sym`'s regular-session buckets (5 15 30 60) that hold a minute of `ranges`, rebuilt from its 1m bars: the rollup's
   *  rule (open of the first minute, close of the last, high / low, volume summed) over every minute this device holds,
   *  the proven ones now included. A bucket with no 1m bar is not one (as the rollup never emits it). */
  function _rebuild(sym, ranges) {
    const one = series.get(keyOf(sym, '1'))
    if (!one || !one.n) return
    const T = one.cols.t
    for (const tf of _TFS) {
      if (tf === '1' || tf === 'D') continue
      const starts = new Set()
      for (const [a, b] of ranges) for (let m = a; m <= b; m++) if (isRthBar(m * 60)) starts.add(bucketOf(m * 60, tf)[0])
      for (const start of starts) {
        const end = bucketOf(start, tf)[1]
        let lo = 0, hi = one.n
        while (lo < hi) { const k = (lo + hi) >> 1; if (T[k] < start) lo = k + 1; else hi = k }
        if (lo >= one.n || T[lo] >= end) continue
        const bar = { t: start, o: one.cols.o[lo], h: -Infinity, l: Infinity, c: 0, v: 0 }
        let i = lo
        for (; i < one.n && T[i] < end; i++) {
          if (one.cols.h[i] > bar.h) bar.h = one.cols.h[i]
          if (one.cols.l[i] < bar.l) bar.l = one.cols.l[i]
          bar.v += one.cols.v[i]
        }
        bar.c = one.cols.c[i - 1]
        _put(sym, tf, bar)
      }
    }
  }

  // (1m never forms: its bar is complete once its minute's frame is applied, so no 1m bucket is ever in progress)
  const formingFor = (tf) => (tf === 'D' ? formingDaily : tf !== '1' && formingIntraday)

  /** How far `sym`'s copies are complete (unix s): the end of the newest frame applied, or of the EARLY minute right
   *  after it when `sym`'s 1m series (in `intos`: the regular one, and the extended one for the extended read) ends on
   *  that minute's bar (see the header). */
  const _throughOf = (sym, ...intos) => {
    const through = (lastMinute + 1) * 60
    if (earlyMinute == null || earlyMinute !== lastMinute + 1) return through
    const t = earlyMinute * 60
    for (const into of intos) {
      const s = into.get(keyOf(sym, '1'))
      if (s && !_unusable(s) && s.n && s.cols.t[s.n - 1] === t) return t + 60
    }
    return through
  }

  /** Do this device's minutes agree that `sym` has not printed in today's regular session (see the header, `noDayRow`)?
   *  No regular-session gap since the day began, the minute of the 09:30 open applied, and no regular-session 1m bar of it
   *  (the 1m series holds only those: `sink.upsert`), nor a stale mark on that series. */
  const _noRegularPrint = (sym) => {
    if (_gapRthFor(sym) || lastMinute == null || etMinuteOfDay(lastMinute * 60) < REGULAR_OPEN_MIN) return false
    const s = series.get(keyOf(sym, '1'))
    return !s || (!_unusable(s) && s.n === 0)
  }

  // The ONE decision behind read() and why(): the answer and, when there is none, the rule that refused.
  function _read(sym, tf, seedAsof) {
    if (!day || lastMinute == null) return { res: null, why: 'no-day' }
    if (!_TFS.has(tf)) return { res: null, why: 'tf' }
    if (seedAsof !== prevSessionISO(day)) return { res: null, why: 'other-session' }
    if (_late(sym)) return { res: null, why: 'late' }         // (ahead of the day row and of "no row today": both were dropped too)
    let through = (lastMinute + 1) * 60
    // the server's own day row (from the open; forming until 20:00) (see the header): ahead of every minute-built rule
    if (tf === 'D' && dailyServerRow && dailyOk && dailyRows.has(sym)) {
      const r = dailyRows.get(sym)
      const t = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 1000
      const cols = { t: Float64Array.of(t), o: Float64Array.of(r.o), h: Float64Array.of(r.h), l: Float64Array.of(r.l),
        c: Float64Array.of(r.c), v: Float64Array.of(r.v) }
      const res = through < bucketEndOf(t, 'D') ? { cols, through, forming: 'D' } : { cols, through }
      if (r.pc != null) res.prevClose = r.pc          // the engine's split check (engine.js: the prev-close seam)
      return { res, why: 'ok' }
    }
    // the server's whole set has NO row for it, and its minutes agree (see the header): nothing dated today, said so
    if (tf === 'D' && dailyServerRow && dailyOk && _noRegularPrint(sym)) return { res: { cols: null, through, noDayRow: day }, why: 'ok' }
    if ((tf === 'D' && gapAny) || _gapRthFor(sym)) return { res: null, why: 'gap' }
    const s = series.get(keyOf(sym, tf))
    if (_unusable(s)) return { res: null, why: 'bad-series' }
    if (tf !== 'D') through = _throughOf(sym, series)       // an early file's symbol: one minute further (header)
    if (!s || !s.n) return { res: { cols: null, through }, why: 'ok' }
    let n = s.n
    // not finished: never handed out... ⛔ and a D bar built from MINUTES is never finished (review of #2537, H2). Its
    // bucket ends at 20:00 ET, and after the last frame it used to be appended as a COMPLETE row: its volume a sum of
    // minutes (or the vendor's accumulated volume), its O/H/L/C from regular-session minutes, never the official
    // daily row, yet stamped complete through 20:00, fresh, and painted by the daily switch. Today's official row
    // comes from the server, from the server's own day row above, or from the next seed.
    while (n > 0 && (tf === 'D' || bucketEndOf(s.cols.t[n - 1], tf) > through)) n--
    // ⭐ ...unless TODAY'S FORMING BAR is on for this timeframe (forming.js): then the ONE bucket after the last
    // complete one, as far as today's minutes go (the rollup's bucket in progress), MARKED `forming` (the store files
    // it as the developing bar whatever the clock says: source.js formingT, M1). D only when every frame of the day
    // carried the accumulated day volume, so its volume is the vendor's and not a sum of minutes, and ONLY WHILE THE
    // REGULAR SESSION IS OPEN (the newest minute applied is a regular-session minute: a half day closes at 13:00).
    // After the close it is no longer forming and it is not the official row either: nothing (H2).
    let forming = null
    if (n === s.n - 1 && formingFor(tf)) {
      if (tf !== 'D') forming = 'intraday'
      else if (avAll && s.cols.v[n] > 0 && isRthBar(lastMinute * 60)) forming = 'D'
    }
    const m = forming ? n + 1 : n
    if (!m) return { res: { cols: null, through }, why: 'ok' }
    const cols = {}
    for (const k of COLS) cols[k] = s.cols[k].slice(0, m)
    return { res: forming ? { cols, through, forming } : { cols, through }, why: 'ok' }
  }

  /** Today's bars of (sym, tf) with BOTH sessions, under the same rules at the extended clock (`tf`: the timeframe of an
   *  extended-hours slot; its 60 is the clock grid). ⛔ Any gap since 04:00 refuses, and so does a day whose extended bars
   *  were not kept from its start, and a ticker that joined a pack since (`ethList`). */
  function _readEth(sym, tf, seedAsof) {
    if (!day || lastMinute == null) return { res: null, why: 'no-day' }
    if (!ethOn || !ethWhole) return { res: null, why: 'eth-off' }
    if (!_listed(sym)) return { res: null, why: 'eth-late' }
    if (_late(sym)) return { res: null, why: 'late' }
    if (seedAsof !== prevSessionISO(day)) return { res: null, why: 'other-session' }
    if (gapAny) return { res: null, why: 'gap' }
    const through = _throughOf(sym, ethSeries, series)       // an early file's symbol: one minute further (header)
    const btf = tf === '60' ? '60e' : tf
    const x = ethSeries.get(keyOf(sym, btf))
    const r = tf === '60' ? null : series.get(keyOf(sym, tf))
    if (_unusable(x) || _unusable(r)) return { res: null, why: 'bad-series' }
    const nx = x ? x.n : 0
    const nr = r ? r.n : 0
    const N = nx + nr
    if (!N) return { res: { cols: null, through }, why: 'ok' }
    // the two series never hold one bucket twice (one is inside the regular session, one outside it): a plain merge
    const cols = Object.fromEntries(COLS.map((k) => [k, new Float64Array(N)]))
    for (let i = 0, a = 0, b = 0; i < N; i++) {
      const fromX = b >= nr || (a < nx && x.cols.t[a] < r.cols.t[b])
      for (const k of COLS) cols[k][i] = fromX ? x.cols[k][a] : r.cols[k][b]
      if (fromX) a++; else b++
    }
    let n = N
    while (n > 0 && bucketEndOf(cols.t[n - 1], btf) > through) n--
    const forming = n === N - 1 && formingIntraday && tf !== '1' ? 'intraday' : null
    const m = forming ? n + 1 : n
    if (!m) return { res: { cols: null, through }, why: 'ok' }
    const out = m === N ? cols : Object.fromEntries(COLS.map((k) => [k, cols[k].slice(0, m)]))
    return { res: forming ? { cols: out, through, forming } : { cols: out, through }, why: 'ok' }
  }
  function _any(sym, tf, seedAsof) {
    if (ensure) {
      // ⛔ a symbol whose queued rows could not be applied is never read: what it holds may be half of them
      // (`loading`: the day came as a snapshot and this symbol's shard is not in yet, lib/minuteFrames/consumer.js)
      try { ensure(sym) } catch (e) { return { res: null, why: e?.loading === true ? 'loading' : 'replay' } }
    }
    return isEthSlot(tf) ? _readEth(sym, tf.slice(1), seedAsof) : _read(sym, tf, seedAsof)
  }

  return {
    sink,
    /** THE REPLAY IS LAZY (see the header): `fn(name)` applies the rows the rollup still queues for `name`; null: none. */
    setEnsure(fn) { ensure = typeof fn === 'function' ? fn : null },
    /** Keep (or stop keeping) today's extended-hours bars. Turned on mid-day, they are handed out from the next replay of
     *  the day on (`clear` / a day's reset): what has passed was not kept. */
    setEth(on) {
      if ((on === true) === ethOn) return
      ethOn = on === true
      _ethClear()
      ethWhole = ethOn && lastMinute == null && !series.size
    },
    /**
     * Today's COMPLETE bars of (sym, tf), when the overlay can vouch for them AND they continue a seed
     * window that ends at `seedAsof` ('YYYY-MM-DD'): `{ cols | null, through }`, where `through` is the
     * unix second the copy is complete up to and `cols` null when the symbol has no complete bar yet
     * (pre-market, no trade). Null when the overlay cannot vouch. Columns are COPIES. D only: `noDayRow` ('YYYY-MM-DD',
     * with `cols` null) when the server's whole daily set has no row dated today for it and the minutes agree (header).
     */
    read: (sym, tf, seedAsof) => _any(sym, tf, seedAsof).res,
    /** Diagnostics: 'ok', or the rule that made read() answer null: no-day | tf | other-session | late | gap | bad-series | replay | loading. */
    why: (sym, tf, seedAsof) => _any(sym, tf, seedAsof).why,
    /** The feed's filter (liveFeed `accept`, the rollup's): is `sym` a ticker a held pack names NOW? One that is not is
     *  remembered: should a pack name it later today, its copies are not handed out until the day starts again (`missed`). */
    accept(sym) { if (nameOf(sym)) return true; _miss(sym); return false },
    /** Are `sym`'s extended-hours bars kept today? (the rollup's `only`: the one list, `ethList`) */
    ethKeeps(sym) { if (!ethOn) return false; const name = nameOf(sym); return !!name && _listed(name) },
    /** The day held and the newest minute applied (unix minute), for diagnostics and freshness. */
    state: () => ({ day, lastMinute, gapRth, gapAny, provenSymbols: provenOf.size, series: series.size, ethSeries: ethSeries.size, dailyRows: dailyRows.size, dailyOk, ...stats }),
    /** Drop everything (a re-sync replays the day into a clean overlay). */
    clear() { day = null; lastMinute = null; earlyMinute = null; gapRth = false; gapAny = false; gapOpen = false; gapList.length = 0; provenOf.clear(); avAll = true; _last.into = null; series.clear(); _ethClear(); missed.clear(); dailyRows.clear(); dailyOk = false },
    get day() { return day },
  }
}
