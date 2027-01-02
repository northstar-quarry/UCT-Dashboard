// Shared SSE connection pool for /api/stream/bars — the bars analog of
// priceStreamManager, kept in a SEPARATE module so the always-on price path
// (priceStreamManager.js) is byte-untouched (a bug here must never break live
// prices). DARK until VITE_REALTIME_BARS='1' (every consumer gates on it through
// lib/realtimeBarsGate.realtimeBarsEnabled — useRealtimeBars, data/barStore/liveFeed).
//
// Every useRealtimeBars() used to open its OWN EventSource per chart — the exact
// connection-multiplication class the price stream was pooled to kill. This owns
// all bar-stream connections: subscribers register a (sym,tf), the manager streams
// the deduped union over as few connections as the backend's 50-pair/connection
// cap allows (usually one), and dispatches each `bar` event ONLY to subscribers
// whose (sym,tf) matches — a pooled connection carries many pairs, so a global
// fan-out would apply MSFT's bar to an AAPL chart (the data-doubt blocker).
//
// Kill-switch: localStorage 'uct.barsPool.disabled' = '1' → no connection opens and
// every key reports not-delivering, so the consumer's barsPushActive goes false and
// the Finnhub writers stay authoritative (today's behavior). Runtime, no rebuild.
//
// Event ids (TERM-054): every server frame carries `id:`, and each bucket keeps
// the newest one it saw. When a bucket RECONNECTS (error backoff or watchdog —
// the same pairs coming back) it presents that id as `last_event_id`; a bucket
// built for a changed union is a new subscription and presents none. The server
// answers with `event: resume`: bars are last-value-wins, so resume is
// `not_applicable` and zero bars are replayed — each pair's next bar supersedes
// what was missed. The declaration is recorded (getLastResume) and is NOT a bar:
// it never reaches onBar, never touches per-key delivery state, and so never
// moves `delivering` or the single developing-bar writer. The existing
// onReconnect gap-backfill is unchanged.

import { registerRecoveryStream } from './recoveryRegistry'
import { serverNow } from './serverClock'
import { rebuildLeft, quickLeft, REBUILD_GATHER_MS, QUICK_MAX, QUICK_MAX_EARLY, QUICK_MAX_SHOWN, QUICK_WINDOW_MS } from './streamRebuildDelay'
import { STREAM_RECONNECT_CAP_MS, LIVE_CANDLE_CADENCE_MS, liveCandleCadenceMs } from '../utils/streamStatus'
import { installPageUnloading, isPageUnloading, notifySoon } from './pageUnloading'
import { holdEdgeFresh } from './edgeEntitlement'
import { afterPaint } from '../utils/afterPaint'

export const MAX_BARS_PAIRS = 50   // mirror of api/routers/stream.py MAX_BARS_PAIRS
// ⭐ THE ROWS AHEAD (2026-11-25). A watchlist puts the next 1-2 rows the member is moving towards on this stream
// (`subscribe(..., { ahead: true })`, data/barStore/prefetch.createNeighborHold `live`), so the first press after a minute
// roll finds that row's copy as current as the chart on screen. They are SPECULATIVE pairs:
//   * on the wire as `ahead=` beside `bars=`, so the server can admit them within its own budget and shed them first under
//     load (api/routers/stream.py, STREAM_MAX_AHEAD_PAIRS); a server that does not know `ahead=` subscribes none of them;
//   * they ride the connections the charts already open and only fill the room those leave (the 50-pair cap counts both):
//     ahead pairs alone open NO connection, and never a second one;
//   * at most AHEAD_MAX_PAIRS per page, the oldest subscriptions first;
//   * a pair any ordinary subscriber (a chart) holds is an ordinary pair.
export const AHEAD_MAX_PAIRS = 4
/** Quick connections (`_quick`) beside the ones the page's pairs need, until the quiet regroups them (a board with a 60m chart
 *  in extended hours needs two: `_chunksOf`). */
export const QUICK_MAX_EXTRA = 2
/** A connection not open this long after it was asked is a server that does not answer: no quick one beside it. */
export const QUICK_OPEN_MS = 1000
/** How long a connection a regroup replaced may go on beside the new one (`_retire`). */
export const RETIRE_MS = 1500
/** (2026-12-31) The servers' host ends every connection at 15 minutes. A page left on one chart then stood without its stream for the
 *  INITIAL_RETRY_MS below, four times an hour (the servers' log: 5.1 s until its next connection). One this old is replaced while it still
 *  delivers (`_renew`): nothing stands still. Each in a minute of its own: the pages a release reconnected together stay apart. */
export const RENEW_MS = 13 * 60_000
export const RENEW_SPREAD_MS = 60_000
/** ...and it goes on this long if the new one does not get through: it has a minute left. */
export const RENEW_KEEP_MS = 45_000
/** ...and one that was open for LOST_OPEN_MS and is lost all the same (a release restarts the servers) is asked for again within a second,
 *  once and spread out; what fails then waits as ever. */
export const LOST_OPEN_MS = 10_000
export const LOST_RETRY_MS = 200
export const LOST_SPREAD_MS = 800
// (review of #2721, the +6-8% bars requests) A rebuilt connection's open no longer asks a pair it CARRIED (one that had
// delivered) to gap-backfill at once: its first frame decides. The same bucket as its last one before the rebuild proves
// the stream covered the gap (no ask); a later bucket asks at that frame, from that last bar; no frame within
// REJOIN_KICK_MS asks then. Every other open (a pair new on the connection, a reconnect after an error) asks as before.
export const REJOIN_KICK_MS = 1000
const _rejoinKick = new Map()   // pair key -> { t: its last bar before the rebuild, timer }

function _askGapBackfill(key, lastBarT) {
  for (const sub of _subscribers.values()) {
    if (sub.key !== key || !sub.onReconnect) continue
    try { sub.onReconnect(lastBarT) } catch { /* ignore */ }
  }
}

function _settleRejoinKick(key, ask) {
  const p = _rejoinKick.get(key)
  if (!p) return
  _rejoinKick.delete(key)
  clearTimeout(p.timer)
  if (ask) _askGapBackfill(key, p.t)
}
// Stream protocol opt-in. v2 = the server may send a `final: true` correction whose `t`
// is OLDER than the pair's developing bar (a late AM correction of the just-closed
// bucket). Every consumer of this pool handles that: the chart's push writer replaces
// the closed bar in place; the tf='1' price/legend consumers ignore older-t frames;
// and the pool itself drops NON-final older-t frames (see the 'bar' handler).
export const BARS_STREAM_PROTOCOL = '2'
export const REBUILD_DEBOUNCE_MS = 400
const INITIAL_RETRY_MS = 5000
// No bar AND no heartbeat within this window ⇒ the connection is silently dead
// (proxy idle-timeout / laptop sleep) ⇒ force reconnect + report not-healthy so the
// consumer stops trusting a frozen feed. The backend heartbeats every 15s.
export const BARS_WATCHDOG_MS = 45000
const BARS_WATCHDOG_TICK_MS = 10000
// A live developing bar updates ~every minute (Massive AM sub-updates), so if no
// `bar` for this key arrived within this window the feed is effectively dead even if
// the SSE keeps heartbeating — `delivering` must go false so the consumer falls back
// to Finnhub instead of freezing the candle with Finnhub suppressed (review blocker #2).
export const BARS_LIVE_STALE_MS = 120000       // engage: a bar within 2min = push is live
// Hysteresis: once live, hold before handing back to Finnhub. Was 5min — too long a
// visible freeze when Massive push goes silent but the SSE keeps heartbeating (the
// candle stayed push-owned-but-frozen with Finnhub suppressed). 150s keeps a margin
// above the 120s engage window (no thrash) while capping the stale-candle window.
export const BARS_LIVE_DISENGAGE_MS = 150000

let _nextId = 1
const _subscribers = new Map()  // id -> { sym, tf, key, ahead, soon, early, renew, onBar, onPrice, onReconnect, onStatus }
let _buckets = []               // [{ key, pairs:Set<string>, ahead:Set<string>, es, connected, retryDelay, reconnectTimer, lastMsg, lastEventId }]
// 'SYM:TF' -> { everDelivered:boolean, lastBarAt:number, lastBarT:number, liveSince:number|null, rejoin?:boolean, rejoinT?:number }
// `liveSince`: when the pair started delivering WITHOUT A BREAK (its first developing frame since the last break). A break
// is an error or a silent death of its connection, the server's vendor-down word, a recovery reconnect, the delivery going
// stale, the pair dropping off every connection, or its last subscriber leaving.
// ⛔ A REBUILD IS A BREAK UNLESS IT FELL INSIDE ONE BUCKET (review of #2721, 1-A). A browser's new connection gets ONE frame
// per pair, the bucket of the symbol's newest trade (api/services/bar_broadcaster.py `subscribe`); the recent-finals replay
// (`snapshot_bars`) is the ingest feed's, never a browser's. So when a roll falls inside the gap, the closed bucket's final
// (and its last trades) never arrive on this connection. At the teardown each pair notes the bucket of its last frame
// (`rejoinT`); the new connection's first frame for the pair keeps `liveSince` only when it is that SAME bucket, and a
// later bucket breaks it (getStatus reports null until that first frame decides).
const _keyState = new Map()
let _lastResume = null          // the newest `event: resume` declaration, with its bucket key
let _retiring = []                // the connections a regroup replaced that still deliver, oldest first (`_retire`)
let _rebuildTimer = null
let _regroupDue = false           // a change waits for its regroup (an early ask alone never causes one)
let _lastActivityAt = -Infinity   // the last subscription change or reconnect (streamRebuildDelay.js)
let _gathering = false            // the pending reconnect is a quiet pool's REBUILD_GATHER_MS wait
let _timerAt = 0                  // when `_rebuildTimer` fires (Date.now ms)
let _missAt = null                // when a chart asked for a pair no connection carries (ms): `_quick` is due from it (streamRebuildDelay.quickLeft)
let _missShown = false            // ...and one such chart is on screen
let _missEarly = false            // ...and one is not opened yet (`early`)
let _missHidden = false           // ...and one is a hidden chart's
let _quickAt = []                 // when the last quick connections opened (ms, oldest first)
let _earlyAt = []                 // ...and those that took no chart's turn (`_turnIn`)
let _regroupAt = -Infinity        // when a chart on screen last regrouped a full pool ahead of the quiet (ms)
let _frame = null                 // a due quick connection waits for the coming frame's paint: cancels that wait
let _watchdogTimer = null
// ⭐ KEEP THE EDGE ENTITLEMENT FRESH WHILE A LIVE CHART IS OPEN (2026-11-17, stream-edge).
// `/api/stream/bars` may be served by stream-edge, which admits a member by the signed
// `uct_chart_edge` cookie (15-min TTL) that only `/api/auth/me` re-mints. While any bucket exists this
// pool holds the shared keeper (lib/edgeEntitlement.js, the same one lib/quotePush.js holds): one tiny
// GET every EDGE_REFRESH_MS re-mints it. Re-exported here: the keeper owns the number.
export { EDGE_REFRESH_MS } from './edgeEntitlement'

function _tell(sub, data) { try { sub.onBar?.(data) } catch { /* never break on a bad listener */ } }
function _dispatchBar(key, data) {
  const price = _priceIn(key, data)
  for (const sub of _subscribers.values()) {
    if (sub.key === key && sub.onBar) _tell(sub, data)
    else if (price && sub.sym === price.sym && sub.key !== key && !_keyState.get(sub.key)?.everDelivered) _tellPrice(sub, price)
  }
}

/**
 * ⭐ (2026-12-30, the live page before the open: the price in a new chart's header came 0.5-1.1 s after the switch) A TICKER'S PRICE IS IN
 * EVERY PAIR OF IT. The server makes the running candle of every timeframe from the same minutes, so each ends with the last trade
 * (api/services/bar_broadcaster `_derive`). The header reads the ticker's 1m pair, which joins the page's connection only once the
 * switch has settled, while the chart's own pairs are on the stream before the press: a reader with `onPrice` is told their price until
 * its own pair has sent a running candle, and the newest one known when it subscribes.
 * ⛔ Not from the 1h candle of the regular session: before the open and after the close it stands still. Nor from a candle whose time is
 * over: the first one a connection sends is the ticker's newest, and before its first trade of the day that is yesterday's last.
 */
const _prices = new Map()      // SYM -> { sym, bar: { t, c } (its minute on the server's clock, ms; the price), rev, at }
function _priceIn(key, data) {
  const c = data.bar?.c, sym = String(data.sym).toUpperCase()
  if (data.bar?.final === true || !Number.isFinite(c) || (String(data.tf) === '60' && _keySession(key) !== 'eth')) return null
  if (!(data.bar.t + Number(data.tf) * 60_000 > serverNow())) return null
  const rev = Number.isFinite(data.rev) ? data.rev : null    // (the candle a connection starts with has none: it is the current one)
  if (rev != null && _prices.get(sym)?.rev > rev) return null    // (each pair hands its candles on at its own pace: never back to an older trade)
  const price = { sym, bar: { t: Math.floor((rev ?? serverNow()) / 60_000) * 60_000, c }, rev, at: Date.now() }
  _prices.set(sym, price)
  return price
}
function _tellPrice(sub, price) { if (sub.onPrice) { try { sub.onPrice(price.bar, price.at) } catch { /* never break on a bad listener */ } } }

// ⭐ LEADING EDGE, THEN ONE ANIMATION FRAME (2026-11-25, objective 2: a trade on screen in ~150 ms).
// A developing bar used to wait for ONE global trailing setTimeout of LIVE_CANDLE_CADENCE_MS (250 ms):
// an isolated trade always waited the full 250 ms, ~125 ms on average under flow, the largest designed
// delay between the vendor and the chart. Now, per pair:
//   - the FIRST developing frame of a burst is dispatched at once (the pair has nothing pending and its
//     last dispatch is at least the current gap ago);
//   - frames that arrive inside the gap are coalesced (latest wins) and flushed on the next animation
//     frame once the gap has passed: at most one dispatch per pair per frame;
//   - THE DRAW-COST GUARD: the gap starts at LIVE_CANDLE_MIN_GAP_MS and DOUBLES on every main-thread
//     long task (>= 50 ms, the PerformanceObserver 'longtask' entry), up to the cap
//     (liveCandleCadenceMs(LIVE_CANDLE_CADENCE_MS): 250 ms, or the per-browser `uct.liveCadenceMs`); it
//     halves after LONG_TASK_RECOVER_MS without one. Measured 2026-11-16: a fixed 100 ms cadence on 4
//     charts dropped fps 45 -> 27 and doubled long frames; a busy page now falls back to today's 250 ms
//     by itself, a calm one updates as fast as frames arrive (the server sends at most 10 per pair a second).
//   - a hidden page has no animation frames: what is pending flushes on a timer at the cap.
// A final bar and a bucket boundary still dispatch at once (below), exactly as before.
export const LIVE_CANDLE_MIN_GAP_MS = 16
export const LONG_TASK_RECOVER_MS = 2000
const _pendingBar = new Map()   // key -> latest developing frame waiting for its gap
const _lastDevAt = new Map()    // key -> clock of its last developing dispatch
let _gapMs = LIVE_CANDLE_MIN_GAP_MS
let _lastLongTaskAt = -Infinity
let _flush = null               // { raf } | { timer }: the one scheduled flush
let _longTaskObserver = null

const _clock = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
const _capMs = () => liveCandleCadenceMs(LIVE_CANDLE_CADENCE_MS)
const _floorMs = () => Math.min(LIVE_CANDLE_MIN_GAP_MS, _capMs())
function _pageHidden() {
  try { return typeof document !== 'undefined' && document.hidden === true } catch { return false }
}

/** The gap in force now (the guard's state), recovering lazily: halved once per quiet LONG_TASK_RECOVER_MS. */
function _currentGap(now) {
  const floor = _floorMs(); const cap = _capMs()
  if (_gapMs > cap) _gapMs = cap
  if (!Number.isFinite(_lastLongTaskAt)) _gapMs = floor
  while (_gapMs > floor && now - _lastLongTaskAt >= LONG_TASK_RECOVER_MS) {
    _gapMs = Math.max(floor, _gapMs / 2)
    _lastLongTaskAt += LONG_TASK_RECOVER_MS
  }
  if (_gapMs < floor) _gapMs = floor
  return _gapMs
}

/** A main-thread long task of `durationMs` ended at `at` (the observer's entry): back off. */
export function _noteLongTask(durationMs, at = _clock()) {
  if (!(durationMs >= 50)) return
  _gapMs = Math.min(_capMs(), Math.max(_floorMs(), _gapMs) * 2)
  _lastLongTaskAt = at
}

function _watchLongTasks() {
  if (_longTaskObserver || typeof PerformanceObserver === 'undefined') return
  try {
    const supported = PerformanceObserver.supportedEntryTypes
    if (Array.isArray(supported) && !supported.includes('longtask')) return
    _longTaskObserver = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) _noteLongTask(e.duration, e.startTime + e.duration)
    })
    _longTaskObserver.observe({ type: 'longtask', buffered: false })
  } catch { _longTaskObserver = null }
}

function _dispatchDeveloping(key, data, now) {
  _lastDevAt.set(key, now)
  _dispatchBar(key, data)
}

function _flushDue(all) {
  if (_pendingBar.size === 0) return
  const now = _clock()
  const gap = _currentGap(now)
  for (const [key, data] of [..._pendingBar.entries()]) {
    const last = _lastDevAt.get(key)
    if (all || last == null || now - last >= gap) {
      _pendingBar.delete(key)
      _dispatchDeveloping(key, data, now)
    }
  }
}

// ⚡ (2026-11-30, live tick -> paint p50 ~32 ms on production) THE COALESCED FRAME IS FLUSHED BY A TIMER AT ITS GAP'S
// END, not an animation frame. Dispatched inside a rAF callback, the bar's series.update() made lightweight-charts ask for
// its draw with requestAnimationFrame from INSIDE a frame callback: that draw ran a whole frame later (+16.7 ms). From a
// timer task, the draw it asks for lands in the coming frame. Still at most one dispatch per pair per gap (the floor is
// one frame, LIVE_CANDLE_MIN_GAP_MS; the long-task guard backs it off as before).
function _scheduleFlush() {
  if (_flush || _pendingBar.size === 0) return
  if (!_pageHidden()) {
    const now = _clock()
    const gap = _currentGap(now)
    let wait = Infinity
    for (const key of _pendingBar.keys()) {
      const last = _lastDevAt.get(key)
      wait = Math.min(wait, last == null ? 0 : Math.max(0, gap - (now - last)))
    }
    _flush = { timer: setTimeout(() => { _flush = null; _flushDue(false); _scheduleFlush() }, Math.ceil(Number.isFinite(wait) ? wait : 0)) }
  } else {
    _flush = { timer: setTimeout(() => { _flush = null; _flushDue(true) }, _capMs()) }
  }
}

function _cancelFlush() {
  if (!_flush) return
  try {
    if (_flush.raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_flush.raf)
    if (_flush.timer != null) clearTimeout(_flush.timer)
  } catch { /* nothing scheduled */ }
  _flush = null
}

/** A developing (non-final) frame for `key`: at once when its gap has passed, else the next frame. */
function _offerDeveloping(key, data) {
  _watchLongTasks()
  const now = _clock()
  const last = _lastDevAt.get(key)
  if (!_pendingBar.has(key) && (last == null || now - last >= _currentGap(now))) {
    _dispatchDeveloping(key, data, now)
    return
  }
  _pendingBar.set(key, data)
  _scheduleFlush()
}

function _flushPendingBars() {
  _cancelFlush()
  _flushDue(true)
}

function _killed() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('uct.barsPool.disabled') === '1'
  } catch { return false }
}

// Session (RTH / ETH) only changes 60m bucket alignment server-side (RTH = 9:30-aligned,
// ETH = clock hours; 1-30m are identical), and the server takes it PER CONNECTION
// (`?session=`). So a 60m ETH subscription is its own key ('SYM:60@eth') and rides a
// separate ETH connection; everything else normalizes to RTH so pooling isn't fragmented.
function _normSession(tf, session) {
  return String(tf) === '60' && String(session || '').toLowerCase() === 'eth' ? 'eth' : 'rth'
}

function _pairKey(sym, tf, session = 'rth') {
  const base = `${String(sym).toUpperCase()}:${String(tf)}`
  return _normSession(tf, session) === 'eth' ? `${base}@eth` : base
}

function _keySession(key) { return key.endsWith('@eth') ? 'eth' : 'rth' }
function _wirePair(key) { return key.endsWith('@eth') ? key.slice(0, -4) : key }

// Notify a single subscriber's onStatus (best-effort).
function _notifyStatus(sub) {
  if (sub.onStatus) { try { sub.onStatus() } catch { /* never break on a bad listener */ } }
}

function _notifyStatusForKey(key) {
  for (const sub of _subscribers.values()) if (sub.key === key) _notifyStatus(sub)
}

function _notifyAllStatus() {
  for (const sub of _subscribers.values()) _notifyStatus(sub)
}

/**
 * Subscribe a chart to live bars for one (sym, tf).
 * @param {string} sym
 * @param {string} tf   one of '1','5','15','30','60'
 * @param {{onBar?:(data)=>void, onReconnect?:(lastBarT)=>void, onStatus?:()=>void, session?:'rth'|'eth', soon?:boolean, renew?:()=>boolean}} cbs
 *   session — the chart's session mode; only affects 60m (see _normSession)
 *   soon — a chart's own candle: a pair no connection carries does not wait for the pool to settle (`_quick`)
 *   renew — is the page's connection replaced before its host ends it (`_keepsUp`)? Asked when that is due
 *   early — (with soon) the chart a member is about to open, its name still being typed or its row under the pointer: asked at
 *     once on a connection of its own, and the page's other pairs stay as they are. The unsubscribe's `opened()` says the
 *     chart is open: from there it is subscribed like any other. Unsubscribed before that, its connection just closes.
 *   keeps — (2027-01-01) what this reader is told is kept for a later look (the bar store): when it leaves while a candle waits for the
 *     pair's gap it is told that one too. Not for a reader that draws: by then its chart may show another ticker.
 *   onPrice({ t, c }, at) — (2026-12-30) this reader wants the ticker's price: the newest one known, now, and until its own pair has
 *     sent a running candle each one another pair of the ticker brings (`_priceIn`). `t`: its minute, `at`: when it came, both ms.
 * @returns {(() => void) & {opened: () => void}} unsubscribe
 */
export function subscribe(sym, tf, { onBar, onPrice, onReconnect, onStatus, session, ahead = false, soon = false, early = false, renew = null, keeps = false } = {}) {
  const id = _nextId++
  const sub = { sym: String(sym).toUpperCase(), tf: String(tf), key: _pairKey(sym, tf, session), ahead: ahead === true, soon: soon === true,
    early: early === true && soon === true && ahead !== true, renew, keeps: keeps === true, onBar, onPrice, onReconnect, onStatus }
  _subscribers.set(id, sub)
  if (onPrice && !_killed() && _prices.has(sub.sym)) _tellPrice(sub, _prices.get(sub.sym))
  if (!sub.early) _scheduleRebuild()
  if (sub.soon && !sub.ahead) _askSoon(sub.key, false, sub.early)
  const off = () => {
    // ⛔ (2027-01-01) THE STORE TAKES ALONG WHAT WAITS FOR THE PAIR'S GAP (`keeps`): at the gap's end it would not be there to get it, and it
    // kept the candle before it (the mouse passed QQQ's row, its next candle came within the gap; the click 3.8 s later showed the older one).
    // Whoever still reads the pair (on a 1m chart the header's price) keeps the page's pace: for them it goes on waiting.
    if (sub.keeps && _subscribers.has(id) && _pendingBar.has(sub.key)) {
      sub.keeps = false              // (once, also when it leaves again while it is being told)
      _tell(sub, _pendingBar.get(sub.key))
    }
    const there = _subscribers.delete(id)
    const last = there && !_held().has(sub.key)
    // Prune per-key liveness when the LAST subscriber for a key leaves, so a later
    // resubscribe starts fresh (everDelivered=false) instead of instantly reporting
    // delivering on stale state, and _keyState can't grow unbounded (review #3).
    if (last) _keyState.delete(sub.key)
    if (last && ![..._subscribers.values()].some(s => s.sym === sub.sym)) _prices.delete(sub.sym)
    if (sub.early) {
      if (last) { if (_closeIdle()) _askLeftOut(); _leave(sub.key); _keepWatch() }
      // (its pair still rides a connection a chart needs, or its own while a row ahead holds the pair too: regrouped)
      // ⛔ (2026-12-30) NOT WHEN ONLY OTHER EARLY ASKS NEED THAT ONE (the 5m and the 60m of one name, let go one after the other): the
      // regroup came 30 ms later, held the next name's ask back meanwhile and opened the page's own connection again with it on
      // board, at every letter typed on a regular-hours board. The pair leaves with its connection.
      if (last ? !_buckets.some(b => b.pairs.has(sub.key) && (!b.extra || _charted(b))) : !_ownBucket(sub.key)) return
    }
    _scheduleRebuild()
  }
  off.opened = () => {
    if (!sub.early || !_subscribers.has(id)) return
    sub.early = false
    _scheduleRebuild()
    // ⛔ (2026-12-31, review: AMD typed after another ticker, 5m and 1h in the extended hours) An early ask that found no room (the two there are
    // were AMZN's, the likeliest one a letter before) is asked again now, as any chart that opens: it waited for the page's next regroup
    _askSoon(sub.key, false)
  }
  return off
}

/**
 * Live status for a (sym, tf), for the consumer's barsPushActive gate.
 * - connected: its bucket's EventSource is open
 * - healthy: connected AND a bar/heartbeat arrived within the watchdog window
 * - delivering: healthy AND at least one real bar for THIS key has arrived
 *   (so the consumer only suppresses the Finnhub writers once push is proven live)
 * `look` (2026-12-30): the same answer, and nothing kept of the question (an instrument's: data/barStore/liveFeed candleState).
 */
export function getStatus(sym, tf, session, look = false) {
  const key = _pairKey(sym, tf, session)
  if (_killed()) return { connected: false, healthy: false, delivering: false, liveSince: null }
  const bucket = _carrierOf(key)
  const connected = !!(bucket && bucket.connected)
  const healthy = connected && (Date.now() - bucket.lastMsg < BARS_WATCHDOG_MS)
  const ks = _keyState.get(key)
  // delivering REQUIRES a RECENT real bar for THIS key — NOT just connected/heartbeating.
  // A feed that stops emitting bars but keeps the 15s heartbeat alive would otherwise
  // keep `healthy` true forever, freezing the candle with Finnhub suppressed and no
  // watchdog recovery (review blocker #2). Also closes the resubscribe case (#3): a
  // freshly reconnected key has a stale lastBarAt so delivering stays false until a
  // fresh bar arrives, keeping Finnhub authoritative through the gap.
  // HYSTERESIS: ENGAGE when a bar arrived within BARS_LIVE_STALE_MS, but once delivering stay
  // so until a LONGER silence (BARS_LIVE_DISENGAGE_MS). Massive emits AM only for minutes WITH
  // trades, so a thin name on a 1m chart can cross 120s with no print; a single global boundary
  // would flip delivering false→push-off→Finnhub→true on the next tick, and each handoff is a
  // potential seam (the two feeds disagree on the developing close/volume). Hysteresis turns
  // that recurring thrash into a one-time fallback only when the feed is GENUINELY dead.
  // VENDOR DOWN (2026-11-18): the server said the Massive socket behind this stream is down
  // (`event: status` {live:false}, stream.py). No bar will come, so stop waiting out the
  // hysteresis: not delivering NOW, and the Finnhub tick writers move the candle meanwhile.
  const recent = ks ? Date.now() - ks.lastBarAt : Infinity
  const wasDelivering = !!(ks && ks.delivering)
  const fresh = recent < (wasDelivering ? BARS_LIVE_DISENGAGE_MS : BARS_LIVE_STALE_MS)
  const delivering = connected && !bucket.vendorDown && !!(ks && ks.everDelivered) && fresh
  if (ks && !look) ks.delivering = delivering   // persist for next call's hysteresis
  if (ks && !look && !fresh) ks.liveSince = null   // gone stale: a break
  // `liveSince` (2026-11-25): when this pair started delivering without a break (see _keyState); null while not delivering
  // and while a rebuilt connection's first frame for it has not decided whether delivery continued (`rejoin`).
  // `lastBarT`: the bucket start (ms) of the newest frame the stream delivered for it (prefetch: a bucket with no frame).
  const live = delivering && ks && !ks.rejoin && Number.isFinite(ks.liveSince)
  return { connected, healthy, delivering, liveSince: live ? ks.liveSince : null, lastBarT: live && Number.isFinite(ks.lastBarT) ? ks.lastBarT : null,
    proof: _proofOf(bucket, connected, key) }
}

/**
 * ⭐ THE SERVER'S NO-TRADE WATERMARK for `key` on its connection (2026-12-08; stream.py `event: through`), or null:
 * { since, through, lastBarT } = "every frame of this pair from `since` (server ms) through `through` (a minute boundary,
 * server ms) has been sent on this connection, within one unbroken vendor epoch". It does NOT need `delivering`: a quiet
 * name sends no frame for minutes, which is exactly what it vouches for. `lastBarT`: the bucket start of the newest frame
 * this page ever took for the key (null: none). Void (null) on a new or closed connection, the vendor down (`status`
 * live:false), the server's `{void:true}` (a frame of this connection was dropped), or a pair the statement does not name.
 * The consumer (prefetch rule a) still asks for a copy whose first missing bucket is before `since`.
 * ⛔ `lastBarT` is read from THIS CONNECTION's own record (`bucket.frameT`), never the pair's _keyState: that is pruned
 * when the pair's last subscriber leaves, and a re-subscribe inside the rebuild debounce keeps the same connection, so
 * it would forget frames this connection already delivered and read "no frame" (a bucket that traded, read as quiet).
 */
function _proofOf(bucket, connected, key) {
  const th = bucket && bucket.through
  if (!connected || !th || bucket.vendorDown) return null
  const since = th.since.get(key)
  if (!Number.isFinite(since) || !Number.isFinite(th.m)) return null
  const t = bucket.frameT ? bucket.frameT.get(key) : undefined
  return { since, through: th.m, lastBarT: Number.isFinite(t) ? t : null }
}

/** A break in the pairs' delivery: their `liveSince` starts again at their next developing frame. */
function _breakLive(pairs) {
  for (const k of pairs) { const ks = _keyState.get(k); if (ks) { ks.liveSince = null; ks.rejoin = false } }
}

/** The newest resume declaration the server sent (or null): what it said, which
 *  bucket received it, and when. Diagnostics only — see the header comment. */
export function getLastResume() {
  return _lastResume
}

const _held = () => new Set([..._subscribers.values()].map(s => s.key))

/** The pairs to stream: { pairs: the ordinary ones, sorted; ahead: the rows ahead no chart holds, oldest first, capped }. An
 *  early ask's pair with a connection of its own is not among them: it stays there. */
function _union() {
  if (_killed()) return { pairs: [], ahead: [] }
  const set = new Set()
  for (const sub of _subscribers.values()) if (!sub.ahead && !_apart(sub)) set.add(sub.key)
  const ahead = []
  for (const sub of _subscribers.values()) {
    if (sub.ahead && !set.has(sub.key) && !ahead.includes(sub.key) && ahead.length < AHEAD_MAX_PAIRS) ahead.push(sub.key)
  }
  return { pairs: [...set].sort(), ahead }
}

function _scheduleRebuild() {
  const t = Date.now()
  _regroupDue = true
  // gather while a gather is pending, or on a quiet pool; otherwise the full debounce from this change
  _gathering = (!!_rebuildTimer && _gathering) || t - _lastActivityAt >= REBUILD_DEBOUNCE_MS
  _lastActivityAt = t
  _arm()
}
// ⚡ one timer per burst: a later change moves the deadline, not the timer (streamRebuildDelay.rebuildLeft); only an EARLIER
// deadline (a chart's own pair, `_askSoon`) re-arms it
function _arm() {
  const t = Date.now()
  const left = Math.min(_regroupDue ? rebuildLeft(_gathering, _lastActivityAt, REBUILD_DEBOUNCE_MS) : Infinity, _quickIn())
  if (left === Infinity) return
  if (_rebuildTimer) {
    if (_timerAt <= t + left) return
    clearTimeout(_rebuildTimer)
  }
  _timerAt = t + left
  _rebuildTimer = setTimeout(_rebuildDue, left)
}
function _rebuildDue() {
  _rebuildTimer = null
  if (_regroupDue && rebuildLeft(_gathering, _lastActivityAt, REBUILD_DEBOUNCE_MS) <= 0) { _rebuild(); return }
  if (_quickIn() <= 0 && _missEarly && !_missShown) {
    if (_quick()) { _rebuild(); return }   // (an early ask is no press: there is no switch for it to stand in the way of)
  } else if (_quickIn() <= 0) {
    // ⛔ NEVER IN A PRESS'S OWN FRAME: on a slow computer the pixels of a press come 40-60 ms after it, later than the gather.
    // Due, it waits for the coming frame to be painted (utils/afterPaint: at once on a hidden page, MAX_WAIT_MS at most).
    let ran = false
    const cancel = afterPaint(() => { ran = true; _frame = null; if (_quickIn() <= 0 && _quick()) _rebuild(); else _arm() })
    if (ran) return
    _frame = cancel
  }
  _arm()
}

// ── a chart's own pair, at once (streamRebuildDelay.js QUICK_*: why, and the bound) ──────────────────────────

/** Does this connection stream `key`? (A row ahead the server may have refused counts once it has delivered a frame.) */
const _carries = (b, key) => b.pairs.has(key) && (!b.ahead.has(key) || !!b.frameT?.has(key))
const _carried = (key) => _buckets.some(b => _carries(b, key))
/** ...and is it open? */
const _open = (key) => _buckets.some(b => b.connected && _carries(b, key))
/** The connection of its own that carries `key`, if any (`_quick`). */
const _ownBucket = (key) => _buckets.find(b => b.extra && !b.reconnectTimer && b.pairs.has(key))
/** Does an open chart (no early ask, no row ahead) hold a pair of it? */
const _charted = (b) => [..._subscribers.values()].some(s => !s.early && !s.ahead && b.pairs.has(s.key))
/** (2026-12-30) The connection `sub`, an early ask, keeps beside the page's. None once an open chart of ITS TICKER has a pair of that
 *  one (a timeframe pressed, the others of its row: prefetch `tfsAhead`): the page's next regroup takes them all in, and the presses
 *  that follow find their candles there, with no further connection. ⛔ Another ticker's (a name still being typed) stays apart: let
 *  go, it would have the page's connection opened again. */
const _apart = (sub) => {
  const b = sub.early ? _ownBucket(sub.key) : null
  return b && ![..._subscribers.values()].some(s => !s.early && !s.ahead && s.sym === sub.sym && b.pairs.has(s.key)) ? b : null
}
/** (2026-12-30) An early ask let go whose quick connection others still need: until somebody holds `key` again its frames there are
 *  nobody's. No state is kept of them, or a chart that came back to it would read the stream as unbroken over frames nobody took. */
function _leave(key) { for (const b of _buckets) if (b.extra && b.pairs.has(key)) (b.left ??= new Set()).add(key) }
/** (2026-12-30) A connection closed: the early asks that had found no room for theirs (`_quick`) ask again. */
function _askLeftOut() { for (const s of _subscribers.values()) if (s.early) _askSoon(s.key, false, true) }

/** Is a connection failing: waiting out its backoff, or not open QUICK_OPEN_MS after it was asked? */
const _failing = (b) => !!b.reconnectTimer || (!b.connected && Date.now() - b.lastMsg > QUICK_OPEN_MS)
/** ms until `_quick` is due; Infinity: nothing asked, one waiting for its frame, a quiet pool about to connect anyway, or a
 *  connection failing (its backoff decides, and a change waits for the quiet as ever: an outage never meets a page that asks
 *  faster). */
const _quickIn = () => (_missAt == null || _frame || _gathering || _buckets.some(_failing) ? Infinity
  : Math.min(_turnIn(), _missEarly ? quickLeft(_missAt, _earlyAt, QUICK_MAX_EARLY) : Infinity))
/** ...by the charts' own bound. ⛔ (2026-12-31, review) A name typed and a row pointed at take none of their turns, they have a bound of their
 *  own: the mouse came to a list row, the arrow keys began, and the third row's hidden chart found the three of its two seconds gone. */
const _turnIn = () => (_missShown || _missHidden ? quickLeft(_missAt, _quickAt, _missShown ? QUICK_MAX_SHOWN : QUICK_MAX) : Infinity)

function _askSoon(key, shown, early = false) {
  if (_carried(key)) return
  // the first ask counts; but a press gathers its own board's charts, never on the tail of a hidden chart's wait
  if (_missAt == null || (shown && !_missShown)) _missAt = Date.now()
  if (shown) _missShown = true
  else if (!early) _missHidden = true
  // (the linked charts' early asks come in one task: nothing to gather)
  if (early) { _missEarly = true; _missAt = Math.min(_missAt, Date.now() - REBUILD_GATHER_MS) }
  _arm()
}

/** The chart of this subscribed pair is ON SCREEN now (it was switched to, or a hidden chart was shown): with no connection
 *  carrying the pair, it goes before the hidden charts'. Never opens anything in the caller's task. */
export function want(sym, tf, session) { _askSoon(_pairKey(sym, tf, session), true) }

/** (2026-12-31) The chart of this pair is shown in this very task: the candle that waits for the pair's gap goes on now, into the chart's
 *  first picture and not up to 250 ms behind it (a page with long tasks: the draw-cost guard above). */
export function takeNow(sym, tf, session) {
  const key = _pairKey(sym, tf, session), data = _pendingBar.get(key)
  if (!data) return
  _pendingBar.delete(key)
  _dispatchDeveloping(key, data, _clock())
}

// a browser on HTTP/1 has six connections per site for everything, and three of them are streams already: never an extra one
const _maxExtra = () => {
  try { return /^http\/1/i.test(performance.getEntriesByType('navigation')[0].nextHopProtocol) ? 0 : QUICK_MAX_EXTRA } catch { return QUICK_MAX_EXTRA }
}

/** The charts' pairs no connection carries get a connection of their own beside the open ones, whose charts miss no frame.
 *  Returns true when the pool must regroup now instead: no room for one more, and a chart on screen is waiting. */
function _quick() {
  const shown = _missShown, turn = _turnIn() <= 0
  _missAt = null
  _missShown = false
  _missHidden = false
  _missEarly = false
  const union = _union()
  const missing = union.pairs.filter(k => !_carried(k))
  if (!missing.length) return false
  const chunks = _chunksOf({ pairs: missing, ahead: [] })
  const max = _chunksOf(union).length + _maxExtra()
  // no room: the connections nobody holds a pair of any more (a typed prefix's, a row passed by) make some. With room they
  // stay until the regroup: a member who goes back to one finds its candle live
  if (_buckets.length + chunks.length > max) {
    _closeIdle(true)
  }
  const full = _buckets.length + chunks.length > max
  // a hidden chart's waits for the quiet; so does a chart on screen when one regrouped the pool less than QUICK_WINDOW_MS ago
  // (each regroup takes the page's other charts off the stream for a connect)
  if (full && (!shown || rebuildLeft(false, _regroupAt, QUICK_WINDOW_MS) > 0)) return false
  if (turn) _quickAt = [..._quickAt, Date.now()].slice(-QUICK_MAX_SHOWN); else _earlyAt = [..._earlyAt, Date.now()].slice(-QUICK_MAX_EARLY)
  if (full) { _regroupAt = Date.now(); return true }
  for (const chunk of chunks) _buckets.push(Object.assign(_openBucket(chunk), { extra: true }))
  _keepWatch()
  return false
}

function _rebuild() {
  if (_rebuildTimer) { clearTimeout(_rebuildTimer); _rebuildTimer = null }
  if (_frame) { _frame(); _frame = null }   // the regroup carries what it was waiting for
  _lastActivityAt = Date.now()
  _regroupDue = false
  _gathering = false
  _missAt = null
  _missShown = false
  _missHidden = false
  _missEarly = false
  // the early asks' own connections stay beside the page's until their chart opens, or the ask is let go
  const own = _killed() ? [] : [..._subscribers.values()].map(_apart)
  // (a quick connection whose first try failed is not kept: the regroup opens its own at once, as it always did)
  const next = _chunksOf(_union()).map(chunk => _buckets.find(b => b.key === _chunkKey(chunk) && !(b.extra && b.reconnectTimer)) || _openBucket(chunk))
  for (const b of next) b.extra = false
  for (const b of own) if (b && !next.includes(b)) next.push(b)
  const replaced = _buckets.filter(b => !next.includes(b))
  _buckets = next
  _retire(replaced)
  _keepWatch()
  _notifyAllStatus()
}

// ── the old connection goes on until the new one delivers (2026-12-29) ───────────────────────────────────────
// A regroup closed the page's connections and opened the one that carries every pair, so ~0.4 s after each switch EVERY chart on
// the page stood still for a connect and a first frame (100-250 ms on production; 0.5 s and more behind a slow answer), and an
// early ask's connection would have been closed by the very switch it was made for. Now each connection a regroup replaces goes
// on (`taken`: the pairs the new one delivers by now):
//   * pair by pair: from the new connection's first frame that is as new as any the page has, the old one's running candle no
//     longer counts; a CLOSED candle still under way on it does;
//   * until nobody needs it, RETIRE_MS at most. Then a pair the new one has not delivered is where every pair of a regroup used
//     to be: its first frame there decides whether the page missed one (`rejoin`, see _keyState);
//   * never on HTTP/1 (six connections a site), nor with `soon` switched off (data/barStore/liveSoonSwitch.js): then a
//     regroup is what it always was.
function _retire(replaced, ms = RETIRE_MS) {
  const may = _maxExtra() > 0 && !_killed() && [..._subscribers.values()].some(s => s.soon)
  const held = _held()
  const on = new Set()                          // the pairs an older connection goes on delivering
  const old = [..._retiring, ...replaced]
  const end = []
  _retiring = []
  for (const b of old.reverse()) {              // the newest first: one for each pair is enough
    const mine = [...b.pairs].filter(k => held.has(k) && !on.has(k) && !b.taken?.has(k) && !_open(k))
    if (!may || !mine.length || _failing(b)) { end.push(b); continue }
    if (b.connected) for (const k of mine) on.add(k)
    if (!b.taken) { b.taken = new Set(); b.retireTimer = setTimeout(() => _endRetired(b), ms) }
    _retiring.unshift(b)
  }
  for (const b of end) _close(b)
}

/** `b`, a connection a regroup replaced, closes. (review of #2721, 1-A) A pair of it no open connection carries: with a new
 *  connection on its way it notes the bucket of its last frame (its first frame there decides: see _keyState); carried by
 *  none (it dropped off), its delivery breaks. */
function _close(b) {
  clearTimeout(b.retireTimer)
  _retiring = _retiring.filter(x => x !== b)
  _teardownBucket(b)
  const all = [..._buckets, ..._retiring]
  for (const k of b.pairs) {
    const ks = _keyState.get(k)
    if (!ks || b.taken?.has(k) || _open(k) || _retiring.some(x => x.connected && x.pairs.has(k))) continue
    if (all.some(x => x.pairs.has(k))) { ks.rejoin = true; ks.rejoinT = Number.isFinite(ks.lastBarT) ? ks.lastBarT : null } else { ks.liveSince = null; ks.rejoin = false }
  }
}
/** ...on its own (its time is up, or it failed): its charts look at their stream again. */
function _endRetired(b) {
  _close(b)
  notifySoon(b, () => { for (const sub of _subscribers.values()) if (b.pairs.has(sub.key)) _notifyStatus(sub) })
}
/** The older connections nobody needs any more close: every pair somebody holds is delivered by a newer one, or was never
 *  delivered by this one and is on an open one. */
function _dropRetired() {
  const held = _held()
  for (const b of [..._retiring]) if (![...b.pairs].some(k => held.has(k) && !b.taken.has(k) && (b.frameT?.has(k) || !_open(k)))) _close(b)
}

/** The page's own connection delivered a frame of `key` (its bucket start `t`): from one as new as any the page has, it is the
 *  one that counts. Returns the bucket the page held when a roll fell in between (the caller asks for the gap), else null. */
function _takeOver(key, t, ks) {
  const had = Number.isFinite(ks.lastBarT) ? ks.lastBarT : null
  if (t == null || (had != null && t < had)) return null     // a closed candle sent again, or a straggler
  let over = false
  for (const b of _retiring) if (b.pairs.has(key) && !b.taken.has(key)) { b.taken.add(key); over = true }
  if (!over) return null
  _dropRetired()
  if (had == null || t === had || ks.rejoin) return null
  ks.liveSince = null
  return had
}

/** Are the page's connections kept up (`_renew`, LOST_*)? A chart on the page says so (`renew`), asked each time: a page left alone for
 *  hours hears the server's kill (data/barStore/liveSoonSwitch.js renewOn). */
const _keepsUp = () => !_killed() && [..._subscribers.values()].some(s => s.renew?.())

/** `b` is about to be ended by the host (RENEW_MS): a new connection of its pairs takes its place, and it goes on until that one delivers. */
function _renew(b) {
  const next = _openBucket({ pairs: [...b.pairs].filter(k => !b.ahead.has(k)), ahead: [...b.ahead] })
  _buckets = _buckets.map(x => (x === b ? next : x))
  _retire([b], RENEW_KEEP_MS)
}

/** The connection whose word counts for `key`: a chart's own pair's before a row ahead's (the server may have refused that one);
 *  while it is not open yet, an older one that goes on, or the small one its row was asked for on.
 *  ⛔ (2026-12-31, review) A row was clicked and the mouse went on to the one beside it, which keeps the small one apart: for the 100 to 300 ms the
 *  page's own took to open, the chart was told its stream was down, its prices still coming, and listened to the other price source. */
function _carrierOf(key) {
  const own = _buckets.find(b => b.pairs.has(key) && !b.ahead.has(key)) || _buckets.find(b => b.pairs.has(key))
  return (!own?.connected && (_retiring.find(b => b.connected && b.pairs.has(key)) || _buckets.find(b => b.connected && _carries(b, key)))) || own
}

/** The connections nobody holds a pair of any more close: the quick ones, or `every` one. Did one?
 *  ⛔ (2026-12-31, review) With no room (`every`), nobody needs a quick one either whose held pairs the page's own connection delivers too. The mouse
 *  came to a list row, whose rows beside it kept that one apart from the page's; the arrow keys began, and the second key's chart found no
 *  room: 160 to 180 ms. */
function _closeIdle(every = false) {
  const held = _held(), n = _buckets.length
  _buckets = _buckets.filter(b => {
    const twice = (k) => every && b.extra && _buckets.some(x => !x.extra && x.connected && x.frameT?.has(k))
    if ((!every && !b.extra) || [...b.pairs].some(k => held.has(k) && !twice(k))) return true
    _breakLive([...b.pairs].filter(k => !twice(k)))
    _teardownBucket(b)
    return false
  })
  return _buckets.length < n
}

/** The connections a set of pairs takes: per session (the server takes it per connection), 50 pairs each. */
function _chunksOf(union) {
  const chunks = []
  for (const sess of ['rth', 'eth']) {
    const part = union.pairs.filter(k => _keySession(k) === sess)
    const mine = []
    for (let i = 0; i < part.length; i += MAX_BARS_PAIRS) mine.push({ pairs: part.slice(i, i + MAX_BARS_PAIRS), ahead: [] })
    // the rows ahead fill the room the charts' connections leave, never a connection of their own
    const ahead = union.ahead.filter(k => _keySession(k) === sess)
    for (const c of mine) while (ahead.length && c.pairs.length + c.ahead.length < MAX_BARS_PAIRS) c.ahead.push(ahead.shift())
    chunks.push(...mine)
  }
  return chunks
}
const _chunkKey = (chunk) => (chunk.ahead.length ? `${chunk.pairs.join(',')}|${chunk.ahead.join(',')}` : chunk.pairs.join(','))

function _openBucket(chunk) {
  const bucket = {
    key: _chunkKey(chunk), pairs: new Set([...chunk.pairs, ...chunk.ahead]), ahead: new Set(chunk.ahead), session: _keySession(chunk.pairs[0]), es: null, connected: false,
    vendorDown: false,   // the server's `event: status` {live:false}; see getStatus
    retryDelay: INITIAL_RETRY_MS, reconnectTimer: null, lastMsg: Date.now(),
    lastEventId: null,   // a NEW subscription presents no id — it is not a resume
  }
  _connectBucket(bucket)
  return bucket
}

/** The silence watchdog and the edge entitlement run while any connection is open. */
function _keepWatch() {
  if (_buckets.length > 0 && !_watchdogTimer) {
    _watchdogTimer = setInterval(_watchdogSweep, BARS_WATCHDOG_TICK_MS)
  } else if (_buckets.length === 0 && _watchdogTimer) {
    clearInterval(_watchdogTimer); _watchdogTimer = null
  }
  holdEdgeFresh('bars', _buckets.length > 0)
}

function _teardownBucket(bucket) {
  if (bucket.reconnectTimer) { clearTimeout(bucket.reconnectTimer); bucket.reconnectTimer = null }
  if (bucket.es) { try { bucket.es.close() } catch { /* already closed */ } bucket.es = null }
  bucket.connected = false
  bucket.through = null
}

function _connectBucket(bucket) {
  if (typeof EventSource === 'undefined') return  // SSR / non-browser safety
  const resumeParam = bucket.lastEventId
    ? `&last_event_id=${encodeURIComponent(bucket.lastEventId)}` : ''
  const aheadSet = bucket.ahead || new Set()
  const wire = [...bucket.pairs].filter(k => !aheadSet.has(k)).map(_wirePair).join(',')
  const aheadParam = aheadSet.size ? `&ahead=${[...aheadSet].map(_wirePair).join(',')}` : ''
  const sessionParam = bucket.session === 'eth' ? '&session=eth' : ''
  installPageUnloading()   // (review of #3400) the unloading listeners, before this stream can be aborted
  const es = new EventSource(`/api/stream/bars?bars=${wire}${aheadParam}&v=${BARS_STREAM_PROTOCOL}${sessionParam}${resumeParam}`)
  bucket.es = es
  bucket.lastMsg = Date.now()
  bucket.vendorDown = false   // a new connection hears the server's word again at its start
  bucket.through = null       // the no-trade watermark is a statement about ONE connection (see _proofOf)
  bucket.frameT = new Map()   // pair -> the newest bucket start (t) of ANY frame this connection delivered (see _proofOf)

  // Every frame is liveness; every frame's id is the newest this bucket has seen.
  const touch = (event) => {
    bucket.lastMsg = Date.now()
    if (event && event.lastEventId) bucket.lastEventId = event.lastEventId
  }

  es.addEventListener('resume', (event) => {
    if (bucket.es !== es) return
    touch(event)
    try {
      _lastResume = { ...JSON.parse(event.data), bucket: bucket.key, receivedAt: Date.now() }
    } catch { /* malformed frame — ignore */ }
  })

  es.onopen = () => {
    if (bucket.es !== es) return
    bucket.connected = true
    bucket.openAt = Date.now()
    bucket.renewAt = bucket.openAt + RENEW_MS + Math.random() * RENEW_SPREAD_MS
    bucket.retryDelay = INITIAL_RETRY_MS
    const lost = bucket.lost === true   // (the connection before this one failed, or the machine woke: not a press's rebuild)
    bucket.lost = false
    touch()
    // On (re)connect, ask each subscriber in this bucket to gap-backfill; a pair the rebuild carried waits for its
    // first frame (REJOIN_KICK_MS).
    for (const sub of _subscribers.values()) {
      if (!bucket.pairs.has(sub.key)) continue
      const ks = _keyState.get(sub.key)
      if (_retiring.some(b => b !== bucket && b.connected && b.pairs.has(sub.key)) || _buckets.some(b => b !== bucket && b.connected && _carries(b, sub.key))) {
        // (`_retire`) an older connection went on delivering it: nothing was missed. (2026-12-31) Nor when one an early ask keeps apart did
        // (`_apart`): a list row the mouse rests on shares it with the rows beside it, and asked the chart server once more for every rest
      } else if (ks && ks.rejoin && Number.isFinite(ks.rejoinT)) {
        if (!_rejoinKick.has(sub.key)) {
          const key = sub.key
          _rejoinKick.set(key, { t: ks.rejoinT, timer: setTimeout(() => _settleRejoinKick(key, true), REJOIN_KICK_MS) })
        }
      } else if (sub.onReconnect) { try { sub.onReconnect(ks ? ks.lastBarT : null, ...(lost ? [true] : [])) } catch { /* ignore */ } }
      _notifyStatus(sub)
    }
    if (_retiring.length) _dropRetired()
  }

  es.addEventListener('bar', (event) => {
    if (bucket.es !== es) return
    touch(event)
    try {
      const data = JSON.parse(event.data)   // {sym, tf, bar:{t,o,h,l,c,v}}
      if (!data || !data.sym || data.tf == null) return
      const key = _pairKey(data.sym, data.tf, bucket.session)
      // this connection's own record, before any drop below (a straggler is still a frame that came): see _proofOf
      // (a frame without a readable bucket start blocks the proof for the pair: MAX_SAFE_INTEGER is after every bucket
      // and stays a finite number for every reader downstream)
      const _ft = data.bar && Number.isFinite(data.bar.t) ? data.bar.t : Number.MAX_SAFE_INTEGER
      if (bucket.frameT && !(bucket.frameT.get(key) >= _ft)) bucket.frameT.set(key, _ft)
      // (`_retire`) an older connection: a pair nobody holds is nobody's, and one the new connection delivers counts closed candles only
      if (bucket.taken && (!_held().has(key) || (bucket.taken.has(key) && data.bar?.final !== true))) return
      if (bucket.left?.has(key) && !_held().has(key)) return   // (`_leave`)
      // Per-key delivery state (drives `delivering`).
      const wasDelivering = !!_keyState.get(key)?.everDelivered
      const ks = _keyState.get(key) || {}
      // ⛔ ONLY A DEVELOPING (non-final) FRAME MAKES THE PUSH FEED "DELIVERING" (2026-11-17).
      // On subscribe the server sends the last ~15 min of closed FINALS at once but may hold the
      // current bucket back (a new symbol's partial bar waits for its first seed, up to 3 s). A
      // final is a past bucket, not the live candle: counting it flipped `delivering` on, the
      // tick fallback (barStore liveFeed, the legacy writers) went silent, and nothing opened the
      // current minute until the held bar arrived. Measured in production: every 1m chart opened
      // on the PREVIOUS minute for 2-6+ s after a ticker switch. Set below, AFTER the straggler
      // drop: a discarded late frame is not a live candle either.
      const _developingFrame = !(data.bar && data.bar.final === true)
      ks.lastBarAt = Date.now()
      // Per-key t ordering: a NON-final frame older than the newest bar seen is a
      // straggler (reordered delivery) — drop it so no consumer is moved backwards. An
      // older-t FINAL frame is an authoritative correction and is dispatched.
      const _t = data.bar && Number.isFinite(data.bar.t) ? data.bar.t : null
      const _rolled = !bucket.taken && _retiring.length ? _takeOver(key, _t, ks) : null
      if (_t != null && Number.isFinite(ks.lastBarT) && _t < ks.lastBarT && data.bar.final !== true) {
        _keyState.set(key, ks)
        if (!wasDelivering) _notifyStatusForKey(key)
        return
      }
      // (review of #2721, 1-A) the first frame after a rebuild decides: the same bucket as the last one before it keeps
      // the pair's delivery unbroken; a later bucket means a roll fell inside the gap (an older final waits for the next)
      let _rejoinAsk = null
      if (ks.rejoin && !(_t != null && Number.isFinite(ks.rejoinT) && _t < ks.rejoinT)) {
        ks.rejoin = false
        const _same = _t != null && Number.isFinite(ks.rejoinT) && _t === ks.rejoinT
        if (!_same) ks.liveSince = null
        _rejoinAsk = !_same    // the gap-backfill this open deferred: none when the stream covered the gap
      }
      if (_t != null && !(Number.isFinite(ks.lastBarT) && ks.lastBarT > _t)) ks.lastBarT = _t
      if (_developingFrame) ks.everDelivered = true
      // (on the SERVER's clock, lib/serverClock: prefetch compares it with the roll, which is the server's; the member's
      // clock 6 s slow would read a stream that started after the roll as live since before it)
      if (_developingFrame && !Number.isFinite(ks.liveSince)) ks.liveSince = serverNow()
      _keyState.set(key, ks)
      if (_rejoinAsk != null) _settleRejoinKick(key, _rejoinAsk)
      if (_rolled != null) _askGapBackfill(key, _rolled)
      // KEYED dispatch (see _offerDeveloping): the first developing frame of a burst at once, the rest
      // coalesced to one per animation frame, backed off by long tasks. A bucket BOUNDARY flushes the
      // PRIOR bucket's pending bar immediately so no close is coalesced away. Only subscribers for
      // this exact (sym,tf), never a global fan-out.
      const _pend = _pendingBar.get(key)
      if (_pend && _pend.bar && data.bar && _pend.bar.t !== data.bar.t) {
        _pendingBar.delete(key)
        _dispatchBar(key, _pend)
      }
      // A server FINAL bar (optional `final: true`) is the closed bucket's truth — dispatch
      // it at once instead of letting a following developing frame for the next bucket (or
      // a straggler for the same one) coalesce it away before the next frame.
      if (data.bar && data.bar.final === true) {
        _pendingBar.delete(key)
        _dispatchBar(key, data)
        if (!wasDelivering) _notifyStatusForKey(key)
        return
      }
      _offerDeveloping(key, data)
      if (!wasDelivering) _notifyStatusForKey(key)  // first bar → status flip
    } catch { /* malformed frame */ }
  })

  // The server's no-trade watermark for this connection (stream.py `event: through`; see _proofOf). Each frame replaces
  // the last; `{void: true}` (a dropped frame) or anything malformed ends it.
  es.addEventListener('through', (event) => {
    if (bucket.es !== es) return
    touch(event)
    let th = null
    try {
      const d = JSON.parse(event.data)
      if (d && d.void !== true && Number.isFinite(d.m) && Number.isFinite(d.e) && d.since && typeof d.since === 'object') {
        const byWire = new Map([...bucket.pairs].map(k => [_wirePair(k), k]))
        const since = new Map()
        for (const [w, ms] of Object.entries(d.since)) {
          const k = byWire.get(w)
          if (k && Number.isFinite(ms)) since.set(k, ms)
        }
        th = { e: d.e, m: d.m, since }
      }
    } catch { th = null }
    bucket.through = th
  })

  // Named heartbeat (see stream.py) — keeps lastMsg fresh during quiet periods so
  // the watchdog doesn't false-reconnect a healthy-but-idle connection.
  es.addEventListener('heartbeat', (event) => { if (bucket.es === es) touch(event) })

  // The server's word on the vendor socket behind this stream (stream.py, `event: status`
  // {live}), sent at the start and on every change. Only a change re-notifies.
  es.addEventListener('status', (event) => {
    if (bucket.es !== es) return
    touch(event)
    let down
    try { down = JSON.parse(event.data)?.live === false } catch { return }
    if (down === bucket.vendorDown) return
    bucket.vendorDown = down
    if (down) { _breakLive(bucket.pairs); bucket.through = null }
    for (const sub of _subscribers.values()) if (bucket.pairs.has(sub.key)) _notifyStatus(sub)
  })

  es.onerror = () => {
    // (2026-11-29) the document is being replaced (lib/pageUnloading.js): the detach's abort, not a network error
    if (isPageUnloading()) return
    if (bucket.es !== es) return  // a rebuild/watchdog already replaced this connection
    if (bucket.taken) { _endRetired(bucket); return }   // (an older one that went on: the new one is on its way)
    try { es.close() } catch { /* ignore */ }
    const worked = bucket.connected && Date.now() - bucket.openAt >= LOST_OPEN_MS && _keepsUp()
    bucket.es = null
    bucket.connected = false
    bucket.lost = true
    _breakLive(bucket.pairs)
    const delay = worked ? LOST_RETRY_MS + Math.random() * LOST_SPREAD_MS : bucket.retryDelay
    bucket.retryDelay = worked ? INITIAL_RETRY_MS : Math.min(delay * 2, STREAM_RECONNECT_CAP_MS)
    bucket.reconnectTimer = setTimeout(() => {
      bucket.reconnectTimer = null
      if (_buckets.includes(bucket)) _connectBucket(bucket)
    }, delay)
    // Connection dropped → keys in this bucket are no longer healthy (told in a task of their own: lib/pageUnloading.js)
    notifySoon(bucket, () => { for (const sub of _subscribers.values()) if (bucket.pairs.has(sub.key)) _notifyStatus(sub) })
  }
}

function _watchdogSweep() {
  const now = Date.now()
  for (const bucket of _buckets) {
    if (bucket.es && now - bucket.lastMsg > BARS_WATCHDOG_MS) {
      // Silent death: not even the 15s heartbeat arrived — force reconnect.
      _teardownBucket(bucket)
      bucket.lost = true
      _breakLive(bucket.pairs)
      bucket.retryDelay = INITIAL_RETRY_MS
      _connectBucket(bucket)
    } else if (bucket.connected && now >= bucket.renewAt && !_rebuildTimer && _keepsUp()) _renew(bucket)   // (a regroup on its way opens new ones anyway)
  }
  // Re-notify every sweep so the TIME-BASED `delivering` recency gate is actually
  // OBSERVED: when a feed stops emitting bars but keeps heartbeating, no event fires,
  // so without this the consumer never re-reads getStatus and the candle stays frozen
  // with Finnhub suppressed (review re-check — the recency gate is otherwise dead code
  // in steady state). Cheap: refresh() in useRealtimeBars bails when the status is
  // unchanged, so this only re-renders a chart when its (connected/healthy/delivering)
  // actually flips.
  _notifyAllStatus()
}

// Backgrounded/asleep tabs throttle (or fully freeze) the setInterval watchdog, so a
// silently-dead bars connection isn't detected until a delayed tick after refocus.
// Force an immediate sweep on becoming visible so a stale/dead feed reconnects (and
// `delivering` is re-evaluated) the instant the user comes back.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) _watchdogSweep()
  })
}

// ── recovery (lib/recovery.js) ──────────────────────────────────────────────
// After a wake or a network return, recovery reconnects every bucket at once instead of waiting for
// the silence watchdog or a backoff that may already be at its cap, and waits on isConnected().

/** Tear down and reopen every connection now, with the backoff reset. */
export function reconnectNow() {
  for (const b of [..._retiring]) _close(b)
  for (const bucket of _buckets) {
    _teardownBucket(bucket)
    bucket.lost = true
    _breakLive(bucket.pairs)   // a wake or a network return: whatever the pairs carried meanwhile is lost
    bucket.retryDelay = INITIAL_RETRY_MS
    _connectBucket(bucket)
  }
  if (_buckets.length) _notifyAllStatus()
}

/** True when every open bucket is connected, or there is nothing to connect. */
export function isConnected() {
  return _buckets.every((b) => b.connected)
}

registerRecoveryStream({ name: 'bars', reconnectNow, isConnected })

// ── test hooks ──────────────────────────────────────────────────────────────

export function _resetForTests() {
  if (_rebuildTimer) { clearTimeout(_rebuildTimer); _rebuildTimer = null }
  _lastActivityAt = -Infinity
  _regroupDue = false
  _gathering = false
  _missAt = null
  _missShown = false
  _missHidden = false
  _missEarly = false
  _quickAt = []
  _earlyAt = []
  _regroupAt = -Infinity
  if (_frame) { _frame(); _frame = null }
  if (_watchdogTimer) { clearInterval(_watchdogTimer); _watchdogTimer = null }
  holdEdgeFresh('bars', false)
  _cancelFlush()
  _pendingBar.clear()
  _lastDevAt.clear()
  _gapMs = LIVE_CANDLE_MIN_GAP_MS
  _lastLongTaskAt = -Infinity
  for (const p of _rejoinKick.values()) clearTimeout(p.timer)
  _rejoinKick.clear()
  for (const b of _retiring) { clearTimeout(b.retireTimer); _teardownBucket(b) }
  _retiring = []
  for (const b of _buckets) _teardownBucket(b)
  _buckets = []
  _subscribers.clear()
  _keyState.clear()
  _prices.clear()
  _lastResume = null
  _nextId = 1
}

export function _getBuckets() { return _buckets }
export function _getRetiring() { return _retiring }
export function _flushRebuild() { if (_rebuildTimer) { clearTimeout(_rebuildTimer); _rebuildTimer = null } _rebuild() }
// Test hook: dispatch every developing bar still waiting for its frame right now.
export function _flushBars() { _flushPendingBars() }
