// app/src/lib/serverClock.js
//
// ⭐ THE SERVER'S CLOCK, FOR EVERY ROLL AND BUCKET DECISION (2026-11-25, the live session-open test).
//
// Every decision about which bucket is closed (prefetch `_bucketsBehind`, `_devHoldsFrontier`, `_rollMs`, `_ownGrace`; the
// bar store's status, through its registry's `nowMs`) read `Date.now()`, the MEMBER'S clock. The test PC's clock ran ~6 s
// slow (its time service was stopped): for ~6 s after every real roll its copies one closed bar short read as current and
// painted in the key task (p-1 presses 11-13, 35-36, 58-60; p-2 4-6, 28-29, 52-53, 75-76). Members' clocks drift too.
//
// `serverNow()` is the page's MONOTONIC clock (`performance.timeOrigin + performance.now()`) plus an offset learned from the
// server's own clock: the `Date` header of an answer that cannot have come from a cache (`noteServerDate`: the bars lane,
// prefetchBars `_chartLaneFetch`, and the live-prices poll, hooks/livePriceStore). Each answer is one sample,
// `server time - the request's midpoint` on that same monotonic base; the offset is the MEDIAN of the last SAMPLES_KEPT
// (one late answer cannot move it), a sample from a round trip over SAMPLE_RTT_MAX_MS is not taken, and an offset is never
// larger than OFFSET_MAX_MS (a broken header is not a clock). The `Date` header counts whole seconds: a sample is taken at
// the middle of its second (+500 ms); the median of samples at varied sub-second phases is good to well under a second.
//
// ⛔ (review of #2733) NEVER A CACHED ANSWER: a response the browser's HTTP cache (or any cache) served still carries its
// ORIGINAL `Date`, with a round trip near 0, so it reads the server as slow by the cache's age (a 300 s daily answer), and a
// run of them would drag the median, and the roll decisions, late. A sample is refused when the answer says it came from a
// cache (`Age` > 0) or could be stored by one (`Cache-Control` allowing it: a max-age above 0, `immutable`, or `public`
// without `no-store` / `no-cache`), and when its round trip is under SAMPLE_RTT_MIN_MS (no network answers that fast).
// ⛔ (review of #2733) NEVER THE WALL CLOCK'S JUMPS: the base is monotonic, so an NTP resync of the member's clock (this
// PC's, today) moves neither the samples nor `serverNow()`. ⛔ IT NEVER GOES BACKWARDS once learned: a smaller offset holds
// `serverNow()` where it was until the monotonic clock catches up (a roll decided is never undecided mid-bucket), but for
// the one step of a PC found fast (STEP_BACK_MIN_MS, below). With no
// sample yet it is `Date.now()`, exactly as before (so a page that never heard the server, and every test that moves the
// member clock with fake timers, see the member clock). ⛔ A SLEEP (the monotonic clock paused while the wall ran on) drops
// every sample and the wall clock answers, held, until new samples arrive (`_clocksApart`, review of #2733 round 2).

export const SAMPLES_KEPT = 9
export const SAMPLE_RTT_MAX_MS = 3000
/** A round trip shorter than this is a cache, not the network (a real answer from the edge takes tens of ms). */
export const SAMPLE_RTT_MIN_MS = 2
export const OFFSET_MAX_MS = 10 * 60 * 1000
/**
 * ⭐ (2026-12-10) ONE STEP BACK, WHEN A PC IS FOUND TO BE FAST. The page starts on the member's clock; on a PC 48 s fast,
 * "never backwards" then stood `serverNow()` still for 48 s, with every decision on it 48 s early. So once, when the
 * server's time is first known (STEP_BACK_SAMPLES answers in a row within STEP_BACK_AGREE_MS of each other) and it is more
 * than STEP_BACK_MIN_MS behind what `serverNow()` last said, `serverNow()` steps to it. The chance is spent at that
 * moment, taken or not. ⛔ STEP_BACK_MIN_MS is over the oldest copy the edge serves as fresh (5 s, with its own `Date`),
 * so no copy can step an accurate PC back; a smaller error is held, as before. Ages and waits never see the step: they
 * are timed on `steadyNow()`.
 */
export const STEP_BACK_SAMPLES = 3
export const STEP_BACK_AGREE_MS = 2000
export const STEP_BACK_MIN_MS = 10_000
/** The monotonic and wall clocks parting by more than this since the newest sample is a jump (see `_clocksApart`). */
export const CLOCK_JUMP_MS = 2000

function _defaultMono() {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function' && Number.isFinite(performance.timeOrigin)) {
      return performance.timeOrigin + performance.now()
    }
  } catch { /* no performance clock: the wall below */ }
  return Date.now()
}

let _samples = []
let _offset = 0
let _last = -Infinity
let _wall = () => Date.now()
let _mono = _defaultMono
let _learned = false          // a sample was ever taken (from then on serverNow never moves backwards, even on the wall)
let _settled = false         // the server's time is known: the one step back was taken, or was not needed
let _anchorMono = null        // the two clocks at the newest sample: what `_clocksApart` measures from
let _anchorWall = null
let _skew = null              // the server minus the WALL clock at the newest sample (ms): kept through a sleep (below)

/**
 * ⛔ (review of #2733, round 2) THE MONOTONIC CLOCK CAN PAUSE: on macOS and Linux `performance.now()` stops while the system
 * sleeps (a suspended tab may stop it too), so after a wake every sample, and `serverNow()`, would run behind by the whole
 * sleep until enough new samples outvoted the old (a press then painted pre-sleep copies as current, where `Date.now()`
 * had been right). Measured against the newest sample: the wall clock running AHEAD of the monotonic one by more than
 * CLOCK_JUMP_MS is a sleep (or a forward NTP step, the wall now nearer the truth): every sample is dropped and the wall
 * clock answers until new samples arrive (held, never backwards). The wall running BEHIND is an NTP step back: the
 * monotonic base did not move, so the offset still holds; only the anchors move.
 * ⭐ (2026-12-08, review of #4330) ...AND THE WALL CLOCK'S OWN ERROR IS KEPT. The server minus the wall clock at the newest
 * sample (`_skew`, read from the anchors, never from the paused monotonic clock) is still the best estimate after a wake:
 * a PC 48 s SLOW that answered with its bare wall clock read a copy missing the just-closed bucket as current until the
 * next sample. Until one arrives `serverNow()` is the wall clock plus it (held, never backwards). The case it cannot tell
 * from a sleep, a forward NTP step on a slow PC, then reads up to that step AHEAD: a refusal, never a stale paint.
 */
function _clocksApart() {
  if (!_samples.length || _anchorMono == null) return
  const m = _mono()
  const w = _wall()
  const drift = (w - _anchorWall) - (m - _anchorMono)
  if (drift > CLOCK_JUMP_MS) {
    _skew = _anchorMono + _offset - _anchorWall
    _samples = []
    _offset = 0
    _anchorMono = null
    _anchorWall = null
  } else if (drift < -CLOCK_JUMP_MS) {
    _anchorMono = m
    _anchorWall = w
  }
}

let _elapsed = null           // { mono, wall, extra }: steadyNow's two clocks, and the sleep it has counted
/**
 * ⭐ (2026-12-10) HOW MUCH TIME HAS PASSED: what an age, a cooldown or a wait is timed on. `serverNow()` says what time it
 * is, and for that may stand still or step (above); this only ever runs on, at the rate time passes. The monotonic clock,
 * plus any sleep it paused through (the wall clock ahead of it by more than CLOCK_JUMP_MS: an age counts the sleep). Not
 * a time of day: never compared with a bar.
 */
export function steadyNow() {
  const m = _mono()
  const w = _wall()
  if (!_elapsed) _elapsed = { mono: m, wall: w, extra: 0 }
  const drift = (w - _elapsed.wall) - (m - _elapsed.mono)
  if (drift > CLOCK_JUMP_MS) _elapsed.extra += drift
  if (Math.abs(drift) > CLOCK_JUMP_MS) { _elapsed.mono = m; _elapsed.wall = w }
  return m + _elapsed.extra
}

/** The page's monotonic clock (ms, on the epoch scale): what a sample's `sentAt` / `receivedAt` must be read from. */
export function monoNow() { return _mono() }

/** Could a cache have served (or stored) this answer? (`Age` > 0, or a `Cache-Control` that lets a cache keep it.) */
export function cacheableAnswer({ age = null, cacheControl = null } = {}) {
  const a = Number(age)
  if (age != null && String(age).trim() !== '' && !(Number.isFinite(a) && a <= 0)) return true
  if (!cacheControl) return false
  const cc = String(cacheControl).toLowerCase()
  if (/(^|[,\s])(no-store|no-cache)([,\s=]|$)/.test(cc)) return false
  if (/(^|[,\s])immutable([,\s]|$)/.test(cc)) return true
  const ma = /(?:^|[,\s])(?:s-)?max-age\s*=\s*(\d+)/.exec(cc)
  if (ma) return Number(ma[1]) > 0 || /(^|[,\s])stale-while-revalidate/.test(cc)
  return /(^|[,\s])public([,\s]|$)/.test(cc)
}

/**
 * One sample of the server's clock: its `Date` header and when the request left and its answer came back, read from
 * `monoNow()`. `age` / `cacheControl`: the answer's `Age` and `Cache-Control` headers (a cacheable answer is no sample).
 * Returns whether it was taken.
 */
export function noteServerDate(dateHeader, { sentAt, receivedAt, age = null, cacheControl = null } = {}) {
  if (!dateHeader || !Number.isFinite(sentAt) || !Number.isFinite(receivedAt)) return false
  if (cacheableAnswer({ age, cacheControl })) return false
  const rtt = receivedAt - sentAt
  if (!(rtt >= SAMPLE_RTT_MIN_MS && rtt <= SAMPLE_RTT_MAX_MS)) return false
  const server = Date.parse(String(dateHeader))
  if (!Number.isFinite(server)) return false
  _clocksApart()                                     // a sleep since the newest sample voids the older ones first
  const sample = server + 500 - (sentAt + receivedAt) / 2
  // (on the monotonic base the offset includes the member clock's own error: bounded by the wall clock's distance from it)
  if (Math.abs(sample + _mono() - _wall()) > OFFSET_MAX_MS) return false
  _samples.push(sample)
  if (_samples.length > SAMPLES_KEPT) _samples.splice(0, _samples.length - SAMPLES_KEPT)
  _learned = true
  _anchorMono = _mono()
  _anchorWall = _wall()
  const sorted = [..._samples].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  _offset = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  if (!_settled) {                                   // (above: one step back, when the server's time is first known)
    const newest = _samples.slice(-STEP_BACK_SAMPLES)
    if (newest.length === STEP_BACK_SAMPLES && Math.max(...newest) - Math.min(...newest) <= STEP_BACK_AGREE_MS) {
      _settled = true
      const t = _mono() + _offset
      if (_last - t > STEP_BACK_MIN_MS) _last = t
    }
  }
  return true
}

/** The server's time now (ms): the monotonic clock plus the learned offset; the member's clock while nothing is learned.
 *  Once learned it never moves backwards: a smaller offset holds it until the monotonic clock catches up. (Once, a PC
 *  found fast steps back: STEP_BACK_MIN_MS.) */
export function serverNow() {
  _clocksApart()
  if (!_samples.length) {
    const w = _wall()
    // nothing learned yet: the member's clock exactly (it may move back: a test, a correction), RECORDED so the first
    // sample cannot step serverNow back once (review of #2733, round 2, LOW); after a sleep dropped the samples: the wall
    // clock, held, never backwards
    if (!_learned) { if (w > _last) _last = w; return w }
    const t = _skew != null ? w + _skew : w
    if (t > _last) _last = t
    return _last
  }
  const t = _mono() + _offset
  if (t > _last) _last = t
  return _last
}

/**
 * ⭐ (2026-12-08, the device path's clock) THE SERVER'S TIME MINUS THE MEMBER'S WALL CLOCK, NOW (ms), or null when nothing
 * was ever learned. What a context without this module's samples adds to its own `Date.now()` to read the server's
 * clock: the device store's worker (its client posts it with every request, deviceStore/client.js; workerCore reads its
 * minute feed and its ET day with it). ⛔ (review of #4330) THE RAW ESTIMATE, NEVER `serverNow()`'s HOLD: a tab that read
 * the member's clock before its first sample holds `serverNow()` there (never backwards) for up to the clock's error, so
 * the held value posted ~0 from a fresh tab on a PC 48 s fast and slid to -48 s, and the leader's clock flipped with it
 * (across midnight ET: a new day, the feed's rollup reset). After a sleep dropped the samples: the last one known.
 */
export function serverSkewMs() {
  _clocksApart()
  if (_samples.length) return _mono() + _offset - _wall()
  return _skew
}

/**
 * ⭐ (2026-12-08, review of #4330) THE SERVER'S TIME FOR A STAMP (a saved copy's `savedAt`): the raw estimate, without
 * `serverNow()`'s never-backwards hold. During the hold (a PC 48 s fast, its first seconds) `serverNow()` runs up to the
 * clock's error AHEAD, and a stamp taken then dated the copy in the future: the 90 s daily age rule then passed a bar
 * 138 s old. Read for an age it is the hold's (ahead: older, refused sooner); written as a stamp it is this.
 */
export function serverStampNow() {
  const k = serverSkewMs()
  return k == null ? _wall() : _wall() + k
}

/**
 * ⭐ (2026-12-10, review of #4678) WHAT A CLOCK ON THE SCREEN SHOWS, to the second: the PC's clock plus a correction that
 * stands still. The estimate moves by a fraction of a second with every sample, and each time that crossed a second a clock
 * reading it (serverStampNow) showed one twice or skipped one. So the correction starts at none, and is set to the estimate
 * only once it is more than FACE_OFF_MS from it. For the eye alone: no decision reads it.
 */
export const FACE_OFF_MS = 1500
let _face = 0
export function serverFaceNow() {
  const k = serverSkewMs()
  if (k != null && Math.abs(k - _face) > FACE_OFF_MS) _face = k
  return _wall() + _face
}

/** The server's clock minus the member's (ms; 0 while nothing is learned): diagnostics. */
export function serverClockOffset() { return _samples.length ? _mono() + _offset - _wall() : 0 }

/** Tests: forget every sample; `wall` replaces the member's clock (default Date.now), `mono` the monotonic one (default
 *  `wall` when `wall` is given, so a test moves one clock; else performance.timeOrigin + performance.now()). */
export function __resetServerClockForTests({ wall, mono } = {}) {
  _samples = []
  _offset = 0
  _last = -Infinity
  _learned = false
  _settled = false
  _face = 0
  _elapsed = null
  _anchorMono = null
  _anchorWall = null
  _skew = null
  _wall = wall || (() => Date.now())
  _mono = mono || wall || _defaultMono
}
