// app/src/data/barStore/liveFeed.js — the BarStore's own live subscriptions (P2b;
// docs/architecture/barstore.md §Live feed). Turns feed events into reducer actions; it never
// merges a bar itself (the reducer is the only merge path).
//
// ⭐ PUSH FIRST. Native intraday keys subscribe to lib/barsStreamManager (`?v=2`): every
// frame becomes `push-bar`, a `final: true` frame `push-final` — including the v2 correction
// whose `t` is OLDER than the developing bar (the reducer replaces that closed row in place
// by rev, never a sealed one). The pool already drops non-final stragglers per key.
//
// ⭐ TICKS ONLY AS A FALLBACK (S6). The live-price stream (lib/priceStreamManager, the app's
// `livePrices`) and lib/realtimeCandle (the Finnhub trade feed) become `tick-fallback`, and ONLY
// while the push feed is not delivering for this key (`barsStreamManager.getStatus().delivering`,
// with the pool's own hysteresis). The same flag rides on the dispatch as `ctx.streamLive`, so the reducer
// enforces it too. ONE SOURCE PER BUCKET (arbitrateTick — audit D2): the Massive-stamped live price
// is primary, the trade feed takes a bucket only while Massive is quiet, and the holder is sticky
// for the rest of the bucket until it goes quiet itself. Sanity is the reducer's (`liveTickBaseline`,
// keyed to the symbol: a store never sees another symbol's closes). Every tick carries its OWN trade
// time (liveTickTime / getLastTrade): the reducer buckets it with the one bucket rule (reducer.bucketOf).
//
// ⭐ D/W/M FOLD THE 1m STREAM (Writer E moves here). The store keeps the server's developing
// period bar as the BASE (authoritative) and folds RTH 1m frames into it: open = the base's,
// high/low = the union, close = the newest minute's.
// ⛔ VOLUME IS NEVER COUNTED TWICE. The contract says nothing about how far the base's volume
// reaches: `developing.rev` is the series' last WRITE (hours old on a daily series) or null
// when not store-backed — it is not a read time. The only sound anchor the client has is
// when the answer ARRIVED: the server read it no later than that. So only minutes that
// START after the arrival minute plus one minute of clock-skew margin
// (`FOLD_SKEW_MARGIN_S`) add volume; every earlier minute contributes H/L/C only. The
// result can only under-count (v ≤ the true sum) until the next REST answer settles it.
// The folded bar goes to the reducer as a `push-bar` for the period (rev-gated, I1–I3).
// ⭐ (2027-01-01) ONLY THE SERVER OPENS A DAY. A minute of a day (week, month) the chart has no candle of is never folded; it moves the
// chart's next question forward (`_oweDay`), which else comes up to five minutes later.
//
// ⭐ (2027-01-01, `uct.dayLive`, off by default) THE RUNNING DAY KEEPS UP. Two things held its candle back:
//   * COMING BACK. Left and opened again within seconds, a chart holds the newest candle the stream made; the server's answer was written
//     before it and is refused as the older one. Then nothing was the base, and the candle stood still until the next answer. Now the candle
//     the store holds of the running period is the base, whoever wrote it last.
//   * WHAT THE SERVER SAYS LATER. An answer's candle is seconds old, a liquid name's on the page milliseconds: every later answer was refused
//     too, and the volume stayed as short as it was after the first one (up to two minutes of it, see above). Now the reducer takes the wider
//     range and the larger volume (`_olderDay`), and the fold goes on from that.
//   Volume is still never counted twice, and less of it is lost: a frame that says when its newest trade was needs no whole minute of margin
//   (`_heldOf`). ⛔ Only where the page knows the server's clock: a PC a minute slow would count a minute the base has.
//   * ⛔ (2027-01-02, review of #7204) THE LAST VISIT'S CANDLE IS AS OLD AS ITS LAST FRAME, AND A MINUTE AS NEW AS ITS OWN END. A quiet name's chart opened again
//     after half an hour hears its newest minute told again, stamped with the moment it is SENT. That minute was over when the chart came back, so it was
//     taken for older than the candle and set no price, but its stamp became the candle's: the price of the last visit stood, over the server's answer too,
//     until the next trade; in the evening in place of the official close. Now a candle the stream made takes the price of every minute from its own last
//     one on (`from`), and no stamp from a minute that is later than the end of it (`priceRev`). That holds for a new connection's first frame too, which
//     has no stamp of its own and goes by the newest one heard.

import * as barsStream from '../../lib/barsStreamManager'
import * as candleFeed from '../../lib/realtimeCandle'
import * as priceStream from '../../lib/priceStreamManager'
import { realtimeBarsEnabled } from '../../lib/realtimeBarsGate'
import { isRthBar, computeBarTime, etDateOf } from '../../components/chart/barTime'
import { isTradingDay } from '../../lib/marketClock/sessionCalendar'
import { pairCandidate } from '../../lib/cryptoPairs'
import { ACTION, parseKey, isDateTf, isIntradayTf, DEV_SRC, dateLabelToUnix } from './types'
import { bucketOf, bucketEnd, liveGapStart, provenTo, tickAdmission } from './reducer'
import { dayLiveOn, dayOpensOn, liveSoonOn, renewOn, shortProofOn, wholeFirstOn } from './liveSoonSwitch'

/** Client↔exchange clock margin for the fold's volume anchor (one minute). */
export const FOLD_SKEW_MARGIN_S = 60

/** The first minute start whose volume may be added to a base that arrived at `arrivedMs`. */
export function foldAnchor(arrivedMs) {
  return Math.floor(arrivedMs / 60000) * 60 + 60 + FOLD_SKEW_MARGIN_S
}

/** A trade this much later than the base's arrival is surely not in it (the margin: the page's estimate of the server's time). */
export const FOLD_CUT_MARGIN_MS = 5_000

/**
 * The waits before a chart's questions for a day it has no candle of (`_oweDay`): [at least, and at random up to this much more] ms. The
 * first runs from the day's first regular trade the chart hears of, the same moment on every page, so it is what spreads them; each of the
 * others from the first trade after the question before it. (The server reads the day so far every ~10 s: 1 to 15 s after the open it has it.)
 */
export const NEW_DAY_ASK_MS = Object.freeze([[8_000, 15_000], [25_000, 10_000], [55_000, 10_000], [115_000, 10_000]])

/** How long the later candles of a chart ON SCREEN may wait for its own answer (`_answerFirst`); past it they land as they come. */
export const ANSWER_FIRST_MS = 1000
/** ...and one that does NOT follow the chart's copy, in all (`_atMost`): sooner it is drawn over the candles the copy lacks. */
export const LATER_FIRST_MS = 4000

/** A live source is QUIET once its newest trade is this far behind (by trade time) — the
 *  staleness bound of the tick-source arbitration (arbitrateTick). */
export const SOURCE_QUIET_MS = 3_000

/** The tick sources of the fallback. MASSIVE = a live-price entry stamped with the Massive trade
 *  time (`trade_ts`: the sub-second consolidated tape — primary); TRADE = the Finnhub trade feed
 *  (realtimeCandle, its own trade time); UNTIMED = a live-price entry without `trade_ts` (its
 *  `updated_at` is the server's SEND / receipt time — api/routers/stream.py, realtime_stream.py). */
export const TICK_SRC = Object.freeze({ MASSIVE: 'massive', TRADE: 'trade', UNTIMED: 'untimed' })

const _ms = (x) => (finite(x) && x > 0 ? (x > 1e11 ? x : x * 1000) : null)

/**
 * ⭐ THE TIME OF A LIVE-PRICE TICK — the one owner. `trade_ts` (ms) is the Massive TRADE time and
 * the only trusted one. Without it, `updated_at` is when the server SENT (or received) the price —
 * never a trade time — and only an entry with neither falls back to its arrival. `trusted` says
 * whether the time may decide a bucket boundary (arbitrateTick: an untimed tick never does).
 */
export function liveTickTime(entry, receiptMs) {
  const tt = _ms(Number(entry?.trade_ts))
  if (tt != null) return { ms: tt, trusted: true }
  return { ms: _ms(Number(entry?.updated_at)) ?? receiptMs, trusted: false }
}

/** The time of a live-price tick (ms): liveTickTime(entry, receiptMs).ms. */
export function liveTickTimeMs(entry, receiptMs) {
  return liveTickTime(entry, receiptMs).ms
}

/**
 * ⭐ TICK-SOURCE ARBITRATION — the ONE rule: one source per bucket, quality-ranked, sticky.
 * (D2: the trade feed owned for 3 s after each of its prints, so on a liquid name with a trickling
 * Finnhub feed one bucket alternated between two feeds — close flipped, H/L widened from the worse
 * feed's prints. 2026-11-12 stall: a trade feed whose prints lagged the wall clock held the key.)
 *   • MASSIVE is primary: its tick may always claim a bucket nobody holds.
 *   • TRADE claims a bucket only while MASSIVE is quiet: its trade is ≥ SOURCE_QUIET_MS newer than
 *     Massive's newest (never Massive's — a lagging trade feed never displaces a live tape).
 *   • STICKY: once a bucket is held, the other source takes it over only when the holder has gone
 *     quiet (≥ SOURCE_QUIET_MS behind the challenger's own trade) — so within a bucket the source
 *     can change only after the holder stopped printing, never back and forth tick by tick.
 *   • Quiet is judged in TRADE time (both feeds' own clocks), never by arrival or a wall clock — a
 *     feed that lags is simply older, whatever its ticks' arrival.
 *   • UNTIMED (send-time `updated_at`) is the last resort — a symbol outside Massive coverage with
 *     no Finnhub trades — and acts only while both trusted sources are quiet by the wall clock (the
 *     only clock it has): it folds into the developing bar's own bucket, or opens the WALL-CLOCK
 *     bucket when its own time lies in it — never a past bucket, never a future one, so it never
 *     closes a bucket early. It holds nothing (any trusted tick outranks it).
 *   • Quiet counts only ADMISSIBLE prints (reducer.tickAdmission — the caller's job): a print the
 *     reducer refuses never claims a bucket nor keeps its source live.
 *   • Never an older bucket than the developing / newest closed one (the reducer's rule too).
 * Pure. Returns {accept, arb} — `arb` = {bucket, src} the holder after this tick.
 * @param {{bucket:number, src:string}|null} arb
 * @param {{src:string, ms:number}} tick          its own time (UNTIMED: send / arrival time)
 * @param {{massive?:number|null, trade?:number|null}} last   each trusted source's newest trade (ms)
 * @param {object} state                          the key's snapshot (tf / grid / developing / bars)
 * @param {number} nowMs
 */
export function arbitrateTick(arb, tick, last, state, nowMs) {
  const no = { accept: false, arb }
  if (!tick || !finite(tick.ms) || !state) return no
  const tb = bucketOf(Math.floor(tick.ms / 1000), state)
  if (!finite(tb)) return no
  const devT = finite(state.developing?.t) ? state.developing.t : null
  const bars = state.bars
  const lastT = bars?.length ? bars[bars.length - 1].t : null
  if ((devT != null && tb < devT) || (lastT != null && tb <= lastT)) return no
  const quiet = (src, atMs) => !finite(last?.[src]) || atMs - last[src] >= SOURCE_QUIET_MS
  if (tick.src === TICK_SRC.UNTIMED) {
    if (!quiet(TICK_SRC.MASSIVE, nowMs) || !quiet(TICK_SRC.TRADE, nowMs)) return no
    const opensWall = finite(nowMs) && tb === bucketOf(Math.floor(nowMs / 1000), state) && (devT == null || tb > devT)
    if (tb !== devT && !opensWall) return no
    return { accept: true, arb }
  }
  if (tick.src !== TICK_SRC.MASSIVE && tick.src !== TICK_SRC.TRADE) return no
  const claim = { accept: true, arb: { bucket: tb, src: tick.src } }
  if (arb && arb.bucket === tb) {
    if (arb.src === tick.src) return { accept: true, arb }
    return quiet(arb.src, tick.ms) ? claim : no
  }
  if (arb && arb.bucket > tb) return no
  return tick.src === TICK_SRC.MASSIVE || quiet(TICK_SRC.MASSIVE, tick.ms) ? claim : no
}

const finite = (x) => typeof x === 'number' && Number.isFinite(x)
const _num = (x) => (x != null && finite(Number(x)) ? Number(x) : null)
const tMs = (t) => (t > 1e11 ? t : t * 1000)

/** The ET trading date of a ms instant (the day the live day-volume belongs to). */
function etDay(ms) { return computeBarTime('D', Math.floor(ms / 1000)) }

/** Period (`D`/`W`/`M`) label-unix of a unix second. */
function periodOf(tf, sec) { return dateLabelToUnix(computeBarTime(tf, sec)) }

/**
 * How much of minute `m`'s volume may the base hold already? That much of it is never added.
 *   * a minute that starts after the arrival minute and the skew margin: nothing.
 *   * `st.cut` (ms, `uct.dayLive`): every trade after it is later than the base. A minute that starts after it: nothing. One that was
 *     running: what its FIRST frame from after it holds; all it grows by from there is new. ⛔ Not what its last frame from before it held: a
 *     feed that stood still in between brings trades the base has.
 *   * any other minute, or a frame that does not say when its newest trade was: all of it.
 */
function _heldOf(st, m, anchor) {
  if (m.t >= anchor) return 0
  const was = st.minutes.get(m.t)?.held ?? Infinity
  if (!finite(st.cut) || !finite(m.ts)) return was
  if (m.t * 1000 >= st.cut) return 0
  return m.ts > st.cut ? Math.min(was, m.v) : was
}

/**
 * Pure D/W/M fold step. `st` = {base, anchor, cut, minutes: Map<t, {h,l,c,v,held}>, rev}; `anchor` =
 * foldAnchor(arrival of the base), `cut` = its arrival + FOLD_CUT_MARGIN_MS (null: the anchor alone), `from` = the first minute
 * that may set the price of a base the stream made (null: the server's, by the anchor), `keeps`: `uct.dayLive`. Returns the
 * frame to dispatch (or null); mutates `st`.
 * @param {object} st
 * @param {{t:number,o:number,h:number,l:number,c:number,v:number,ts?:number|null}} m   a 1m bar (unix s); `ts`: its newest trade (ms)
 * @param {string} tf
 */
export function foldMinute(st, m, tf, rev) {
  if (!st.base || !m || !finite(m.t) || !finite(m.c)) return null
  if (!isRthBar(m.t)) return null                       // the period bar is RTH (TradingView)
  if (periodOf(tf, m.t) !== st.base.t) return null      // another period: the next REST opens it
  const anchor = finite(st.anchor) ? st.anchor : Infinity   // no anchor ⇒ never add volume
  // A minute that ended before the base arrived adds nothing the base lacks except, at
  // most, an extreme the cache missed — H/L only; its close is older than the base's.
  // (Of a base the stream made, what is older ended before the base's own last frame: `from`.)
  const closeFrom = st.from ?? anchor - 60 - FOLD_SKEW_MARGIN_S
  st.minutes.set(m.t, { h: m.h, l: m.l, c: m.c, v: m.v, held: _heldOf(st, m, anchor), closes: m.t >= closeFrom })
  let h = st.base.h, l = st.base.l, v = st.base.v, c = st.base.c, lastT = -Infinity
  for (const [t, x] of st.minutes) {
    if (finite(x.h)) h = Math.max(h, x.h)
    if (finite(x.l)) l = Math.min(l, x.l)
    if (x.v > x.held) v += x.v - x.held
    if (x.closes && t > lastT) { lastT = t; c = x.c }
  }
  st.rev = Math.max(st.rev ?? -Infinity, finite(rev) ? rev : -Infinity)
  const bar = { t: st.base.t * 1000, o: st.base.o, h: Math.max(h, c), l: Math.min(l, c), c, v, final: false }
  const sent = finite(rev) ? rev : st.rev
  if (st.keeps && finite(sent)) return { t_s: st.base.t, bar, rev: sent, priceRev: Math.min(sent, (m.t + 60) * 1000 - 1) }
  return { t_s: st.base.t, bar, rev: finite(st.rev) ? st.rev : null }
}

/**
 * ⭐ THE PERIOD BAR'S VOLUME FROM THE LIVE DAY-VOLUME SOURCE (P3-S2b) — when push is not the
 * live source (prod: VITE_REALTIME_BARS=0), the D/W/M developing bar's volume moves with the
 * live-price feed's cumulative DAY volume — but the SERVER's period bar is the definition:
 *   the server's D bar is the Massive DAILY aggregate (all of the day's trades, extended hours
 *   included); the feed's day volume is the snapshot's regular-session `day.v` during RTH and a
 *   summed-aggregates total outside it. Two different definitions — so the feed never REPLACES
 *   the server's number. It only adds what traded SINCE the server's bar arrived:
 *   v = base.v + (dayVol − dayVol at arrival), for D, W and M alike. An unknown arrival reading,
 *   or another trading day than the arrival's, adds nothing (v ≤ truth until the next REST answer,
 *   as the 1m fold); the reducer never lowers the bar's volume within its period (S4).
 * ⛔ THE FEED'S VOLUME CHANGES DEFINITION AT THE OPEN AND THE CLOSE (P3-S2c): pre-market it is a
 * summed-aggregates total, at 09:30 it becomes the regular-session `day.v` — which restarts BELOW the
 * pre-market total. A delta across that switch would freeze the bar (dayVol < dayVol0) and
 * under-count for the whole morning. So the anchor records the feed's definition (`def0`: 'rth' |
 * 'ext', from the snapshot's ext_session, else the clock) and `anchorTick` RE-ANCHORS only when the
 * definition or the day changes: dayVol0 = the reading now, vBase = the volume already shown (never
 * lower); the first RTH tick after a pre-market anchor asks the server for the bar (what traded
 * between 09:30 and that tick).
 * ⛔ WITHIN ONE DEFINITION AND DAY A FALLING READING IS NOT A NEW ANCHOR (a stale / lagging snapshot
 * dips and recovers): re-anchoring down would count the recovery twice. The fold keeps the reading's
 * HIGH-WATER MARK (`hwm`): v = vBase + (hwm − dayVol0).
 * Pure; `st` = the fold state ({base, vBase, dayVol0, hwm, day0, def0}). Returns the volume or null.
 */
export function periodTickVolume(st, tf, dayVol, day) {
  if (!st?.base || !finite(dayVol) || dayVol <= 0) return null
  if (!finite(st.dayVol0) || st.day0 !== day) return null
  const bv = finite(st.vBase) ? st.vBase : (finite(st.base.v) ? st.base.v : 0)
  const hwm = Math.max(finite(st.hwm) ? st.hwm : st.dayVol0, dayVol)
  return bv + Math.max(0, hwm - st.dayVol0)
}

/**
 * Re-anchor the fold when the feed's reading is no longer comparable with its anchor (another
 * definition / day, no anchor yet); else only raise the high-water mark. Mutates `st`. `heldV` = the period bar's
 * volume on screen. Returns {reanchored, toRth} — toRth: an anchor taken under another definition
 * (pre-market) met the first regular-session reading (the caller asks the server once).
 */
export function anchorTick(st, { dayVol, day, def, heldV }) {
  if (!st?.base || !finite(dayVol) || dayVol <= 0) return { reanchored: false, toRth: false }
  if (finite(st.dayVol0) && st.day0 === day && st.def0 === def) {
    st.hwm = Math.max(finite(st.hwm) ? st.hwm : st.dayVol0, dayVol)   // a dip never re-anchors
    return { reanchored: false, toRth: false }
  }
  const toRth = def === 'rth' && finite(st.dayVol0) && st.def0 != null && st.def0 !== 'rth'
  const bv = finite(st.vBase) ? st.vBase : (finite(st.base.v) ? st.base.v : 0)
  st.vBase = Math.max(bv, finite(heldV) ? heldV : 0)
  st.dayVol0 = dayVol; st.hwm = dayVol; st.day0 = day; st.def0 = def
  return { reanchored: true, toRth }
}

/**
 * @param {object} o
 * @param {ReturnType<import('./registry').createRegistry>} o.registry
 * @param {object} [o.stream]  barsStreamManager-shaped ({subscribe, getStatus})
 * @param {object} [o.candle]  realtimeCandle-shaped ({subscribe, getLastTrade})
 * @param {object} [o.prices]  priceStreamManager-shaped ({subscribe, getSnapshot})
 * @param {(key:string, lastBarT:number|null, lost?:boolean) => void} [o.onReconnect]  gap-backfill hook (network.kick)
 * @param {(key:string) => void} [o.onReanchor]  a D/W/M fold re-anchored into the regular session, or a day without its candle
 *   (`_oweDay`) (network.kick: one read of the period bar)
 * @param {(key:string) => boolean} [o.onScreen]  a chart of `key` is on screen, not only a hidden layer's (network.onScreen)
 * @param {() => number} [o.stampNow]  the clock a final's `since` is read on (default `now`): the store passes the server's
 *   RAW estimate (lib/serverClock serverStampNow), never serverNow's never-backwards hold, which runs up to the member
 *   clock's error AHEAD in a page's first seconds and would date a subscription late (a bucket's own close then read as
 *   a replay)
 * @param {() => boolean} [o.clockSure]  is `stampNow` the server's time, or the member's PC's own (nothing heard of the server's yet)?
 * @param {(key:string, cb:() => void) => (() => void)} [o.onAnswered]  `cb` at each answer of the key's own request, its rows
 *   already in the store (network.subscribeAnswered); returns its unsubscribe. None: no chart waits (`_answerFirst`)
 * @param {() => boolean} [o.pushEnabled]  the push feed build gate (lib/realtimeBarsGate, the
 *   ONE owner legacy Writer B's useRealtimeBars reads). Off ⇒ no stream subscription and the push
 *   feed never counts as delivering, so the tick fallback is the live source (as legacy).
 */
export function createLiveFeed({
  registry, stream = barsStream, candle = candleFeed, prices = priceStream,
  onReconnect = null, onReanchor = null, onAnswered = null, onScreen = () => true, now = () => Date.now(), stampNow = now, clockSure = () => true, pushEnabled = realtimeBarsEnabled,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h),
} = {}) {
  // key → { refs, charts (those of a chart: the others are early asks'), off: Function[], fold?, take?, and what may wait
  //   (`_answerFirst`): strict, due, free, joined, later, timer, day }
  const attached = new Map()
  // ⭐ A ROW AHEAD OF THE MEMBER (2026-11-25): its PUSH frames only, as an `ahead` pair (lib/barsStreamManager), so its copy
  // is as current as the chart on screen when the member reaches it (prefetch.createNeighborHold `live`). No tick fallback:
  // the trade feed and the price stream are the chart's, and a row ahead is not on screen. Beside a chart's full attach of
  // the same key, the chart's subscription dispatches and this one stays silent: each frame reaches the store once.
  const pushOnly = new Map()   // key → { refs, off, joined, left }

  function streamTf(p) { return isDateTf(p.tf) ? '1' : p.tf }
  function streamSession(p, session) { return p.session || session || 'rth' }

  /** Is the push feed delivering for this key? (D/W/M: the 1m stream it folds.) */
  function isStreamLive(key, session) {
    const p = parseKey(key)
    if (!p || !stream?.getStatus || !pushEnabled()) return false
    try { return !!stream.getStatus(p.sym, streamTf(p), streamSession(p, session))?.delivering } catch { return false }
  }

  /** `since` (ms, this feed's clock: the server's): when this subscription of the key began. The reducer reads a final of a
   *  bucket that ended well before it as a REPLAYED one (a connect-time snapshot or a post-seed re-offer, never the bucket's
   *  own close): reducer applyPush `REPLAY_LAG_SEC`. */
  function _dispatchFrame(key, data, since = null) {
    const final = data?.final === true || data?.bar?.final === true
    registry.dispatch(key, { type: final ? ACTION.PUSH_FINAL : ACTION.PUSH_BAR, key, event: data, ...(final && Number.isFinite(since) ? { since } : {}) })
  }

  /**
   * ⭐ THE ANSWER FIRST, THEN A LATER CANDLE (2026-12-29). A chart's pair is on the stream ~0.2 s after the press now (it was
   * ~0.8 s), so its first frames can land before the key's own answer. On a copy read before the bucket rolled, they opened a
   * LATER candle over the bars the copy lacks, or shut its half-formed one as it stood; and a copy whose newest candle is the
   * running one reads as current (prefetch._bucketsBehind), so it painted that way until the answer.
   *   * `strict`: from a chart's first subscribe until its key's answer nothing live opens a candle later than the newest one
   *     the copy has from the server. A push frame is kept, and lands right behind the answer's rows in its order; a tick is
   *     left out (the answer holds a newer price). A frame of a candle the copy HAS lands at once: a current copy moves with the
   *     first frame. A D/W/M bar folds every minute into its base, so all of its minutes wait for the answer's base.
   *   * ⛔ (review of #6845: a roll between the answer and the stream's first frame, 5 of 240 presses right then painted the
   *     closed candle half-formed) A STREAM JOINS A COPY ONLY WHERE NOTHING IS MISSING BEFORE ITS CANDLE (`_place`). Until the
   *     chart is on screen (`free`), or while its own answer is on its way (`due`), a first frame that does not follow the copy
   *     waits: for the next answer, or for the stream's own final of the candle in between. From the frame that joins it on
   *     (`joined`, until a break) the stream carries the copy, as on screen. A chart not opened yet (`early`) goes by this rule
   *     alone: what follows its copy needs no answer.
   * Not for a key this feed kept current until now: a row ahead (`pushOnly`) whose stream delivers, the same chart changing its
   * session (`answerDue` is the store's word that a request is on its way). An error is an answer too; a delta REFUSED for a
   * new history is not (it landed no row: the full read it asks for at once is). And a chart on screen (`want`), or one a
   * press waits for (`pressed`), waits so long and no longer, whatever the network does (`_atMost`): then everything lands as it
   * comes, as it always did. A hidden one nobody asked for waits as long as it takes, so it is whole when it is shown.
   */
  function _answerFirst(key, session, a, early) {
    const kept = pushOnly.get(key)?.joined === true && isStreamLive(key, session)
    if (kept) a.joined = true
    if (kept && !early) return
    a.free = false
    a.strict = a.due = !early
    a.off.push(onAnswered(key, () => {
      const s = registry.peek(key)
      if (s?.needsFull && !s.error) return   // refused (reducer applyRest): the full read's landing calls this again
      a.strict = a.due = false
      _release(a)
    }), () => { a.later = null; if (a.timer != null) clearTimer(a.timer) })
  }
  /** What waits lands now, in its order; what still does not follow goes on waiting. ⛔ Each is judged on its own (`more`): the copy's
   *  own candle, told again, does not let in the one behind it, whose own closing nobody here has heard. */
  function _release(a) {
    const kept = a.later   // [{ t, final, land }], oldest first
    a.later = null
    if (kept) kept.forEach((f, i) => a.take(f, i < kept.length - 1))
  }
  /**
   * How long `a` waits from now, whatever the network does: ANSWER_FIRST_MS for a candle that follows its copy (and for a chart
   * with no copy at all), LATER_FIRST_MS for one that does not.
   * ⛔ (2026-12-30) THE SECOND IS LONGER BECAUSE A CHART MAY BE A MOMENT OLD, NOT WRONG. Landed after a second, such a candle was
   * drawn right behind a copy that lacks the ones before it, or shut its half-formed one as it stood, until the answer came: 68 of
   * 365 made-up presses whose answer took 1.1 to 2.6 s; waiting for it, none. (An answer over a second late: 1 to 4 in 100 presses
   * of 2026-12-30.) `uct.wholeFirst` = '0' (liveSoonSwitch): one second for both, as before; and so for a D / W / M bar, whose
   * minutes fold into the bar the copy has.
   */
  function _atMost(a) {
    if (a.timer != null) return
    const over = () => { a.timer = null; a.due = false; _release(a) }
    a.timer = setTimer(() => {
      a.strict = false; a.free = true
      if (!a.due || a.day || !wholeFirstOn()) { over(); return }   // (not due: the answer is in)
      a.timer = setTimer(over, LATER_FIRST_MS - ANSWER_FIRST_MS)
      _release(a)
    }, ANSWER_FIRST_MS)
  }
  /** Keep a frame for later. The next frame of a candle that is still forming holds all of the one before it. */
  function _keep(later, f) {
    const n = later.length - 1
    if (n >= 0 && later[n].t === f.t && !later[n].final) later[n] = f; else later.push(f)
  }

  /**
   * How does a candle at `t` (unix s) stand to the newest one the copy of `key` has from the server (a tick's own candle is not
   * one)? 'older', 'same', 'next' (nothing is missing before it), 'later' (something may be), 'first' (there is no copy).
   * Nothing is missing when the copy's newest candle is complete and no bucket lies in between but one the server vouched for
   * (reducer liveGapStart). Complete: a closed row; a forming one written at or after its bucket's end (prefetch
   * `_devHoldsFrontier`). ⛔ Not a row a later live candle closed as it stood. ⛔ And the server's proof is read as the paint reads
   * it (reducer `provenTo`, the store's own mark of a gap too).
   */
  function _place(key, t) {
    const s = registry.peek(key)
    const rows = s?.bars, last = rows?.length ? rows[rows.length - 1] : null
    const d = s?.developing ?? null
    const dev = d && d.src !== DEV_SRC.TICK && !d.provisional ? d : null
    const held = dev ?? last
    if (!held) return 'first'
    if (t <= held.t) return t < held.t ? 'older' : 'same'
    const whole = dev ? finite(dev.rev) && dev.rev >= bucketEnd(dev.t, s) * 1000
      : last.fin === true || (!d && last.src !== 'push' && last.src !== 'tick')
    if (!whole) return 'later'
    // (a copy of 1m - 30m has the rows, and the proof, of both sessions)
    return liveGapStart({ ...s, verifiedThrough: provenTo(s) }, held.t, t, Number(s.tf) < 60 ? 'eth' : undefined) == null ? 'next' : 'later'
  }

  /** The live-price feed's cumulative day volume for `sym` (or null). */
  function _dayVol(sym) {
    try { const v = Number(prices?.getSnapshot?.()?.prices?.[sym]?.volume); return finite(v) && v > 0 ? v : null } catch { return null }
  }

  /** The feed volume's definition right now. The server's `ext_session` is the session STRING
   *  ('pre_market' | 'post_market') during an extended session with a print, else null
   *  (api/routers/live_prices.py, massive._ext_price_for) — null cannot tell "regular" from an
   *  empty extended read, so it falls back to the clock. */
  function _feedDef(sym, tsMs) {
    try {
      const x = prices?.getSnapshot?.()?.prices?.[sym]
      if (x && x.ext_session != null && x.ext_session !== false) return 'ext'
    } catch { /* fall through to the clock */ }
    return isRthBar(Math.floor(tsMs / 1000)) ? 'rth' : 'ext'
  }

  function _dispatchTick(key, session, price, tsMs, a = null) {
    const live = isStreamLive(key, session)
    if (live || !finite(price) || !finite(tsMs)) return   // S6: push owns the developing bar
    const p = parseKey(key)
    const event = { price, ts: tsMs }
    if (p && isDateTf(p.tf)) {
      // The period bar is RTH (TradingView) — the same rule as the 1m fold (foldMinute).
      if (!isRthBar(Math.floor(tsMs / 1000))) return
      const f = a?.fold
      const sec = Math.floor(tsMs / 1000)
      // Volume only for the base's own period (a tick of a NEW period opens it at the next answer).
      if (f?.base && periodOf(p.tf, sec) === f.base.t) {
        const dayVol = _dayVol(p.sym), day = etDay(tsMs)
        const held = registry.getSnapshot(key).developing
        const r = anchorTick(f, { dayVol, day, def: _feedDef(p.sym, tsMs), heldV: held && held.t === f.base.t ? held.v : null })
        if (r.toRth) { try { onReanchor?.(key) } catch { /* never break the feed */ } }
        const v = periodTickVolume(f, p.tf, dayVol, day)
        if (v != null) event.v = v
      }
    }
    registry.dispatch(key, { type: ACTION.TICK_FALLBACK, key, event }, { streamLive: live })
  }

  /**
   * ⭐ (2027-01-01) THE MARKET TRADES A DAY THE CHART HAS NO CANDLE OF (a week, a month): its question comes soon, not at its next turn. Only the
   * server opens a day, and a chart asks it every five minutes from whenever it was opened: on screen at 09:30, it showed yesterday's candle as
   * the newest for up to that long while its ticker traded (260 to 300 s in tests on the real chart). The answer goes the way it always went.
   * ⛔ FOUR QUESTIONS AT MOST, each of them for a live regular trade of a session day, a chart on screen (not a hidden layer's) and rows that end
   * before that day. So none for a day that has not opened, a holiday, a halted name, an index (no trades here), a coin (it has a pace of its own).
   * A page in the background keeps the question until it is seen again, as it keeps every other (network `_tick`).
   */
  function _oweDay(key, a, p, t) {
    const o = a.owe
    if (o.timer != null || !dayOpensOn() || !isRthBar(t) || pairCandidate(p.sym) || !isTradingDay(etDateOf(t))) return
    const day = periodOf(p.tf, t)
    if (o.day !== day) { o.day = day; o.n = 0 }
    // ⛔ A candle one price opened is not the day's (review of #7119: the first price before the first minute left a flat one standing until the next
    // turn): the newest row the server gave decides, as in `_place`. (No rows yet: the chart's own first answer is on its way.)
    const lacks = () => {
      const s = registry.peek(key), d = s?.developing
      return (d && d.src !== DEV_SRC.TICK && !d.provisional ? d : s?.bars?.at(-1))?.t < day && onScreen(key)
    }
    if (o.n >= NEW_DAY_ASK_MS.length || !lacks()) return
    const [least, more] = NEW_DAY_ASK_MS[o.n]
    o.timer = setTimer(() => {
      o.timer = null
      if (!lacks()) return
      o.n++
      try { onReanchor?.(key) } catch { /* never break the feed */ }
    }, least + Math.random() * more)
  }

  function _attach(key, session, answerDue, early = false) {
    const p = parseKey(key)
    const off = []
    const a = { refs: 0, charts: 0, off, fold: null, arb: null, live: { massive: null, trade: null }, since: stampNow(), opened: null,
      strict: false, due: false, free: true, joined: false, later: null, timer: null, take: null,   // (`_answerFirst`)
      day: !!p && isDateTf(p.tf),
      again: null,    // (attach) the second ask of a chart whose stream was asked for before it
      owe: { day: null, n: 0, timer: null } }   // (`_oweDay`) the day (week, month) asked for, how often, the question planned
    off.push(() => { clearTimer(a.again); clearTimer(a.owe.timer) })
    if (!p || p.window) return a   // a replay slice has no live edge
    if ((answerDue || early) && typeof onAnswered === 'function' && liveSoonOn()) _answerFirst(key, session, a, early)   // (off: exactly as before)
    const sTf = streamTf(p)
    const sSess = streamSession(p, session)

    // ⭐ THE D/W/M FOLD BASE — one owner for BOTH live sources (the push 1m fold and the tick
    // fallback's volume): the SERVER's developing period bar; anchor = its arrival (P3-S2b: tracked
    // whether or not push is on, so the tick fallback folds the same period bar).
    if (isDateTf(p.tf)) {
      const keepsUp = dayLiveOn()
      a.fold = { base: null, anchor: null, cut: null, from: null, keeps: keepsUp, minutes: new Map(), rev: null, dayVol0: null, hwm: null, day0: null, def0: null, vBase: null,
        own: false, left: null }   // (its own frame is landing; the candle as that left it)
      // a candle the fold goes on from: the server's own, or (`keepsUp`) what the stream has made of it since
      const stands = (d) => !!d && !d.ticked && (d.src === DEV_SRC.SERVER || (keepsUp && d.src === DEV_SRC.PUSH))
      const rebase = (d) => {
        const made = d.src === DEV_SRC.PUSH && finite(d.rev) ? d.rev : null   // (the stream's own: when its last frame was sent)
        a.fold.base = d; a.fold.anchor = foldAnchor(Math.max(now(), made ?? -Infinity)); a.fold.minutes = new Map()
        a.fold.from = made == null ? null : Math.floor(made / 60000) * 60
        a.fold.cut = keepsUp && clockSure() ? stampNow() + FOLD_CUT_MARGIN_MS : null
        a.fold.dayVol0 = _dayVol(p.sym); a.fold.hwm = a.fold.dayVol0; a.fold.day0 = etDay(now()); a.fold.def0 = _feedDef(p.sym, now()); a.fold.vBase = null
      }
      off.push(registry.subscribe(key, (s) => {
        const d = s.developing
        if (a.fold.own) return
        // (a bar the tick fallback touched is still `src: server` but no longer the server's values)
        if (stands(d) && d !== a.fold.base && d !== a.fold.left) rebase(d)
        else if (!d) { a.fold.base = null; a.fold.minutes = new Map() }
      }))
      const d0 = registry.getSnapshot(key).developing
      if (keepsUp ? stands(d0) : d0 && d0.src === DEV_SRC.SERVER) rebase(d0)
    }
    // Must a candle that stands so to the copy (`_place`) wait? (`_answerFirst`)
    const waits = (at) => (a.strict ? at !== 'older' && at !== 'same'
      : at === 'first' ? !a.charts                     // (nobody but an early ask holds it: a candle alone is not a chart)
        : at === 'later' && !a.joined && (a.due || !a.free))
    const { day } = a
    a.take = (f, more = false) => {
      const at = day ? (a.strict ? 'later' : 'same') : a.strict || !a.joined || !a.charts ? _place(key, f.t) : 'same'
      if (waits(at)) { _keep(a.later ??= [], f); return }
      if ((at === 'same' || at === 'next') && !a.later && !more) a.joined = true   // (while others wait, something is still missing)
      f.land()
      if (a.later && !a.strict) _release(a)            // (a final can be what the others waited for)
    }
    // ⛔ THE PUSH FEED IS DARK UNLESS ITS BUILD GATE IS ON (barsStreamManager does not gate itself).
    let unsub = null
    if (pushEnabled() && (isIntradayTf(p.tf) || isDateTf(p.tf))) {
      unsub = stream.subscribe(p.sym, sTf, {
        session: sSess,
        soon: liveSoonOn(),   // (2026-12-29) a chart's candle: its pair never waits for the other charts' changes to settle
        renew: renewOn,       // (2026-12-31) ...and its connection is replaced before the host ends it (asked when it is due)
        keeps: true,
        ...(early ? { early: true } : {}),
        onBar: (data) => {
          const b = data?.bar
          const t = finite(data?.t_s) ? data.t_s : Math.floor(tMs(b?.t) / 1000)
          const land = () => {
            if (!day) { _dispatchFrame(key, data, a.since); return }
            if (!b) return
            const f = a.fold, frame = foldMinute(f, { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, ts: _ms(_num(b.trade_ts)) }, p.tf, data.rev)
            if (!frame) { _oweDay(key, a, p, t); return }
            f.own = true
            try { f.left = registry.dispatch(key, { type: ACTION.PUSH_BAR, key, event: { sym: p.sym, ...frame } })?.developing ?? null } finally { f.own = false }
          }
          a.take({ t, final: data?.final === true || b?.final === true, land })
        },
        onReconnect: (lastBarT, lost) => { a.joined = false; try { onReconnect?.(key, lastBarT, lost) } catch { /* never break the pool */ } },
      })
      off.push(unsub)
    }

    // Tick fallback: ONE source per bucket (arbitrateTick), each tick at its OWN trade time. The
    // holder lives here with the key's subscriptions (no invalidation needed: it names a bucket, and
    // a later bucket or a quiet holder replaces it).
    const tick = (src, price, ms) => {
      if (!finite(price) || !finite(ms) || isStreamLive(key, session)) return
      const st = registry.peek(key) ?? { key, sym: p.sym, tf: p.tf, bars: [], developing: null }
      // A print the reducer would refuse (sanity, a closed / past bucket) neither claims a bucket
      // nor keeps its source live — else a stream of refused prints froze the bar (#1157 review).
      const adm = tickAdmission(st, { price, ts: ms })
      if (!adm) return
      if ((a.strict || a.due || a.later) && waits(_place(key, adm.t))) return   // (`_answerFirst`)
      if (src !== TICK_SRC.UNTIMED) a.live[src] = Math.max(finite(a.live[src]) ? a.live[src] : -Infinity, ms)
      // the period bar is RTH: an extended-hours print (it still proves its source live) never
      // claims the day (see _dispatchTick)
      if (isDateTf(p.tf) && !isRthBar(Math.floor(ms / 1000))) return
      const r = arbitrateTick(a.arb, { src, ms }, a.live, st, now())
      if (!r.accept) return
      const before = registry.peek(key)?.developing ?? null
      _dispatchTick(key, session, price, ms, a)
      const after = registry.peek(key)?.developing ?? null
      // The holder is committed only once the bar took the print (it moved, or already shows it).
      if (after && (after !== before || (after.t === r.arb?.bucket && after.c === price))) a.arb = r.arb
    }
    const fallback = () => _fallback(p, off, tick)
    // (2026-12-29) a chart not opened yet has its push frames only: the trade feed and the price stream are a chart's
    if (early) a.opened = () => { a.opened = null; unsub?.opened?.(); fallback() }
    else fallback()
    return a
  }

  function _fallback(p, off, tick) {
    if (candle?.subscribe) {
      off.push(candle.subscribe(p.sym, () => {
        const tr = candle.getLastTrade?.(p.sym)
        if (tr) tick(TICK_SRC.TRADE, Number(tr.price), _num(tr.tradeMs))
      }))
    }
    if (prices?.subscribe) {
      const onPrice = () => {
        const x = prices.getSnapshot?.()?.prices?.[p.sym]
        if (!x) return
        const lt = liveTickTime(x, now())
        tick(lt.trusted ? TICK_SRC.MASSIVE : TICK_SRC.UNTIMED, Number(x.price), lt.ms)
      }
      // a DATA listener: the bar store takes every publish at once, on every device (the live readouts' gate,
      // components/chart/liveUiQueue.js, holds a readout's re-render on a slow device; the candle's data never)
      onPrice.liveData = true
      off.push(prices.subscribe([p.sym], onPrice))
    }
  }

  function _attachPushOnly(key, session) {
    const p = parseKey(key)
    const off = []
    const since = stampNow()
    // `joined`: as a chart's (`_answerFirst`). `left`: the newest candle left out since (unix s): the copy is behind its stream
    const b = { refs: 0, off, joined: false, left: null }
    if (p && !p.window && isIntradayTf(p.tf) && pushEnabled()) {
      off.push(stream.subscribe(p.sym, streamTf(p), {
        session: streamSession(p, session),
        ahead: true,
        keeps: true,
        onBar: (data) => {
          const a = attached.get(key)
          if (a) { b.joined = a.joined; b.left = a.later?.at(-1).t ?? null; return }   // (the chart's own subscription lands it)
          // ⛔ (2026-12-29) a candle that does not follow the copy is left out: it shut a half-formed one as it stood. The
          // row's answer, or the stream's final of the candle in between, brings the copy up; the next frame then follows
          if (!b.joined && liveSoonOn()) {
            const t = finite(data?.t_s) ? data.t_s : Math.floor(tMs(data?.bar?.t) / 1000)
            const at = _place(key, t)
            if (at === 'later' || at === 'first') { b.left = t; return }
            if (at !== 'older' && !(t < b.left)) { b.joined = true; b.left = null }
          }
          _dispatchFrame(key, data, since)
        },
        onReconnect: () => { b.joined = false },
      }))
    }
    return b
  }

  return {
    /** Start the live subscriptions of `key` (refcounted). Returns its detach function.
     *  `pushOnly`: a row ahead of the member (its push frames only, as an `ahead` pair; see `pushOnly` above).
     *  `answerDue`: the key's own request goes out with this subscribe (see `_answerFirst`).
     *  `early`: the chart is not opened yet (a name still being typed, a row under the pointer): its push frames only, asked at
     *  once (lib/barsStreamManager `early`); the chart that attaches finds the stream, and what it sent, here. */
    attach(key, { session = 'rth', pushOnly: ahead = false, answerDue = false, early = false } = {}) {
      if (ahead) {
        let b = pushOnly.get(key)
        if (!b) { b = _attachPushOnly(key, session); pushOnly.set(key, b) }
        b.refs++
        let gone = false
        return () => {
          if (gone) return
          gone = true
          if (--b.refs > 0) return
          for (const f of b.off) { try { f?.() } catch { /* ignore */ } }
          pushOnly.delete(key)
        }
      }
      let a = attached.get(key), goesOn = shortProofOn()
      if (!a) { a = _attach(key, session, answerDue, early); attached.set(key, a) } else if (!early && !a.charts) {
        // (an early ask alone held it. The chart's own answer is on its way now; and if its copy has left the store meanwhile
        // it starts as any other chart. No answer due: a chart that was here goes on in another session, as on screen: index
        // `_fitLive`)
        if (!answerDue) goesOn = a.free = true
        else if (!a.free) { a.due = true; a.strict = !registry.peek(key)?.bars?.length }
        a.opened?.()
        // ⛔ EVERY CHART ASKS A SECOND TIME, ~1 s after the first, BECAUSE ITS STREAM OPENS (network.kick); this one's was asked for
        // before it. Pressed right after a roll, before the server had stored the last minute, a 5m candle stayed short of it for
        // 30 s, to the next poll (review of #6845). Not sooner: the first answer, landing, plans the next poll over an earlier kick.
        clearTimer(a.again)
        a.again = setTimer(() => { try { onReconnect?.(key, null) } catch { /* never break the feed */ } }, ANSWER_FIRST_MS)
      }
      a.refs++
      if (!early) a.charts++
      // ⛔ (2026-12-30, COIN on 4 of 6 boards) What waits is looked at again, by the rules that hold now: a first frame that came
      // before the browser's copy was read followed nothing then, and stayed with those that wait until the server's answer.
      // (`uct.shortProof` = '0', liveSoonSwitch: only when no answer is due, as before)
      if (goesOn) _release(a)
      let done = false
      return () => {
        if (done) return
        done = true
        // (an early ask may hold it on: not on screen any more. ⛔ And the wait of the chart that left is over: run out with nobody there,
        // it counted for the next one, whose live candle stood alone until the browser's copy was read)
        if (!early && --a.charts === 0) { a.free = false; clearTimer(a.timer); a.timer = null }
        if (--a.refs > 0) return
        for (const f of a.off) { try { f?.() } catch { /* ignore */ } }
        attached.delete(key)
      }
    },
    isStreamLive,
    /** May a chart not opened yet be on the stream (`early`)? The push feed is on, and so is the switch (liveSoonSwitch). */
    earlyOn: () => !!pushEnabled() && liveSoonOn(),
    /** (2026-12-29) A chart ON SCREEN draws `key` from now on (subscribed shown, or its hidden layer was just shown): if no
     *  stream connection carries it yet, it goes before the hidden charts' (lib/barsStreamManager `want`). */
    want(key, session) {
      const a = attached.get(key)
      if (a) { a.free = true; if (a.strict || a.due) _atMost(a); else _release(a) }   // (`_answerFirst`)
      const p = parseKey(key)
      if (!p || p.window || !pushEnabled() || !liveSoonOn()) return
      try { stream.want?.(p.sym, streamTf(p), streamSession(p, session)) } catch { /* the regroup carries it */ }
    },
    /** (2026-12-31) `key`'s chart is shown in this very task: a frame of its pair that waits for the page's pace lands now. */
    takeNow(key) {
      const p = parseKey(key)
      if (!p || p.window || !pushEnabled()) return
      try { stream.takeNow?.(p.sym, streamTf(p), streamSession(p)) } catch { /* its timer brings it */ }
    },
    /** (2026-12-29) A PRESS waits for `key` from now on, its chart still hidden (prefetch.prepareForDisplay): its later candles
     *  wait from here as on screen (`_atMost`), and no longer. Asks the stream nothing: its subscribe did. */
    pressed(key) {
      const a = attached.get(key)
      if (!a || !(a.strict || a.due || a.later)) return
      if (!a.charts) a.due = true                                  // (its chart, and the chart's request, come with the press)
      _atMost(a)
    },
    /** Since when (ms) the push stream has delivered `key` without a break (lib/barsStreamManager `liveSince`), or null:
     *  not delivering, push off, or not an intraday key. prefetch._bucketsBehind: a copy the stream kept current through a
     *  bucket roll is as current as the chart on screen. */
    pushLiveSince(key, session) {
      return this.pushState(key, session)?.since ?? null
    },
    /** { since, lastBarT } of `key`'s push stream while it delivers without a break, else null. `lastBarT`: the bucket
     *  start (ms) of the newest frame the stream delivered (null: none) — a bucket after it had NO frame (prefetch rule a).
     *  `look`: the pool keeps nothing of the question (`candleState`). */
    pushState(key, session, look = false) {
      const p = parseKey(key)
      if (!p || p.window || !isIntradayTf(p.tf) || !stream?.getStatus || !pushEnabled()) return null
      // (frames of it wait, or were left out: whatever the stream delivers, it has not kept this copy current: `_answerFirst`)
      const a = attached.get(key)
      if ((a ? a.later : pushOnly.get(key)?.left) != null) return null
      try {
        const st = stream.getStatus(p.sym, streamTf(p), streamSession(p, session), look)
        if (!(st?.delivering && finite(st.liveSince))) return null
        return { since: st.liveSince, lastBarT: finite(st.lastBarT) ? st.lastBarT : null }
      } catch { return null }
    },
    /** (2026-12-30, field data only: prefetch `liveCandle`) Where a chart's subscription of `key` stands with its running candle, in
     *  the words of lib/switchSpeed LIVE_STATE: 0 nobody holds one, 1 its connection is not open, 2 open and no candle yet, 3 the
     *  stream's candle is in the store (nothing of it waits: `pushState`). null: the push feed is off. */
    candleState(key, session) {
      const p = parseKey(key)
      if (!p || !stream?.getStatus || !pushEnabled()) return null
      if (!attached.has(key)) return 0
      if (this.pushState(key, session, true)) return 3
      try { return stream.getStatus(p.sym, streamTf(p), streamSession(p, session), true)?.connected ? 2 : 1 } catch { return 1 }
    },
    /** The server's no-trade watermark for `key` on its push connection (lib/barsStreamManager `proof`, stream.py
     *  `event: through`): { since, through, lastBarT }, else null. Independent of `delivering`: a quiet name is exactly the
     *  one that sends no frame. prefetch._bucketsBehind rule a's second source. */
    pushProof(key, session) {
      const p = parseKey(key)
      if (!p || p.window || !isIntradayTf(p.tf) || !stream?.getStatus || !pushEnabled()) return null
      try {
        const pr = stream.getStatus(p.sym, streamTf(p), streamSession(p, session))?.proof
        if (!(pr && finite(pr.since) && finite(pr.through))) return null
        return { since: pr.since, through: pr.through, lastBarT: finite(pr.lastBarT) ? pr.lastBarT : null }
      } catch { return null }
    },
    /** Feed one push frame (tests / an external consumer). */
    applyFrame: _dispatchFrame,
    stats() { return { keys: attached.size, ahead: pushOnly.size } },
  }
}
