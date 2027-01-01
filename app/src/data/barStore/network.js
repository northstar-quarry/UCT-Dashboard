// app/src/data/barStore/network.js — the BarStore's server I/O (P2b;
// docs/architecture/barstore.md §Network).
//
// ⭐ ONE LOOP PER SUBSCRIBED KEY, ≤1 REQUEST IN FLIGHT PER KEY (S9). Tail polls, one-shot
// `fetchOnce` (ensure / prefetch) and scroll-back windows of a key share ONE slot: a tail
// request asked while one is in flight JOINS it, a scroll-back waits for it. Every request
// has its own AbortController; stopping the last subscriber aborts it and clears the timer,
// so an unsubscribed key sends nothing more.
//
// ⭐ GEN. Every action this module dispatches carries the snapshot `gen` its request was
// issued under; the reducer drops it when the entry was invalidated (or its history moved)
// meanwhile — a request from before an invalidate can never land after it.
//
// ⭐ WHAT IS ASKED. A `since=` delta from `snapshot.deltaFrom` (the first row after the
// newest seal — `since` is exclusive server-side, so `deltaFrom - 1`) when the entry holds a
// seal and does not need a full read; otherwise a FULL read. D/W/M are never sealed (P1 §8)
// and always read whole, as today. `session=` is sent per key (#1061): the 60m keys carry
// their grid; 1–30m keys use the session their subscribers asked for (eth wins: its answer
// is judged against the wider frontier).
//
// ⭐ CADENCE — one policy, imported: utils/intradayTailPoll `nextTailPollMs` (fast catch-up
// for a tail that is behind or `tail_status: unverified`, honoring the answer's
// `retry_after`, then the 30 s cadence) with `intradayDedupMs` as the floor between two
// requests; a 503 honors Retry-After with a bounded backoff; D/W/M poll every 5 min (the
// chart's daily refresh). Paused while the document is hidden; resumed on visible.
//
// ⭐ THE GATE — the existing one: utils/prefetchBars `barsLaneRequest` (joins in-flight
// chart-lane / warm requests of the same URL, shares the warm queue's concurrency and the
// server's 503 backoff). Priorities: visible (never queued) > urgent > grid > background.
//
// ⭐ SCROLL-BACK — the "N bars before my oldest bar" window of #1116 (utils/historyPrepend):
// its `historyWindowUrl` over prefetchBars `barsBeforeUrl` (the one `to=` URL builder),
// `HISTORY_WINDOW_BARS`, and its `prependOlder` basis/seam rule — a window whose seam bar
// disagrees >2% with the oldest held bar (a split / re-basis since) is refused whole.
// Intraday only (#1116's scope); D/W/M depth comes from the full read.
//
// ⭐ THE ONE /api/bars URL BUILDER of the BarStore is `barsUrl` below over ./barsUrl.js (rails: one-url census
// owner). No other barStore file spells the endpoint.

import { isRatioSymbol } from '../../lib/ratioSymbol'
import { barsLaneRequest, barsBeforeUrl, promoteLaneRequest } from '../../utils/prefetchBars'
import { lastPress, ensurePressClock, PRESS_OR_TYPE } from '../../lib/pressClock'
import { serverNow } from '../../lib/serverClock'
import { historyWindowUrl, prependOlder, etDateOf, HISTORY_WINDOW_BARS, LAKE_WINDOW_BARS, lakeTargetBars } from '../../utils/historyPrepend'
import {
  nextTailPollMs, createTailPollState, intradayDedupMs, INTRADAY_POLL_MS, REPAIR_DEDUP_MS,
  tailRetriesExhausted, livePollOf, onBeat,
} from '../../utils/intradayTailPoll'
import { classifyIntradayTail } from '../../utils/marketSession'
import { fullBarsFor, FIRST_PAINT_BARS, dateCoverMaxFor, dateCoverFor } from '../../utils/barsBackfill'
import { barsSessionQuery, drawnInRth, rthRowCount } from '../../components/chart/barTime'
import { inExtendedSession, sessionClampApplies } from './extendedSession'
import { RTH_VISIBLE_FRACTION } from '../../utils/barsBackfill'
import { COVER_ROWS } from './coverRows'
// THE /api/bars URL and count: the one builder, a leaf the page's boot imports too (./barsUrl.js)
import { barsCountOf, barsUrlOf } from './barsUrl'
import { rthRowsOf } from './drawnRows'
import { ACTION, parseKey, isIntradayTf, isDateTf, PERIOD_SEC, unixToDateLabel, dateLabelToUnix, isBreadthSymbol } from './types'
import { barsHistorySplitEnabled, historySealedDate } from '../../utils/barsHistorySplit'
import { nextTask } from '../historyLake/source'
import { pauseOrLeft } from '../../lib/leftWork'
import { pressLeftWorkOn, pressRefusedCopyOn } from '../../components/chart/pressSwitch'
import { pageViewNeed } from '../../components/chart/paintLog'
import { lakeCopyAddsNothing, preIngestLocal, answerReplacesHistory, answerRefusal, answerOldestT, riseKeepFloor, BASIS_EPS, besideDeltaFits, unaskedFrom } from './reducer'
import { notePressure } from './serverPressure'
import { pairCandidate } from '../../lib/cryptoPairs'
import { coinPushLive, onCoinPush, PUSH_BACKSTOP_MS, PUSH_MIN_GAP_MS } from '../../lib/coinPush'
import { joinPartial } from './partialRows'
import { windowEndOf } from './historyFeed'
import { windowKeepFrom, keptFellShort } from './windowTrim'
import { seriesStartOf, provenLakeFloor } from './seriesStart'
import { copyStartOn } from './copyStartSwitch'
import { _closeMismatch } from '../../utils/barsMerge'
// (the date-window diagnostics' switch: the device diagnostics' key, the one the rig sets; diag.js imports nothing)
import { DEVICE_DIAG_KEY } from '../deviceStore/diag'

/** (review of #2947, N1) A window answered `filling` is asked again after this many seconds (the server's Retry-After),
 *  at most WINDOW_FILL_ROUNDS times (~30 s), then left to the next chart or warm of the key. */
export const WINDOW_FILL_RETRY_S = 3
export const WINDOW_FILL_ROUNDS = 10

/** (PR 1.1) How long the chart's own read of a window gives the history lake before it asks the origin beside it (a
 *  warm lake answers in tens of ms; a cold one, from R2, in 380-650 ms against the origin's 140-210: measured 2026-11-28). */
export const WINDOW_LAKE_HEAD_START_MS = 80
/** (2026-12-10) How old the present key's newest answer may be for a window to be read from its rows (`_windowFromHeld`). */
export const HELD_WINDOW_MAX_AGE_MS = 3 * 60_000
/** (2026-12-13, FIX F) the date-window diagnostics records kept (`window.__uctDateWindow.log`, `_dateWindowDiag`). */
export const DATE_WINDOW_LOG_MAX = 200
/** (review of #2986, F-A) Once the origin has answered a window short (or failed), how much longer the lake is waited for. */
export const WINDOW_LAKE_MAX_WAIT_MS = 800
/** (2026-12-10) A window read past this many rows does not race: the origin is asked only where the lake refuses, fails,
 *  holds too few, or has not answered in WINDOW_LAKE_MAX_WAIT_MS. A view thousands of bars wide asks up to ~20,000 rows
 *  (coverRows windowReadRows), about 1.4 MB of the origin's work, which the lake's edge holds. */
export const WINDOW_RACE_MAX_ROWS = 4000
/** (2026-12-26, review of #6571 R2-1) the trimmed landings whose whole answer is kept (`_landWhole`): ~19,000 rows each */
export const WHOLE_KEPT_MAX = 4
const HEAD_START = Symbol('head start')
const JOINED = Symbol('a non-warm joiner')

/** The D/W/M refresh cadence (StockChart's daily `refreshInterval`). */
export const DAILY_POLL_MS = 300_000
/** ⛔ (2026-11-30, a deploy's slow pod: rig 46490868788, TFSL 60m a prefetch 503 after 14.4 s, FBIN 5m a prefetch hung
 *  9.7 s) A CHART THAT FINDS ONLY A PREFETCH IN FLIGHT FOR ITS KEY waits on it at most this long; then its own request
 *  goes out beside it (non-warm, its own rank), so a slow pod costs the press one round trip, never the prefetch's hang. */
export const PRESS_JOIN_DEADLINE_MS = 700
/** A prefetch (a tail sent while no chart subscribed the key) is aborted after this long: marked timed out, so the next
 *  ask sends again instead of joining a request that will never answer. */
export const PREFETCH_TIMEOUT_MS = 8000
/** (diagnostics) how many keys' last tail ends are kept (`tailEnd`). */
export const TAIL_ENDS_MAX = 300
/** ⛔ (2026-12-01, the deploy window) A SHOWN KEY'S OWN REQUEST, while the key has no answer in this life, is HEDGED after
 *  this long: a second request goes out beside it (never instead: a slow cold read still lands), whichever answers first
 *  paints, and never more than two are out. #3487 gave a press joining a hung PREFETCH a deadline; a chart's own request had
 *  none, so a cold key (no lake, no device copy) stayed on its skeleton while a slow pod held it. A 503 is the loop's
 *  backoff, as before. An answered key's polls are not hedged (its rows are on screen). */
export const SHOWN_HEDGE_MS = 3000
/**
 * ⛔ (2026-12-10) A CHART'S REQUEST THAT NEVER ANSWERS IS ASKED AGAIN, BESIDE IT. On a line that drops without saying so (a
 * phone between towers, a laptop that slept) a request can stay out until the browser gives it up: minutes. Everything
 * joined it meanwhile: the next poll, the stream's reconnect, the member's Retry. Now, for a chart on screen:
 *   the stream reconnected, or the member pressed Retry (`kick`, `again`), and its request has been out STALE_ASK_MS;
 *   or its request has been out HUNG_ASK_MS, whatever else happened:
 * a second one goes out beside it. The first to answer wins and the other is dropped.
 * ⛔ NOTHING IS DROPPED BEFORE ONE OF THEM ANSWERS: a stream that drops every 10 s must never cost a 12 s answer. At most three are out
 * (the request, its own hedge above, and this), and this one is replaced only once it is HUNG_ASK_MS old.
 * A reconnect asks up to RECONNECT_SPREAD_MS late, at random: a region that comes back does not ask in one moment.
 * ⛔ OFF unless this browser's localStorage['uct.lineGuard'] is '1' (read once, when the store is made).
 */
export const LINE_GUARD_KEY = 'uct.lineGuard'
export const STALE_ASK_MS = 8000
export const HUNG_ASK_MS = 60_000
export const RECONNECT_SPREAD_MS = 2000
const lineGuardOn = () => { try { return localStorage.getItem(LINE_GUARD_KEY) === '1' } catch { return false } }
/** Error backoff: first retry, cap. */
export const ERROR_RETRY_MS = 1500
export const ERROR_RETRY_MAX_MS = 30_000
/** (2026-11-28, the cloud sweep) A tail answered 429 or 503 is asked again, at most this many times in a row, before
 *  the key counts as answered with the error: meanwhile a display holding for the key's answer keeps waiting (inside its
 *  hang guard) instead of committing a lake / device copy without its tail as current. */
export const RATE_LIMIT_HOLD_ROUNDS = 3
/** ⭐ (2026-12-31) THE SERVER IS AWAY, which says nothing about the chart. A release restarts the chart server (2 to 17 s, three
 *  times in that day's session), and a line drops: the ask comes back from the gateway (502, 504, 52x, 530) or not at all. A chart
 *  with nothing to show said "Failed to load chart for TSLA" at the first of these, and asked again after 1.5, 3, 6, 12 s, so it
 *  stood empty for up to twice the outage. For this long in a row it now keeps its loading state and asks every ~AWAY_RETRY_MS; past
 *  it, it is the error it always was. ⛔ Only a chart with NO rows: one that has some shows them at once, as before. */
export const AWAY_HOLD_MS = 20_000
export const AWAY_RETRY_MS = 1500
/** Did nobody answer (never the server's own word on this chart: a 4xx, a 500, a 503)? */
export const serverAway = (e) => e?.status == null || e.status === 502 || e.status === 504 || (e.status >= 520 && e.status <= 530)
/** The server's "nothing older than this bar" for a key is not asked again for this long (`olderDone`). */
export const OLDER_DONE_MS = 10 * 60_000
/** ...for at most this many (key, oldest bar) notes (the oldest note goes first). */
export const OLDER_DONE_MAX = 500
/** A window answered `filling` with nothing added this many times running at one oldest bar is taken as nothing older
 *  (2026-12-06, production: the 5m window at a ticker's first-ever session answered `filling` every time, for good). */
export const OLDER_FILLING_TRIES = 3
/** ⚡ (2026-12-30, the range board: VBIL 15m Origin 1,305 ms after the press) THE FIRST SUCH ANSWER IS ASKED AGAIN THIS SOON, for a chart
 *  on screen inside the same read. The server's 3 s is what a long fill may take; the window at a young ticker's first days is ready
 *  almost at once (six of six said `filling`, and were whole when asked again 0.45 to 0.51 s later), and a press waited out the 3 s. */
export const OLDER_FILL_SOON_MS = 400
/** A terminal `no_data` key is re-asked this rarely (a listing can start trading). */
export const NO_DATA_POLL_MS = 300_000
/**
 * The server's MUTABLE window (api/services/bars_fetch.py `_DELTA_HEAL_WINDOW_SECONDS`, 8 h):
 * the stretch behind the stored tail a repair may still rewrite. With no seal held, a poll
 * re-reads exactly this window (`since = tail − window`) and lets the answer replace it;
 * anything older changes only with `history_rev` (P1 §2), which forces a full read.
 */
export const MUTABLE_WINDOW_S = 8 * 3600
/**
 * ⭐ (2026-12-06, production) A LIVE CURRENCY PAIR RE-READS ONE HOUR, NOT EIGHT. A pair's tail is asked every 3 s while its
 * live price forms the candle (`live_poll_ms`), and every ask re-read the 8 h window: 482 one-minute bars, ~45 KB, per
 * open chart every 3 s. The pair's server (api/crypto_bars.py) keeps no 8 h repair window: what still changes is the
 * live-built stretch FMP's own bars replace, about 10 minutes behind (and it re-sends `LIVE_RESEND_S` itself). Only for
 * a pair-shaped symbol whose last answer carried `live_poll_ms`; everything else keeps the window above.
 */
export const PAIR_MUTABLE_WINDOW_S = 3600

/**
 * Where the next `since=` delta of snapshot `s` starts, or null for a FULL read.
 * FULL only for: the first load (no server answer yet and nothing restored), a pending full
 * read (`needsFull` — cache_key / history_rev change, a voided restored seal), D/W/M and
 * windowed keys (the legacy client reads those whole too). With a seal: `deltaFrom` (the
 * first row after the newest seal). Without one: the SERVER's tail minus the mutable window.
 * (The caller still turns an over-budget delta into a full read.)
 *
 * ⛔ THE SERVER'S TAIL, NEVER THE HELD ONE (#1125). The server places its mutable-window floor
 * behind ITS stored tail; a push-fed developing bar (or push / final rows) can run N buckets
 * ahead of it, and a window measured from there would start N buckets too late — a
 * correction at the server's floor edge would never be re-read. So the window is measured
 * from `serverTailOf`: the newest row a REST answer supplied. (A REST row a push frame later
 * overwrote no longer counts; that only moves the start earlier — a wider, still-correct
 * window.) No server row held → a full read.
 */
export function deltaStartFor(s, p = parseKey(s.key), windowS = MUTABLE_WINDOW_S) {
  if (!p || !isIntradayTf(p.tf) || p.window || s.needsFull) return null
  if (s.sealedSpans.length && s.deltaFrom != null) return s.deltaFrom
  if (!s.restSeen) return null
  const tail = serverTailOf(s)
  return finite(tail) ? tail - windowS : null
}

/** Newest bucket `t` a server (REST) answer supplied to `s`: its developing bar while that is
 *  still server-sourced, else the newest closed row still carrying `src: 'rest'`; or null. */
export function serverTailOf(s) {
  if (s.developing && s.developing.src === 'server' && finite(s.developing.t)) return s.developing.t
  for (let i = s.bars.length - 1; i >= 0; i--) if (s.bars[i].src === 'rest') return s.bars[i].t
  return null
}
export const PRIORITIES = Object.freeze(['visible', 'urgent', 'grid', 'background'])
/** A deep D/W/M history fetched ahead of its join (`deepPrime`) is kept this long for the key's
 *  history job to take, and at most this many at once (each ~1-2 MB parsed).
 *  ⭐ (2026-11-28, zero-network plan 1.4 + 1.7, owner: "upgrade rather than downgrade") 16, was 4: the typed candidate
 *  pool (3), the typed slot and its linked charts (up to 3), and a list's neighbour rows (up to 8) each prime one, and at
 *  4 the oldest primes were evicted before their press, so the row the member reached asked its history again at the
 *  flip. ~16-32 MB of client memory at the most, released as each is joined or after the TTL. */
export const DEEP_PRIME_TTL_MS = 120_000
export const DEEP_PRIME_MAX = 16
/** How many history URLs a LIST's warm is remembered to have fetched after their primes left the map (`deepFetched`). */
export const DEEP_FETCHED_MAX = 512
/** The newest rows the origin answers for a daily view's cover whose deep history the edge brings (`_tailJob`). */
export const EDGE_TAIL_BARS = 30
/** (review of #2938, T1) A cover's edge history not landed this long after the ask: the origin is asked the cover too. */
export const EDGE_FALLBACK_MS = 600
/** (2026-11-28, #3034) a cut key gaining a hold is looked at this long after the hold, at the soonest (_onHold). */
export const EDGE_HOLD_LOOK_MS = 150

/** A display waiting on a key's deep join (`deepPrime({ want: true })`) sends its history job at
 *  `visible` rank (never queued) for this long. */
export const DEEP_WANT_MS = 5_000
/** ⭐ (2026-11-29, the history-replace rule) How long a full answer of ANOTHER row series (a cache_key / adj_basis change, a
 *  risen history_rev) is held while the new identity's deeper rows are fetched (`_stageDeep`), so the chart keeps its
 *  frame and then swaps to the whole depth in one task. Past it the answer lands alone, as before. */
export const STAGE_DEEP_MAX_MS = 800
/** (TERM-033) what a staged deeper-history read that FAILED answers (`_fetchStaged`): the stage is then `{ failed: true }`,
 *  exactly as a window that answered nothing; named, so the failure is never the same `null` an answer could be. */
const STAGE_READ_FAILED = Symbol('staged read failed')
/** ⭐⭐ (2026-11-29, run 46252538603: DAR / WTM / TJX 15m, 23k rows -> ~11k after a server-wide history_rev bump) NEVER THE
 *  SHALLOW ANSWER ALONE. A deeper window that misses STAGE_DEEP_MAX_MS keeps the held frame (`historyStaging(key)` reads
 *  true meanwhile: the honest loading state) until it lands, at most this long in all; past it the answer the server
 *  proved lands and the held depth is asked again in the background (`_deepenAfterStage`). */
export const STAGE_DEEP_HOLD_MS = 6_000
/** The most rows one staged window asks: deeper than any intraday entry the store holds (the server answers 16k+ in one
 *  window, measured on DAR 15m). */
export const STAGE_DEEP_MAX_BARS = 60_000
/** ⭐ (2026-11-30, follow-up of #3438) The most `to=` windows one staged re-read chains back (`_stageDeep`'s pager) to
 *  reach a CLAIMED rise's floor when the span is deeper than one window. Still short of it after these: the rise stays
 *  staged (the reducer's backoff re-asks), never ended with rows the server says changed and nobody re-read. */
export const RISE_PAGE_MAX = 5
/** The pagers' chains kept at once (`pageRuns`: key -> the chain of its staged rev), oldest dropped first. */
const PAGE_RUNS_MAX = 4

/** (2026-12-31, reducer `unaskedFrom`) The oldest stretch between a saved copy and the first answer that is still asked for: a copy in
 *  this browser is at most one session old (barsIDB `_entryReadable`), a page left open over a long weekend a little more. */
export const UNASKED_MAX_S = 5 * 86400

const finite = (x) => typeof x === 'number' && Number.isFinite(x)

/** Bars to ask for: the chart's first-paint count, or the depth a caller ensured. `cover` (D/W/M): the rows a view will
 *  draw (review of #2934, B1: barsBackfill dateCoverFor; 0, a warm, asks the default page). */
export function barsCountFor(key, { depth = 0, session = 'rth', cover = 0 } = {}) {
  const p = parseKey(key)
  if (!p) return FIRST_PAINT_BARS
  const eth = p.session ? p.session === 'eth' : session === 'eth'
  return barsCountOf({ tf: p.tf, intraday: isIntradayTf(p.tf), eth, depth, cover })
}

/**
 * Is a since= delta from `deltaFrom` still smaller than the full read it replaces? A seal
 * restored from a copy days old would otherwise ask the server for every bucket since then;
 * past the full read's own bar count (wall-clock buckets — an over-estimate across nights,
 * so the cut errs toward the bounded full read) the full read is asked instead.
 */
export function deltaWithinBudget(tf, deltaFrom, nowMs, bars) {
  const period = PERIOD_SEC[String(tf)]
  if (!period || !finite(deltaFrom)) return false
  return (nowMs / 1000 - deltaFrom) / period <= bars
}

/** THE BarStore /api/bars URL. `session` applies to intraday; a 60m key carries its own. `need` (2026-12-30): the drawn rows a view
 *  of the key needs, asked by a first read in regular hours (drawnRows.js); every other URL is spelled as without it. */
export function barsUrl(key, { bars, since = null, to = null, session = 'rth', need = 0 } = {}) {
  const p = parseKey(key)
  if (!p) return null
  const eth = p.session ? p.session === 'eth' : session === 'eth'
  const toDate = to ?? (p.window ? etDateOf(p.window.to) : null)
  const n = bars ?? barsCountFor(key, { session })
  const rows = rthRowsOf({ tf: p.tf, eth, bars: n, since, toDate, need })
  return barsUrlOf({ sym: p.sym, tf: p.tf, intraday: isIntradayTf(p.tf), eth, bars: n, since, toDate }) + (rows ? `&rth_rows=${rows}` : '')
}

/**
 * THE /api/bars-history URL: deep SEALED D/W/M history, cached at the edge (utils/barsHistorySplit.js
 * has the why). It must be byte-identical for every client and the pre-warm sweep: the full sealed
 * depth (`fullBarsFor`, fixed per tf) and `d`, the newest held bar before the current period. The
 * legacy chart (useLegacyChartBars) builds its history URL here too: one builder.
 */
/** ⭐ (2026-11-29) THE HISTORY URL'S REVISION: a sealed answer is `immutable` for a year under its URL, so a serve-time
 *  rule that changes old rows (`api/services/bars_fillers.py`: no-trade days dropped) reaches no browser or edge copy
 *  until the URL changes. Raise it with such a rule, in BOTH builders (`api/services/history_prewarm.py::URL_REV`;
 *  `tests/test_history_url_rev_parity.py` holds them equal). The server ignores the parameter.
 *  '3' (2026-12-01): the worker served the STORED rows of rebuilt tickers as immutable until it loaded the rebuilt
 *  history (`api/services/bars_rebuild.py::WORKER_FIX_EPOCH`).
 *  '4' (2026-12-01 21:30Z): after the split-only rewrite retired six rebuilt tickers, the worker's serving process kept
 *  the old manifest for minutes and answered ADP's sealed history from the rebuild as immutable. */
export const HISTORY_URL_REV = '4'
export function barsHistoryUrl(sym, tf, sealedDate = '') {
  return `/api/bars-history/${encodeURIComponent(sym)}?tf=${tf}&bars=${fullBarsFor(tf)}${sealedDate ? `&d=${sealedDate}` : ''}&r=${HISTORY_URL_REV}`
}

/** The left (older) window ending at the ET date of `oldestT` (#1116's builder). */
export function historyUrl(key, oldestT, { bars = HISTORY_WINDOW_BARS, session = 'rth' } = {}) {
  const p = parseKey(key)
  if (!p || !isIntradayTf(p.tf) || p.window) return null
  const eth = p.session ? p.session === 'eth' : session === 'eth'
  return historyWindowUrl(barsBeforeUrl, p.sym, p.tf, oldestT, barsSessionQuery(p.tf, eth), bars)
}

const _defaultHidden = () => typeof document !== 'undefined' && !!document.hidden
const _defaultOnVisible = (cb) => {
  if (typeof document === 'undefined') return () => {}
  const h = () => { if (!document.hidden) cb() }
  document.addEventListener('visibilitychange', h)
  return () => document.removeEventListener('visibilitychange', h)
}
const _isAbort = (e) => e?.name === 'AbortError'

// ⭐⭐ (2026-11-29, review of #3254) A JOIN NEVER LANDS BETWEEN KEYSTROKES. Typing is an interaction held to the same 40 ms
// bar, and a lake join's reduce is ~25 ms (21-29 ms profiled): a typed warm's join landing between two keys of the ticker
// delays the next key's echo. So a load started by the typed warm (`lakeSeed` with a `signal`) dispatches its rows only
// once the page is input-quiet: no text input or pointer press for TYPED_JOIN_QUIET_MS (at most TYPED_JOIN_HOLD_MAX_MS
// held), or at once the moment a caller that WAITS on it joins (`awaited`: the handoff, the press). Its pieces still
// decode one per task meanwhile (yieldTask).
/** No typed warm's lake join lands within this long of a text input or pointer press. */
export const TYPED_JOIN_QUIET_MS = 220
/** The longest continuous typing holds a typed warm's join back. */
export const TYPED_JOIN_HOLD_MAX_MS = 2000
let _lastTypedInput = -Infinity
let _typedClock = false
function _ensureTypedClock() {
  if (_typedClock || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  _typedClock = true
  const note = () => { _lastTypedInput = Date.now() }
  const o = { capture: true, passive: true }
  // `input` (a character typed into the search, a paste), never a raw key listener; and a press of the pointer
  window.addEventListener('input', note, o)
  window.addEventListener('pointerdown', note, o)
}
/** The last text input or pointer press on the page (ms), the typed join's quiet clock. */
export function lastTypedInput() { _ensureTypedClock(); return _lastTypedInput }

/** A background deepening's window lands within this long even when the page is never idle. */
export const DEEPEN_IDLE_TIMEOUT_MS = 1000
/** (2026-12-28) How long a dated window just read answers the chart that opens it (`_windowJustRead`): the date box reads it as
 *  the date is typed, Go follows a moment later. `localStorage['uct.barStore.windowOnce'] = '0'`: read again, as before. */
export const WINDOW_JUST_READ_MS = 30_000
export const WINDOW_ONCE_KEY = 'uct.barStore.windowOnce'
const windowOnceOn = () => { try { return globalThis.localStorage?.getItem(WINDOW_ONCE_KEY) !== '0' } catch { return true } }
/** ⭐ (2026-12-01, a 1W press downloaded MRVL's whole 60m lake at +211 ms: the double buffer's hidden pane on the habitual
 *  60m subscribed, and every subscribed chart got the lake's depth) A key whose subscribers are ALL hidden (a double-buffer
 *  shadow, a kept board) gets its first answer as any other, but its DEPTH (the lake's prime, its whole-depth join, the
 *  answer's older window) is owed: it runs the moment a subscriber is shown (the flip), or, while none is, once the page
 *  has been quiet this long and then idle, as ONE older window (the byte cap), never the lake's whole depth. */
export const HIDDEN_DEPTH_QUIET_MS = 1500
/** ⭐⭐ (2026-12-01, the 9-chart board: after every arrow press ~950 ms of the main thread went to long frames, 11 ms idle,
 *  much of it each chart's DEPTH landing for the row it had just switched to: the subscribe's lake join and the first
 *  answer's older window, a reduce and a full re-derivation per chart. The member's next press waited behind them, and no
 *  idle time was left to prepare the next row.) A SHOWN key's depth (the lake's whole-depth join, the older window) waits
 *  until the page has been free of presses (a key, a pointer press, a typed character) this long, and then for idle time:
 *  a member scanning a list never pays it on the way, one who stops gets it a second later. What paints is unchanged: a
 *  key with no rows still waits on the lake (`awaited`), the first answer lands at once, and a scroll toward the left edge
 *  asks its own older window (scrollBack) as before. */
export const SHOWN_DEPTH_QUIET_MS = 1000
// (2026-12-01) the page's one press clock (lib/pressClock.js), not a raw key listener of this module's own
const _ensurePressClock = ensurePressClock
/** The last key, pointer press or text input on the page (ms): the shown depth's quiet clock. */
export function lastPagePress() { return lastPress(PRESS_OR_TYPE) }
/** ⭐ (2026-12-01, the 1W press: W/M bars-history reads (bars=4000, 0.3-1.5 s each) for 8 other watchlist names started in
 *  the first second, beside the pressed symbol's own) A LIST'S DEEP READ (deepPrime at `grid` / `background`) WAITS while
 *  a SHOWN chart's first answer is out, at most this long. */
export const LIST_DEEP_YIELD_MAX_MS = 1500
function _inputPending() {
  try { return !!globalThis.navigator?.scheduling?.isInputPending?.() } catch { return false }
}
/**
 * ⭐ (2026-11-27, the second full draw after a switch) Run `fn` in idle time: requestIdleCallback with a timeout so it
 * can never starve, giving way to a key or pointer press that is waiting (navigator.scheduling.isInputPending) until
 * the timeout has passed. No idle signal: the next task. Returns the cancel.
 */
export function idleLand(fn, { timeout = DEEPEN_IDLE_TIMEOUT_MS, now = () => Date.now() } = {}) {
  if (typeof requestIdleCallback !== 'function') {
    const h = setTimeout(fn, 0)
    return () => clearTimeout(h)
  }
  const until = now() + timeout
  let h = null
  const tick = (deadline) => {
    h = null
    const left = until - now()
    if (left > 0 && !deadline?.didTimeout && _inputPending()) { h = requestIdleCallback(tick, { timeout: left }); return }
    fn()
  }
  h = requestIdleCallback(tick, { timeout })
  return () => { if (h != null) { try { cancelIdleCallback(h) } catch { /* gone */ } h = null } }
}

/**
 * @param {object} o
 * @param {ReturnType<import('./registry').createRegistry>} o.registry
 * @param {(url:string, opts:{priority:string, signal:AbortSignal}) => Promise<object>} [o.request]
 */
/** (2026-11-28) a PARTIAL /api/bars-history answer (the web's shallow fallback) is asked again after these waits; the
 *  last repeats until a sealed, non-partial answer comes or the key goes.
 *  ⭐ (2026-11-28, server cost) from the 60 s step on the wait backs off, 60 s -> 2 min -> 5 min (the cap), each jittered
 *  +-15% (PARTIAL_JITTER_FROM): every partial answer is a no-store origin build of the whole key, and a fixed 60 s step
 *  over many keys left partial by a worker outage was ~170 req/s at 500 members. A key a member shows or presses again
 *  goes back to the first step (`_partialPoke`): someone looking at it still recovers in seconds. */
export const PARTIAL_RETRY_MS = Object.freeze([5000, 15000, 60000, 120000, 300000])
/** The first PARTIAL_RETRY_MS step that is jittered (the 60 s one and every step after it). */
export const PARTIAL_JITTER_FROM = 2

/** (review of #5884, M3) the lake door's proof mark of a read (seriesStart.js `_proven`), carried onto the action: the
 *  reducer takes a lake row between a stitched symbol's `from` and `own` only from a read that carries it */
const _lakeMark = (got) => (got && Number.isSafeInteger(got.lakeFrom) && Number.isSafeInteger(got.lakeOwn) ? { lakeFrom: got.lakeFrom, lakeOwn: got.lakeOwn } : null)

export function createNetwork({
  registry, request = barsLaneRequest, promote = promoteLaneRequest,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h),
  now = () => Date.now(), isHidden = _defaultHidden, onVisible = _defaultOnVisible,
  dailyPollMs = DAILY_POLL_MS,
  // (2026-12-28) a coin's price changed: ask now (lib/coinPush; tests pass their own)
  push = { on: onCoinPush, live: coinPushLive },
  // historyFeed.js: older intraday bars from the history lake at the edge, asked before the
  // server's window on every scroll-back (null: the server only, as before).
  history = null,
  // called just before a key's answer is dispatched, with the answer (index.js: persist.flushJoins, review of #2615)
  beforeAnswer = null,
  // (fn) => cancel: where a BACKGROUND deepening's window lands (idleLand: idle time, giving way to input; tests pass their own)
  idle = idleLand,
  // () => ms of the last text input / pointer press (the typed join's quiet gate; tests pass their own)
  lastInput = lastTypedInput,
  // () => ms of the last key / pointer press / text input (the shown depth's quiet gate; tests pass their own)
  lastPress = lastPagePress,
  // () => ms now, on THEIR clock: the PC's (lib/pressClock). ⛔ Never `now`, which the app's store sets to the server's
  // (lib/serverClock): on a PC 48 s fast every press lay 48 s ahead of it, so a shown chart's depth waited 49 s
  pressNow = () => Date.now(),
  // () => ms, the steady clock (lib/serverClock steadyNow in the app): how long ago, how long still. `now` is what time it
  // is, the server's: it stands still while a fast PC is being corrected, and steps back once
  steady = now,
  // (key) => true when the entry already starts at its symbol's first served bar (index.js: persist.deviceWhole, the
  // full-depth daily device copy, zero-network PR 3.2): its deep history join is never due
  wholeHistory = null,
  // (key, {urgent}) => the first bar (unix s) of the symbol's series as the device's whole copy states it, null where it states
  // none, or a promise of either (index.js: persist.wholeStart): read once an answer has landed short (`_askCopyStart`)
  copyStart = null,
  // (sym) => the symbol's listing as this browser holds it (index.js: the kept FINAL /api/ticker-ipo answer,
  // hooks/useTickerIpo `keptTickerIpo`), or null: a date window short of its rows that starts on the first trade day is the
  // whole series before the date (`_listingWhole`)
  listingOf = null,
  // the most rows one staged window asks (STAGE_DEEP_MAX_BARS; tests pass a smaller one to rail the pager on a small entry)
  stageDeepMaxBars = STAGE_DEEP_MAX_BARS,
} = {}) {
  /** How long ago `at` (a press) was. One later than now: the PC's clock was set back under it, nothing to wait for. */
  const sincePress = (at) => { const ms = pressNow() - at; return ms < 0 ? Infinity : ms }
  /** key → per-key slot + loop state */
  const keys = new Map()
  const lakeSeeds = new Map()      // key -> the lake load in flight (lakeSeed), shared by its callers
  /** keys whose lake load a CHART waits on now (`awaited`, but a row ahead's, `ahead`): its pieces go first, at high priority
   *  (historyLake/lane.js); every other load's wait their turn behind them, at low */
  const lakeWanted = new Set()
  const lakeBounded = new Set()    // keys whose load in flight is a BOUNDED one (lakeSeed `bars`: a first frame's pieces)
  // keys whose lake load a display is WAITING on to paint (lakeSeed `awaited`): their pieces never yield (below)
  const lakeAwaited = new Set()
  /** key -> the wake of its running load's input-quiet wait (`lakeSeed`): a caller that WAITS on the load ends the wait */
  const lakeWake = new Map()
  // (review of #3254) key -> the typed load's state while it runs: `strong` once a caller that must not lose it joined
  // (an awaited caller, or one without a signal), so the typed signal's abort no longer cancels the shared load
  const lakeTyped = new Map()
  // the quiet clock listens from the store's creation (a keystroke before the first typed load must count)
  if (lastInput === lastTypedInput) _ensureTypedClock()
  if (lastPress === lastPagePress) _ensurePressClock()
  /** key -> was its last tail request a `since=` delta (bounded, oldest out): `askedDelta` */
  const lastDelta = new Map()
  /** (2026-12-14, diagnostics) key -> what its last tail ANSWER was: 'since' | 'full' | 'to' (a dated window) | 'full+to' (a
   *  full answer of another history, landed with its staged deeper `to=` windows) | 'full+history' (a D/W/M one, with its
   *  sealed history) (bounded, oldest out; read by nothing that decides): `answeredBy`, the switch record's `settledBy` */
  const answeredKinds = new Map()
  function _noteAnsweredKind(key, kind) {
    answeredKinds.delete(key)
    answeredKinds.set(key, kind)
    if (answeredKinds.size > 1000) answeredKinds.delete(answeredKinds.keys().next().value)
  }
  /** (diagnostics) the kind of request a record in flight is: 'since' | 'to' (a window: a scroll-back, a date) | 'full' */
  const _askKindOf = (rec) => (rec.kind === 'scroll' || rec.viaLake || /[?&]to=/.test(rec.url || '') ? 'to'
    : /[?&]since=/.test(rec.url || '') ? 'since' : 'full')
  const plainAnsweredAt = new Map()   // present key -> when its newest tail answer landed (`steady` ms): kept past its record (bounded)
  /** A `steady` moment as a time, on `now`'s clock as it is known now. */
  const _timeOf = (at) => (typeof at === 'number' ? now() - (steady() - at) : null)
  /** (2026-12-08, diagnostics) key -> how its last tail request ended: 'answered' | 'refused:<gen|history_rev|foreign>' |
   *  'needs-full:<why>' | 'aborted' | 'timed-out' | 'evicted' | 'error:<status>' | 'limited' | 'away' | 'warm-shed' | 'no-data' |
   *  'bad-answer:<error>' | 'threw' (bounded, oldest out; read by nothing that decides): `tailEnd` */
  const tailEnds = new Map()
  /** (2026-12-10) intraday key -> the first row the server holds, as its last FULL answer stated it (`held_from`,
   *  api/routers/bars `_stamp_held_from`; bounded, oldest out): `nothingOlder` */
  const heldFrom = new Map()
  /** (2026-12-10) intraday key -> { oldest, gen }: the oldest bar held, in that life of the entry, when a scroll-back asked the
   *  lake and then the server and neither had one older (bounded, oldest out): `nothingOlder` */
  const olderNone = new Map()
  /** keys whose last answer was a live pair's (pair-shaped, `live_poll_ms` present): `PAIR_MUTABLE_WINDOW_S` (bounded) */
  const livePairKeys = new Set()
  // key -> bars its entry held when its lake load finished on this page (whatever it added). A copy
  // now shallower than that was evicted and rebuilt, so its depth is due again; a load that found no
  // entry to join into never settles (review of #1795).
  const lakeSettled = new Map()
  /** (2026-11-28) key -> the depth at which a lake load proved it holds ALL the lake's history (historyFeed `complete`) */
  const lakeComplete = new Map()
  /** (2026-12-27) key -> the oldest row that complete lake load gave (absent: it gave none): `historyComplete` */
  const lakeCompleteFirst = new Map()
  /** (follow-up of #3391, F1) keys whose last lake load FAILED (not aborted): nothing more is coming from it now, which is
   *  not "the lake has no more" (lakeUnavailable). Cleared when a load settles or a new one starts. */
  const lakeFailed = new Set()
  /** (2026-12-10) keys whose last settled lake load left NOTHING OUT: every row the lake gave is held, or it gave none. A load
   *  whose rows the reducer refused (no bar in common with the held ones) settles too, and is not in here (`nothingOlder`). */
  const lakeAllHeld = new Set()
  /** (review of #3038) key -> the depth at which the deep D/W/M history joined from a SEALED, NON-PARTIAL answer */
  const deepComplete = new Map()
  const LAKE_SETTLED_MAX = 2000
  /** (2026-12-30, review of #6845) key -> the rows its entry held once the lake's had joined it before any answer (lakeSeeded) */
  const lakeSeededAt = new Map()
  // ⭐ DEEP D/W/M HISTORY, ONE PAINT (2026-11-19, owner: "about 200 bars instantly and then the rest
  // shortly after, definitely in 2 phases"). A daily chart painted the copy it held (the pack's ~300
  // rows, or one 600-bar answer) and its deep history (/api/bars-history, edge-cached) was asked only
  // AFTER the key's tail answer, because the URL's `d` was read from those answered bars: two steps
  // on screen, ~250-500 ms apart. `d` now comes from the NYSE calendar (barsHistorySplit
  // `historySealedDate`), so the history can be fetched from the moment the ticker is typed or Enter
  // is pressed, in parallel with the tail (`deepPrime`). The history JOB still runs where it always
  // did (after the tail answer, through the key's one slot, the same SCROLL_BACK and seam rule); it
  // takes the primed answer instead of asking again. The handoff waits for the join (`deepPending`,
  // `deepJoined`, bounded) so the first frame holds the whole chart.
  const deepPrimes = new Map()     // url -> { p: Promise<json>, at }: a history fetched ahead of its job
  // ⭐ (2026-12-02, cloud rig 46899862966, master and branch alike) url -> when a prime that was pushed out of the map
  // ANSWERED. A list's warm of it inside DEEP_PRIME_TTL_MS asks nothing (`_evictPrimes`, `deepPrime`).
  const deepFetched = new Map()
  const deepSettled = new Map()    // key -> bars its entry held when its history join settled on this page
  const deepSubs = new Map()       // key -> Set<cb>: waiters on the key's history join settling
  const deepWanted = new Map()     // key -> ms until which a display waits on its join (its job: visible)
  const wantRank = new Map()       // key -> the best rank of those waiting (`_rankNow`)
  // ⭐⭐ (2026-11-28, the cold-coverage run) key -> Set<cb>: listeners of the key's depth SETTLING (its history join or its lake
  // load), whatever it added. A settle that adds nothing moves no entry, so a waiter woken only by the entry (the switch's
  // hold: prefetch.watch) never learned that nothing more was coming, and held the previous chart to the hang guard.
  const settleSubs = new Map()
  function _noteSettled(key) {
    for (const cb of [...(settleSubs.get(key) || [])]) { try { cb() } catch { /* a listener's */ } }
  }
  let requests = 0
  /** key → Set<cb>: listeners of the key's catch-up budget (DELAYED badge, `tailExhausted`). */
  const budgetSubs = new Map()
  const _exhausted = (r) => !!r && tailRetriesExhausted(r.pollSt, r.key)
  function _noteBudget(key, before, after) {
    if (before === after) return
    for (const cb of [...(budgetSubs.get(key) || [])]) { try { cb() } catch { /* ignore */ } }
  }
  /** key → Set<cb>: listeners of `historyStaging(key)` flips (the held frame of a corrected history: the chart's
   *  UPDATING state while it waits for the deeper rows). */
  const stagingSubs = new Map()
  function _setStaging(r, on) {
    if (!!r.historyStaging === !!on) return
    r.historyStaging = !!on
    for (const cb of [...(stagingSubs.get(r.key) || [])]) { try { cb() } catch { /* a listener's */ } }
  }
  /** key → Set<cb>: listeners of the key's first settled tail request of this life (`answered`). */
  const answerSubs = new Map()
  /** A tail request of this key's CURRENT life settled with the server's word (rows, no_data or
   *  an error) — after its action was dispatched, so a listener reads the snapshot it produced. */
  // ⭐⭐ (review of #2947, N1) A WINDOW ANSWERED `filling` IS ASKED AGAIN. The server answers a window it is still fetching
  // with the rows it holds, `filling: true` and Retry-After 3 (bars_fetch `to-filling`; the 3 is a HEADER, the body has no
  // retry_after), and a window key is read once (`_nextDelay`: Infinity) with no lake join or scroll-back. So nothing
  // asked again: `filling` never cleared, heldRows(answered) stayed 0, the handoff waited HANDOFF_HANG_MS, committed short
  // and STAYED short. Now the chart's own ask (not a shed-able warm, unless a chart holds the key) of a window whose
  // answer was filling asks again WINDOW_FILL_RETRY_S later, while the store still holds the key, at most
  // WINDOW_FILL_ROUNDS times; the complete answer clears `filling` and wakes the answered watchers (the handoff's).
  const fillRounds = new Map()   // window key -> { n, timer }
  function _armFillRetry(key) {
    const f = fillRounds.get(key) || { n: 0, timer: null }
    if (f.timer != null || f.n >= WINDOW_FILL_ROUNDS) return
    f.n++
    fillRounds.delete(key)
    fillRounds.set(key, f)
    if (fillRounds.size > 500) { const [k0, f0] = fillRounds.entries().next().value; if (f0.timer != null) clearTimer(f0.timer); fillRounds.delete(k0) }
    f.timer = setTimer(() => {
      f.timer = null
      // (an entry here = the key's last answer was filling: a complete one deletes it, `_send`)
      if (!registry.has(key) || fillRounds.get(key) !== f) { if (fillRounds.get(key) === f) fillRounds.delete(key); return }
      // (review of #2947, LOW) only while something still asks for the key: a chart on it, a one-shot ask in flight, or the
      // entry pinned (the handoff's prepare); a key no chart shows any more is not asked again
      const r = keys.get(key)
      if (!(r?.refs > 0 || r?.once > 0 || (registry.refs?.(key) ?? 0) > 0)) { fillRounds.delete(key); return }
      api.fetchOnce(key, { priority: 'visible', full: true }).catch(() => {})
    }, WINDOW_FILL_RETRY_S * 1000)
  }

  // (the rate-limited tail's repeat for a one-shot ask: `_send`) one timer per key, after Retry-After (bounded), while a
  // one-shot ask or a pin still holds the key
  const limitTimers = new Map()
  // (review of #3445, P2) key -> the floor pager's chain for the key's staged rise ({ rev, floor, pages, to, done, chain })
  const pageRuns = new Map()
  // ⚡ (2026-12-06, a wide view of ~1,150 bars on a ticker listed in 2024: 54 server windows asked at the SAME oldest
  // bar over 40 warm switches, each answering "nothing older") THE SERVER'S "NOTHING OLDER THAN THIS BAR" IS REMEMBERED.
  // The chart's scroll rule asks an urgent window whenever its left edge is within two screens of the oldest bar
  // (historyPrepend.wantsOlder), which on a history shorter than that is every draw of every switch. The answer for an
  // oldest bar is kept OLDER_DONE_MS (by key: it outlives the key's record, which is dropped when no chart holds it);
  // a window still filling is held to its Retry-After (see OLDER_FILLING_TRIES), and a key whose oldest bar changed
  // asks again.
  const olderDone = new Map()
  // key -> the Set of live waiters' signals (deepPrime wantSignal). Cleared with deepWanted (the join settled, the want
  // expired), so a waiter that finished without aborting leaves nothing behind; at most WANT_HOLDERS_MAX keys.
  const wantHolders = new Map()
  const WANT_HOLDERS_MAX = 500
  const limitRounds = new Map()   // key -> rate-limited tail answers in a row
  function _armLimitRetry(key, retryAfterMs) {
    if (limitTimers.has(key)) return
    const ms = Math.min(ERROR_RETRY_MAX_MS, Math.max(ERROR_RETRY_MS, Number.isFinite(retryAfterMs) ? retryAfterMs : 0))
    limitTimers.set(key, setTimer(() => {
      limitTimers.delete(key)
      const r = keys.get(key)
      if (!registry.has(key) || r?.refs > 0) return   // gone, or a chart's own loop asks again
      if (!(r?.once > 0 || (registry.refs?.(key) ?? 0) > 0)) return
      api.fetchOnce(key, { priority: 'visible' }).catch(() => {})
    }, ms))
    if (limitTimers.size > 500) { const [k0, t0] = limitTimers.entries().next().value; clearTimer(t0); limitTimers.delete(k0) }
  }

  /** (review of #3187) A SUCCESSFUL tail answer of `url`'s session (`&session=rth|eth`, intraday keys): `answeredIn` reads it. A
   *  session newly answered wakes the answered watchers (a chart holding a session switch for it). */
  function _noteSessionAnswered(r, url) {
    const m = /[?&]session=(rth|eth)\b/.exec(String(url || ''))
    if (!m || keys.get(r.key) !== r) return
    if (!r.answeredIn) r.answeredIn = new Set()
    if (r.answeredIn.has(m[1])) return
    r.answeredIn.add(m[1])
    if (!r.answered) return   // _noteAnswered, next, wakes them
    for (const cb of [...(answerSubs.get(r.key) || [])]) { try { cb() } catch { /* ignore */ } }
  }

  function _noteAnswered(r) {
    if (r.answered || keys.get(r.key) !== r) return
    r.answered = true
    // ⭐ DEPTH WITHOUT A SCROLL: a chart that subscribes gets one window of older bars from the
    // lake as soon as its first answer lands, so zooming out finds them already there. Charts
    // only (a warm or a one-shot ask has no refs), and only where the lake can answer.
    // ⭐ ...and where the entry is SHALLOWER than a lake load already left it (a saved copy on another
    // basis replaced the lake's rows before this answer, reducer applyLocal), the depth comes back in
    // ONE join (lakeSeed), not in scroll-back windows; the window is the fallback when that join adds
    // nothing, and the path of a key the lake was never asked for.
    if (history && r.refs > 0 && _lakeCarries(r)) {
      const s = registry.getSnapshot(r.key)
      if (s.bars.length && _hiddenOnly(r)) _owe(r, 'depth')
      else if (s.bars.length) _deferShown(r, 'depth')   // (SHOWN_DEPTH_QUIET_MS) once presses are quiet
    }
    for (const cb of [...(answerSubs.get(r.key) || [])]) { try { cb() } catch { /* ignore */ } }
    _tellFirstAnswer()
  }

  function _rec(key) {
    let r = keys.get(key)
    if (!r) {
      r = {
        key, refs: 0, sessions: new Map(), priority: 'background', depth: 0,
        cover: 0,                 // D/W/M: the rows a view of this key will draw (barsCountFor `cover`)
        drawn: 0,                 // a dated window: the drawn rows its views asked for (coverRows windowDrawnRows; `_trimWindow`)
        plainDepth: 0,            // ...and the deepest ask of it that named rows, not a view's drawn rows (never trimmed)
        inflight: null,           // { ac, kind, promise }
        side: null,               // the edge fallback's cover tail, beside `inflight` (see _armEdgeFallback)
        back: null,               // a scroll-back / history read a chart's own tail took the slot from (see _takeSlot)
        queue: [],                // pending scroll-back jobs
        timer: null, paused: false, lastStart: -Infinity, errors: 0,
        pollSt: createTailPollState(),
        answered: false,          // a tail request of THIS life settled (see `answered`)
        filling: false,           // its last tail answer was `filling` (a window the server is still fetching)
      }
      keys.set(key, r)
    }
    return r
  }
  const lineGuard = lineGuardOn()   // (STALE_ASK_MS, above)
  const _session = (r) => ([...r.sessions.keys()].includes('eth') ? 'eth' : 'rth')
  /**
   * ⛔⛔ (2026-12-13, FIX E: PSQH 1m extended, a 12-13 sweep) THE OLDER WINDOW IS ASKED IN THE SESSION THE CHART SHOWS. The key's
   * scroll-back window (`_serverScrollJob`, a `to=` page) asked `_session(r)`, which says 'eth' only once an extended
   * subscriber has registered (`start`) or when the record's FIRST one-shot ask named it (`fetchOnce` sets its session only on
   * an empty record): an extended chart whose key a regular-hours warm had opened, or whose older window was asked before its
   * chart subscribed, got a regular-hours page under extended rows. Now 'eth' when any of: an extended subscriber; a one-shot
   * ask in 'eth' still waiting on the key (`ethOnce`, whatever was asked first); the caller's own session (`scrollBack`'s
   * `session`: the chart's, the list's row). The tail's session is unchanged (`_session`: what `answeredIn` proves).
   */
  const _pageSession = (r, asked = null) => (asked === 'eth' || (r.ethOnce || 0) > 0 || _session(r) === 'eth' ? 'eth' : 'rth')
  // ⭐ (review of #2935, E1) an entry the registry drops takes its request in flight with it (aborted: its answer is
  // that life's). Its queued jobs stay: one that runs later reads the key's NEW life (no `since=` on an empty entry).
  const offEvict = registry.onEvict?.((key) => {
    answeredKept.delete(key)
    const r = keys.get(key)
    if (r?.inflight) { try { r.inflight.ac?.abort() } catch { /* gone */ } r.inflight = null }
    if (r?.side) { try { r.side.ac?.abort() } catch { /* gone */ } r.side = null }
    if (r?.back) { try { r.back.ac?.abort() } catch { /* gone */ } r.back = null }
    _dropPartial(r)   // (review of #3050) an evicted key's partial retry goes with it
    // (review of #3445, N1) and its floor pager's pages: the chain stops at its next page, nothing is kept
    const st = pageRuns.get(key)
    if (st) { st.done = 'evicted'; st.pages = []; pageRuns.delete(key) }
  }) ?? null

  // ── one request ───────────────────────────────────────────────────────────
  // ⭐ D/W/M SPLIT (the legacy chart's Phase 5, utils/barsHistorySplit.js): the origin answers only
  // the recent tail (first-paint depth); everything older comes from the edge-cached sealed history,
  // asked once per key life right after the tail answer. A history answer that fails, is not sealed,
  // or disagrees at the join turns the split off for the key and the full depth is asked from
  // /api/bars, as before the split.
  const _splitFor = (r, p) => !!p && isDateTf(p.tf) && !p.window && !r.splitOff && barsHistorySplitEnabled()

  /**
   * ⛔⛔ (2026-12-13, FIX E: a 12-13 sweep, CGCFW 5m extended) A SHORT COPY IS NEVER TOPPED UP BY A TAIL. The key's held copy
   * (a saved / device copy with its seal, or an earlier answer) held ONE row; its first request was a `since=` delta, which
   * answered one row: the chart painted 2 bars, and the 76 the server held came after, a staged redraw. A copy holding fewer
   * rows than half the view's first-paint window (prefetch `_shortWant`'s measure, #1314) asks the FULL window on its
   * record's first request when a chart holds the key (`refs`), so its first answer is the whole view. Not short (a delta,
   * as before):
   *   - the server said where the series starts and the copy reaches it (`wholeFrom`: the full answer's `series_from`, or
   *     `held_from`, the first row it holds): a young listing IS its few rows;
   *   - a full answer of this page already left it that short and it holds at least as many rows now (`shortAnswered`):
   *     all the server holds (a `filling` answer proves nothing and is not noted).
   * A copy at or past half the window is never touched by this rule: it paints and asks exactly as before.
   */
  const shortAnswered = new Map()   // intraday key -> the rows a FULL answer of this page left it with, still short (bounded)
  function _copyShort(r, s, p, session) {
    if (!p || !isIntradayTf(p.tf) || p.window) return false
    const n = s.bars.length
    if (n >= Math.ceil(barsCountFor(r.key, { session }) / 2)) return false
    const first = n ? s.bars[0].t : null
    if (finite(first) && ((finite(s.wholeFrom) && first <= s.wholeFrom) || (finite(heldFrom.get(r.key)) && first <= heldFrom.get(r.key)))) return false
    const was = shortAnswered.get(r.key)
    return !(was != null && n >= was)
  }
  function _noteShortAnswer(r, p, after, json, session) {
    if (!p || !isIntradayTf(p.tf) || p.window) return
    shortAnswered.delete(r.key)
    if (json?.filling === true || !after) return
    if ((after.bars?.length ?? 0) >= Math.ceil(barsCountFor(r.key, { session }) / 2)) return
    shortAnswered.set(r.key, after.bars.length)
    if (shortAnswered.size > 2000) shortAnswered.delete(shortAnswered.keys().next().value)
  }

  /**
   * ⭐ (2026-12-22, the client half of #5858) A WINDOW AT A DATE BEFORE THE SYMBOL'S SERIES STARTS IS ANSWERED, FOR GOOD, WITH
   * THE SERIES' FIRST ROWS. The server settles such a window empty (`no_data`, reason `no_intraday_history`) and sends the
   * first rows it serves beside it (`earliest.bars`) and, while its series-start rule is on, where the series starts
   * (`series_start`, seriesStart.js). The client read none of it: the generic "no bars at this date" note, and the same
   * question again every NO_DATA_POLL_MS for as long as the chart stayed there. Read as what it is: those rows ARE the
   * window's answer (a full answer carrying the statement), so the chart frames the first bar with its own note ("no bars
   * at <date>: showing the earliest", StockChart `anchorEarliest`: the before-the-listing landing), and a window that
   * holds rows is read once (`_nextDelay`: no repeat).
   * ⛔ Only the server's settled word: that reason, rows beside it, a stated start, and the window's cutoff before the
   * day the series BEGINS (`from`: a date between a stitched predecessor's first day and the symbol's own is the lake's to
   * answer, and stays the empty answer it was). Anything else: null, and the answer is handled as before.
   * ⛔ (review of #5884, item 7) A STITCHED SYMBOL'S FIRST ROWS ARE THE LAKE'S. The server's `earliest` rows are its first
   * served rows, at `own` (META: 2022-06), not the series' first rows at `from` (FB's 2012-05): landed as "the earliest",
   * they would frame 2022 as the start of a series that begins in 2012. For such a symbol the window lands the lake's
   * first rows from `from` (`_seriesFirstRows`, through the lake door's floor), and when the lake cannot give them it
   * is not settled by this rule (the empty answer it was): never the server's rows called the earliest.
   */
  function _beforeStartRows(p, json, key) {
    if (!p?.window || !isIntradayTf(p.tf) || json.reason !== 'no_intraday_history') return null
    const ss = seriesStartOf(json)
    const rows = json.earliest && Array.isArray(json.earliest.bars) ? json.earliest.bars : null
    if (!ss || !rows || !rows.length) return null
    const end = windowEndOf(p.window.to)
    if (end == null || !(end < ss.from)) return null
    const statement = { own: ss.own, from: ss.from }
    // (the server's term travels with its word: seriesStart.js `seriesStartTermOf`)
    const term = Number.isSafeInteger(json.series_start_term) ? { series_start_term: json.series_start_term } : null
    if (ss.from >= ss.own) return { ticker: p.sym, tf: p.tf, bars: rows, series_start: statement, ...term }
    // (only a stitched symbol's landing waits on the lake: every other answer is judged in this task, as before)
    return _seriesFirstRows(p, key, ss, rows.length)
      .then((first) => (first ? { ticker: p.sym, tf: p.tf, bars: first, series_start: statement, source: 'lake', lakeFrom: ss.from, lakeOwn: ss.own, ...term } : null))
  }
  /** The first `n` rows of a stitched symbol's series, from `from` on, as the lake serves them through the lake door's
   *  floor (seriesStart.js `withSeriesFloor`: no row before `from`, none before `own` from an index not made under the
   *  plan), read as a window a little after `from`; or null: no lake, a failed read, or rows that do not begin before
   *  `own` (the lake does not hold the predecessor's rows: they are not the series' first). */
  async function _seriesFirstRows(p, key, ss, n) {
    if (!history?.windowBars) return null
    const at = key.indexOf('@to=')
    const plain = at > 0 ? key.slice(0, at) : key
    const perDay = Math.max(1, Math.ceil(23400 / (PERIOD_SEC[p.tf] || 900)))      // (regular-session rows a day)
    const days = Math.ceil(n / perDay) + 7
    let got = null
    try { got = await history.windowBars(`${plain}@to=${ss.from + days * 86400}`, { bars: (days + 1) * perDay * 3 }) } catch { got = null }
    // ⛔ (review of #5884, M3) judged against THIS answer's statement, not the page's table: this runs before the answer is
    // noted, so the lake door's wrapper may not know the statement yet and hands the feed's rows through unjudged
    let floor = ss.own
    try { floor = await provenLakeFloor(history, plain, ss) } catch { floor = ss.own }
    const bars = got && Array.isArray(got.bars) ? got.bars.filter((b) => b && b.t >= floor) : []
    if (!bars.length || !(bars[0].t < ss.own)) return null
    return bars.slice(0, n)
  }

  // `full`: never a `since=` delta (the switch's one re-ask of an own answer still behind: prefetch._askOwn)
  // `fullRead`: the full read a failed edge history queued (F1: its settle, and no other tail's, ends `fullDue`)
  function _tailJob(r, priority, { warm = false, front = false, full = false, side = false, fullRead: asked = false, newest = false, besideJob = false } = {}) {
    // ⛔ (review of #2989, LOW) ANY non-side tail of a split-off key IS its full read (the split off, it asks the whole
    // depth): an abort of the queued one (kick's invalidate, an idle eviction) re-asks through _schedule/_tail without the
    // mark, and only a marked read ended `fullDue`, so the depth stayed "due" for good. Captured when the job runs.
    const fullRead = asked || (!side && !!r.splitOff)
    // (2026-11-28, the cloud sweep) the cover fallback's ONE tail (`_armEdgeFallback`) asks the whole page a view can draw
    const coverPage = !!r.coverPage
    r.coverPage = false
    const s = registry.getSnapshot(r.key)
    const p = parseKey(r.key)
    const gen = s.gen
    const session = _session(r)
    const unseen = _refusedUnseen(r, s, p)
    const wanted = barsCountFor(r.key, { depth: Math.max(r.depth, unseen ? 0 : s.depthFloor || 0), session, cover: r.cover })
    const split = _splitFor(r, p)
    let bars = split ? Math.min(wanted, dateCoverFor(p.tf, r.cover)) : wanted
    // (review of #3093) the cover page is at most DATE_COVER_MAX: `r.cover` is clamped to one page where it is written
    // (fetchOnce), the one guard; a dated view's deeper need is brought by the deep join, which the dated hold waits for
    if (split && coverPage) bars = Math.min(wanted, Math.max(dateCoverFor(p.tf, r.cover), r.cover || 0, dateCoverMaxFor(p.tf)))
    // ⭐⭐ (2026-11-27, approved: the server-tail numbers) THE COVERING DAILY PAGE COMES FROM THE EDGE. A view's cover asked
    // of the origin is a 2,000-row sqlite read and JSON build: 18-275 ms of server work on a cold name (bars-api
    // Server-Timing, production), behind a 76-96 ms network floor. The deep sealed history is edge-cached (br, HIT in
    // 95-152 ms, the floor) and is fetched BESIDE the tail (deepPrime) whenever its join is due. So where a view's cover
    // is asked, the history is due and will be joined (more is wanted than the tail page), the origin answers only the
    // newest EDGE_TAIL_BARS rows: a few ms of server work. The display waits for the join (the daily hold), which brings
    // every covering row in the same frame. A history that fails turns the split off: the full depth from /api/bars.
    // ⛔ (review of #2938, T1) ...BUT NEVER A HOLD ON A COLD EDGE. The history URL carries the sealed date, so a name's
    // first view per POP per trading day is an edge MISS the origin builds (seconds); a 30-row tail then left the hold to
    // the hang guard, which painted 30 bars and filled: the two-phase paint again. So the ask arms a fallback: still
    // unlanded EDGE_FALLBACK_MS later, the origin is asked the view's cover as well, and whichever covers the view first
    // is what the hold commits on (the join then lands behind the left edge).
    // ⭐ (2026-11-28, cold-arch 3.3 item 1) W AND M TOO: their history URL is known from the calendar now (barsHistorySplit
    // calendarSealedDate), so it leaves beside the tail like D's. A cold W cover from the origin was 160-189 ms of server
    // work on production (sqlite get_bars of 2,000 weeks 32-71 ms cold, the W-from-D overlay, the JSON build).
    // ⭐⭐ (2026-12-10, a market-hours sweep: W / M clicks p50 142 ms, p90 591, nearly all of them this wait) ...BUT A W / M PAGE OF
    // THE ORDINARY SIZE IS ASKED WHOLE, BESIDE THE HISTORY. The cut was made for a zoomed-out page of 2,000 rows; FIRST_PAINT_BARS
    // weeks cost about 10 ms more than 30 (measured on production, 160 reads: p50 97 ms against 86, p90 no worse), and for
    // seven tickers in ten that one answer is all the switch needs: it covers the view, or the server says the series starts
    // there (`_statedWhole`). The history's answer (an edge miss: 0.3 - 3 s) is then nobody's wait. D, and a page deeper than
    // that, are cut as before.
    const viewPage = (p?.tf === 'W' || p?.tf === 'M') && bars <= FIRST_PAINT_BARS
    if (split && !viewPage && isDateTf(p.tf) && r.cover > 0 && wanted > bars && !r.histAsked && !r.edgeFallback && api.deepPending(r.key)) {
      bars = Math.min(bars, EDGE_TAIL_BARS)
      r.edgeCutAt = steady()
      _armEdgeFallback(r)
    } else if (split && r.cover > 0 && wanted > bars && _whole(r.key)) {
      // (zero-network PR 3.2) the entry already holds every older row (a whole device copy): the newest rows are all the
      // origin is asked, and no history follows (`_whole`), so there is nothing to fall back for
      bars = Math.min(bars, EDGE_TAIL_BARS)
    }
    const cut = split && wanted > bars && bars === EDGE_TAIL_BARS
    // (`newest`: only the rows from the server's newest one on, prefetch.recheckTail. A handful, however long ago that row
    // was: no budget to check. The rows before it are re-read by the key's ordinary polls.)
    const newestT = newest && isIntradayTf(p.tf) && !p.window && s.restSeen && !s.needsFull ? serverTailOf(s) : null
    const unasked = r.unaskedDue && !side && !full && newestT == null ? _unasked(s) : null
    const from = unasked ?? newestT ?? deltaStartFor(s, p, livePairKeys.has(r.key) ? PAIR_MUTABLE_WINDOW_S : MUTABLE_WINDOW_S)
    // (FIX E, above) a short copy's first request of a CHART's record asks the whole window. A one-shot ask alone (a warm, the
    // switch's prepare) keeps its delta: the prepare's own short-copy rule (prefetch holdsWholeSeries) asks the full read
    // when the copy is not proven whole, and paints at once when the lake proves it is
    const shortFirst = !side && r.refs > 0 && !r.answered && from != null && _copyShort(r, s, p, session)
    const delta = !full && !shortFirst && from != null && (newestT != null || unasked != null || deltaWithinBudget(p.tf, from, now(), bars))
    lastDelta.delete(r.key)
    lastDelta.set(r.key, !!delta)
    if (lastDelta.size > 1000) lastDelta.delete(lastDelta.keys().next().value)
    // `&warm=1` (a best-effort warm the server may skip / shed under load) exactly where the
    // legacy warmers send it; never on a subscriber's own poll.
    // ⚡ (2026-12-22, the date sweeps 12-21/12-22) ...NOR ON THE DATE BOX'S READ-AHEAD OF THE FRONT CHART'S OWN WINDOW
    // (`r.wantedWarm`, fetchOnce `wanted`): Go waits on exactly this read ~150-220 ms later. The server serves a `&warm=1`
    // on its warm lane (six serve slots, a fast 503 + Retry-After when full, a cold window's fetch slot not waited for, never
    // the bars tier): the first ask of a dated window answered in 199-3000 ms as a warm (TTFB p50 267, p90 991, n 17) and
    // 63-214 ms as a chart's ask (p50 157, p90 208, n 132), the browser's queue ~2 ms in both. MMIT 30m, JHCB 1m, TRN 1m:
    // the read-ahead left 181-201 ms before Enter and landed 75-149 ms after it. The read stays a warm in every other way
    // (its rank, the race, its lake pieces' lane); only the server is asked as a chart would ask. One read per date typed
    // whole, the one Go makes anyway (it joins it); the rows beside the front keep `&warm=1`.
    const url = barsUrl(r.key, { bars, since: delta ? from - 1 : null, session, need: r.need }) + (warm && !r.wantedWarm ? '&warm=1' : '')
    const viaLake = _windowFromLake(r, p) ? { fetch: (signal, rec) => _windowRead(r, url, bars, priority, signal, { warm, front, rec }), viaLake: true } : null
    // (FIX F diagnostics) a date window read with no lake path (no lake, or this record's lake read fell back): the origin
    // answers, and the held rows are not looked at either
    const plainDg = !viaLake && p?.window && isIntradayTf(p.tf)
      ? _dateWindowDiag(r.key, bars, warm, { source: 'origin', lake: r.windowLakeOff ? 'lake-off' : 'no-lake-path', gate: 'not-tried' }) : null
    const plainDgAt = steady()
    if (p?.window) r.dateDg = plainDg   // (`_trimWindow` stamps the record of the read that lands; a lake read's own: `_windowRead`)
    return _send(r, 'tail', url, priority, async (json) => {
      if (plainDg) { plainDg.ms = Math.round(steady() - plainDgAt); plainDg.rows = Array.isArray(json?.bars) ? json.bars.length : null }
      // ⭐ (2026-12-22) A DATE BEFORE THE SERIES STARTS IS SETTLED, AND SHOWS THE FIRST BARS (`_beforeStartRows`)
      let early = json?.no_data ? _beforeStartRows(p, json, r.key) : null
      if (early && typeof early.then === 'function') early = await early
      if (early) json = early
      if (json?.no_data) {
        _noteEnd(r.key, 'no-data')
        registry.dispatch(r.key, { type: ACTION.REST_ERROR, key: r.key, gen, payload: { error: 'no_data', terminal: true, reason: typeof json.reason === 'string' ? json.reason : null } })
        return { noData: true }
      }
      if (!json || !Array.isArray(json.bars) || json.error) {
        _noteEnd(r.key, `bad-answer:${json?.error || '-'}`)
        registry.dispatch(r.key, { type: ACTION.REST_ERROR, key: r.key, gen, payload: { error: json?.error || 'bad_answer' } })
        return { error: true, retryAfterSec: json?.retry_after ?? null }
      }
      // ⚡ (2026-12-26, R4) a dated window lands the rows its views draw, not the whole read (`_trimWindow`)
      const trimmedFrom = !early && !delta ? _trimWindow(r, p, json) : null
      if (trimmedFrom) json = trimmedFrom.json
      // (2026-12-14, `_besideDelta`) a delta asked beside a full read that the entry would refuse is not applied, nor counted
      // as an answer (`notAnswer`: `_send`): the full read in flight brings the new history
      // (only the job `_besideDelta` sent: a caller's `beside` that found no full read in flight asks as any other ask)
      if (besideJob && delta && !besideDeltaFits(registry.getSnapshot(r.key), json)) {
        _noteEnd(r.key, 'beside-unfit')
        lastDelta.delete(r.key)
        lastDelta.set(r.key, false)   // (what answers its caller is the full read: prefetch._reaskWhole reads it so)
        return { notAnswer: true }
      }
      // (2026-12-30) ...and so is one asked while the entry held the rest, when that went meanwhile (two copies that disagreed on the
      // prices: reducer `_disputed`): landed alone, the 30 rows would be all there is
      const left = cut && !delta ? registry.getSnapshot(r.key) : null
      if (left && ((left.priceDispute && !left.restSeen && !s.priceDispute) || answerReplacesHistory(left, json, { gen }))) {
        const page = Math.min(wanted, Math.max(dateCoverFor(p.tf, r.cover), r.cover || 0, dateCoverMaxFor(p.tf)))
        const full = await _wholePage(r, barsUrl(r.key, { bars: page, since: null, session }))
        if (!registry.has(r.key)) return { aborted: true, evicted: true }
        if (!full) { _noteEnd(r.key, 'page-failed'); return { error: true } }      // the held frame stays; asked again
        json = full
        bars = page
      }
      if (json.partial_from != null && pairCandidate(p.sym)) json = joinPartial(registry.getSnapshot(r.key), json)
      const type = delta ? ACTION.REST_DELTA : ACTION.REST_FULL
      if (!delta) {
        heldFrom.delete(r.key)
        if (finite(json.held_from) && json.filling !== true) heldFrom.set(r.key, json.held_from)
        if (heldFrom.size > 2000) heldFrom.delete(heldFrom.keys().next().value)
      }
      // ⛔⛔ (2026-11-29, the history-replace rule) A FULL ANSWER OF ANOTHER ROW SERIES NEVER MAKES HISTORY VANISH. The reducer
      // resets the entry on it (rows held under the old cache_key / adj_basis / history_rev may be wrong under the new one),
      // so the chart dropped to the answer's window and its depth came back through later windows: visible. Held here while
      // the NEW identity's deeper rows are fetched (bounded, STAGE_DEEP_MAX_MS), then the answer and those rows land in ONE
      // task: the old frame until then (never shown as the new series), the whole new depth after.
      // (`alone`: a refused copy nobody sees, `_refusedUnseen`: nothing on screen can vanish, so the answer waits for no older rows)
      const alone = !delta && unseen && !_onScreen(r.key)
      // ⛔ (review of #7054) ...UNLESS THE SERVER FILLED IN CANDLES FURTHER BACK THAN IT REACHES (`additive`: every held row stays valid). They are
      // not in it, and once its history_rev is taken over nothing asks for them again. The copy goes whole then, as for a rewrite.
      const told = alone && json.history_change_kind === 'additive' && !(json.history_changed_from >= json.bars[0]?.t)
        ? { ...json, history_change_kind: null } : json
      const stage = delta || alone ? null : _stageDeep(r, gen, json)
      const staged = stage ? await stage : null
      if (stage && !registry.has(r.key)) return { aborted: true, evicted: true }   // (E1: the key went while it waited)
      // a device join waiting for idle on this key goes first, in this task, when this answer can keep some of it
      // (persist.flushJoins)
      try { beforeAnswer?.(r.key, json) } catch { /* a device copy is optional */ }
      const landed = staged && !staged.failed ? staged : null
      // (2026-12-08, diagnostics) a refusal of this answer is named for the switch's record (`tailEnd`)
      const refused = answerRefusal(registry.getSnapshot(r.key), json, { type, gen })
      _noteAnsweredKind(r.key, delta ? 'since' : p?.window ? 'to' : stage ? (isDateTf(p.tf) ? 'full+history' : 'full+to') : 'full')
      let after = registry.dispatch(r.key, { type, key: r.key, gen, payload: delta ? { ...json, since: from } : told,
        ...(delta ? {} : { neverShrink: !alone, ...(staged?.riseEnd ? { riseEnd: true } : {}) }),
        // (review of #6538, F3) a regular-hours chart shows this key too: the extended answer's band cut waits (reducer rule 1)
        ...(!delta && (r.sessions.get('rth') || 0) > 0 ? { rthShown: true } : {}),
        ...(landed ? { deeper: landed.lake ? { bars: landed.lake.bars, ..._lakeMark(landed.lake) } : { json: landed.server, asked: landed.asked } } : {}) })
      // (the rows held stand for the read of `bars` while they are these rows: `windowStands`)
      if (trimmedFrom && _trimFellShort(trimmedFrom, after)) {
        json = trimmedFrom.whole
        after = registry.dispatch(r.key, { type, key: r.key, gen, payload: json, neverShrink: true, ...(staged?.riseEnd ? { riseEnd: true } : {}),
          ...(landed ? { deeper: landed.lake ? { bars: landed.lake.bars, ..._lakeMark(landed.lake) } : { json: landed.server, asked: landed.asked } } : {}) })
        if (r.dateDg) r.dateDg.trim = 'short-whole'
      } else if (trimmedFrom && Array.isArray(after?.bars)) {
        _noteWindowStands(r.key, after.bars, bars, trimmedFrom.drawn)
        if (!landed) _keepWhole(r.key, trimmedFrom.whole, bars)   // (a staged deeper join is not in the answer)
        if (r.dateDg) { r.dateDg.kept = after.bars.length; r.dateDg.drawn = trimmedFrom.drawn }
      }
      // ⛔⛔ (2026-11-30) A RISE THE REDUCER STAGED (reducer `_riseNeverShrinks`: the re-read did not cover the held span) keeps
      // the held frame under the OLD history_rev: nothing is deepened here (a window at the new rev would only ask another
      // full read); after the backoff (reducer RISE_RETRY_POLLS: deltas merge meanwhile) a poll's delta asks the full read,
      // which stages the re-read again, until it covers or the rise ENDS
      _noteEnd(r.key, refused ? `refused:${refused}` : after?.needsFull ? `needs-full:${after.invalidatedFor ?? '-'}` : 'answered')
      if (p?.window && isIntradayTf(p.tf)) {
        if (!delta && !refused && !after?.needsFull && json.filling !== true && json.partial !== true && after?.bars?.length) {
          _noteWindowRead(r.key, { rows: after.bars, depth: bars, session: p.session ?? session, at: steady(), drawn: trimmedFrom && windowStood.has(r.key) ? windowStood.get(r.key).drawn : Infinity })
        } else windowReads.delete(r.key)
      }
      // (FIX E) a full answer that leaves the copy short is all the server holds now: the key's next record asks a delta
      if (!delta && !refused && !after?.needsFull) _noteShortAnswer(r, p, after, json, session)
      const riseHeld = finite(after?.historyRev) && finite(Number(json.history_rev)) && after.historyRev < Number(json.history_rev)
      // ⭐ (2026-12-10) THE SERVER SAID WHERE THIS D/W/M SERIES STARTS (`history_from`, api/routers/bars `_stamp_history_from`: its
      // own sealed-history rule proved nothing older exists) and the rows held reach back to it: the deep history has
      // nothing to join, so it is settled here, exactly as its own "nothing older" answer settles it. The switch's hold ends
      // on this answer (a young listing never covers a view, and waited for the history: 0.4-4 s on an edge MISS).
      if (!delta && isDateTf(p.tf) && !refused && !riseHeld) { if (_statedWhole(after, json)) _settleDeep(r.key); else _askCopyStart(r, after, _wholeAnswerStart(json, bars)) }
      if (riseHeld) { /* staged: the held frame stays */ }
      // (c) the deeper window never came: what the server proved has landed; the held depth is asked again now
      else if (staged && staged.failed) _deepenAfterStage(r, staged)
      // ⛔ (review of #3227) THE STAGED ROWS CAME BUT WERE REFUSED (the reducer's seam check, `_joinDeeper` / prependOlder: a
      // window served at another rev, a hole at the join): the answer landed shallow, so the held depth is asked again
      // now, at the answer's own identity (the entry holds it now), exactly as a failed window is
      else if (landed && _stagedRefused(after, landed)) _deepenAfterStage(r, landed)
      // (#3034) the view's page from the origin landed (the cover, or ANY tail asked deeper than the cut: a retry's): no
      // longer a cut short, whatever it held (a 20-row listing IS its 20 rows; review 3 of #3034, a1). The settle is told
      // (a2): an answer the reducer leaves identical moves no entry, and the chart must read cutShort again.
      if (r.edgeCutAt != null && !r.coverAnswered && (coverPage || bars > EDGE_TAIL_BARS)) { r.coverAnswered = true; _noteSettled(r.key) }
      // only when more was wanted than the capped tail asked for (today's bar is the developing one,
      // never a row, so `depth` alone would read a full first-paint answer as one bar short).
      // ⭐ WANTED AT ANSWER TIME (2026-11-19): a caller that JOINED this request asking for more
      // depth (the daily handoff joining the typed warm's tail) raised `r.depth` after the request
      // left; read at the start only, its history was never asked.
      const wantNow = Math.max(wanted, barsCountFor(r.key, { depth: Math.max(r.depth, s.depthFloor || 0), session, cover: r.cover }))
      if (split) r.wantSeen = wantNow   // (`_raisedLate`: an ask that joins this request from here on is read by nobody)
      // ⭐ ONCE PER PAGE WHILE HELD (2026-11-27): `wantNow` is the full 12,500 for D, deeper than almost any name's
      // history, so after a join the depth stays under it and only `histAsked` (this record's) stopped a repeat; the
      // record goes when the last chart leaves the key, and every return re-asked the history to join nothing older.
      // A join that settled on this page at a depth the entry still holds is not asked again (`_deepJoinedAt`).
      const heldNow = after?.bars?.length ?? 0
      const joinedHere = heldNow > dateCoverMaxFor(p.tf) && _deepJoinedAt(r.key, heldNow)
      // ⭐⭐ (2026-11-28, COV-zo-wm-typed SPGI / AMH held to the 4 s hang guard) A DEPTH LEFT "DUE" IS A HISTORY ASKED. A
      // monthly view zoomed out asks its cover (1,187 rows) and no deeper depth, so `wantNow` was the ask and no history was
      // queued, while deepPending still read "due" (held <= DATE_COVER_MAX, never joined): the daily hold waited for a join
      // nothing would bring. Where a view's cover was asked (`r.cover`: a shown, typed or linked key, never a warm, B1) and
      // the depth is still due after the answer, the history is asked; its join (or its "nothing older") settles it.
      // (A tail shorter than its ask is NOT proof the listing ended: the origin may hold less than the edge's history.)
      // ⛔ (2026-12-10) ...and where a DISPLAY is waiting on the join (`deepWanted`), whatever this record was told of the
      // view: a record remade while the switch waits (the hidden layer that held the key left) knows no cover.
      const coverDue = (r.cover > 0 || _wantedNow(r.key)) && api.deepPending(r.key)
      if (split && !r.histAsked && !joinedHere && !_whole(r.key) && ((wantNow > bars && wantNow > (after?.depth ?? 0)) || coverDue)) {
        _queueHistory(r)
      }
      // ⭐ (review of #2947, N1) a window's `filling` answer (bars_fetch `to-filling`: Retry-After 3 is a HEADER only, the
      // body has no retry_after) is asked again (`_armFillRetry`, in bounded rounds) until it is complete
      const filling = json.filling === true
      // ⭐ (review of #7054) ...AND ITS OLDER ROWS ARE ASKED FROM THE LAKE AT ONCE, waited for by nobody: a first visit asks them beside its page. Left
      // until the chart is shown, a view these bars do not fill (regular hours) waited for them at the press, and a long average moved after it.
      if (alone && !refused && after && !after.needsFull && history?.olderBars && _lakeCarries(r)) api.lakeSeed(r.key, { bars: LAKE_WINDOW_BARS, ahead: true }).catch(() => {})
      if (unasked != null) r.unaskedDue = false
      else if (!r.unaskedSeen && r.refs > 0 && _unasked(after) != null) {   // (once a visit: the record goes with its last chart)
        r.unaskedSeen = true
        setTimer(() => { if (keys.get(r.key) === r && r.refs > 0) _deferShown(r, 'unasked') }, SHOWN_DEPTH_QUIET_MS)   // (after the first pictures)
      }
      if (pairCandidate(p.sym) && Number(json.live_poll_ms) > 0) {
        livePairKeys.add(r.key)
        if (livePairKeys.size > 1000) livePairKeys.delete(livePairKeys.values().next().value)
      } else livePairKeys.delete(r.key)
      return { ok: true, delta, ...(refused === 'gen' ? { stale: true } : {}), retryAfterSec: json.retry_after ?? (filling ? WINDOW_FILL_RETRY_S : null), ...(filling ? { filling: true } : {}),
        // (2026-12-04) the server's live cadence for THIS answer (breadth intraday): present only while its candle forms
        livePollMs: json.live_poll_ms ?? null }
    }, { front, side, fullRead, ...(viaLake || {}) })
  }

  /**
   * ⛔⛔ THIRTY ROWS ARE NEVER A CHART (2026-12-10, review of #4539). A tail cut to the newest EDGE_TAIL_BARS (the entry held the
   * rest: a whole device copy, or the edge brings it) whose answer names ANOTHER history would replace everything held. The
   * sealed history lands with it (`_stageDeep`), but when that fails, is partial or misses STAGE_DEEP_HOLD_MS, the 30 rows
   * landed alone: the chart collapsed to 30 bars, then refilled. So the answer is asked again at the view's whole page before
   * anything lands, the held frame shown meanwhile (`historyStaging`). Null (failed, empty): nothing lands, the held frame
   * stays and the key asks again (`_nextDelay`'s backoff).
   */
  async function _wholePage(r, url) {
    _setStaging(r, true)
    try {
      const j = await request(url, { priority: 'urgent' })
      return j && !j.error && !j.no_data && Array.isArray(j.bars) && j.bars.length ? j : null
    } catch { return null } finally { _setStaging(r, false) }
  }

  // ⭐⭐ A CHART AT A PAST DATE READS THE LAKE (2026-11-28, zero-network plan PR 1.1). A windowed intraday key (`@to=`: the
  // chart anchored at a date, replay) is read ONCE, whole (`_nextDelay`: Infinity), and that read went to the origin's
  // `/api/bars?to=` (95-130 ms server-cold, a store miss a vendor replay of seconds) although the history lake at the edge
  // holds the same bars. Its read now asks the lake first (historyFeed `windowBars`: the newest `bars` bars at or before the
  // origin's cutoff) and lands EXACTLY as the origin's answer would (the same `{ ticker, tf, bars }` shape, the same
  // REST_FULL, the same `answered`), so every reader of a window (the switch, the double buffer, heldRows) is unchanged and
  // the chart draws it once. The origin answers instead when:
  //   - the lake cannot: no index or series, the window's day past the lake's newest session (a `to` the lake has not
  //     published yet MUST use the origin), nothing at or before the cutoff;
  //   - the lake read fails (anything but an abort: an abort is the caller's);
  //   - ⛔ THE SEAM: bars this page already holds for the same series disagree with the lake's on a shared bar by more than
  //     2% (utils/historyPrepend.prependOlder's rule: a split or re-basis the lake's table has not caught up with). The held
  //     series read are the window key's own and the plain (present) key's; a lake window that shares no bar with either is
  //     taken (the lake's adjustment is the present basis, the origin's).
  // `windowLakeOff`: a key whose lake read fell back asks the origin for the rest of its record's life (a later life asks
  // the lake again: the index is held, so a refusal costs nothing).
  /**
   * ⚡⚡ (2026-12-26, the cloud A/A rig's R4: 739 late date jumps, read p50 ~316 ms then ~235 ms of main-thread merge) A DATED
   * WINDOW LANDS THE ROWS ITS VIEWS DRAW. A wide regular-hours view asks its drawn rows grossed up by a busy name's
   * regular-hours share (coverRows windowReadRows: 7,519 drawn rows -> 19,000), and the answer, the lake's, the origin's or
   * the held rows', landed whole: a thin 1m name's 19,000 rows hold ~18,000 drawn rows, a 60m regular-session grid's 6,000
   * every one of them, for a view drawing 7,119 or 1,849. Every row was merged into the entry and handed to the chart
   * before the paint. Now the answer keeps its newest rows holding `r.drawn` drawn rows (windowTrim.windowKeepFrom), the
   * share a busy name's answer always gave the view, and the rows deeper than that are not landed: the URL, the race and
   * the lake's pieces are exactly as before; only what lands is smaller.
   *   - only where a view asked by its drawn rows (`r.drawn`: the chart's subscription, the switch's prepare, the date
   *     box's read-ahead; coverRows windowDrawnRows) and the read is a regular-hours one (the read's own session, as
   *     `_windowFromHeld` reads it, and no extended-hours ask of the record): an extended view draws every row;
   *   - never fewer whole rows than an ask that named ROWS (`r.plainDepth`: a replay's or a neighbour's warm of 4,000);
   *   - ⛔ never short: the rows kept are a suffix holding the newest `r.drawn` drawn rows bar for bar, and an answer with
   *     fewer is landed whole. A view draws at most its width plus its studies' lookback, which `r.drawn` covers: the
   *     askers raise it by the chart's own (windowLookback, review of #6571 F1), and a chart whose studies read further
   *     than it can bound (an anchored AVWAP, a swing anchor, Pine, a length above 400) asks NO_TRIM (Infinity): whole.
   *   - ⛔ a later ask of more drawn rows than a trimmed landing kept (a second, wider view; a study added) is read again
   *     (`start`, `windowStands`: review of #6571 F3/F7), never answered by the rows it kept.
   * Returns `{ json, whole, from, firstT, drawn }` (the trimmed answer, the first row kept), or null: nothing cut.
   */
  function _trimWindow(r, p, json) {
    if (!p?.window || !isIntradayTf(p.tf) || !(r.drawn > 0) || !Array.isArray(json?.bars)) return null
    if ((p.session ?? _session(r)) !== 'rth' || r.ethOnce > 0) return null
    // ⛔ (2026-12-26, coins) ONLY A US-SESSION SYMBOL IS TRIMMED: the drawn rows are counted on the US regular session, and a
    // coin's (a pair's, a foreign listing's, a breadth series') day is its own (a coin's 24h AVWAP reaches 1,440 1m rows,
    // more than any US day holds), so its window always lands whole
    if (!sessionClampApplies(p.sym)) return null
    // (counted as the store keeps them: a row outside its day's extended session, a closed day's, never enters the entry,
    // reducer `_finishRows` clampToExtendedSession)
    const kept = (b) => drawnInRth(b) && inExtendedSession(b.t)
    const from = windowKeepFrom(json.bars, r.drawn, r.plainDepth, kept)
    if (!(from > 0)) return null
    const suffix = json.bars.slice(from)
    // (review of #6571, F6) a suffix whose drawn rows repeat a time (the reducer keeps one) holds fewer than counted: whole,
    // before any landing, so no short entry is ever dispatched (the guard after the landing catches what this cannot see)
    const times = new Set()
    for (const b of suffix) if (kept(b)) times.add(b.t)
    if (times.size < r.drawn) return null
    return { json: { ...json, bars: suffix }, whole: json, from, firstT: suffix[0]?.t, drawn: r.drawn }
  }
  /** ⛔ THE GUARD (never a short view): the entry `after` a trimmed landing draws fewer than the drawn rows kept (the
   *  reducer refused a row the count took: a duplicate, an off-grid fold, a bar it cannot read). Then the WHOLE answer is
   *  landed at once, in the same task (no frame between the two), exactly as before this rule. True when it did. */
  // (review of #6571, F6) counted on the KEPT SUFFIX as landed (rows at or after its first), never on rows the entry held
  // older than it (a staged deeper join), which would hide a suffix the reducer cut short
  function _trimFellShort(t, after) {
    return !!t && keptFellShort(after?.bars, t.firstT, t.drawn, (rows, cap) => rthRowCount(rows, null, cap))
  }
  // window key -> { rows, depth }: a trimmed answer's rows (the entry's array as landed) and the read of `depth` rows they
  // stand for (`windowStands`): store.ensure counts them as that depth, so an ask of the same view never reads it again
  const windowStood = new Map()
  /** An ask of `r` (`start` / `fetchOnce`): a view's drawn rows raise `r.drawn`; an ask naming rows only, `r.plainDepth`. */
  function _noteDrawn(r, depth, drawn) {
    if (drawn > 0) r.drawn = Math.max(r.drawn || 0, Math.floor(drawn))
    else if (depth > 0) r.plainDepth = Math.max(r.plainDepth || 0, Math.floor(depth))
  }
  function _noteWindowStands(key, rows, depth, drawn) {
    windowStood.delete(key)
    windowStood.set(key, { rows, depth, drawn })
    if (windowStood.size > 500) windowStood.delete(windowStood.keys().next().value)
  }
  // ⛔⛔ (review of #6571 R2-1) THE WHOLE ANSWER OF THE LAST FEW TRIMMED LANDINGS, KEPT: window key -> { json, depth }
  // (`json`: the answer before the trim, `depth` the rows it read; it stands behind the landing `_stood` names). A view that comes to
  // need more drawn rows than were kept (a study added that reads further, a wider pane) lands it AT ONCE, in the same task
  // (`_landWhole`): no read, no frame drawn on the shorter rows. Bounded (WHOLE_KEPT_MAX answers, the oldest out); where it
  // is gone, the view's hold (useBarSnapshotBars `_studyHold`) keeps the new study off the rows until a read lands.
  const wholeKept = new Map()
  function _keepWhole(key, json, depth) {
    wholeKept.delete(key)
    wholeKept.set(key, { json, depth })
    while (wholeKept.size > WHOLE_KEPT_MAX) wholeKept.delete(wholeKept.keys().next().value)
  }
  /** Land `key`'s kept whole answer now. True if it did. ⛔ Only behind `_windowShort` (its one guard: the rows held are the
   *  trimmed landing's own array, `_stood`), as both callers ask it. */
  function _landWhole(key) {
    const w = wholeKept.get(key)
    if (!w) return false
    wholeKept.delete(key)
    const after = registry.dispatch(key, { type: ACTION.REST_FULL, key, gen: registry.getSnapshot(key).gen, payload: w.json, neverShrink: true })
    windowStood.delete(key)
    // the whole answer stands for the read it answered, for any view (`windowStands`)
    const landed = Array.isArray(after?.bars) && after.bars.length > 0
    if (landed) _noteWindowStands(key, after.bars, w.depth, Infinity)
    return landed
  }
  /** A view asking `drawn` drawn rows of `key`: are the rows held a trimmed landing that kept fewer? */
  function _windowShort(key, drawn) {
    const w = _stood(key)
    return !!w && drawn > 0 && drawn > w.drawn
  }
  /** The trimmed landing `key` holds now (`{ rows, depth, drawn }`), while its rows are the ones it landed; else null. */
  function _stood(key) {
    const w = windowStood.get(key)
    if (!w) return null
    if (registry.peek(key)?.bars !== w.rows) { windowStood.delete(key); return null }
    return w
  }
  /** The depth the rows `key` holds stand for (a trimmed window's read), while they are the rows it landed; else 0.
   *  ⛔ (review of #6571, F7) only for an ask of a view's drawn rows (`drawn`) no more than the landing kept: an ask naming
   *  rows only, or a wider view, is not answered by them. */
  function windowStands(key, drawn = 0) {
    const w = _stood(key)
    if (!w || !(drawn > 0) || !(drawn <= w.drawn)) return 0
    return w.depth
  }
  // ⚡ (2026-12-28, the design-7 cloud A/A rows: 601 of 756 intraday date jumps read their window twice; 480 had its rows in hand
  // at Enter, and 193 of them were painted only after the second read had landed) A WINDOW JUST READ IS NOT READ AGAIN WHEN THE
  // CHART OPENS IT. A dated window is read once and never polled (`_nextDelay`), but its first subscriber always asked it
  // (`start`), whatever the date box's read-ahead had landed a moment before: one more 8,000-row lake read, decoded and
  // merged on the page, in front of the paint. Window key -> the read that landed the rows held: they answer the chart's own
  // ask (`_windowJustRead`) while they are those very rows, read in the chart's session, for at least the rows it asks, at most
  // WINDOW_JUST_READ_MS ago. ⛔ Never an answer the server called unfinished, or one the entry refused or doubts (`_tail`).
  const windowReads = new Map()
  function _noteWindowRead(key, read) {
    windowReads.delete(key)
    windowReads.set(key, read)
    if (windowReads.size > 500) windowReads.delete(windowReads.keys().next().value)
  }
  function _windowJustRead(r, session, drawn) {
    if (!windowOnceOn()) return null
    const w = windowReads.get(r.key)
    if (!w) return null
    const s = registry.peek(r.key)
    if (s?.bars !== w.rows || !s.restSeen || s.needsFull || s.error || fillRounds.has(r.key) || steady() - w.at > WINDOW_JUST_READ_MS) { windowReads.delete(r.key); return null }
    if ((parseKey(r.key)?.session ?? session) !== w.session || !(drawn <= w.drawn)) return null
    return w.depth >= barsCountFor(r.key, { depth: r.depth, session, cover: r.cover }) ? w : null
  }
  const windowSources = new Map()   // window key -> 'lake' | 'origin' | 'held': where its last read was answered (bounded)
  function _noteWindowSource(key, src) {
    windowSources.delete(key)
    windowSources.set(key, src)
    if (windowSources.size > 500) windowSources.delete(windowSources.keys().next().value)
  }
  /**
   * ⭐ (2026-12-26, THE DATES SWEEPS' #1 MISS, 7 nights running: "date-window(lake/rows-back-short)", 131 of the 208 late
   * lake-answered jumps of 12-20..12-26 came back SHORT of the rows asked, p50 662 ms against 37 ms for a whole one) A
   * WINDOW OF A YOUNG LISTING IS SHORT BY RIGHT. Asked 4,000 60m rows back from 2024-08-26, FTBD (first trade 2023-01-26)
   * has 1,164: every one of them was on the page in tens of ms, and the read then waited 1.4 s on the origin's cold `to=`
   * for the same 1,164 (`lakeWhole` asked >= `bars`). Rows that begin ON the symbol's first trade day are every row an
   * intraday series of it can hold before the date, whoever answers: nothing older exists. The day is the server's own
   * statement (`/api/ticker-ipo`: `first_trade_date`, FINAL, and `history_from_first_trade`: the deep daily history itself
   * starts that day; useBarSnapshotBars `wholeFromListing`'s proof for D / W / M), never the vendor's raw `list_date`.
   * ⛔ A first row on any OTHER day proves nothing (a lake that starts later than the listing, a floor, a prior holder):
   * false, and the read waits for the origin as before. Pure on `listingOf`; never throws.
   */
  function _listingWhole(sym, firstT) {
    if (!listingOf || !finite(firstT)) return false
    let ipo = null
    try { ipo = listingOf(sym) } catch { ipo = null }
    if (!ipo || ipo.first_trade_final !== true || ipo.history_from_first_trade !== true) return false
    const day = typeof ipo.first_trade_date === 'string' ? ipo.first_trade_date.trim() : ''
    return !!day && etDateOf(firstT) === day
  }
  function _windowFromLake(r, p) {
    return !!history?.windowBars && !!p?.window && isIntradayTf(p.tf) && !r.windowLakeOff
  }
  /**
   * ⚡ (2026-12-10, GO TO A DATE: 71-343 ms on the network) ROWS THE PAGE ALREADY HOLDS ARE NOT ASKED FOR. The present key's
   * rows (the lake's depth joined under the server's answer) often reach far past the date: a 60m chart holds decades. Where
   * they hold every row a window read of `bars` would answer, they ARE that answer, else the rule that refused:
   *   - the regular session's view only, and only the rows it draws (a shared key's newest rows hold extended hours too, its
   *     deep ones none: historyFeed lakeSeriesOfKey);
   *   - a server answer is held, no re-read of it is due, and no gap in it is known;
   *   - ⛔ that answer is from the last minutes, and from today (ET): after Go no chart may be polling the present key, so its
   *     rows can be hours old, and on the prices of before a split; and the daily bars held agree with the rows (the lake
   *     read's own split check, `_windowSeamOk` / `_dailyAgrees`);
   *   - the rows run on past the window's end (so its last day is whole), and the share of `bars` a view draws is at or before it.
   */
  // ...answered as `{ rows }` (the window's answer), or `{ gate }`: which rule refused (2026-12-13, the date-window
  // diagnostics `_dateWindowDiag`; nothing decides on the gate's name)
  function _windowFromHeld(r, p, bars) {
    const at = r.key.indexOf('@to=')
    if (at <= 0) return { gate: 'not-window' }
    // ⭐ (2026-12-13, FIX F step 2) THE READ'S OWN SESSION. A key that carries its session (60m: `BIIB_60` is the regular
    // session's grid, `_60e` the extended one) is read in it whatever its askers named (barsUrl: `p.session` wins); the record's
    // `_session(r)` is only the askers', and a warm naming 'eth' for a regular-hours 60m key refused rows the read would have
    // answered exactly. A key without one (1-30m: one key for both sessions) reads the askers' session, as before.
    if ((p?.session ?? _session(r)) !== 'rth') return { gate: 'session' }
    if (!(bars > 0)) return { gate: 'no-bars' }
    // (2026-12-10) `bars` counts rows of the whole day, as the read does; these are the rows drawn, the share of them a busy
    // name's answer would draw
    const need = Math.ceil(bars * RTH_VISIBLE_FRACTION)
    const plain = r.key.slice(0, at)
    const s = registry.peek(plain)
    if (!s) return { gate: 'plain-not-held' }
    if (!s.restSeen) return { gate: 'plain-not-answered' }
    if (s.needsFull) return { gate: 'needs-full' }
    if (s.pendingHistoryRev != null) return { gate: 'history-rev-pending' }
    if (s.error) return { gate: 'plain-error' }
    if (s.localHoleFrom != null) return { gate: 'local-hole' }
    if (s.liveGapFrom != null) return { gate: 'live-gap' }
    // ⭐ (2026-12-15) A WHOLE SERIES IS SHORT BY RIGHT. The server stated where the name's rows start (`wholeFrom`: a full
    // answer's `series_from`, "every row an ask that deep can bring starts there") and the held rows reach it: a window read
    // of a young listing answers every row from that start to the date, fewer than asked, and so would the origin. Such a
    // copy is not refused for being short of `need` (the 12-14/12-15 sweeps: SPYQ 60m at 2025-01-19 waited 2.1 s on the
    // origin for rows the page held); every other rule stands.
    // (2026-12-26) ...or the held rows begin on the symbol's first trade day (`_listingWhole`): no row older exists
    const whole = s.bars.length > 0 && ((finite(s.wholeFrom) && s.bars[0].t <= s.wholeFrom) || _listingWhole(p.sym, s.bars[0].t))
    if (s.bars.length < need && !whole) return { gate: 'plain-short' }
    const t1 = now()
    const answeredAt = plainAnsweredAt.get(plain)
    if (!finite(answeredAt)) return { gate: 'answer-time-unknown' }
    const t0 = t1 - (steady() - answeredAt)
    if (!(t1 - t0 <= HELD_WINDOW_MAX_AGE_MS)) return { gate: 'answer-age' }
    if (etDateOf(t0 / 1000) !== etDateOf(t1 / 1000)) return { gate: 'answer-not-today' }
    const end = windowEndOf(p.window.to)
    if (end == null || !(s.bars[s.bars.length - 1].t > end)) return { gate: 'rows-not-past-date' }
    // back from the date, and no further than the rows asked (a 1h chart holds 50,000)
    const rows = []
    for (let i = _lowerBound(s.bars, end + 1) - 1; i >= 0 && rows.length < bars; i--) {
      const b = s.bars[i]
      if (drawnInRth(b)) rows.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })
    }
    // (short of `need` < `bars`, the read went back to the copy's first row: a whole series' every row before the date;
    // none at all is the origin's to say)
    if (rows.length < need && !(whole && rows.length > 0)) return { gate: 'rows-back-short' }
    rows.reverse()
    // (its first and its last day: the two `_dailyAgrees` reads, without naming the ET day of every row between)
    const from = rows[0].t + 86400, to = rows[rows.length - 1].t - 86400
    const daily = registry.peek(`${p.sym}_D`)?.bars
    if (daily?.length && !_dailyAgrees(daily, rows.filter((b) => b.t < from || b.t > to))) return { gate: 'daily-disagrees' }
    // (review of #5884, M3) rows the plain entry holds between a stitched symbol's `from` and `own` were admitted under its
    // statement, from a proven lake read only (reducer `_lakeProven`): they carry that statement's proof on to the window
    const held = s.seriesStart && s.seriesStart.from < s.seriesStart.own ? { lakeFrom: s.seriesStart.from, lakeOwn: s.seriesStart.own } : null
    return { rows: { ticker: p.sym, tf: p.tf, bars: rows, source: 'lake', ...held } }
  }
  /**
   * ⭐ (2026-12-13, FIX F step 1) THE DATE-WINDOW DIAGNOSTICS: a jump to a date waited on the origin (171-1239 ms; BIIB 60m at
   * 2018-01-22: the date-draft warm's read answered from the origin at 1192 ms) although `_windowFromHeld` exists to answer
   * it from the rows the page holds. Where the rig asks for them (localStorage `uct.deviceStore.diag` = '1', the device
   * diagnostics' key), every date-window read leaves one record in `window.__uctDateWindow.log` (the newest
   * DATE_WINDOW_LOG_MAX, oldest first): `{ at, key, warm, bars, gate, lake, source, ms, rows }` — `gate`: which rule of
   * `_windowFromHeld` refused (null: it answered), `lake`: why the lake did not ('refused' | 'newest-unknown' | 'lost-race' |
   * 'no-lake-path' | 'lake-off'), `source`: who answered ('held' | 'lake' | 'origin'), `ms`: the read's wait. Off: nothing is
   * kept. Nothing reads it to decide anything.
   */
  function _dateWindowDiag(key, bars, warm, extra = null) {
    let on = false
    try { on = localStorage.getItem(DEVICE_DIAG_KEY) === '1' } catch { on = false }
    if (!on || typeof window === 'undefined') return null
    let box = null
    try {
      box = window.__uctDateWindow
      if (!box || !Array.isArray(box.log)) {
        const log = []
        box = { log, clear: () => { log.length = 0 } }
        window.__uctDateWindow = box
      }
    } catch { return null }
    const rec = { at: Date.now(), key, warm: !!warm, bars, gate: null, lake: null, source: null, ms: null, rows: null, ...(extra || {}) }
    box.log.push(rec)
    if (box.log.length > DATE_WINDOW_LOG_MAX) box.log.splice(0, box.log.length - DATE_WINDOW_LOG_MAX)
    return rec
  }
  async function _windowRead(r, url, bars, priority, signal, opts) {
    const dg = _dateWindowDiag(r.key, bars, opts?.warm)
    r.dateDg = dg
    if (!dg) return _windowReadOne(r, url, bars, priority, signal, opts, null)
    const t0 = steady()
    try {
      const out = await _windowReadOne(r, url, bars, priority, signal, opts, dg)
      dg.rows = Array.isArray(out?.bars) ? out.bars.length : null
      if (out?.filling === true) dg.filling = true
      return out
    } catch (e) {
      dg.error = _isAbort(e) ? 'aborted' : 'error'
      throw e
    } finally {
      dg.ms = Math.round(steady() - t0)
      dg.source = windowSources.get(r.key) ?? dg.source
    }
  }
  async function _windowReadOne(r, url, bars, priority, signal, { warm, front, rec = null }, dg) {
    const p = parseKey(r.key)
    const held = _windowFromHeld(r, p, bars)
    if (held.rows) { _noteWindowSource(r.key, 'held'); return held.rows }
    if (dg) dg.gate = held.gate
    const abortErr = () => new DOMException('The load was aborted', 'AbortError')
    // (review of #2986, F3) the caller's abort settles every wait below at once: the lake's index read is shared and never
    // takes the signal, so waiting for it after an abort could outlast the abort by a cold index read
    const aborted = signal ? new Promise((_, rej) => {
      if (signal.aborted) rej(abortErr())
      else signal.addEventListener?.('abort', () => rej(abortErr()), { once: true })
    }) : null
    aborted?.catch(() => {})
    const orAbort = (pr) => (aborted ? Promise.race([pr, aborted]) : pr)
    // the plain key held on this page: the lake's NEWEST session is compared with it (the split check, `_windowSeamOk`)
    const at = r.key.indexOf('@to=')
    const plainHeld = at > 0 ? (registry.peek(r.key.slice(0, at))?.bars?.length ?? 0) > 0 : false
    // the lake's answer: the payload, or null when the origin must answer (a refusal, a failure, a seam that disagrees)
    // (review of #2986, F2) `.then(ok).catch(...)`: a throw in the seam or daily check falls back too, never errors the chart
    // (review of #2986, L3) a refusal only because the newest session was not known in time is TRANSIENT: the origin
    // answers this read, and the record keeps asking the lake (`windowLakeOff` stays off)
    let transient = false
    const askedGen = registry.getSnapshot(r.key).gen   // (F-H) the life this read's answer lands in
    // ⚡ (2026-12-22, the date sweeps 12-20/12-21) ...and of a warm the member is about to go to (`r.wantedWarm`, fetchOnce
    // `wanted`: the date box's read-ahead of the front chart's own window). Its pieces waited their turn among the eight
    // background places beside the primes of the rows around it, each a first read at the edge (100-640 ms): ECC 1m at
    // 2016-06-11 sent 8 of its pieces 75-180 ms before Enter and the rest one by one as a place came free, 1.8 s in all,
    // and Go waited on every one of them. They are the pieces the chart waits on ~200 ms later: asked at once.
    // the lake windows short of `bars` that are the WHOLE series before the date (`_listingWhole`): whole as any full one
    const shortWhole = new WeakSet()
    const lake = Promise.resolve().then(() => history.windowBars(r.key, { bars, signal, newest: plainHeld, wanted: () => !warm || !!rec?.wantPlain || !!r.wantedWarm || _onScreen(r.key), rank: () => _lakeRank(r.key) })).then(
      (got) => {
        if (got && got.newestUnknown && plainHeld) transient = true
        if (!(got && Array.isArray(got.bars) && got.bars.length && _windowSeamOk(r.key, got))) return null
        const out = { ticker: p.sym, tf: p.tf, bars: got.bars, source: 'lake', ..._lakeMark(got) }
        // ⭐ (2026-12-26) every piece before the date read (`complete`), no calendar period between them skipped
        // (`contiguous`, review of #6552 item 4: no interior hole the index could hide), and its first row on the first
        // trade day
        if (got.bars.length < bars && got.complete === true && got.contiguous === true && _listingWhole(p.sym, got.bars[0].t)) {
          shortWhole.add(out)
          if (dg) dg.whole = 'listing'
        }
        return out
      },
    ).catch((e) => { if (signal?.aborted) throw e; return null })   // the caller's abort; any other failure falls back
    lake.catch(() => {})
    // a chart that subscribed, or a non-warm ask that joined, while the lake was read never rides a shed-able warm (`_tail`)
    const plainUrl = () => (warm && (r.refs > 0 || rec?.wantPlain) ? url.replace(/&warm=1(?=&|$)/, '') : url)
    // ⭐ (review of #2986, F1) THE ORIGIN FALLBACK IS A LANE REQUEST: its record says so (url, and `warm` when it really
    // leaves with `&warm=1`), so a joiner promotes or follows it up (`_tail`), a shed warm is never the chart's error
    // (`quiet`), and a warm's `filling` answer arms no repeat (`_armFillRetry`)
    const ask = (u, o) => {
      if (rec) { rec.url = u; rec.warm = /[?&]warm=1(?:&|$)/.test(u); rec.sent = true }
      return request(u, o)
    }
    // ⛔ (2026-12-10, a popular-names sweep: GEV 5m at a date showed after 3.2 s, its origin ask sent 2.9 s in) ...AND IT LEAVES
    // AT THE RANK OF WHOEVER WAITS BY THEN. A chart joins a warm's read while the lake is still read, when no request is in
    // the lane to promote; the origin was then asked at the WARM's rank, `background`, behind every hold of that lane.
    const rank = () => (rec ? _best(rec.priority, priority) : priority)
    const refused = () => {
      if (!transient) r.windowLakeOff = true
      if (dg && !dg.lake) dg.lake = transient ? 'newest-unknown' : 'refused'
      _noteWindowSource(r.key, 'origin')
    }
    const won = (src) => {
      if (dg && src === 'origin' && !dg.lake) dg.lake = 'lost-race'
      _noteWindowSource(r.key, src)
    }
    // ⛔ (review of #2986, F1 blocker) A WINDOW IS WHOLE ONLY WHEN IT HOLDS THE BARS ASKED. The origin serves short windows
    // UNFLAGGED (a read >= 0.9 x asked counts as covered and is cached an hour; a cold fetch with no slot, or a failed
    // fetch thread, re-reads what is stored; nothing stored serves recent bars, an EMPTY window after the cutoff), and the
    // lake can be short too (its 2003-09 floor, the deficit passes' cap). Only a whole answer wins outright.
    const lakeWhole = (x) => !!x && (x.bars.length >= bars || shortWhole.has(x))
    const originWhole = (o) => !!o && o.filling !== true && Array.isArray(o.bars) && o.bars.length >= bars
    // ⭐ (measured 2026-11-28, 12 cold tickers at random dates, production) A COLD LAKE IS SLOWER THAN THE ORIGIN: the
    // index and a piece from R2 took 380-650 ms, the origin's `to=` 138-214 ms. A WARM lake (the date warm, a neighbour's
    // warm, the edge's copy) answers in tens of ms. So the chart's own read gives the lake WINDOW_LAKE_HEAD_START_MS, then
    // asks the origin beside it; the first WHOLE answer lands, else the LONGER of the two once both are in (a tie: the
    // lake's); the other is given up (the origin's request aborted; the lake's pieces still land in the page's cache).
    // A warm never races.
    // ⛔⛔ (review of #2986, F-E) ...UNTIL A CHART JOINS IT. A chart that joins a warm still reading the lake rides this read
    // (`_tail`: a lake-first record is no lane request yet), so the warm's wait was the chart's, with no head start and no
    // ceiling: a stalled R2 never settled the chart, and a cold lake cost it 380-650 ms instead of a race at 80. A non-warm
    // joiner (`rec.onJoin`) or a chart subscribing switches this read to the racing path, from that moment.
    let joinedNow = null
    const joined = new Promise((resolve) => { joinedNow = resolve })
    if (rec) rec.onJoin = () => joinedNow(JOINED)
    // ⚡ (2026-12-19) ...unless the warm asked to race (`r.raceWarm`, fetchOnce `race`: the date box's read-ahead, the window Go
    // reads next): a cold lake answered slower than the origin (12-18: lake 185-400 ms, origin 125-175), and the warm's wait
    // was Go's. It takes the race below with no head start.
    if (warm && !(r.refs > 0) && !rec?.wantPlain && !r.raceWarm) {
      const v = await orAbort(Promise.race([lake, joined]))
      if (signal?.aborted) throw abortErr()
      if (v === JOINED) return _windowRace()
      if (lakeWhole(v)) { won('lake'); return v }
      if (!v) refused()
      // ⛔ (review of #2986, F-B) a SHORT lake window from a warm is not landed outright (it would be displayable, and
      // the switch would paint it short): the origin is asked on the warm's lane and the LONGER lands (a tie: the lake's)
      const o = await ask(plainUrl(), { priority: rank(), signal, ...(front ? { front: true } : {}) }).then((x) => ({ o: x }), (e) => ({ e }))
      if (signal?.aborted) throw abortErr()
      const on = o.o && Array.isArray(o.o.bars) ? o.o.bars.length : -1
      if (v && v.bars.length >= on) { won('lake'); return v }
      won('origin')
      if (o.e) throw o.e
      return o.o
    }
    return _windowRace()
    async function _windowRace() {
    let timer = null
    const headMs = r.raceWarm && warm && !(r.refs > 0) ? 0 : bars > WINDOW_RACE_MAX_ROWS ? WINDOW_LAKE_MAX_WAIT_MS : WINDOW_LAKE_HEAD_START_MS
    const head = new Promise((resolve) => { timer = setTimer(() => { timer = null; resolve(HEAD_START) }, headMs) })
    const first = await orAbort(Promise.race([lake, head])).finally(() => { if (timer != null) { clearTimer(timer); timer = null } })
    if (signal?.aborted) throw abortErr()
    if (first !== HEAD_START && lakeWhole(first)) { won('lake'); return first }
    if (first === null) {
      refused()
      return ask(plainUrl(), { priority: rank(), signal, ...(front ? { front: true } : {}) })
    }
    // the lake is slow, or short: the origin beside it
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
    let ceil = null
    // (review of #2986, LOW) the ceiling's timer goes with an abort too
    const giveUp = () => { try { ac?.abort() } catch { /* aborted */ } if (ceil != null) { clearTimer(ceil); ceil = null } }
    signal?.addEventListener?.('abort', giveUp, { once: true })
    const origin = ask(plainUrl(), { priority: rank(), signal: ac ? ac.signal : signal, ...(front ? { front: true } : {}) })
      .then((o) => ({ o }), (e) => ({ e }))
    try {
      const v = await orAbort(new Promise((resolve) => {
        let done = false
        const fin = (x) => { if (!done) { done = true; resolve(x) } }
        lake.then((x) => { if (lakeWhole(x)) fin({ lake: x }) }, () => {})
        origin.then((res) => {
          if (res.o && originWhole(res.o)) { fin(res); return }
          // ⛔ (review of #2986, F-A) A CEILING ON THE WAIT FOR THE LAKE. The origin answered short (or failed): the lake is
          // waited for at most WINDOW_LAKE_MAX_WAIT_MS more (its piece reads and the shared index read take no timeout of
          // their own: a stalled R2 never settles), then the origin's answer lands (a `filling` one keeps its repeat)
          ceil = setTimer(() => { ceil = null; fin({ ...res, ceiling: true }) }, WINDOW_LAKE_MAX_WAIT_MS)
          lake.then(() => { if (ceil != null) { clearTimer(ceil); ceil = null } }, () => {})
        })
        Promise.allSettled([lake, origin]).then(([lx, ox]) => {
          const x = lx.status === 'fulfilled' ? lx.value : null
          const res = ox.value
          const on = res.o && Array.isArray(res.o.bars) ? res.o.bars.length : -1
          fin(x && x.bars.length >= on ? { lake: x } : res)
        })
      }))
      if (signal?.aborted) throw abortErr()
      if (v.lake) { giveUp(); won('lake'); return v.lake }
      won('origin')
      // ⭐ (review of #2986, the deepening) the origin landed short at the ceiling: a lake that settles WHOLE later adds
      // its older rows behind the left edge, as a background deepening (one visible draw; a right-pinned view stays)
      // ⛔ (review of #2986, round 5) ...NEVER INTO A VISIBLE EMPTY LEFT AREA: a window chart zoomed out past its bar 0
      // shows the space the rows would fill, so they are kept for the member's next scroll-back (`_scrollJob` lands them
      // first, in place of an origin ask), on the life this read answered (`askedGen`)
      if (v.ceiling && v.o) lake.then((x) => { if (lakeWhole(x) && keys.get(r.key) === r) r.pendingDeepen = { rows: x.bars, gen: askedGen } }, () => {})
      if (v.e) throw v.e
      return v.o
    } finally {
      signal?.removeEventListener?.('abort', giveUp)
    }
    }
  }
  /** Do the bars this page holds for the window's series agree with the lake's `rows` on the shared bars (the first and the
   *  last shared one, the 2% rule)? True when none are shared. */
  // ⛔ (review of #2986) ...AND THE DAILY SERIES THE PAGE HOLDS. A window in 2006 shares no bar with the present
  // intraday series, so a split the lake's table has not caught up with (published a session behind) cannot show on an
  // intraday seam. The symbol's held DAILY bars (the origin's, on the present basis; a D chart at a date reads the plain
  // key) span the window's days: each shared day's last regular-session close must sit inside that day's daily range
  // (2% slack). A split moves every lake price by its ratio, far outside it: the origin answers.
  // ⛔ (review of #2986, residual) ...AND THE LAKE'S NEWEST SESSION AGAINST THE HELD PLAIN KEY. A split newer than the lake's
  // last publish moves the lake's WHOLE series off the origin's basis, its newest bars included; the plain (present) key is
  // almost always held before a go-to-date, so the lake's newest rows (`got.newest`, historyFeed windowBars `newest`) are
  // checked against it on the 2% rule. And a lake whose split table is stale (`splitsStale`: `splits_as_of` more than
  // LAKE_SPLITS_STALE_DAYS behind its newest bar) is the origin's.
  function _windowSeamOk(key, got) {
    const rows = Array.isArray(got) ? got : got?.bars
    if (!Array.isArray(got) && got?.splitsStale) return false
    const at = key.indexOf('@to=')
    const plain = at > 0 ? key.slice(0, at) : null
    for (const k of [key, plain]) {
      const held = k ? registry.peek(k)?.bars : null
      if (held?.length && !_seamAgrees(held, rows)) return false
    }
    const plainBars = plain ? registry.peek(plain)?.bars : null
    // ⛔ (review of #2986, F-F) the newest session NOT KNOWN in time (its read timed out) is no pass: with the present key
    // held, an unchecked basis is the origin's
    if (plainBars?.length && got?.newestUnknown) return false
    if (plainBars?.length && got?.newest?.length && !_seamAgrees(plainBars, got.newest)) return false
    // ⭐ (2026-12-15) A LAKE WHOSE PUBLISHING STOPPED (historyFeed `publishStopped`: its split table current for every bar
    // it holds, the wall clock days past both) is taken only where the check above was MADE, not passed vacuously: the
    // present key holds a server answer on the present basis (no re-read due, no history_rev pending) and shares bars with
    // the lake's newest session. A split after the lake's newest bar re-bases exactly those bars by its ratio, so they
    // agreeing proves there was none. No shared bar, no answer: the origin's, as before.
    if (got?.publishStopped && !_newestProven(plain, got.newest)) return false
    const p = parseKey(key)
    const daily = p ? registry.peek(`${p.sym}_D`)?.bars : null
    return !daily?.length || _dailyAgrees(daily, rows)
  }
  /** Was the lake's newest session (`newest`) compared with the present key `plain` on the present basis: a server answer
   *  held (no re-read due, no history_rev pending, no error) that holds at least one of those bars? (`_windowSeamOk`) */
  function _newestProven(plain, newest) {
    const s = plain ? registry.peek(plain) : null
    if (!s?.bars?.length || !s.restSeen || s.needsFull || s.pendingHistoryRev != null || s.error) return false
    if (!Array.isArray(newest) || !newest.length) return false
    for (const b of newest) {
      const i = _lowerBound(s.bars, b.t)
      if (i < s.bars.length && s.bars[i].t === b.t) return true
    }
    return false
  }

  /** The deep history URL of a D/W/M key as its history job will ask it (calendar `d` for D, the held
   *  bars' sealed date for W/M), or null where the split does not apply or W/M holds nothing yet. */
  function _deepUrl(key) {
    const p = parseKey(key)
    if (!p || !isDateTf(p.tf) || p.window || !barsHistorySplitEnabled()) return null
    const held = registry.peek(key)?.bars || []
    const sealed = historySealedDate(p.tf, held.map((b) => unixToDateLabel(b.t)), now())
    return sealed ? barsHistoryUrl(p.sym, p.tf, sealed) : null
  }
  /**
   * ⛔⛔ (2026-12-02, cloud rig 46899862966: one history URL asked up to 12 times in a pass, and the PRESSED symbol's own
   * primed history gone at its press, `prime0`, so the press asked it again and held 0.9 - 3.6 s) THE MAP IS FULL: WHICH
   * PRIME LEAVES. It was the oldest, whatever it was. A watchlist press warms its neighbour rows (12 - 30 histories at
   * `grid`), more than DEEP_PRIME_MAX, so (1) the shown symbol's own prime, asked first, was the one pushed out, and
   * (2) the next warm of the same rows found the first ones gone, asked them again, and each of those pushed out the
   * next: every row asked again on every press.
   *   * A prime past its TTL leaves before any other (review of #3708: `_primed` drops one only when it is ASKED, so the
   *     answered `urgent` primes of symbols the member had left stayed, 16 of them after 6 - 8 symbols, and every later
   *     list prime was the one to leave: the list's hand-off was off for the page's life).
   *   * Then the WORST rank (a list's `background` / `grid` before a shown chart's `urgent` / `visible`). A prime every
   *     caller has left counts as `background`, whatever it was asked at (`attach`).
   *   * Within that rank an ANSWERED one first, the oldest (its answer is in the HTTP cache); else the NEWEST: a list
   *     asks its nearest rows first, so the last asked is the farthest row.
   *   The request itself is never aborted (a caller may still hold its promise).
   *   * A prime that leaves is remembered once it ANSWERS whole (`deepFetched`, bounded): the browser's HTTP cache has it,
   *     which is all a list's warm can still give a row whose prime the map cannot keep. A failed one, or a partial
   *     answer (served no-store: the cache does not have it), is not remembered.
   */
  function _evictPrimes() {
    while (deepPrimes.size > DEEP_PRIME_MAX) {
      let victim = null
      let worst = -1
      let answered = false
      const t = steady()
      for (const [u, e] of deepPrimes) {
        if (t - e.at >= DEEP_PRIME_TTL_MS) { victim = u; break }
        const rk = _RANK[e.rank] ?? 3
        if (rk > worst) { worst = rk; victim = u; answered = !!e.done }
        else if (rk === worst && !answered) { victim = u; answered = !!e.done }
      }
      const e = deepPrimes.get(victim)
      deepPrimes.delete(victim)
      e?.p?.then?.((json) => { if (_cacheable(json)) _noteFetched(victim) }, () => {})
    }
  }
  /** Is this history answer in the browser's HTTP cache (sealed and whole; a partial one is served no-store)? */
  function _cacheable(json) { return !!json?.sealed && json.partial !== true }
  function _noteFetched(url) {
    deepFetched.delete(url)
    deepFetched.set(url, steady())
    while (deepFetched.size > DEEP_FETCHED_MAX) deepFetched.delete(deepFetched.keys().next().value)
  }
  /** Did a prime of `url` that left the map answer inside the TTL? (a list's warm then asks nothing) */
  function _fetchedLately(url) {
    const at = deepFetched.get(url)
    if (at == null) return false
    if (steady() - at < DEEP_PRIME_TTL_MS) return true
    deepFetched.delete(url)
    return false
  }
  /** A primed answer of `url` still fresh, or null. */
  function _primed(url) {
    const e = deepPrimes.get(url)
    if (!e) return null
    if (steady() - e.at >= DEEP_PRIME_TTL_MS) { deepPrimes.delete(url); return null }
    return e.p
  }
  /**
   * ⛔⛔ (2026-12-02, cloud rig 46749004232, both builds: W -> 1M on a young listing held the old chart to its 4 s bound)
   * A HISTORY REQUEST IS RAISED TO THE BEST RANK WAITING ON IT, as a tail is (`_tail`). A hidden layer (the double buffer's
   * shadow, a kept board) asks its deep history at the `background` rank, and that rank waits: for a shown chart's first
   * answer (LIST_DEEP_YIELD_MAX_MS) and then in the lane, which holds every background request while the bars pack is
   * ingesting or the server sheds. The press that then SHOWS the key asked at `visible`, found that request and joined it
   * as it stood, so "nothing more is coming" could only arrive when the background lane opened. Now the joiner's rank
   * ends the yield (`go`) or raises the waiting lane request (`promote`); a request already on the network is the answer
   * coming. `e`: the prime's entry (deepPrimes, or the one a running history job took).
   * ⛔ (review of #3665) THE YIELD IS ENDED ONLY FOR A CALLER THAT WOULD NOT HAVE YIELDED ITSELF (the 12-01 rule: a shown
   * chart's own `visible` / `urgent` ask, or a display waiting on the join, `want`). A `grid` list joining a `background`
   * one is still a list's deep read: its rank is taken (the request leaves at it) and it goes on yielding.
   */
  function _raisePrime(url, e, priority, want = false) {
    if (!e || _best(e.rank, priority) === e.rank) return false
    e.rank = priority
    if (e.go) { if (want || priority === 'visible' || priority === 'urgent') e.go() }
    else { try { promote?.(url, priority) } catch { /* the lane is best-effort here */ } }
    return true
  }
  /** ...and the history JOB in flight for `r` (`r.hist`): the prime it took, or its own lane request. */
  function _raiseHistory(r, priority, want = false) {
    const h = r?.hist
    if (!h || _best(h.priority, priority) === h.priority) return
    h.priority = priority
    if (h.prime) _raisePrime(h.url, h.prime, priority, want)
    else { try { promote?.(h.url, priority) } catch { /* the lane is best-effort here */ } }
  }
  /**
   * ⛔⛔ (2026-12-10, the market-hours sweep: NEXT W, MICC W, CD M held 4.04 s, HANDOFF_HANG_MS, on answers landed in 10-60 ms)
   * A SWITCH'S ANSWER IS NOT FORGOTTEN WITH THE HIDDEN LAYER THAT ASKED IT. The double buffer's shadow subscribes the pressed
   * row, its tail answers, the switch's hold rides on that answer, and the layer moves on: `stop` dropped the key's
   * record, and "the server has answered" (`answered`, what the hold reads) with it. The deep history then joined, "nothing
   * more is coming" was true, and the hold still read "not answered": nothing could release it but the hang guard.
   * So a record dropped while a display WAITS on the key leaves the moment of its answer behind, good for DEEP_WANT_MS from
   * that answer (the same wait's own bound), and only while the registry keeps the entry it filled (offEvict).
   */
  const answeredKept = new Map()   // key -> when its dropped record last answered (ms)
  function _keepAnswered(r) {
    if (!r.answered || !finite(r.answeredAt) || !_wantedNow(r.key)) return
    answeredKept.delete(r.key)
    answeredKept.set(r.key, r.answeredAt)
    if (answeredKept.size > 200) answeredKept.delete(answeredKept.keys().next().value)
  }
  function _keptAnswer(key) {
    const at = answeredKept.get(key)
    if (at == null) return false
    if (steady() - at < DEEP_WANT_MS) return true
    answeredKept.delete(key)
    return false
  }
  const _wantedNow = (key) => {
    const until = deepWanted.get(key)
    if (until == null) return false
    if (steady() < until) return true
    deepWanted.delete(key)
    wantHolders.delete(key)
    return false
  }
  /** ⭐ THE ONE AUTHORITY FOR "IS THE DEEP HISTORY DUE" on this page (`deepPending` and the tail's trigger): did the
   *  key's history join settle here at a depth no greater than the `held` rows the entry holds now? Every reset path (a
   *  cache_key, basis or history change, an eviction and rebuild) leaves the entry shallower than that, so it is due. */
  function _deepJoinedAt(key, held) {
    const settled = deepSettled.get(key)
    return settled != null && held >= settled
  }
  /** The key's history join settled (rows added, nothing older, or the split turned off for it). `joined`: it ended
   *  with the history's answer (res.ok). Only then is the depth recorded (`_deepJoinedAt` reads it as "joined at this
   *  depth"); a join that ended in an error (a bad answer, another ticker, a refused seam: the split is off and a full read
   *  recovers) records nothing, so a later key life asks again (review of #2869). Waiters are released either way. */
  function _settleDeep(key, joined = true) {
    deepWanted.delete(key)
    wantHolders.delete(key)   // (the waiters' asks are answered: none of them holds the key any more)
    const held = registry.peek(key)?.bars.length
    if (joined && held != null) {
      deepSettled.delete(key)
      deepSettled.set(key, held)
      if (deepSettled.size > LAKE_SETTLED_MAX) deepSettled.delete(deepSettled.keys().next().value)
    }
    for (const cb of [...(deepSubs.get(key) || [])]) { try { cb() } catch { /* ignore */ } }
    // (a failed join is not "nothing more is coming": the split is off and the full read it queued wakes the entry)
    if (joined) _noteSettled(key)
  }

  /** ⛔ (follow-up of #3381, F1) A split-off key's FULL read failed or was shed: nothing more is coming from it, but that is
   *  not "the history has no more rows". `fullFailed` says which (deepUnavailable), and the settle's waiters are woken:
   *  deepPending flips false here and nothing else re-renders a chart that reads it. */
  function _fullReadFailed(r) {
    r.fullDue = false
    r.fullFailed = true
    _noteSettled(r.key)
  }

  /** The deep sealed history of a D/W/M key from the edge (see `_splitFor`). */
  /** (review of #2938, T1) The cover's fallback: the origin is asked the view's cover when the edge history has not landed. */
  function _armEdgeFallback(r, ms = EDGE_FALLBACK_MS) {
    if (r.edgeTimer != null) return
    r.edgeTimer = setTimer(() => {
      r.edgeTimer = null
      if (keys.get(r.key) !== r || !api.deepPending(r.key)) return   // gone, or the history joined in time
      // ⛔ (review of #3012, F-D) ONLY WHILE SOMETHING STILL SHOWS, HOLDS OR WAITS FOR THE KEY. The record lives while its
      // stuck history job is in flight, so a held arrow through a W/M list during an edge miss sent one 2,000-row origin
      // tail per row passed, the prepares long aborted. A chart on it (refs), a pin (the handoff's holdUntilShown, a
      // prepare's acquire) or a waiting display whose ask was not given up (deepWanted) is what makes the cover worth it.
      // ⛔⛔ (2026-11-28, cloud COV-date-D-typed: 5 of 6 cold typed D switches committed the 30-row cut at the 4 s hang
      // guard) ...AND NOTHING HOLDING IT YET IS NOT "NEVER": the typed warm cuts the tail while the member is still
      // typing, so this look finds nothing holding the key. The hold that comes later (the Enter prepare's pin, the
      // handoff's holdUntilShown, a chart's start; seconds later, or a re-typed symbol whose history is still due) arms
      // the look again THEN (_onHold), so a cut tail whose cover never went out gets it the moment it is held.
      if (!(r.refs > 0 || (registry.refs?.(r.key) ?? 0) > 0 || _wantedNow(r.key))) return
      _fireEdgeFallback(r)
    }, ms)
  }

  /** The cover fallback's ask: the view's whole page from the origin, beside the stuck edge request. */
  // ⛔⛔ (2026-12-10, the market-hours sweep: TAC M, ARLP M held 4.04 s with every answer in hand) AT THE RANK OF WHOEVER WAITS.
  // A key a switch waits on has no subscriber yet, so its record's own rank is still 'background': the cover queued behind a
  // slow tail, took the key's one slot when that landed, and sat in the lane behind every background hold, while the history
  // the switch was waiting for stood behind it, already fetched. (`_queueHistory`: and one already here goes first.)
  // (a ticker still being typed waits at `urgent`, never beside the charts on screen: the waiter's own rank)
  const _rankNow = (r) => (_wantedNow(r.key) ? _best(r.priority, wantRank.get(r.key) ?? 'urgent') : r.priority)
  function _fireEdgeFallback(r) {
    if (r.edgeTimer != null) { clearTimer(r.edgeTimer); r.edgeTimer = null }
    r.edgeFallback = true
    r.coverPage = true
    // ⛔ NEVER QUEUED BEHIND THE STUCK EDGE. A key sends one request at a time (`r.inflight`), and the history it waits
    // on IS that request: a cover tail queued behind it ran only once the edge answered, which is the wait this exists
    // to end. With the slot busy, the cover is asked BESIDE it (`r.side`, the only second request a key ever sends).
    if (r.inflight?.kind === 'scroll' && !r.side) { _tailJob(r, _rankNow(r), { side: true }); return }
    _queueTail(r, _rankNow(r), { ifDue: true })   // (the history joined while it waited its turn: nothing to ask)
    _drain(r)
  }

  /**
   * ⭐ (2026-11-28, review of #3034) EVENT-DRIVEN: a key whose tail was cut (`edgeCutAt`) and whose cover never went out
   * gains a hold (a DISPLAY pin: a prepare's or the handoff's, never a kept-ahead one; a chart's start): its look is armed now, never earlier than EDGE_HOLD_LOOK_MS (a row a
   * held arrow passes is released by then and asks nothing) nor earlier than EDGE_FALLBACK_MS after the cut.
   */
  function _onHold(key) {
    const r = keys.get(key)
    if (!r || r.edgeCutAt == null || r.edgeFallback || r.edgeTimer != null || !api.deepPending(key)) return
    _armEdgeFallback(r, Math.max(EDGE_HOLD_LOOK_MS, r.edgeCutAt + EDGE_FALLBACK_MS - steady()))
  }
  const offAcquire = registry.onAcquire?.(_onHold)

  /** Does the entry already hold its symbol's whole series (`wholeHistory`)? Never throws. */
  function _whole(key) {
    try { return wholeHistory?.(key) === true } catch { return false }
  }

  /** Do the held rows (`after`, the entry) reach back to the D/W/M series' first row as this full answer stated it
   *  (`history_from`, "YYYY-MM-DD")? False for an answer that states nothing, or an unreadable date. */
  function _statedWhole(after, json) {
    const from = typeof json?.history_from === 'string' ? dateLabelToUnix(json.history_from) : NaN
    return Number.isFinite(from) && !!after?.bars?.length && after.bars[0].t <= from
  }
  /** Where does this D/W/M answer start (unix s), when it holds every row the server has: it gave FEWER than the `asked` rows? NaN
   *  where it does not say so: as many as asked (older ones may exist), a part of an answer (`partial`, `filling`), no rows. */
  function _wholeAnswerStart(json, asked) {
    const rows = json?.bars
    if (!Array.isArray(rows) || !rows.length || !(rows.length < asked) || json.partial === true || json.filling === true) return NaN
    const t = rows[0]?.t
    return typeof t === 'string' ? dateLabelToUnix(t) : Number(t)
  }
  const copyAsks = new Set()   // the keys whose device copy is being read for `_askCopyStart`
  /**
   * ⭐⭐ (2026-12-30, the market-hours runs: BTA D shown after 1,693 ms, its every row answered after 36; NHP D after 667) THE
   * DEVICE'S COPY SAYS WHERE THE SERIES STARTS, WHERE THE SERVER CANNOT. A young listing never covers a view, so its D / W / M switch
   * waited for the deep history to say "nothing older" (an edge MISS) wherever the answer stated no `history_from` (the server
   * holds no listing date for it). The device holds that word for most of them: a nightly copy marked as the WHOLE series.
   * It was read only for an entry the copy itself had filled (persist.deviceWhole), and a copy never joins one the server filled
   * first. So an answer that holds every row the server has (`_wholeAnswerStart`) and starts on EXACTLY the day the copy starts
   * settles the depth, as `history_from` does (`_statedWhole`).
   * ⛔ ANY DIFFERENCE CLAIMS NOTHING, and the history is waited for as before: a server that holds older days starts earlier, one
   * that lost days starts later, a copy not marked whole or not last night's states no start.
   * ⛔ AND NOTHING IS HIDDEN: only the WAIT ends. A chart still asks its history, and an older row it holds still joins.
   */
  function _askCopyStart(r, after, from) {
    const key = r.key
    if (!copyStart || !Number.isFinite(from) || !copyStartOn() || copyAsks.has(key)) return
    // (read again when the copy's word comes: the entry may have been rebuilt meanwhile, or its history joined)
    const due = () => { const s = registry.peek(key); return !!s?.bars?.length && s.bars[0].t === from && !s.needsFull && api.deepPending(key) }
    if (after?.needsFull || !due()) return
    const settle = (first) => { copyAsks.delete(key); if (first === from && due()) _settleDeep(key) }
    let said = null
    try { said = copyStart(key, { urgent: r.refs > 0 || _wantedNow(key) }) } catch { return }
    if (typeof said?.then !== 'function') { settle(said); return }
    copyAsks.add(key)
    said.then(settle, () => { copyAsks.delete(key) })
  }
  /** Queue the key's one history job. ⛔ (2026-12-10) A JOB THAT NEVER RAN, OR WAS ABORTED, ASKED NOTHING: `histAsked` is
   *  given back, so the key's next tail answer (or a waiting display, `_joinWanted`) asks it again. It stayed true, and a
   *  record that outlived the abort (a one-shot ask riding the key when its last subscriber left: `stop`) never asked the
   *  history again while deepPending still read "due". */
  function _queueHistory(r) {
    r.histAsked = true
    const job = { run: () => _historyJob(r), resolve: (res) => { if (res?.aborted) r.histAsked = false } }
    // (2026-12-10) a history already fetched (a prime that landed) joins before anything else queued asks the network
    if (deepPrimes.get(_deepUrl(r.key))?.done) r.queue.unshift(job); else r.queue.push(job)
    return job
  }
  /**
   * ⛔⛔ (2026-12-10, the 250-switch sweep: TSPA W, NCI W, DNMXU W, UWMC M, BOUT M held 4.04 s, HANDOFF_HANG_MS, on rows the
   * server had already answered) THE ANSWER A DISPLAY WAITS FOR IS JOINED BY SOMEBODY. The switch's deep prime only FETCHES the
   * history; the key's history job JOINS it, and only a tail answer queued that job. A hidden layer that held the key (the
   * double buffer's shadow) drew the row, the switch came, the layer was retargeted, and its `stop` took the job with it
   * (aborted, or dropped with the record): the switch's own prime landed, nobody joined it, "nothing more is coming" was
   * never said, and a young listing, which can never cover the view, sat out the hang guard. So when a wanted history
   * lands and the key is still due, still wanted and idle, its job is queued here. A tail in flight (or anything queued)
   * asks it by itself (`coverDue`, above); a key with no rows has nothing to join into.
   */
  function _joinWanted(key) {
    if (!_wantedNow(key) || !api.deepPending(key) || !registry.peek(key)?.bars?.length) return
    const r = _rec(key)
    if (r.inflight || r.queue.length || r.splitOff) return
    const job = _queueHistory(r)
    const settle = job.resolve
    job.resolve = (res) => { settle(res); Promise.resolve().then(() => _gc(r)) }   // (a record nothing holds goes, as fetchOnce's)
    _drain(r)
  }

  /**
   * ⛔⛔ (2026-12-22, a multi-chart cell whose script needs older bars) A DEEPER ASK THAT JOINS AN ANSWER ALREADY READ IS NOT
   * LOST. The rows land, the chart draws them, its script says it is short and the chart asks the full depth: all before the
   * request that brought the rows has settled. The ask joined that request, whose own look at the depth wanted (`wantNow`)
   * was over, so no history was asked until the key's next poll, minutes later. Asked here, once, as the answer would have.
   */
  function _raisedLate(r) {
    if (keys.get(r.key) !== r || r.histAsked || r.splitOff || r.wantSeen == null || !api.deepPending(r.key)) return
    const held = registry.peek(r.key)?.bars?.length || 0
    if (!held || r.depth <= r.wantSeen || r.depth <= held) return
    _queueHistory(r)
    _drain(r)
  }

  /** History answers slower than EDGE_FALLBACK_MS (most likely an edge MISS), newest last: `{ key, ms }`. */
  const slowHistory = []

  function _historyJob(r) {
    const askedAt = steady()
    const s = registry.getSnapshot(r.key)
    const p = parseKey(r.key)
    const gen = s.gen
    const sealed = historySealedDate(p.tf, s.bars.map((b) => unixToDateLabel(b.t)), now())
    const url = barsHistoryUrl(p.sym, p.tf, sealed)
    // A display waiting on this join asks at `visible` (never queued behind the warms).
    const priority = _wantedNow(r.key) ? 'visible' : (r.refs > 0 ? 'urgent' : 'background')
    // The answer a prime already fetched (or is fetching) is taken, once: no second request, no
    // second parse. A prime that failed asks again here.
    const primed = _primed(url)
    const took = primed ? deepPrimes.get(url) || null : null
    if (primed) { if (took) took.pinned = true; deepPrimes.delete(url) }   // the job holds it now
    // (2026-12-02) what this job waits on, so a display that asks while it runs can raise it (`_raiseHistory`: a display
    // that asked BEFORE the job took the prime raised it then, deepPrime's join)
    // (review of #3665) a prime asked at a WORSE rank than the job's is raised as the job takes it, when the job's rank
    // is a display's: one waiting on the join, or a SHOWN chart subscribing the key. A key only hidden layers hold keeps
    // its request where the layer asked it (a hidden layer never competes with the charts on screen).
    // `hist.priority` is the rank the request really holds, so a later, better ask still raises it.
    if (took && (_wantedNow(r.key) || (r.refs > 0 && !_hiddenOnly(r)))) _raisePrime(url, took, priority, true)
    const hist = { url, prime: took, priority: took ? (took.rank ?? priority) : priority }
    r.hist = hist
    // (review of #3665) a prime that FAILED is asked again at the rank the job holds NOW (it may have been raised
    // meanwhile)
    const viaPrime = primed
      ? { fetch: (signal) => primed.catch(() => request(url, { priority: hist.priority, signal })) }
      : undefined
    return _send(r, 'scroll', url, priority, async (json) => {
      if (!json?.sealed || !Array.isArray(json.bars)) return { error: true }
      if (json.ticker && String(json.ticker).toUpperCase() !== p.sym) return { error: true }
      // ⛔ (2026-11-28) the web's shallow fallback (the worker's deep origin did not answer) answers sealed AND partial:
      // its rows are joined for display, but the deep history is not here (see `_retryPartial`)
      const partial = json.partial === true
      const rows = json.bars.map((b) => (typeof b?.t === 'string' ? { ...b, t: dateLabelToUnix(b.t) } : b))
      const before = registry.getSnapshot(r.key)
      if (rows.length && prependOlder(before.bars, rows) === before.bars) {
        // nothing older, or another price basis at the join: refused whole (#1116's seam rule)
        return rows.some((b) => before.bars.length && b.t < before.bars[0].t) ? { error: true } : { ok: true, added: 0, partial }
      }
      if (!rows.length) return { ok: true, added: 0, partial }
      const after = registry.dispatch(r.key, { type: ACTION.SCROLL_BACK, key: r.key, gen, payload: { bars: rows, ticker: p.sym } })
      return { ok: true, added: (after?.depth ?? 0) - before.depth, source: 'history', partial }
    }, viaPrime).then((res) => {
      if (r.hist === hist) r.hist = null
      if (res?.error && keys.get(r.key) === r) {
        // the edge could not give it: the full depth from /api/bars, as before the split
        r.splitOff = true
        // ⛔ (F1, 2026-11-28) the full read it queues is still to come: the depth stays due until it settles (deepPending)
        r.fullDue = true
        r.fullFailed = false
        _queueTail(r, _rankNow(r), { fullRead: true })   // (only THIS read's settle clears `fullDue`: _send)
        _drain(r)
      }
      // A waiting display stops waiting on any outcome but an abort (a failure's full read comes
      // through the tail, as before).
      // ⛔⛔ (2026-11-28) A PARTIAL ANSWER IS NOT THE DEEP HISTORY. Settled as joined, the key's depth read "done" for its
      // whole life and a worker outage left the member on a short D/W/M chart. Its waiters are released (its rows are on
      // screen), nothing is recorded as joined, and the deep history is asked again with backoff until a sealed,
      // non-partial answer comes (`_retryPartial`).
      if (!res?.aborted) {
        // `partialSettled`: nothing more is coming NOW (the hold does not wait DEEP_WANT_MS on every revisit of a key whose
        // deep origin is down), while nothing is recorded as joined
        // (follow-up of #3381, F1) a partial last word flips deepPending false: its waiters on the settle are woken too, so a
        // chart short of its view re-reads it as "the deep history is unavailable for now" (deepUnavailable), never as done
        if (res?.ok && res.partial === true) { r.partialSettled = true; _settleDeep(r.key, false); _retryPartial(r); _noteSettled(r.key) }
        else { r.partialTries = 0; if (res?.ok) r.partialSettled = false; _settleDeep(r.key, !!res?.ok) }
      }
      // (review of #3038) the whole D/W/M history is here only after a sealed, NON-partial answer joined
      deepComplete.delete(r.key)
      if (res?.ok && res.partial !== true && keys.get(r.key) === r) {
        const held = registry.peek(r.key)?.bars.length
        if (held != null) {
          deepComplete.set(r.key, held)
          if (deepComplete.size > LAKE_SETTLED_MAX) deepComplete.delete(deepComplete.keys().next().value)
        }
      }
      // (review of #2938, T1) a slow history names itself: the edge MISS rate is what the fallback above pays for
      const ms = steady() - askedAt
      if (ms > EDGE_FALLBACK_MS && !res?.aborted) {
        slowHistory.push({ key: r.key, ms: Math.round(ms) })
        if (slowHistory.length > 50) slowHistory.shift()
        try { console.info(`[bars-history] slow ${r.key} ${Math.round(ms)} ms`) } catch { /* diagnostics only */ }
      }
      return res
    })
  }

  /** (review of #3050) A key something still shows, holds or waits for (#3012 F-D's rule), still in the registry (read
   *  without creating it: a retry never resurrects an evicted entry). */
  const _heldNow = (r) => registry.has(r.key) && (r.refs > 0 || (registry.refs?.(r.key) ?? 0) > 0 || _wantedNow(r.key))
  /** A partial deep answer: ask the history again after PARTIAL_RETRY_MS[n] (the last repeats, jittered), while the key is
   *  held; paused while the page is hidden; dropped when nothing holds the key (shown again, its history is asked anew). */
  function _retryPartial(r) {
    if (r.partialTimer != null) return
    const i = r.partialTries = (r.partialTries || 0) + 1
    const step = Math.min(i - 1, PARTIAL_RETRY_MS.length - 1)
    const base = PARTIAL_RETRY_MS[step]
    const ms = step >= PARTIAL_JITTER_FROM ? Math.round(base * (0.85 + Math.random() * 0.3)) : base
    r.partialTimer = setTimer(() => {
      r.partialTimer = null
      if (keys.get(r.key) !== r) return
      if (!_heldNow(r)) { _forgetPartial(r); return }
      if (isHidden()) { r.partialPaused = true; return }
      r.queue.push({ run: () => _historyJob(r), resolve: () => {} })
      _drain(r)
    }, ms)
  }
  /** (review of #3050) The retry is dropped: the record forgets the partial answer too, so the key's next life (a chart
   *  opening it, a tail answer rebuilding an evicted entry) asks its deep history again instead of reading it as "done"
   *  (`histAsked` kept and `partialSettled` true left a D/W/M chart short for the record's life). */
  const _forgetPartial = (r) => {
    if (!r) return
    if (r.partialTimer != null) { clearTimer(r.partialTimer); r.partialTimer = null }
    r.partialPaused = false
    if (r.partialSettled) { r.partialSettled = false; r.histAsked = false }
    r.partialTries = 0
  }
  const _dropPartial = _forgetPartial
  /** A key left partial that a member shows (a chart starts it) or presses (a waiting display primes it) again: a retry
   *  already backed off past its first step is re-armed at PARTIAL_RETRY_MS[0], so whoever is looking recovers fast. */
  const _partialPoke = (key) => {
    const r = keys.get(key)
    if (!r || !r.partialSettled || r.partialTimer == null || (r.partialTries || 0) <= 1) return
    clearTimer(r.partialTimer); r.partialTimer = null
    r.partialTries = 0
    _retryPartial(r)
  }

  /** Does the lake carry `key` (intraday, not a replay window, the lake on, not exhausted for it)? */
  function lakeCarriesKey(key) {
    if (!history) return false
    const p = parseKey(key)
    // (2026-12-08) the lake holds securities only: a breadth series has no index there, so asking is a wasted request
    return !!p && !p.window && isIntradayTf(p.tf) && !keys.get(key)?.lakeDone && !isBreadthSymbol(p.sym) && !isRatioSymbol(p.sym)
  }

  /** Is `key` a window (`@to=`) whose read asks the lake first (`_windowFromLake`)? */
  function lakeCarriesWindow(key) {
    const p = parseKey(key)
    return !!history?.windowBars && !!p?.window && isIntradayTf(p.tf) && !keys.get(key)?.windowLakeOff && !isRatioSymbol(p.sym)
  }

  const _lakeCarries = (r) => {
    const p = parseKey(r.key)
    return !!p && !p.window && isIntradayTf(p.tf) && !r.lakeDone
  }

  /**
   * ⭐ (2026-11-27, coordinator ruling) A BACKGROUND DEEPENING LANDS IN IDLE TIME. The window of older history asked
   * right after a chart's first answer (`_noteAnswered`, 'background') or by a deepening loop ('grid': the chart's dwell,
   * the neighbour hold) joined the store in the task its bytes arrived in: one 16-40 ms task 120-170 ms after a switch
   * (the reduce, the chart's re-render over the whole new history, its updateChart, the binder), right where the
   * member's next key press lands. Its rows are older than everything on screen, so WHEN they join changes nothing
   * drawn: the join (`apply`) runs in idle time (`idle`: requestIdleCallback with a timeout, giving way to a waiting key
   * or pointer press). A scroll the member makes ('urgent') joins at once, as before, and any job queued for the key
   * meanwhile (a scroll, a tail) lands the waiting window first, in order.
   * A window for a chart the member has LEFT (a chart held the key when it was asked, none holds it now) is dropped: its
   * bytes stay in the HTTP / lake cache, so coming back is cheap. A key no chart held (a neighbour row) is never dropped.
   */
  function _landBackground(r, priority, apply) {
    if (priority === 'urgent' || (r.scrollers > 0 && r.refs > 0)) return apply()   // (a member waits on it now: `raiseOlder`, or a scroll behind it)
    const heldAtAsk = r.refs > 0
    return new Promise((resolve) => {
      const pending = { run: null, cancel: null }
      pending.run = () => {
        if (r.idleLand !== pending) return
        r.idleLand = null
        if (heldAtAsk && (keys.get(r.key) !== r || r.refs <= 0)) { resolve({ ok: false, dropped: true }); return }
        try { resolve(apply()) } catch { resolve({ error: true }) }
      }
      r.idleLand = pending
      pending.cancel = idle(pending.run)
    })
  }
  /** A job queued for `r` while a background window waits for idle: the window lands now, first. */
  function _flushIdle(r) {
    const p = r.idleLand
    if (!p) return
    try { p.cancel?.() } catch { /* gone */ }
    p.run()
  }

  /** Scroll-back: the lake first where it carries the key, then the server's window. A lake that
   *  has nothing older, fails, or disagrees at the join hands over to the server window, queued
   *  behind whatever took the slot meanwhile (≤1 request per key still holds). */
  function _scrollJob(r, opts) {
    // ⭐ (review of #2986, the deepening; L2) a window's lake rows kept after a short ceiling answer land first, on the
    // life they were asked in (`gen`: the reducer drops another life's), through _joinLakeWindow's rules: the lake must
    // hold the join bar (the gap rule) and agree with it (prependOlder's basis check). Refused or stale: discarded, and
    // the scroll asks as it always did.
    const pend = r.pendingDeepen
    if (pend) {
      r.pendingDeepen = null
      const s0 = registry.getSnapshot(r.key)
      if (pend.gen === s0.gen && s0.bars.length) {
        const oldest = s0.bars[0].t
        return Promise.resolve(_landBackground(r, opts.priority || 'urgent', () => _joinLakeWindow(r, pend.gen, { bars: pend.rows }, oldest)))
          .then((res) => (res?.ok && res.added > 0 ? res : _scrollJob(r, opts)))
      }
    }
    if (!history || !_lakeCarries(r)) return _serverScrollJob(r, opts)
    return _lakeScrollJob(r, opts).then((res) => {
      if (res?.aborted || res?.ok || res?.dropped) return res   // (dropped: a window for a chart the member left, _landBackground)
      if (res?.exhausted) { r.lakeDone = true; r.lakeDoneAt = res.oldest }   // nothing older in the lake: stop asking it
      return new Promise((resolve) => { r.queue.push({ run: () => _serverScrollJob(r, opts), resolve }); _drain(r) })
    })
  }

  function _lakeScrollJob(r, opts) {
    const s = registry.getSnapshot(r.key)
    const oldest = s.bars.length ? s.bars[0].t : s.developing?.t
    if (!finite(oldest)) return Promise.resolve({ empty: true })
    const gen = s.gen
    // A lake window is as big as a piece (historyPrepend LAKE_WINDOW_BARS), never smaller than asked.
    const want = Math.max(opts.bars ?? HISTORY_WINDOW_BARS, LAKE_WINDOW_BARS)
    return _send(r, 'scroll', `lake:${r.key}<${oldest}`, opts.priority || 'urgent', async (got) => {
      if (!got || !Array.isArray(got.bars) || !got.bars.length) return { fallback: true, exhausted: got?.exhausted === true, oldest }
      return _landBackground(r, opts.priority || 'urgent', () => _joinLakeWindow(r, gen, got, oldest))
    }, { fetch: (signal) => history.olderBars(r.key, oldest, { bars: want, signal, wanted: () => r.scrollers > 0, rank: () => _lakeRank(r.key) }) })
  }

  /**
   * The deeper rows of the NEW identity a full answer `json` names (reducer.answerReplacesHistory), or null: the answer
   * replaces nothing, the key has no left window (D/W/M, a dated window), or nothing came in STAGE_DEEP_MAX_MS. A
   * risen history_rev asks the SERVER's window (the lake was built before the correction: its older rows may be the
   * ones the new history rewrote), and so does 'basis' (held local rows that cannot be proven on the answer's basis:
   * the answer's own deeper rows take their place, never a glue); another cache_key / adj_basis asks the lake first (split-adjusted to the present
   * basis, as deep as the entry held), the server's window when the lake has none. Every row is still judged when it
   * lands (reducer `_joinDeeper`, in the answer's own reduce: the window joins' seam rules), against the entry the answer leaves. Null (synchronously, no
   * wait) when nothing is staged; else a promise of the rows or null. A stale answer (another gen) lands as before.
   */
  function _stageDeep(r, gen, json) {
    const held = registry.getSnapshot(r.key)
    const why = answerReplacesHistory(held, json, { gen })
    if (!why) return null
    const oldest = answerOldestT(held, json)
    // ⛔⛔ (2026-11-30, speed rig hl4: STLD W 1,567 rows -> 600 for ~55 ms, then back) A D/W/M answer of another history
    // or basis is held the same way: its deep SEALED history (/api/bars-history) lands with it, never the answer alone
    const pk = parseKey(r.key)
    if (pk && isDateTf(pk.tf)) return pk.window ? null : _stageDeepDated(r, why, held, oldest, pk)
    // ⛔⛔ (2026-11-29, run 46252538603) AS DEEP AS THE ENTRY HELD. The server's window was asked at its default
    // (HISTORY_WINDOW_BARS, 2,000 rows) while the entry held 14-18k rows older than the answer: a risen history_rev landed
    // as the answer plus 2,000 rows, and every older row vanished (DAR 15m 23,292 -> 10,976). `want` (the held rows older
    // than the answer) is now what every staged window asks, the server's and the lake's alike.
    // ⭐ (2026-11-30, a deep history_changed_from) a REWRITE rise whose claim speaks for this copy (riseKeepFloor) left the
    // held rows below its floor unchanged: the reducer keeps them, so only the rows from the floor on are re-read (padded:
    // a rewrite may have inserted keys the copy never held, and a window short of the floor would stage again)
    const floor = why === 'history_rev' ? riseKeepFloor(held, json) : -Infinity
    let want = 0
    let seamAt = 0   // (review of #3438, B3) the first held row at or after the answer's oldest: never derived from `want`
    for (const b of held.bars) { if (b.t < oldest) { seamAt++; if (b.t >= floor) want++ } else break }
    if (finite(floor)) want += Math.max(64, Math.ceil(want / 10))
    // the window ends WITH the answer's oldest ET day (it carries the SERVER's rows of that day, the seam): asked for as many
    // more rows as that day holds, so the rows older than the answer come back in full.
    // ⛔ (lane C, follow-up of #3227) THE SERVER'S DAY, NOT THE HELD COPY'S. Counted from the held entry, a copy holding only
    // 09:30-10:29 of a day the answer carries to 12:59 asked 150 rows too few, and the oldest 150 held rows were lost. The
    // seam day counts the larger of the answer's rows and the held rows on it (the answer's developing bar too, when it
    // falls on that day: a window may carry it as a row).
    const seamDay = etDateOf(oldest)
    let heldSeam = 0
    for (let i = seamAt; i < held.bars.length && etDateOf(held.bars[i].t) === seamDay; i++) heldSeam++
    let answerSeam = 0
    for (const row of json?.bars || []) { const t = row?.t ?? row?.time; if (typeof t === 'number' && etDateOf(t) === seamDay) answerSeam++ }
    const devT = json?.developing?.t ?? json?.developing?.time
    if (typeof devT === 'number' && etDateOf(devT) === seamDay) answerSeam++
    want += Math.max(heldSeam, answerSeam)
    const asked = Math.min(stageDeepMaxBars, Math.max(HISTORY_WINDOW_BARS, want))
    const url = historyUrl(r.key, oldest, { session: _session(r), bars: asked })
    if (!url) return null
    const deep = why === 'history_rev' && want > stageDeepMaxBars
    // ⛔ (review of #3438, B1 / E2) an UNCLAIMED span deeper than one window: the reducer ENDS the rise on this answer
    // (its window lands, the held rows older than it stay on seam proof) instead of retries that cannot succeed
    const riseEnd = deep && !finite(floor)
    // ⭐ (follow-up of #3438) a CLAIMED one is PAGED: `to=` windows chained back from each page's oldest row until the
    // floor is covered (at most RISE_PAGE_MAX), so no row the server says changed is ever kept without a re-read
    const pager = deep && finite(floor) ? _floorPager(r, held, oldest, floor, Number(json?.history_rev)) : null
    return _fetchStaged(r, why, url, held, oldest, want, pager)
      .then((x) => (x ? { ...x, ...(x.server ? { asked: x.asked ?? asked } : {}), riseEnd } : x))
  }

  /** The deep sealed D/W/M history (`_deepUrl`: the URL the key's history job asks, a primed answer taken as is) staged
   *  with a full answer of another history or basis (`_stageDeep`): its rows land in the answer's own reduce
   *  (reducer `_joinDeeper`, the window seam rules), within the staged bounds. Null when the split does not apply. */
  function _stageDeepDated(r, why, held, oldest, pk) {
    const url = _deepUrl(r.key)
    if (!url) return null
    const fetcher = (signal) => Promise.resolve(_primed(url) || request(url, { priority: 'urgent', signal })).then((json) => {
      if (!json?.sealed || !Array.isArray(json.bars) || !json.bars.length) return null
      if (json.partial === true) return null   // (review nit) the web's shallow fallback is not the deep history: no stage
      if (json.ticker && String(json.ticker).toUpperCase() !== pk.sym) return null
      return { lake: { bars: json.bars.map((b) => (typeof b?.t === 'string' ? { ...b, t: dateLabelToUnix(b.t) } : b)) } }
    })
    return _fetchStaged(r, why, url, held, oldest, held.bars.length, fetcher)   // (as a pager: its own fetch)
  }

  /**
   * The pager of a CLAIMED rise deeper than one window: `to=` windows of `stageDeepMaxBars` rows, each ending at the
   * previous page's oldest ET day, back to the first held row at or after the floor.
   * ⭐ (review of #3445, P2) RESUMABLE, IN THE BACKGROUND. The chain's pages live per key and staged rev (`pageRuns`): a
   * chain runs to its end on its own budget (at most RISE_PAGE_MAX pages per staged rev, never aborted with the staged
   * window's time bound), and every attempt of the rise waits for the running chain (bounded by `_fetchStaged`) or
   * resumes it from its last page. No fetched page is thrown away. A failed or `filling` page ends this run only: the
   * next attempt asks it again.
   * ⛔ (review of #3445, P1) PAGES ARE CHECKED AGAINST EACH OTHER. A page of another identity than page 0 (history_rev,
   * cache_key, adj_basis, history_epoch: the server moved on mid-chain) or whose shared seam day disagrees with the newer
   * page's (closes beyond BASIS_EPS, or no shared row: a hole) ends the chain before it is merged: the rise stays staged.
   * The reducer gets the merged pages only once they REACH the floor, or the last says it is the series' start
   * (`window_complete`). Otherwise null: staged (a claimed rise never ends uncovered), the backoff re-asks.
   */
  function _floorPager(r, held, oldest, floor, rev) {
    let need = null
    for (const b of held.bars) { if (b.t >= floor) { need = b.t; break } }
    return (signal = null) => {
      let st = pageRuns.get(r.key)
      if (!st || st.rev !== rev || st.floor !== floor) {
        st = { rev, floor, need, to: oldest, pages: [], done: null, chain: null }
        pageRuns.delete(r.key)
        pageRuns.set(r.key, st)
        if (pageRuns.size > PAGE_RUNS_MAX) pageRuns.delete(pageRuns.keys().next().value)
      }
      if (!st.done && !st.chain) st.chain = _runPages(r, st).catch(() => {}).finally(() => { st.chain = null })
      return Promise.resolve(st.chain).then(() => {
        const out = _pagesLanded(st)
        // (review of #3445, N1) handed over: the pages are the reducer's now; the chain keeps none of them. Only to an attempt
        // still waiting (`signal` not aborted): one the window's bound gave up on lands nothing, so the next attempt takes them
        // (the signal never aborts the chain's own page requests)
        if (out && !signal?.aborted) { st.pages = []; if (pageRuns.get(r.key) === st) pageRuns.delete(r.key) }
        return out
      })
    }
  }

  /** One run of a pager's chain (see `_floorPager`): pages until the floor, the series' start, the cap, a failure, or a
   *  check that refuses a page. Unabortable: its pages are kept for the next attempt. */
  async function _runPages(r, st) {
    while (!st.done) {
      if (st.pages.length >= RISE_PAGE_MAX) { st.done = 'cap'; return }
      const u = historyUrl(r.key, st.to, { session: _session(r), bars: stageDeepMaxBars })
      if (!u) { st.done = 'no-url'; return }
      let j = null
      // (review of #3445, N2) background: the held frame is on screen meanwhile, a page never queues ahead of a chart's ask
      try { j = await request(u, { priority: 'background' }) } catch { j = null }
      if (st.done) return   // evicted while the page was in flight (onEvict): nothing more is asked or kept
      if (!j || !Array.isArray(j.bars) || !j.bars.length || j.filling === true) return   // asked again next attempt
      const t0 = j.bars[0]?.t ?? j.bars[0]?.time
      if (st.pages.length && !_samePageIdentity(st.pages[0], j)) { st.done = 'identity'; return }
      const newer = st.pages[st.pages.length - 1]
      if (newer && !_pageSeamAgrees(newer, j)) { st.done = 'seam'; return }
      if (typeof t0 !== 'number' || !(t0 < st.to)) { st.done = j.window_complete === true ? 'complete' : 'no-progress'; if (st.done === 'complete') st.pages.push(j); return }
      st.pages.push(j)
      if (st.need != null && t0 <= st.need) { st.done = 'floor'; return }
      if (j.window_complete === true) { st.done = 'complete'; return }
      st.to = t0
    }
  }

  /** The merged pages a chain hands the reducer, or null (not yet at the floor / the series' start: staged). One window:
   *  rows merged by key (a newer page's row wins), page 0's identity, `window_complete` of the last page. `asked` is the
   *  rows ASKED over every page (pages x stageDeepMaxBars): the reducer's E2 "full window" test compares the window's
   *  rows to it, so a merged window is never read as full unless every page answered every row asked. */
  function _pagesLanded(st) {
    if (!(st.done === 'floor' || st.done === 'complete') || !st.pages.length) return null
    const byT = new Map()
    for (let i = st.pages.length - 1; i >= 0; i--) for (const row of st.pages[i].bars) byT.set(row?.t ?? row?.time, row)
    const bars = [...byT.keys()].filter((t) => typeof t === 'number').sort((a, b) => a - b).map((t) => byT.get(t))
    const last = st.pages[st.pages.length - 1]
    return { server: { ...st.pages[0], bars, window_complete: last.window_complete === true, filling: false },
      asked: st.pages.length * stageDeepMaxBars }
  }

  /** (P1) Is page `b` the same row series as page `a`: history_rev, cache_key, adj_basis, history_epoch all equal? */
  function _samePageIdentity(a, b) {
    return ['history_rev', 'cache_key', 'adj_basis', 'history_epoch'].every((f) => (a?.[f] ?? null) === (b?.[f] ?? null))
  }

  /** (P1) Do consecutive pages agree on the day they share? `older` ends with `newer`'s oldest ET day: at least one shared
   *  row, and every shared row's close within BASIS_EPS (else a hole or another basis: never merged). */
  function _pageSeamAgrees(newer, older) {
    const at = new Map()
    for (const row of older.bars) at.set(row?.t ?? row?.time, row)
    let shared = 0
    for (const row of newer.bars) {
      const o = at.get(row?.t ?? row?.time)
      if (!o) continue
      shared++
      if (!(Math.abs(Number(row.c) / Number(o.c) - 1) <= BASIS_EPS)) return false
    }
    return shared > 0
  }

  async function _fetchStaged(r, why, url, held, oldest, want, pager = null) {
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
    const signal = ac?.signal ?? null
    // (a pager runs its chain on its own budget, never aborted with this window: `_floorPager`)
    const server = () => (pager ? Promise.resolve(pager(signal)) : Promise.resolve(request(url, { priority: 'urgent', signal }))
      .then((j) => (j && Array.isArray(j.bars) && j.bars.length ? { server: j } : null)))
    const read = why !== 'history_rev' && why !== 'basis' && history?.olderBars && _lakeCarries(r)
      ? Promise.resolve(history.olderBars(r.key, oldest, { bars: want, signal }))
        .then((got) => (got && Array.isArray(got.bars) && got.bars.length ? { lake: got } : server()))
      : server()
    // (TERM-033) a window read that FAILED answers STAGE_READ_FAILED, and is `{ failed: true }` below, as one that answered
    // nothing is: never the shallow answer, never data
    const got = read.catch(() => STAGE_READ_FAILED)
    const within = (ms) => {
      let timer = null
      const cap = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), ms) })
      return Promise.race([got, cap]).finally(() => clearTimeout(timer))
    }
    const out = await within(STAGE_DEEP_MAX_MS)
    // (the sentinel is a Symbol, which is TRUTHY: it is tested BEFORE the truthy answer, or a failed read spreads to `{}`
    // and lands as an answer with no rows and no `failed`, so `_deepenAfterStage` never runs: #3769's review)
    if (out === null || out === STAGE_READ_FAILED) return { failed: true, why, want }   // the window answered nothing (or failed): nothing to wait for
    if (out) return { ...out, why, want }
    // ⛔⛔ (c) MISSED THE CAP: NEVER THE SHALLOW ANSWER ALONE. The held frame stays (the old rows, shown as they were, never
    // relabelled as the new series) and `historyStaging(key)` says the deeper rows are on their way, until they land or
    // STAGE_DEEP_HOLD_MS has passed in all.
    _setStaging(r, true)
    try {
      const late = await within(Math.max(0, STAGE_DEEP_HOLD_MS - STAGE_DEEP_MAX_MS))
      if (late && late !== STAGE_READ_FAILED) return { ...late, why, want }   // (a late FAILURE is `{ failed: true }` below)
      ac?.abort()
      return { failed: true, why, want }
    } finally { _setStaging(r, false) }
  }

  /** Did the entry `after` the answer's landing refuse the staged rows? Some offered row is older than the oldest it holds. */
  function _stagedRefused(after, staged) {
    const offered = staged.lake ? staged.lake.bars : staged.server?.bars
    const held0 = after?.bars?.length ? after.bars[0].t : null
    if (!Array.isArray(offered) || !offered.length || held0 == null) return false
    const first = offered[0]
    const t = first?.t ?? first?.time
    return typeof t === 'number' && t < held0
  }

  /** (c) The staged window never came: the answer the server proved has landed; the depth the entry held is asked again
   *  in the background, from the SERVER's window for a corrected history (or an unproven basis), as a scroll would be. */
  function _deepenAfterStage(r, staged) {
    const opts = { bars: Math.min(stageDeepMaxBars, Math.max(HISTORY_WINDOW_BARS, staged.want || 0)), priority: 'background' }
    const run = staged.why === 'history_rev' || staged.why === 'basis' ? () => _serverScrollJob(r, opts) : () => _scrollJob(r, opts)
    if (r.inflight || r.back) r.queue.push({ run, resolve: () => {} })
    else Promise.resolve().then(run).catch(() => {})
  }

  /** A lake window's join (the store's SCROLL_BACK), read against the entry as it is when it lands. */
  function _joinLakeWindow(r, gen, got, askedAt = null) {
    {
      // (an answer from before a reset is dropped by the reducer: it carries the gen it was asked at)
      const before = registry.getSnapshot(r.key)
      // ⛔⛔ THE LAKE MUST REACH THE CHART (2026-11-17, production). The lake is published up to a date
      // (it ended Fri 11-13 19:59 ET), while the chart's server bars start where its window starts: on
      // 1m for AAPL/NVDA that was Mon 11-16 ~12:30 ET, so Monday's premarket and morning were in
      // NEITHER. `prependOlder` checks the price basis only when the lake HAS the bar at the join, so a
      // lake that ends before the chart's oldest bar was joined straight across the hole: a chart with
      // missing hours, growing every day the lake is not extended. The lake window is used only when it
      // contains the chart's oldest bar (proof the two meet); otherwise the server's window answers this
      // scroll (no hole), and a later scroll, once the chart reaches back into the lake, uses the lake.
      const joinT = before.bars.length ? before.bars[0].t : null
      // (review of #2904) a window made redundant while it waited for idle (a lake load joined deeper rows meanwhile:
      // every row of it is at or after the oldest bar held) adds nothing: done, and no server window in its place
      if (joinT != null && askedAt != null && joinT < askedAt && got.bars.every((b) => b.t >= joinT)) return { ok: true, added: 0, source: 'lake' }
      if (joinT == null || !got.bars.some((b) => b.t === joinT)) return { fallback: true, gap: true }
      // the same seam rule as the server's window: another price basis at the join is refused whole
      if (prependOlder(before.bars, got.bars) === before.bars) return { fallback: true }
      // (`lake`: the lake's rows, the only ones a reused ticker's entry takes between its `from` and `own`: reducer `_lakeRows`)
      const after = registry.dispatch(r.key, { type: ACTION.SCROLL_BACK, key: r.key, gen, lake: true, payload: { bars: got.bars, ..._lakeMark(got) } })
      return { ok: true, added: after.depth - before.depth, source: 'lake' }
    }
  }

  function _serverScrollJob(r, opts) {
    const s = registry.getSnapshot(r.key)
    const oldest = s.bars.length ? s.bars[0].t : s.developing?.t
    if (!finite(oldest)) return Promise.resolve({ empty: true })
    const gen = s.gen
    const url = historyUrl(r.key, oldest, { bars: opts.bars, session: _pageSession(r, opts.session) })
    if (!url) return Promise.resolve({ empty: true })
    // (noted per oldest bar, a few per key, and not per life: a crypto key's answers replaced its history on every
    // poll, its oldest bar alternating between two sessions, and asked 60 windows over 100 switches)
    const noteKey = `${r.key}@${oldest}`
    const same = olderDone.get(noteKey) || null
    // (`early`: said `filling` once, and its one early second ask, OLDER_FILL_SOON_MS, is still to come)
    if (same && !(opts.soon && same.early) && steady() < same.until) {
      return Promise.resolve(same.final ? { ok: true, added: 0, refused: true }
        : { ok: true, added: 0, filling: true, retryAfterMs: Math.max(1, same.until - steady()) })
    }
    const out = _send(r, 'scroll', url, opts.priority || 'urgent', async (json) => {
      if (!json || !Array.isArray(json.bars)) return { error: true }
      const res = await _landBackground(r, opts.priority || 'urgent', () => _joinServerWindow(r, gen, json, oldest))
      // ⭐ (2026-12-10) BOTH SIDES SAID SO: the lake had nothing older than this bar (`lakeDoneAt`: or than a newer one), and the
      // server's window holds no older row either and is all there is (`window_complete`: the contract's one word for it; a short
      // or an empty window without it proves nothing). One refused for its price basis does hold older rows: no proof.
      olderNone.delete(r.key)
      if (r.lakeDoneAt >= oldest && json.window_complete === true && res?.ok && !(res.added > 0)
          && !json.bars.some((b) => !(Number(b?.t ?? b?.time) >= oldest))) {
        olderNone.set(r.key, { oldest, gen })
        if (olderNone.size > 2000) olderNone.delete(olderNone.keys().next().value)
      }
      if (res?.added > 0) olderDone.delete(noteKey)
      else if (res?.ok && (res.refused || res.filling)) {
        // a window still filling that added nothing is not asked again before its Retry-After, and after
        // OLDER_FILLING_TRIES such answers at one oldest bar it is taken as nothing older (for OLDER_DONE_MS)
        // (the early second ask is the same try as the first, so the tries still span the time they did)
        const fills = res.filling ? (same?.fills || 0) + (same?.early ? 0 : 1) : 0
        const early = !same && !!res.filling
        const final = !res.filling || fills >= OLDER_FILLING_TRIES
        olderDone.delete(noteKey)
        olderDone.set(noteKey, { fills, final, early, until: steady() + (final ? OLDER_DONE_MS : early ? OLDER_FILL_SOON_MS : (res.retryAfterMs || 3000)) })
        if (olderDone.size > OLDER_DONE_MAX) olderDone.delete(olderDone.keys().next().value)
      }
      return res
    })
    // ⛔ Only for a chart on screen: 'urgent' (its reader, a press) and its own backfill, 'grid', whose window a press takes over. A list's
    // rows are read ahead at 'grid' too (prefetch `deepen`, one row after the other): one of those, like a prepare (_olderForView) and a
    // warm, reports on this answer. The next asker is told the short wait.
    if (same) return out
    return out.then((res) => (res?.filling && !(res.added > 0) && _fillSoonFor(r, opts) ? _askFillSoon(r, opts, res) : res))
  }

  /** Does a chart on screen wait on this window? (Asked at each of the two asks: the member may have moved on between them.) */
  const _fillSoonFor = (r, opts) => opts.priority === 'urgent' || (opts.priority === 'grid' && _onScreen(r.key))
  /** The early second ask of a window that said it is still filling: its answer, or the first one when nobody waits any more or it failed. */
  async function _askFillSoon(r, opts, first) {
    await new Promise((resolve) => { setTimer(resolve, OLDER_FILL_SOON_MS) })
    if (keys.get(r.key) !== r || !_fillSoonFor(r, opts)) return first
    const run = () => _serverScrollJob(r, { ...opts, soon: true })
    const res = await (r.inflight || r.back ? new Promise((resolve) => { r.queue.push({ run, resolve }) }) : run())
    return !res || res.error ? first : res
  }

  /** A server window's join (the store's SCROLL_BACK), read against the entry as it is when it lands. */
  function _joinServerWindow(r, gen, json, askedAt = null) {
    {
      const before = registry.getSnapshot(r.key)
      // ⛔ (2026-12-09) THE WINDOW MUST STILL MEET THE CHART. It ends at the oldest bar the key held when it was ASKED; a
      // chart's own read runs beside it now (`_takeSlot`), and an answer of another series can leave the key starting
      // LATER than that. Joined there, every bar between the two is a hole. Not "nothing older": a later scroll asks.
      const first = before.bars.length ? before.bars[0].t : before.developing?.t
      if (askedAt != null && !(finite(first) && first <= askedAt)) return { error: true }
      // ⛔ `filling` IS NOT "NOTHING OLDER". The server answers a window it is still fetching
      // with the rows it holds, `filling: true` and Retry-After 3 (bars_fetch `to-filling`).
      // Read as refused/exhausted it ended the chart's deep history for good: production
      // 2026-11-15, 4 of 10 60m charts stayed at ~470-510 bars. It is reported as such and the
      // caller asks again (the legacy loader's rule, utils/historyPrepend.js).
      const filling = json.filling === true
      // #1116's seam rule: nothing older, or a window on another basis ⇒ refused whole.
      if (prependOlder(before.bars, json.bars) === before.bars) {
        return filling ? { ok: true, added: 0, filling: true, retryAfterMs: 3000 } : { ok: true, added: 0, refused: true }
      }
      const after = registry.dispatch(r.key, { type: ACTION.SCROLL_BACK, key: r.key, gen, payload: json, server: true })
      return { ok: true, added: after.depth - before.depth, ...(filling ? { filling: true, retryAfterMs: 3000 } : {}) }
    }
  }

  function _send(r, kind, url, priority, onJson, { front = false, fetch: fetchFn = null, side = false, fullRead = false, viaLake = false } = {}) {
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
    r.lastStart = steady()
    requests++
    // Read at failure time: the lane may have rewritten a queued warm into a non-warm request.
    // (review of #2986, F1) a window read from the lake first is no lane request until its origin fallback leaves
    // (`_windowRead` then marks this record: its url, and `warm` when it leaves with `&warm=1`)
    const rec = { ac, kind, promise: null, url, priority, warm: !viaLake && /[?&]warm=1(?:&|$)/.test(url), followUp: null, viaLake, sent: !viaLake, wantPlain: false,
      // (2026-11-30) a tail sent while no chart subscribes the key is a PREFETCH: a chart joining it gets a deadline
      // (`_pressJoin`), and it is aborted as timed out past PREFETCH_TIMEOUT_MS
      // (a window's read, `fetchFn`: the lake / origin race keeps its own head start and ceilings)
      prefetch: kind === 'tail' && !fetchFn && !(r.refs > 0), own: null, timedOut: false, fullRead }
    rec.sentAt = steady()
    // ⛔ A SHED WARM IS NOT THE CHART'S ERROR. A best-effort `&warm=1` that failed while a chart
    // subscribes to the key says nothing about the chart's data: no REST_ERROR (the chart's own
    // non-warm request, queued behind it, owns the answer).
    const quiet = () => rec.warm && r.refs > 0
    // (STALE_ASK_MS) a full read's failure is its key's only once the other one asked beside it has not brought it either
    const fullFailed = () => { if (fullRead && !(side ? r.inflight : r.side)?.fullRead) _fullReadFailed(r) }
    const promise = (async () => {
      let json
      try {
        json = fetchFn
          ? await fetchFn(ac?.signal ?? null, rec)
          : await request(url, { priority, signal: ac?.signal ?? null, ...(front ? { front: true } : {}) })
      } catch (e) {
        if (_isAbort(e) || ac?.signal.aborted) return rec.timedOut ? { aborted: true, timedOut: true } : { aborted: true }
        if (!registry.has(r.key)) return { aborted: true, evicted: true }   // (E1: never an error entry for a dropped key)
        notePressure(e?.status)   // (board pre-mount) a 429 tells speculative work to back off (serverPressure.js)
        if (quiet()) { fullFailed(); return { error: true, warmShed: true, retryAfterMs: e?.retryAfterMs ?? null } }
        // ⛔⛔ (2026-11-28, the cloud sweep: COV-def-m1-typed LNG, /api/bars/LNG?tf=15 answered 429 three times, and the chart
        // showed the lake copy WITHOUT its tail, a 2-day-stale newest bar, then the fresh tail 100 ms later) A RATE-LIMITED
        // TAIL IS NOT AN ANSWER. A 429 / 503 is asked again after its Retry-After (the loop's backoff for a chart, one timer
        // for a held one-shot ask), up to RATE_LIMIT_HOLD_ROUNDS times in a row, and meanwhile the key is NOT answered: a
        // display holding for it keeps waiting, inside its hang guard, instead of committing a copy without its tail as
        // current. Past the rounds it is the error it always was.
        // (the count is the KEY's, not the record's: a one-shot ask's record is collected when it settles)
        // ⛔ (2026-11-28, chart rails: StockChart.warmingTimeout) ...BUT A 503 `warming` IS AN ANSWER: the server telling
        // the chart it is fetching a name it may never find (a typo, a made-up ticker). The chart shows it and gives up
        // honestly after WARMING_GIVE_UP_MS, which counts from the error it sees: held here, it never saw one and its
        // skeleton spun on. Only a 429, or a 503 that is not `warming` (a shed), holds.
        if (kind === 'tail' && (e?.status === 429 || (e?.status === 503 && !e?.warming)) && (limitRounds.get(r.key) || 0) < RATE_LIMIT_HOLD_ROUNDS) {
          limitRounds.set(r.key, (limitRounds.get(r.key) || 0) + 1)
          if (limitRounds.size > 500) limitRounds.delete(limitRounds.keys().next().value)
          if (!(r.refs > 0)) _armLimitRetry(r.key, e?.retryAfterMs)
          // (review of #3012, LOW) a rate-limited FULL read is still to come: `fullDue` stays until its repeat settles
          return { error: true, limited: true, retryAfterMs: e?.retryAfterMs ?? null }
        }
        // (AWAY_HOLD_MS) nobody answered a chart that has nothing to show: not its error yet
        if (kind === 'tail' && r.refs > 0 && serverAway(e) && !registry.peek(r.key)?.bars?.length) {
          r.awaySince ??= steady()
          if (steady() - r.awaySince < AWAY_HOLD_MS) return { error: true, limited: true, away: true }
        }
        fullFailed()   // (F1) the full read settled (failed): nothing more is coming from it
        // (review of #3012, LOW) the rounds end with the error: the key's next ask starts a fresh count
        limitRounds.delete(r.key)
        const gen = registry.getSnapshot(r.key).gen
        if (kind === 'tail') {
          _noteEnd(r.key, `error:${e?.warming ? 'warming' : String(e?.status || 'network')}`)
          registry.dispatch(r.key, { type: ACTION.REST_ERROR, key: r.key, gen, payload: { error: e?.warming ? 'warming' : String(e?.status || 'network') } })
          // (re-review of #3187, S2) an error is not an answer IN a session: only a successful tail answer releases a
          // session-switch hold (network.answeredIn); a failed or warming one leaves it to its bound
          _noteAnswered(r)
        }
        return { error: true, retryAfterMs: e?.retryAfterMs ?? null }
      }
      if (ac?.signal.aborted) return { aborted: true }   // a joined request outlived our abort
      // ⭐ (review of #2935, E1) the key was evicted while this was in flight: its answer belongs to that life, never to a
      // new entry it would create (a `since=` delta would land on an EMPTY entry as "answered"). Dropped; the next
      // chart or warm of the key asks again, on its own life.
      if (!registry.has(r.key)) return { aborted: true, evicted: true }
      // (F1) a split-off key's full read answered: cleared BEFORE its rows land, so the wake they cause reads it settled.
      // ⛔ ONLY that read (review of #2989): the edge fallback's side cover, or any other tail, settling while it is still
      // queued is a shallow answer, and clearing on it read the depth done before the full depth landed
      if (fullRead) { r.fullDue = false; r.fullFailed = false }
      if (json?.error && !json.no_data && quiet()) { fullFailed(); return { error: true, warmShed: true, retryAfterSec: json.retry_after ?? null } }
      const out = await onJson(json)
      // ⭐ (review of #2947, M1) a WINDOW the server is still fetching answers with the rows it holds, `filling: true` and
      // Retry-After 3 (bars_fetch `to-filling`): this life is answered, but its rows are not the window yet (`filling`)
      // (2026-12-14) ...and a beside delta left unapplied (`notAnswer`, `_besideDelta`) is no answer of this life at all
      if (kind === 'tail' && !out?.notAnswer) {
        limitRounds.delete(r.key)
        r.awaySince = null
        const was = r.filling || fillRounds.has(r.key)   // (the record may be a new one: a one-shot's is collected)
        r.filling = json?.filling === true
        // ⛔ (2026-11-30, BCSF D -> 1m: a kept copy 2 minutes behind painted on a press) WHEN the tail last answered, not only
        // whether: a kept key answered minutes ago still read `answered` and its stale tail painted. A later answer of this
        // life wakes the answered watchers too (a press holding on it reads the new time: useBarSnapshotBars).
        const again = r.answered
        r.answeredAt = steady()   // (an age, never a time: read as one through `answeredTime`)
        if (!r.key.includes('@to=')) {
          plainAnsweredAt.delete(r.key)
          plainAnsweredAt.set(r.key, r.answeredAt)
          if (plainAnsweredAt.size > 1000) plainAnsweredAt.delete(plainAnsweredAt.keys().next().value)
        }
        _noteSessionAnswered(r, url)
        _noteAnswered(r)
        if (again && keys.get(r.key) === r) for (const cb of [...(answerSubs.get(r.key) || [])]) { try { cb() } catch { /* ignore */ } }
        if (r.filling && (!rec.warm || r.refs > 0)) _armFillRetry(r.key)
        else if (!r.filling) fillRounds.delete(r.key)
        // ⭐ (review of #2947, N1) the window's COMPLETE answer after a filling one: the handoff's watcher re-reads
        // heldRows(answered) now (the entry's own change fired while `filling` still said true)
        if (was && !r.filling) for (const cb of [...(answerSubs.get(r.key) || [])]) { try { cb() } catch { /* ignore */ } }
      }
      return out
    })()
    rec.promise = promise
    // `side`: the edge fallback's cover tail, sent beside the request holding the slot (see _armEdgeFallback)
    if (side) r.side = rec
    else r.inflight = rec
    // (2026-12-01) a shown key's own first request: hedged past SHOWN_HEDGE_MS (above)
    if (kind === 'tail' && !fetchFn && !side && !rec.warm && r.refs > 0 && !r.answered) {
      rec.hedgeT = setTimer(() => {
        rec.hedgeT = null
        if (r.inflight !== rec || r.side || !(r.refs > 0) || keys.get(r.key) !== r) return
        _tailJob(r, priority, { warm: false, side: true })
      }, SHOWN_HEDGE_MS)
    }
    // (STALE_ASK_MS, above) a chart's request still out HUNG_ASK_MS later, and again as long as it stays out
    if (lineGuard && kind === 'tail' && !fetchFn && !side && r.refs > 0) {
      const look = () => { rec.hungT = setTimer(() => { if (r.inflight === rec) { _askBeside(r); look() } }, HUNG_ASK_MS) }
      look()
    }
    promise.finally(() => {
      if (rec.hungT != null) clearTimer(rec.hungT)
      if (rec.hedgeT != null) { clearTimer(rec.hedgeT); rec.hedgeT = null }
      if (r.inflight?.promise === promise) r.inflight = null
      if (r.side?.promise === promise) r.side = null
      if (r.back?.promise === promise) r.back = null
      _drain(r)
    })
    // (2026-12-08, diagnostics) a tail that ended without reaching the store (the answered / refused / failed ends are
    // noted where they happen)
    if (kind === 'tail') {
      promise.then((res) => {
        if (res?.aborted) _noteEnd(r.key, res.timedOut ? 'timed-out' : res.evicted ? 'evicted' : 'aborted')
        else if (res?.warmShed || res?.limited) _noteEnd(r.key, res.away ? 'away' : res.limited ? 'limited' : 'warm-shed')
      }, () => _noteEnd(r.key, 'threw'))
    }
    return promise
  }

  /** How `key`'s last tail request ended (diagnostics only: prefetch.prepareErrorWhy; `tailEnds`). */
  function _noteEnd(key, why) {
    tailEnds.delete(key)
    tailEnds.set(key, why)
    if (tailEnds.size > TAIL_ENDS_MAX) tailEnds.delete(tailEnds.keys().next().value)
  }

  /** (STALE_ASK_MS, above) A chart's request is out and old: ask again beside it. Did it? */
  function _askBeside(r) {
    const old = r.inflight
    if (old?.kind !== 'tail' || old.viaLake || !(r.refs > 0) || isHidden() || steady() - old.sentAt < STALE_ASK_MS) return false
    const prev = r.side
    if (prev) {
      if (steady() - prev.sentAt < (prev.again ? HUNG_ASK_MS : STALE_ASK_MS)) return false
      r.side = null                                    // the hedge goes on, and its answer lands if it comes
      if (prev.again) prev.ac?.abort()
    }
    const asked = _tailJob(r, _rankNow(r), { side: true, fullRead: old.fullRead })   // (a full read stays one: `fullDue`)
    const rec = r.side
    rec.again = true
    asked.then((res) => {
      if (!res || res.aborted || res.error || r.inflight !== old || keys.get(r.key) !== r) return
      r.inflight = null
      old.ac?.abort()                                  // (its loop ends with it: this answer's goes on)
      const ms = _nextDelay(r, res)
      if (r.refs > 0 && Number.isFinite(ms)) _schedule(r, ms)
      _drain(r)
    })
    old.promise.then((res) => { if (res && !res.aborted && !res.error && r.side === rec) rec.ac?.abort() })
    return true
  }

  /** Run the next queued job once the slot is free. */
  function _drain(r) {
    if (r.inflight || !r.queue.length) return
    // (one scroll-back per key: while one runs beside the slot, `back`, only a tail takes it)
    const at = r.back ? r.queue.findIndex((j) => j.tail) : 0
    if (at < 0) return
    const job = r.queue.splice(at, 1)[0]
    job.started = job.run()
    job.started.then(job.resolve, job.resolve)
  }

  /** A tail request for `r` — joins the one in flight; queued (its `.job`) behind a scroll-back. */
  function _queueTail(r, priority, opts) {
    const job = { run: () => (opts?.ifDue && !api.deepPending(r.key) ? Promise.resolve().then(() => { _drain(r); return { ok: true, notDue: true } }) : _tailJob(r, priority, opts)), resolve: null, started: null, waiters: 1, tail: opts || {} }
    _flushIdle(r)   // a background window waiting for idle lands before the tail, in order
    const out = new Promise((resolve) => { job.resolve = resolve; r.queue.push(job) })
    out.job = job
    return out
  }

  /**
   * ⛔⛔ (2026-12-09, the rig: LPSV's 60m request left the page 16.6 s after its switch) A CHART'S OWN READ NEVER WAITS
   * BEHIND A SCROLL-BACK OF ITS KEY. A key sends one request at a time, and the one out was older history: a neighbour's or
   * a hidden layer's window, waiting in the lane behind two slots and the 503 backoff (up to 30 s), or a cold name's window
   * the server was still fetching. The chart's newest rows queued behind it: unsent, so never hedged, with no deadline.
   * The scroll-back moves aside (`r.back`) and goes on; the tail takes the slot, with everything a chart's own request has.
   * The same two requests as before, at once instead of in turn. They never touch the same rows: a window only PREPENDS
   * rows older than the oldest held (reducer applyScrollBack), and only where it still meets it (_joinServerWindow).
   * A tail already queued behind the scroll-back (a warm's) is THIS request: its callers get this answer, never a second read.
   */
  function _takeSlot(r, priority, opts) {
    r.back = r.inflight
    r.inflight = null
    const jobs = r.queue.filter((j) => j.tail)
    for (const j of jobs) r.queue.splice(r.queue.indexOf(j), 1)
    const any = (k) => !!opts[k] || jobs.some((j) => j.tail[k])
    const out = _tailJob(r, priority, { warm: false, front: any('front'), full: any('full'), fullRead: any('fullRead') })
    for (const j of jobs) { j.started = out; out.then(j.resolve, j.resolve) }
    return out
  }

  /** A key whose subscribers now ask at a better rank, or are shown again, while its tail still WAITS (in the lane at a
   *  worse rank, held by the 503 backoff, or queued behind a scroll-back): the waiting tail takes that rank now. */
  function _raiseWaiting(r) {
    const inf = r.inflight
    const worse = inf?.kind === 'tail' && _best(inf.priority, r.priority) !== inf.priority
    const queued = inf?.kind === 'scroll' && r.priority === 'visible' && !r.idleLand && r.queue.some((j) => j.tail)
    if (worse || queued) Promise.resolve(_tail(r)).catch(() => {})
  }

  /** ⛔ (2026-11-30) A chart joining a PREFETCH still in flight: it waits PRESS_JOIN_DEADLINE_MS at most, then its own
   *  non-warm request goes out beside it (the key's side slot); whichever settles first answers the caller. One own
   *  request per waiting period, shared by every joiner; once settled the next ask starts a new period. */
  function _pressJoin(r, inf, priority, opts, wait = inf.promise, job = null) {
    if (inf.own) return inf.own
    const own = new Promise((resolve) => {
      let done = false
      let t = null
      const finish = (v) => {
        if (done) return
        done = true
        if (t != null) { clearTimer(t); t = null }
        if (inf.own === own) inf.own = null
        resolve(v)
      }
      let went = false
      const goOwn = () => {
        if (t != null) { clearTimer(t); t = null }
        if (done || went) return
        went = true
        // ⛔ a prefetch out longer than PREFETCH_TIMEOUT_MS when a chart needs its key is given up (aborted, marked timed
        // out): the chart's request takes the key's slot instead of riding beside a request that may never answer. (Not
        // a timer of its own: a bulk warm can wait in the lane that long, and is no hang.)
        if (r.inflight === inf && inf.prefetch && finite(inf.sentAt) && steady() - inf.sentAt >= PREFETCH_TIMEOUT_MS) {
          inf.timedOut = true
          try { inf.ac?.abort() } catch { /* gone */ }
          r.inflight = null
        }
        // the slot is free (the prefetch settled without an answer for the chart): the chart's own tail takes it
        // a queued follow-up that has not started is replaced by this request (never both)
        if (job && !job.started) { const at = r.queue.indexOf(job); if (at >= 0) { r.queue.splice(at, 1); try { job.resolve?.({ aborted: true }) } catch { /* its waiters ride this one */ } } }
        const mine = r.inflight && r.inflight !== inf
          ? r.inflight.promise
          : (r.inflight === inf ? (r.side ? r.side.promise : _tailJob(r, priority, { ...opts, warm: false, side: true })) : _tailJob(r, priority, { ...opts, warm: false }))
        Promise.resolve(mine).then(finish, finish)
      }
      // a shed warm, a timed-out or aborted prefetch is no answer for the chart: its own request at once
      wait.then((v) => { if (v?.warmShed || v?.aborted) goOwn(); else finish(v) }, () => goOwn())
      t = setTimer(() => { t = null; goOwn() }, PRESS_JOIN_DEADLINE_MS)
    })
    inf.own = own
    return own
  }

  /**
   * ⭐⭐ (2026-12-14, the live pre-market sweep: the slow switches' prepares sat on a FULL page, ALAB 60m 3,450 ms, CCL 1,911, ROP
   * 1,963, BABA 1,314, while `since=` tails answered in 73 ms p50 / 138 p95) A `since=` ASK NEVER RIDES A FULL READ IT DOES NOT
   * NEED. The key has one slot, and an ask finding a tail in flight joins it: a full page asked while the entry held nothing
   * (a warm of a cold key; the switch's own ask sent before its saved copy's read landed, prefetch HYDRATE_WAIT_MS) was then
   * what the switch waited for, a 1-3 s cold server read, with a held copy a `since=` delta tops up in one round trip. An
   * ask that names `beside` (the switch's own: prefetch.prepareForDisplay / _askOwn) goes out BESIDE such a full read, in
   * the key's side slot, when the entry now takes a delta (`deltaStartFor`, within its budget) and is not a short copy a
   * chart shows (FIX E: `_copyShort`); it rides a `since=` already beside it. The full read goes on: its rows land after,
   * as any later answer of the same history does. Anything else joins the slot exactly as before.
   * ⛔ A delta the entry would refuse (another history: reducer `besideDeltaFits`) is NOT applied: it would void the full
   * read in flight (a generation bump) and cost a second one. Its caller then waits for that full read, as before.
   */
  function _besideDelta(r, inf, priority) {
    if (inf.viaLake || _askKindOf(inf) !== 'full') return null
    const orFull = (res) => (res?.notAnswer ? inf.promise : res)
    if (r.side) return _askKindOf(r.side) === 'since' ? r.side.promise.then(orFull) : null
    const p = parseKey(r.key)
    if (!p || !isIntradayTf(p.tf) || p.window) return null
    const s = registry.getSnapshot(r.key)
    const session = _session(r)
    const from = deltaStartFor(s, p, livePairKeys.has(r.key) ? PAIR_MUTABLE_WINDOW_S : MUTABLE_WINDOW_S)
    const bars = barsCountFor(r.key, { depth: Math.max(r.depth, s.depthFloor || 0), session, cover: r.cover })
    if (from == null || !deltaWithinBudget(p.tf, from, now(), bars)) return null
    if (r.refs > 0 && _copyShort(r, s, p, session)) return null
    return _tailJob(r, priority, { warm: false, side: true, besideJob: true }).then(orFull)
  }

  function _tail(r, priority = r.priority, opts = {}) {
    const inf = r.inflight
    if (opts.beside && inf?.kind === 'tail' && !opts.warm) {
      const beside = _besideDelta(r, inf, priority)
      if (beside) return beside
    }
    // (2026-11-30) a chart's ask (a subscriber's, not a warm) that finds only a prefetch in flight: a deadline, then its own
    // (a lake read keeps its own race, below: a joiner makes its origin fallback non-warm and starts it)
    if (inf?.kind === 'tail' && inf.prefetch && !inf.viaLake && !opts.warm && r.refs > 0 && !inf.warm) {
      const best = _best(inf.priority, priority)
      if (best !== inf.priority) {
        inf.priority = best
        try { promote?.(inf.url, best) } catch { /* best-effort */ }
      }
      return _pressJoin(r, inf, priority, opts)
    }
    if (inf?.kind === 'tail') {
      const best = _best(inf.priority, priority)
      // (review of #2986, F1) a window still reading the lake: a non-warm joiner makes its origin fallback non-warm
      if (inf.viaLake && !inf.sent && !opts.warm) { inf.wantPlain = true; _lakeRaise(); try { inf.onJoin?.() } catch { /* the read's */ } }
      // ⛔ A NON-WARM CALLER NEVER RIDES A `&warm=1` REQUEST (#1118 finding 4): the server may
      // shed a warm, and the chart would get 'warming' for its own data.
      if (inf.warm && !opts.warm) {
        const plain = inf.url.replace(/&warm=1(?=&|$)/, '')
        let moved = 0
        try { moved = promote?.(inf.url, best, { to: plain }) || 0 } catch { moved = 0 }
        if (moved) {
          // Still queued in the lane: it now IS the caller's non-warm request.
          inf.url = plain; inf.warm = false; inf.priority = best
          return inf.promise
        }
        // Already on the network: one non-warm tail right behind it (shared by every non-warm
        // joiner); the warm's answer, if it comes, merges first.
        if (inf.followUp && r.queue.includes(inf.followUp.job)) { inf.followUp.job.waiters++; return inf.prefetch && r.refs > 0 ? _pressJoin(r, inf, priority, opts, inf.followUp, inf.followUp.job) : inf.followUp }
        inf.followUp = _queueTail(r, priority, { ...opts, warm: false })
        // (2026-11-30) a chart's follow-up queued behind a PREFETCHING warm already on the network: the same deadline
        return inf.prefetch && r.refs > 0 ? _pressJoin(r, inf, priority, opts, inf.followUp, inf.followUp.job) : inf.followUp
      }
      // Joining a request still WAITING in the lane at a worse rank (a warm, then the chart
      // mounts): it is raised to the joiner's rank — the chart never waits behind the herd.
      if (best !== inf.priority) {
        inf.priority = best
        try { promote?.(inf.url, best) } catch { /* the lane is best-effort here */ }
      }
      return inf.promise
    }
    if (inf) {
      // a chart's own read (the `visible` rank, never a warm): at once, beside the scroll-back (`_takeSlot`). A window whose
      // rows are already here, waiting for idle, lands first instead (`_queueTail` flushes it: no request to wait for).
      if (priority === 'visible' && !opts.warm && !r.idleLand && !r.back) {
        // (the edge fallback's cover tail is already out beside it: that IS this key's newest rows)
        if (r.side) return r.side.promise
        return _takeSlot(r, priority, opts)
      }
      return _queueTail(r, priority, opts)
    }
    return _tailJob(r, priority, opts)
  }

  // ── the loop ──────────────────────────────────────────────────────────────
  function _schedule(r, ms) {
    if (r.timer != null) clearTimer(r.timer)
    r.dueAt = steady() + Math.max(0, ms)
    r.timer = setTimer(() => { r.timer = null; _tick(r) }, Math.max(0, ms))
  }

  async function _tick(r) {
    if (r.refs <= 0 || keys.get(r.key) !== r) return
    if (isHidden()) { r.paused = true; return }
    r.tickAt = steady()
    const res = await _tail(r)
    if (r.refs <= 0 || keys.get(r.key) !== r) return
    // (2026-11-30) a timed-out prefetch is no answer: asked again at once (its slot is free now)
    if (res?.aborted && res.timedOut) { _schedule(r, 0); return }
    if (res?.aborted) return
    const ms = _nextDelay(r, res)
    // ⛔ (2026-12-30) AN ASK PLANNED WHILE THIS ANSWER WAS ON ITS WAY STANDS. A chart asks a second time ~1 s after the first because
    // its stream opened (`kick`); since the stream opens within ~0.1 s of the press (#6811) that is often before the first answer,
    // which planned the next poll over it: a candle read before its last minute was stored then stayed short for 30 s.
    const planned = r.timer != null && !res?.error && !res?.noData ? Math.max(0, r.dueAt - steady()) : Infinity
    if (Number.isFinite(ms)) _schedule(r, Math.min(ms, planned))   // a windowed (replay) key is read once
  }

  // ── (2026-12-28) A COIN IS READ THE MOMENT ITS PRICE CHANGES (lib/coinPush). Only a key a shown chart reads at the live
  // pace: one that is waiting out an error, or that only hidden layers hold, keeps its own delay. ──
  function _pushed(r) {
    if (!r.livePaced || r.refs <= 0 || _hiddenOnly(r) || isHidden()) return
    if (r.timer == null) { r.pushedMeanwhile = true; return }   // an answer is on its way: once more right behind it
    _schedule(r, PUSH_MIN_GAP_MS - (steady() - (r.tickAt ?? -Infinity)))
  }
  const _livePace = (r, sym, live) => {
    r.livePaced = true
    if (r.pushedMeanwhile) { r.pushedMeanwhile = false; return Math.max(0, PUSH_MIN_GAP_MS - (steady() - r.tickAt)) }
    return push.live(sym) ? Math.max(live, PUSH_BACKSTOP_MS) : onBeat(live, now())
  }

  function _nextDelay(r, res) {
    r.livePaced = false
    const s = registry.getSnapshot(r.key)
    const p = parseKey(r.key)
    if (res?.noData) return NO_DATA_POLL_MS
    if (res?.away) return AWAY_RETRY_MS * (0.75 + Math.random() / 2)   // (at random: a whole release's charts never ask in one moment)
    if (res?.error) {
      r.errors++
      const backoff = Math.min(ERROR_RETRY_MAX_MS, ERROR_RETRY_MS * 2 ** Math.min(r.errors - 1, 8))
      const ra = finite(res.retryAfterMs) ? res.retryAfterMs : (Number(res.retryAfterSec) > 0 ? Number(res.retryAfterSec) * 1000 : 0)
      return Math.max(backoff, Math.min(ra, ERROR_RETRY_MAX_MS))
    }
    r.errors = 0
    // A delta that found a new history needs the full read NOW (bounded: needsFull clears on it). ...and so does an answer
    // dropped because a scroll-back beside it found one first (`stale`: that window's landing moved the entry's life on).
    if ((res?.delta || res?.stale) && s.needsFull) return 0
    // a windowed (replay / at-a-date) key is read ONCE, whole (a `filling` answer is asked again by `_armFillRetry`)
    // ⭐ (2026-12-05) A CRYPTO PAIR'S DAY BAR FOLLOWS ITS SERVER'S LIVE CADENCE. A pair's D/W/M answer carries
    // `live_poll_ms` while its forming bar is fed by the live price (api/crypto_bars.py `_live_fields`); without this the
    // pair's day candle moved once every 5 min (the cadence lived only in the legacy hook, `_pairDailyLive`). Only a
    // pair-shaped symbol may follow it: a stock's daily cadence never moves, whatever an answer carries.
    if (!isIntradayTf(p.tf) || p.window) {
      if (p.window) return Infinity
      const live = pairCandidate(p.sym) && livePollOf(res?.livePollMs)
      return live ? _livePace(r, p.sym, live) : dailyPollMs      // (2026-12-06) on the shared beat: see `onBeat`
    }
    const tailT = s.developing ? s.developing.t : (s.bars.length ? s.bars[s.bars.length - 1].t : null)
    const spent0 = _exhausted(r)
    const livePollMs = res?.livePollMs ?? null
    const ms = nextTailPollMs(r.pollSt, r.key, { tailT, tf: p.tf, tailStatus: s.tailStatus, retryAfterSec: res?.retryAfterSec ?? null, livePollMs })
    _noteBudget(r.key, spent0, _exhausted(r))
    const floor = intradayDedupMs({ tailClass: tailT ? classifyIntradayTail(tailT, p.tf, serverNow()) : null, tailStatus: s.tailStatus, livePollMs })
    const out = Math.max(ms, Math.min(floor, INTRADAY_POLL_MS))
    // ⭐ (2026-12-08) A KEY ONLY HIDDEN LAYERS HOLD DOES NOT TICK LIVE. The double buffer keeps a hidden chart at the
    // habitual next timeframe; it followed the server's live cadence (`live_poll_ms`, ~2 s on breadth), so every breadth
    // chart polled two timeframes at the live pace (12-08 audit: tf1+tf5, tf30+tf60). Hidden, it keeps the ordinary
    // cadence; the moment it is shown it asks at once (`setHidden(false)`), so a switch still lands on a current tail.
    if (_hiddenOnly(r) && out < INTRADAY_POLL_MS) { r.hiddenSlowed = true; return INTRADAY_POLL_MS }
    r.hiddenSlowed = false
    // (2026-12-06) a live pair asks on the shared beat, so its other panes and its header move in the same instant
    const live = pairCandidate(p.sym) && livePollOf(livePollMs)
    return live && out === live ? _livePace(r, p.sym, live) : out
  }

  const offVisible = onVisible(() => {
    for (const r of keys.values()) if (r.paused && r.refs > 0) { r.paused = false; _schedule(r, 0) }
    // (review of #3050) a partial retry that came due while hidden asks now
    for (const r of keys.values()) if (r.partialPaused) { r.partialPaused = false; if (_heldNow(r)) { r.queue.push({ run: () => _historyJob(r), resolve: () => {} }); _drain(r) } else _forgetPartial(r) }
  })

  const _gc = (r) => { if (r.refs <= 0 && !r.inflight && !r.side && !r.back && !r.queue.length && keys.get(r.key) === r) { _keepAnswered(r); keys.delete(r.key) } }

  // ── (2026-12-01) THE DEPTH OF A KEY ONLY HIDDEN PANES SHOW: owed until one is shown, or the page is quiet (one window) ──
  const _hiddenOnly = (r) => r.refs > 0 && (r.hiddenRefs || 0) >= r.refs
  // (the list's deep reads yield) a shown chart whose first answer is still out
  const _shownFirstOut = () => { for (const r of keys.values()) if (r.refs > 0 && !r.answered && !_hiddenOnly(r)) return true; return false }
  const firstAnswerWaiters = new Set()
  const _tellFirstAnswer = () => { if (!firstAnswerWaiters.size || _shownFirstOut()) return; for (const cb of [...firstAnswerWaiters]) { try { cb() } catch { /* ignore */ } } }
  /** Resolves when no shown chart's first answer is out, or after `ms`. */
  function _afterShownFirst(ms) {
    if (!_shownFirstOut()) return Promise.resolve()
    return new Promise((resolve) => {
      let t = null
      const done = () => { firstAnswerWaiters.delete(done); if (t != null) clearTimer(t); t = null; resolve() }
      firstAnswerWaiters.add(done)
      t = setTimer(done, Math.max(0, ms))
    })
  }
  function _owe(r, what) {
    if (!r.owed) r.owed = new Set()
    r.owed.add(what)
    _scheduleQuietDepth(r)
  }
  // a subscriber was shown: everything the key owes, the way a shown chart gets it
  function _payOwed(r) {
    if (!r.owed || !r.owed.size || keys.get(r.key) !== r) return
    const owed = r.owed
    r.owed = null
    if (r.quietDepth) { try { r.quietDepth() } catch { /* gone */ } r.quietDepth = null }
    // (SHOWN_DEPTH_QUIET_MS) the flip's show is a press: the depth waits until presses are quiet, as a shown key's does
    // (2026-12-04) ...the lake's prime too: it downloads the same whole depth, and a member passing through never reads it
    if (owed.has('prime')) _deferShown(r, 'prime')
    if (owed.has('lake')) _deferShown(r, 'lake')
    if (owed.has('depth')) _deferShown(r, 'depth')
    if (owed.has('unasked')) _deferShown(r, 'unasked')
  }
  // ── (SHOWN_DEPTH_QUIET_MS) a shown key's depth, once the page has been free of presses that long, then in idle time ──
  // ⭐ (2026-12-04, production: ~80-95 /api/hist requests a click on a 5m + 60m board, for symbols the member had left)
  // WHAT IT STARTS IS THE KEY'S OWN, ENDED WHEN THE LAST CHART LEAVES THE KEY (`_leaveSignal`, aborted in `stop`): the
  // pieces still out are aborted, a decode still queued is dropped and a join not yet landed is not applied (lakeSeed
  // `own`), unless another caller that must not lose the load has joined it (lakeSeed `strong`).
  function _payShown(r, what) {
    // the stretch between a saved copy and the first answer (`_unasked`): the key's next poll, sent now, starts there
    if (what.has('unasked')) { r.unaskedDue = true; _schedule(r, 0) }
    const signal = _leaveSignal(r)
    const seed = () => api.lakeSeed(r.key, signal ? { signal, own: true } : undefined)
    if (what.has('prime') && history?.prime && _lakeCarries(r)) { try { if (signal) history.prime(r.key, { signal }); else history.prime(r.key) } catch { /* a warm only */ } }
    if (what.has('lake')) { try { seed().catch(() => false) } catch { /* a join only */ } }
    if (what.has('depth') && history && _lakeCarries(r) && registry.getSnapshot(r.key).bars.length) {
      const window = () => api.scrollBack(r.key, { priority: 'background' }).catch(() => {})
      if (lakeSettled.has(r.key) && api.lakePending(r.key)) {   // a load left it deeper than it is now
        Promise.resolve().then(seed).catch(() => false).then((joined) => { if (!joined) return window() })
      } else window()
    }
  }
  /** The signal of `r`'s subscribed life: aborted when its last subscriber leaves (`stop`). Null where the platform has
   *  no AbortController. */
  /** Is `key` on a chart the member can see now? */
  function _onScreen(key) { const r = keys.get(key); return !!r && r.refs > 0 && !_hiddenOnly(r) }
  /**
   * ⭐⭐ (2026-12-31, the extended 1h chart of a busy ticker opened again the same day: 1 to 4 s) IS `s` A SAVED COPY THE SERVER REFUSED,
   * AND NOBODY SEES IT? One rise of the ticker's history_rev since the copy was saved refuses it whole (reducer applyRest:
   * 'restored_seal'), and any visit that reads old bars can raise it. It was then read again as deep as it had been (4,000 - 7,000 bars,
   * 0.7 - 2.3 s), and the answer waited for its older rows as well (`_stageDeep`), so that nothing vanishes from a chart on
   * screen. With no chart on screen nothing can: it is asked a first visit's bars (the view's own cover, where one is known), and the
   * answer takes the copy's place at once.
   * ⛔ NOTHING OF THE REFUSED COPY STAYS, but the rows the server itself says did not change (reducer keepsHeldBelow). The older rows
   * follow in front of the oldest one held: from the lake as soon as the answer stands, else as on a first visit (`_noteAnswered`: owed
   * while hidden, paid once shown and quiet).
   * ⛔ A chart on screen keeps the whole rule. It is asked again when the answer lands: a chart shown meanwhile never shrinks. So does a copy
   * the server has answered on this page (a staged rise backs off on it, reducer `stagedRise`). And so does every copy of
   * a timeframe the page shows zoomed out (paintLog pageViewNeed): a first visit's bars do not fill that view, the copy's depth was asked
   * right after them, and the picture came later than before.
   */
  const _refusedUnseen = (r, s, p) => !!s?.needsFull && s.invalidatedFor === 'restored_seal' && isIntradayTf(p?.tf) && !p.window
    && s.bars.length > 0 && !_onScreen(r.key) && pressRefusedCopyOn() && pageViewNeed(p.tf) <= COVER_ROWS
  /** Whose the lake pieces of `key` are, when no chart waits on them: a shown chart's depth, or a row's around it. */
  const _lakeRank = (key) => (_onScreen(key) ? 1 : 2)
  /** A chart began to wait: the pieces it wants that wait their turn go now (historyLake/lane.js). */
  const _lakeRaise = () => { try { history?.raise?.() } catch { /* the lane's own turn */ } }
  function _leaveSignal(r) {
    if (typeof AbortController !== 'function') return null
    if (!r.leaveCtl) r.leaveCtl = new AbortController()
    return r.leaveCtl.signal
  }
  /** Where the request for the stretch nobody asked for starts (reducer `unaskedFrom`), or null: none, or too long ago. */
  const _unasked = (s) => { const t = unaskedFrom(s); return t != null && now() / 1000 - t <= UNASKED_MAX_S ? t : null }
  function _deferShown(r, what) {
    if (!r.shownOwed) r.shownOwed = new Set()
    r.shownOwed.add(what)
    if (r.shownDepth) return
    let h = null
    let cancelIdle = null
    const quietSince = () => Math.max(lastPress(), lastInput())
    const go = () => {
      h = null
      if (keys.get(r.key) !== r || !(r.refs > 0) || !r.shownOwed?.size) { r.shownDepth = null; r.shownOwed = null; return }
      // every subscriber went hidden meanwhile: the depth is owed the hidden way (paid on the next show)
      if (_hiddenOnly(r)) { const w = r.shownOwed; r.shownOwed = null; r.shownDepth = null; for (const x of w) _owe(r, x); return }
      const quietFor = sincePress(quietSince())
      if (quietFor < SHOWN_DEPTH_QUIET_MS) { h = setTimer(go, SHOWN_DEPTH_QUIET_MS - quietFor); return }
      cancelIdle = idle(() => {
        cancelIdle = null
        // a press came while idle time was awaited: wait for quiet again
        if (sincePress(quietSince()) < SHOWN_DEPTH_QUIET_MS) { go(); return }
        const w = r.shownOwed
        r.shownOwed = null
        r.shownDepth = null
        if (keys.get(r.key) !== r || !(r.refs > 0) || !w) return
        _payShown(r, w)
      })
    }
    r.shownDepth = () => { if (h != null) clearTimer(h); h = null; if (cancelIdle) cancelIdle(); cancelIdle = null; r.shownDepth = null; r.shownOwed = null }
    go()
  }
  // while no subscriber is shown: once the page has been quiet HIDDEN_DEPTH_QUIET_MS and then idle, ONE older window
  function _scheduleQuietDepth(r) {
    if (r.quietDepth || !(r.owed?.has('depth') || r.owed?.has('lake'))) return
    let cancelIdle = null
    let h = null
    const arm = (ms) => { h = setTimer(go, ms) }
    const go = () => {
      h = null
      if (keys.get(r.key) !== r || !r.owed || !_hiddenOnly(r)) { r.quietDepth = null; return }
      const quietFor = sincePress(lastInput())
      if (quietFor < HIDDEN_DEPTH_QUIET_MS) { arm(HIDDEN_DEPTH_QUIET_MS - quietFor); return }
      cancelIdle = idle(() => {
        cancelIdle = null
        r.quietDepth = null
        if (keys.get(r.key) !== r || !r.owed || !_hiddenOnly(r)) return
        r.owed.delete('depth')
        r.owed.delete('lake')
        // the byte cap: one older window (the chart's own scroll-back size), never the lake's whole depth
        if (history && _lakeCarries(r) && registry.getSnapshot(r.key).bars.length) api.scrollBack(r.key, { priority: 'background' }).catch(() => {})
      })
    }
    arm(HIDDEN_DEPTH_QUIET_MS)
    r.quietDepth = () => { if (h != null) clearTimer(h); h = null; if (cancelIdle) cancelIdle(); cancelIdle = null }
  }

  /** (lib/leftWork.js) `signal` is one of the callers `load` (lakeSeed's `typedLoad`) runs for: it is given up when the last of them has
   *  left, never while a caller that must not lose it has joined (`strong`). Before, the first caller to leave ended it for all. */
  function _alsoAsks(load, signal) {
    if (load.askers.has(signal)) return
    load.askers.add(signal)
    signal.addEventListener?.('abort', () => {
      load.askers.delete(signal)
      if (load.strong || load.askers.size) return
      load.ctl.abort()
      try { load.wake?.() } catch { /* the gate's own timer still runs */ }
    }, { once: true })
  }

  const api = {
    /** (review of #2938, T1) the slow history answers of this page (diagnostics; the rig reads it). */
    slowHistory: () => slowHistory.slice(),
    /** Start (refcount) the loop for `key`. First start requests immediately. */
    // `drawn` (2026-12-26): the drawn rows the asking view needs (coverRows windowDrawnRows), on a dated window: `_trimWindow`
    start(key, { session = 'rth', priority = 'visible', depth = 0, hidden = false, drawn = 0 } = {}) {
      const r = _rec(key)
      r.refs++
      // (hidden-only depth) this ref's visibility; a shown ref pays any depth the key owes (below)
      let hid = !!hidden
      if (hid) r.hiddenRefs = (r.hiddenRefs || 0) + 1
      _partialPoke(key)
      // (review of #3187) a session this key had no subscriber in is not answered until a request in it settles again:
      // an answer from an earlier stretch in that session proves nothing about now
      if (!r.sessions.get(session)) r.answeredIn?.delete(session)
      r.sessions.set(session, (r.sessions.get(session) || 0) + 1)
      r.priority = _best(r.priority, priority)
      r.depth = Math.max(r.depth, depth || 0)
      _noteDrawn(r, depth, drawn)
      // ⛔ (review of #6571, F3) A VIEW THAT DRAWS MORE THAN A TRIMMED LANDING KEPT IS READ AGAIN. A window key is read once
      // (`_nextDelay`), so a second, wider view (another pane, a study added: windowLookback) joining a key that landed
      // trimmed for a narrower one held the narrower rows for good. Read now (the landing trims at the raised `r.drawn`, or
      // lands whole), unless a read is already on its way (it lands at the raised `r.drawn` too).
      // ⛔ (R2-1) ...and first, the whole answer kept for it, landed now (`_landWhole`): nothing to read
      if (_windowShort(key, drawn) && !_landWhole(key) && r.refs > 1 && !r.inflight && r.timer == null) _schedule(r, 0)
      if (r.refs === 1) {
        const coin = parseKey(key).window ? null : pairCandidate(parseKey(key).sym)
        if (coin) r.offPush = push.on(coin, () => _pushed(r))
        _onHold(key)
        // ⚡ (2026-12-28, `_windowJustRead`) the date box read this very window a moment ago: that answer is this chart's
        const read = parseKey(key).window ? _windowJustRead(r, session, drawn) : null
        if (read) {
          r.answeredAt = read.at
          if (!r.answeredIn) r.answeredIn = new Set()
          r.answeredIn.add(session)
          Promise.resolve().then(() => { if (r.refs > 0) _noteAnswered(r) })   // (its watchers subscribe in this same task)
        } else _schedule(r, 0)
        // the lake's first window, fetched IN PARALLEL with this first request (historyFeed `prime`); a hidden-only key owes it
        // ⭐ (2026-12-04) ...ONLY FOR A KEY WITH NO ROWS, whose first paint may come from the lake (index._start asks that
        // load `awaited` beside this). A shown key that already paints rows downloads the lake's whole depth for
        // scroll-back only (20,000 - 50,000 bars: up to 24 pieces on 60m), so its prime waits with the rest of its depth
        // (`_deferShown`: SHOWN_DEPTH_QUIET_MS free of presses, then idle) and is never asked for a symbol the member
        // passes through (`stop` cancels the wait).
        if (history?.prime && _lakeCarries(r)) {
          if (_hiddenOnly(r)) _owe(r, 'prime')
          else if (registry.peek(key)?.bars?.length) _deferShown(r, 'prime')
          else {
            // (2026-12-10) ...ended when the last chart leaves the key (`_leaveSignal`), as the rest of its depth is
            const signal = _leaveSignal(r)
            // ...and wanted while the chart has nothing to show: its first paint may be the newest of these
            const wanted = () => _onScreen(key) && !registry.peek(key)?.bars?.length
            try { history.prime(key, { ...(signal ? { signal } : {}), wanted }) } catch { /* a warm only */ }
          }
        }
      } else {
        if (!hid) _payOwed(r)
        _raiseWaiting(r)
      }
      let done = false
      const stop = () => {
        if (done) return
        done = true
        if (hid) { r.hiddenRefs = Math.max(0, (r.hiddenRefs || 0) - 1); hid = false }
        const n = (r.sessions.get(session) || 1) - 1
        if (n > 0) r.sessions.set(session, n); else r.sessions.delete(session)
        api.stop(key)
        // the shown subscriber left: the hidden ones that stay owe nothing new (what was paid stays paid)
      }
      /** This subscriber's layer was shown (false) or hidden (true): a shown one pays the key's owed depth now. */
      stop.setHidden = (next) => {
        if (done || !!next === hid) return
        hid = !!next
        r.hiddenRefs = Math.max(0, (r.hiddenRefs || 0) + (hid ? 1 : -1))
        if (!hid) { _payOwed(r); _raiseWaiting(r) }
        // a key that polled at the hidden pace asks now that it is shown (its own cadence resumes from that answer)
        if (!hid && r.hiddenSlowed && r.refs > 0 && keys.get(key) === r && !r.paused) { r.hiddenSlowed = false; _schedule(r, 0) }
      }
      return stop
    },
    /** Drop one ref; the last one aborts the request in flight (unless a one-shot ask still rides it) and clears the timer. */
    stop(key) {
      const r = keys.get(key)
      if (!r) return
      if (--r.refs > 0) return
      if (r.offPush) { r.offPush(); r.offPush = null }
      if (r.quietDepth) { try { r.quietDepth() } catch { /* gone */ } r.quietDepth = null }
      r.owed = null
      if (r.shownDepth) { try { r.shownDepth() } catch { /* gone */ } }
      // (2026-12-04) ...and the depth reads it had already started (`_payShown`): cancelled, never applied
      if (r.leaveCtl) { try { r.leaveCtl.abort() } catch { /* gone */ } r.leaveCtl = null }
      if (r.timer != null) { clearTimer(r.timer); r.timer = null }
      // ⛔⛔ (2026-12-08, production A/B runs B2/A3: 22 switches reported `outcome=error` while every bars read answered 200)
      // A ONE-SHOT ASK STILL RIDING THE REQUEST KEEPS IT. A row press names its row the hidden layer's next symbol, so the
      // layer subscribes the key and its tail leaves ~45 ms before the click; the switch's prepare (fetchOnce) then joins
      // that request, and the layer leaves the key a moment later (the double buffer refused it: 'shadow-other-row'). The
      // last subscriber's stop ABORTED the request (bars-api logged 499) under the prepare, whose entry still held only
      // the saved copy: it reported 'error', and the chart asked the same rows again after its commit. While a one-shot
      // waits (`once`, the same rule as fetchOnce's own abort), its tail (in flight, beside, or queued) stays; the
      // record is collected when it settles (fetchOnce `_gc`). The subscriber's own work (its timer, its depth reads, a
      // queued scroll-back, a non-tail read in flight) still goes now.
      const riding = r.once > 0
      // (2026-12-10) a history this key's job TOOK from a prime goes back with the job: the switch that asked for it joins
      // it as it lands (`_joinWanted`), never a second request for the same answer
      const h = r.hist
      if (h?.prime && !h.prime.ac?.signal.aborted && !deepPrimes.has(h.url)) deepPrimes.set(h.url, h.prime)
      if (r.inflight && !(riding && r.inflight.kind === 'tail')) { r.inflight.ac?.abort(); r.inflight = null }
      if (r.side && !riding) { r.side.ac?.abort(); r.side = null }
      if (r.back) { r.back.ac?.abort(); r.back = null }
      _dropPartial(r)
      for (const j of r.queue.splice(0)) { if (riding && j.waiters > 0) r.queue.push(j); else j.resolve({ aborted: true }) }
      // (review of #2947, LOW) the last chart left: a window's filling repeat goes with it unless the entry is still pinned
      const f = fillRounds.get(key)
      if (f && !((registry.refs?.(key) ?? 0) > 0)) { if (f.timer != null) clearTimer(f.timer); fillRounds.delete(key) }
      if (riding) { _drain(r); _tellFirstAnswer(); return }
      const spent = _exhausted(r)
      _keepAnswered(r)
      keys.delete(key)
      _tellFirstAnswer()   // a shown chart that left waits no longer
      _noteBudget(key, spent, false)
    },
    setPriority(key, priority) { const r = keys.get(key); if (r) r.priority = priority },
    /** Prime the lake for `key` now (historyFeed `prime`: index + newest pieces into the HTTP cache),
     *  ahead of its open: a typed ticker or a row the pointer rests on. No-op where it does not carry. */
    // ...and a window's (a chart at a past date, PR 1.2's date warm): the pieces its lake read takes (historyFeed `prime`)
    primeLake(key, opts) {
      if (!history?.prime || !(lakeCarriesKey(key) || lakeCarriesWindow(key))) return
      try { if (opts) history.prime(key, opts); else history.prime(key) } catch { /* a warm only */ }
    },
    /** Warm the EDGE's copy of `key`'s whole lake depth (historyFeed `edgeWarm`: index into the page,
     *  pieces HEADed, no body). Resolves the pieces asked; 0 where the lake does not carry. */
    lakeEdgeWarm(key, opts) {
      if (!history?.edgeWarm || !(lakeCarriesKey(key) || lakeCarriesWindow(key))) return Promise.resolve(0)
      try { return Promise.resolve(history.edgeWarm(key, opts)).catch(() => 0) } catch { return Promise.resolve(0) }
    },
    /** Warm the EDGE's copy of the pieces several windows of one series read (historyFeed `edgeWarmWindows`: HEADs, no
     *  body; the date box's draft before its year is whole, chart/dateWarm `ahead`). Only the windows whose read asks the
     *  lake (`lakeCarriesWindow`). Resolves the pieces asked; never rejects. */
    lakeEdgeWarmWindows(windowKeys, opts) {
      if (!history?.edgeWarmWindows) return Promise.resolve(0)
      const carried = (windowKeys || []).filter((k) => lakeCarriesWindow(k))
      if (!carried.length) return Promise.resolve(0)
      try { return Promise.resolve(history.edgeWarmWindows(carried, opts)).catch(() => 0) } catch { return Promise.resolve(0) }
    },
    /**
     * ⭐ LAKE FIRST PAINT (2026-11-17). A chart with nothing saved in this browser waits on the bar
     * server's first answer, and a cold read there can take seconds (FROG 5m: `bars(sqlite)=1523`,
     * first paint 1,326 ms) while the lake pieces holding the same history were ALREADY in the
     * browser (primed while the ticker was typed). So when the key holds nothing and no server answer
     * has landed, its newest lake bars are painted at once as an UNSTAMPED local copy (LAKE_HIT):
     * provisional / context, never persisted, and the server's full answer keeps those rows only where
     * their overlap with its own rows proves the same basis (reducer applyRest), discarding them
     * otherwise, so a lake that ends early can never be joined across a hole. A lake hit that arrives
     * after the answer only adds deeper rows on a proven overlap (applyLocal). Resolves true when painted.
     */
    /** Is `sym` in the lake (its index exists)? False without a lake; never rejects. */
    lakeHas(sym) {
      if (!history?.hasSymbol || isBreadthSymbol(sym) || isRatioSymbol(sym)) return Promise.resolve(false)
      return history.hasSymbol(sym)
    },
    // ⭐ A LOCAL COPY ALREADY HELD DOES NOT SHUT THE LAKE OUT (2026-11-17). Measured on never-opened
    // tickers with the answer held 1.5 s: 3 of 4 held the universe pack's 240 newest 5m rows
    // (provisional, no server answer) before Enter, and this refused because the key held ANY bars,
    // so the chart waited out the answer. Now only a held SERVER answer refuses (the chart's own
    // scroll-back reaches the lake then); a held local copy is joined by the reducer only where the
    // lake's rows prove its price basis over the bars they share (applyLocal), and the seed counts as
    // painted only when rows were actually added.
    //
    // ⭐ ONE LOAD, THE WHOLE DEPTH (2026-11-17, owner: "it shows a good chunk, then the rest a quick
    // blink later"). The lake's newest lakeTargetBars(tf) come in ONE load (the background
    // depth the chart would otherwise reach in steps after the first paint), and a load that lands
    // AFTER the server's answer still joins: the reducer adds only the rows older than what is held,
    // and only where the shared bars prove the held basis. Resolves 'seed' (rows added before any
    // server answer), 'join' (deeper rows added to an answer) or false; one load per key at a time
    // (the handoff and the chart's subscribe share it), none once the key is that deep.
    // ⭐ ONE PIECE PER TASK, UNLESS A PAINT WAITS (smoothness 2b, 2026-11-26): the load's pieces decode in tasks of their
    // own (historyLake/source `yieldTask`), so a join landing after the chart painted leaves room for frames. A caller that
    // WAITS on the load to paint (`awaited`: the handoff, prefetch._lakeLoad) marks the key, and from then on every piece
    // of that load decodes at once, as before: a first frame is never later for it. Unmarked when the load settles.
    // (2026-11-29, the typed linked join) `signal`: a load THIS call starts is abandoned when it aborts (the typed text
    // moved on: the next text's warm aborts it); an aborted load settles nothing (still due, like a failed one). A call that
    // joins a load already running never carries its signal into it. ⛔ (review of #3254) ...and once a caller that WAITS
    // on the load (`awaited`) or carries no signal has joined it, the typed signal no longer aborts it: the shared load
    // finishes for that caller. A load already aborted is not joined: the next caller starts a new one. The typed load's
    // rows join only when input is quiet (TYPED_JOIN_QUIET_MS), at once for an awaited caller.
    /** (2026-12-01) The subscribe's lake load (index._start): a key whose subscribers are all hidden OWES it (paid on a
     *  show, or as one window once the page is quiet: `_owe`); any other key loads it now (`lakeSeed`). */
    lakeSeedOnSubscribe(key, opts = {}) {
      const r = keys.get(key)
      if (r && _hiddenOnly(r)) { _owe(r, 'lake'); return Promise.resolve(false) }
      // (SHOWN_DEPTH_QUIET_MS) a shown key that already paints rows only DEEPENS here: once presses are quiet. A key with
      // no rows (`awaited`: its paint waits on the lake) loads now, as before
      if (r && r.refs > 0 && !opts.awaited && registry.peek(key)?.bars?.length) { _deferShown(r, 'lake'); return Promise.resolve(false) }
      return api.lakeSeed(key, opts)
    },
    // (2026-12-04) `own` (with `signal`): the load of a caller that LEAVES (a shown chart's own depth, `_payShown`; the
    // switch's prepare, prefetch `_lakeLoad`), not a typed text's. The signal cancels it under the same rules (never once a
    // strong caller joined), but its rows join exactly as an unsignalled load's do: at once for an awaited caller, else in
    // a task of its own once presses AND input are quiet.
    // ⭐⭐ (2026-12-04, production: 38-46 /api/hist requests a click remained after #3918) `bars`: A BOUNDED LOAD, the newest
    // pieces holding that many bars and no more (a first frame's rows: prefetch `_frameBars`), where the whole depth is
    // every piece back to lakeTargetBars (5m: each quarter back to 20,000 bars, 5 - 15 requests for a symbol the member may
    // be passing through). It joins exactly as a whole load does, but SETTLES NOTHING unless the lake proved it holds
    // nothing older (`complete`): the depth stays DUE (`lakePending`), so the shown chart's own load reads the rest once
    // the member stays (`_payShown`), and scroll-back, the neighbour hold and a subscribe load it as if never asked. A
    // caller that wants the whole depth while a bounded load is in flight gets its own load after that one.
    // `ahead` (with `awaited`): a row the member has not reached: its rows join at once when they land, but no chart waits.
    lakeSeed(key, { awaited = false, signal = null, own = false, bars = 0, ahead = false } = {}) {
      if (signal?.aborted) return Promise.resolve(false)
      if (!history?.olderBars || !lakeCarriesKey(key)) return Promise.resolve(false)
      const depth = lakeTargetBars(parseKey(key)?.tf)
      const bounded = bars > 0 && Math.ceil(bars) < depth
      const target = bounded ? Math.ceil(bars) : depth
      const held0 = registry.peek(key)
      if ((held0?.bars.length ?? 0) >= target) return Promise.resolve(false)
      let running = lakeSeeds.get(key)
      // (review of #3254, F1) a typed load the typed text already ABORTED is no load to join: a caller that needs the depth
      // starts its own at once (the aborted one settles nothing, and its bookkeeping never touches the new one)
      if (running && lakeTyped.get(key)?.ctl.signal.aborted) running = null
      // ⭐ (2026-11-26, review of #2866) AN ANSWERED ENTRY WHOSE LOAD SETTLED AT WHAT IT HOLDS IS NOT LOADED AGAIN: the typed
      // warm, a hover or a neighbour joined it, and Enter's subscribe (index._start) and the handoff would re-read and
      // re-decode the same pieces to add nothing. EXACTLY `!lakePending` (review of #2871): an entry holding LESS than its
      // settled depth (a basis / cache_key / history_rev reset, an eviction rebuilt shallow) is due and is loaded.
      const settled0 = lakeSettled.get(key)
      if (!running && held0?.restSeen && settled0 != null && held0.bars.length >= settled0) return Promise.resolve(false)
      if (awaited) lakeAwaited.add(key)
      if (awaited && !ahead) { lakeWanted.add(key); _lakeRaise() }
      if (running && !bounded && lakeBounded.has(key)) {
        // the load in flight is a first frame's: this caller's whole depth is asked once it has landed (still due then)
        try { lakeWake.get(key)?.() } catch { /* the gate's own timer still runs */ }
        const opts = { awaited, signal, own, ahead }
        return running.then(() => api.lakeSeed(key, opts), () => api.lakeSeed(key, opts))
      }
      if (running) {
        // (review of #3254, F1) a joiner that waits on it, or carries no signal of its own, keeps the typed load alive
        const t = lakeTyped.get(key)
        if (t && (awaited || !signal)) t.strong = true
        else if (t && t.askers) _alsoAsks(t, signal)
        if (t && awaited) { try { t.wake?.() } catch { /* the gate's own timer still runs */ } }   // no quiet wait for a press
        else if (awaited) { try { lakeWake.get(key)?.() } catch { /* the gate's own timer still runs */ } }
        return running
      }
      // the typed warm's load: its own controller, aborted by the typed signal only while no strong caller joined
      let typedLoad = null
      lakeWake.delete(key)   // (review of #3710) a new load: the wake of one it replaces (an aborted typed load) is not this one's
      // (`leaves`, 2026-12-30: pressSwitch `leftWork`) a load with a signal ends when EVERY caller that gave one has left, and then
      // out of whatever pause it stands in
      const leaves = !!signal && pressLeftWorkOn()
      if (signal) {
        typedLoad = { strong: false, ctl: new AbortController(), wake: null, askers: leaves ? new Set() : null }
        lakeTyped.set(key, typedLoad)
        if (leaves) _alsoAsks(typedLoad, signal)
        else signal.addEventListener?.('abort', () => { if (!typedLoad.strong) { typedLoad.ctl.abort(); try { typedLoad.wake?.() } catch { /* */ } } }, { once: true })
      }
      const loadSignal = typedLoad ? typedLoad.ctl.signal : null
      const aborted = () => !!loadSignal?.aborted
      // the input-quiet gate (above): resolves once quiet, at once on an awaited joiner or an abort
      // ⛔⛔ (2026-12-02, key-task census: the lake decoder's reply task ran 324 ms inside a timeframe press; 91 such tasks
      // over 50 ms in 4 sweeps, 3.1 s) A BACKGROUND JOIN IS A TASK OF ITS OWN, IN INPUT-QUIET TIME. The last piece's
      // decode reply resolved straight into the join: the columns joined, 40,000 rows built, the reducer run and every
      // subscribed chart re-rendered, all inside the worker's message task, wherever it landed (between a key and its
      // frame included). A load NOTHING WAITS ON (`since`: the page's last press or text input) now leaves that task
      // first (`nextTask`) and dispatches only once input has been quiet TYPED_JOIN_QUIET_MS (TYPED_JOIN_HOLD_MAX_MS at
      // most), still ONE dispatch: never a half-joined series. An awaited load never waits, and a caller that starts
      // waiting on a running one ends the wait at once (`lakeWake`).
      const quiet = (since = lastInput) => new Promise((resolve) => {
        const t0 = pressNow()
        let timer = null
        let done = false
        const check = () => {
          if (done) return
          if (timer != null) { clearTimer(timer); timer = null }
          if (aborted() || lakeAwaited.has(key)) { done = true; return resolve() }
          const left = TYPED_JOIN_QUIET_MS - sincePress(since())
          if (left > 0 && sincePress(t0) < TYPED_JOIN_HOLD_MAX_MS) { timer = setTimer(check, Math.min(left, TYPED_JOIN_QUIET_MS)); return }
          done = true
          resolve()
        }
        if (typedLoad) typedLoad.wake = check
        lakeWake.set(key, check)
        check()
      })
      const pressOrInput = () => Math.max(lastPress(), lastInput())
      const freeMoment = () => pauseOrLeft(nextTask(), leaves ? loadSignal : null)
      const yieldTask = () => (lakeAwaited.has(key) ? null : freeMoment())
      // (a piece already waiting in the lake decoder's queue when the load becomes awaited goes to the worker first)
      yieldTask.urgentNow = () => lakeAwaited.has(key)
      let failed = false
      let complete = false
      let joined = false
      let lakeOldest = null     // (the oldest row the load gave: historyComplete's `lakeCompleteFirst`)
      const p = Promise.resolve()
        .then(() => history.olderBars(key, Math.floor(now() / 1000) + 1, { bars: target, yieldTask, wanted: () => lakeWanted.has(key), rank: () => _lakeRank(key), ...(loadSignal ? { signal: loadSignal } : {}) }))
        // ⚡ (2026-12-08) a load nothing waits on builds its rows BEFORE the quiet gate, in short tasks (reducer
        // `preIngestLocal`): the join's one task then only merges them. An awaited load builds them in its dispatch, as
        // before (no extra turn before a paint that waits).
        .then(async (got) => {
          if (lakeAwaited.has(key) || !got || !Array.isArray(got.bars) || !got.bars.length) return got
          const cur = registry.peek(key)
          if (!cur || lakeCopyAddsNothing(cur, got.bars)) return got
          // (a turn is the next task, by `nextTask` or by a timer on the network's own clock, whichever comes first: the
          // quiet gate that follows runs on that clock too. None once a caller waits on the load)
          const turn = () => (lakeAwaited.has(key) ? null
            : leaves && aborted() ? Promise.reject(new Error('left'))
            : Promise.race([nextTask(), new Promise((resolve) => { setTimer(resolve, 0) })]))
          try { await turn(); await preIngestLocal(got.bars, cur, turn, null, 'lake') } catch { /* built in the dispatch instead */ }
          return got
        })
        // ⭐⭐ (2026-12-30, the regular-hours view, 24 liquid tickers typed: rows and pieces landed 200 - 450 ms before Enter and the
        // picture came 110 - 350 ms after it) A FIRST FRAME'S PIECES OF A NAME NO CHART HOLDS JOIN AS SOON AS THEIR ROWS ARE
        // BUILT (above, in tasks of their own). A regular-hours view is short without them (468 of a 5m answer's 1,152 rows),
        // so the name was told, and its hidden charts drawn, only once this join landed: a typist never pauses 220 ms before
        // Enter. No chart redraws for it, and the merge is 1 ms (5m, 12,000 rows; 3 at most), not the whole depth's 21 - 29.
        .then((got) => (bounded && !(keys.get(key)?.refs > 0) ? got
          : typedLoad && !own ? quiet().then(() => got)
            : lakeAwaited.has(key) ? got : freeMoment().then(() => quiet(pressOrInput)).then(() => got)))
        .then((got) => { if (aborted()) throw new Error('aborted'); return got })
        .then((got) => {
          complete = got?.complete === true
          lakeOldest = Array.isArray(got?.bars) && got.bars.length && finite(got.bars[0]?.t) ? got.bars[0].t : null
          const cur = registry.peek(key)
          if (!got || !Array.isArray(got.bars) || !got.bars.length || !cur) { joined = !!cur && !!got && Array.isArray(got.bars); return false }
          // ⚡ (2026-11-27) A LOAD THAT PROVABLY ADDS NOTHING IS NOT INGESTED (reducer.lakeCopyAddsNothing): the chart's
          // background warm re-reads the lake on every visit of a board, and the settled-depth skip above does not hold
          // across a new key life or an entry no server answered (about 40-48 ms a board click, profiled). The dispatch
          // stays, empty, for the registry's own bookkeeping (the entry marked used, the eviction check), as
          // persist.hydrateMem does for a saved copy that adds nothing.
          if (lakeCopyAddsNothing(cur, got.bars)) {
            joined = true   // the entry already holds every row the lake gave
            registry.dispatch(key, { type: ACTION.LAKE_HIT, key, payload: { sym: parseKey(key)?.sym, bars: [] } })
            return false
          }
          const before = cur.bars.length
          registry.dispatch(key, { type: ACTION.LAKE_HIT, key, payload: { sym: parseKey(key)?.sym, bars: got.bars, ..._lakeMark(got) } })
          const after = registry.peek(key)
          // (review of #3038) a load whose rows the reducer refused (another price basis, a lake ending before the held
          // oldest bar: a hole) proves nothing about the whole history
          if (!after || after.bars.length <= before) return false
          joined = true
          if (after.restSeen) return 'join'
          lakeSeededAt.delete(key)
          lakeSeededAt.set(key, after.bars.length)
          if (lakeSeededAt.size > LAKE_SETTLED_MAX) lakeSeededAt.delete(lakeSeededAt.keys().next().value)
          return 'seed'
        })
        .catch(() => { failed = true; return false })
        .finally(() => {
          if (lakeSeeds.get(key) === p) { lakeSeeds.delete(key); lakeAwaited.delete(key); lakeWanted.delete(key); lakeWake.delete(key); lakeBounded.delete(key) }
          if (typedLoad && lakeTyped.get(key) === typedLoad) lakeTyped.delete(key)
          // ⛔ (F2, 2026-11-28) A LOAD THAT FAILED SETTLED NOTHING: recorded as settled at what is held, it read "nothing more
          // is coming" (lakePending false) and woke the hold to paint the shallow rows. Still due; a later load asks again.
          // ⛔ (follow-up of #3391, F1) ...but it is not one still coming either: marked failed (lakeUnavailable) and its
          // waiters woken, so a hold on it ends and the chart paints with its unavailable note, never busy until the bound.
          // An ABORTED load (the typed text moved on) is neither: still due, silently.
          if (failed) {
            if (!aborted() && lakeSeeds.get(key) == null) {
              lakeFailed.add(key)
              if (lakeFailed.size > LAKE_SETTLED_MAX) lakeFailed.delete(lakeFailed.values().next().value)
              _noteSettled(key)
            }
            return
          }
          lakeFailed.delete(key)
          // (`bars`) a first frame's pieces are not the depth: still due, unless the lake holds nothing older than them
          // ⛔ (2026-12-30) ...which only a load beside the server's ANSWER can say. One that ended before it settled the depth
          // and proved nothing (`lakeComplete`, below: `restSeen`), and a settled key is not loaded again (above): a young
          // name's whole series stayed unproven, and Enter read it all once more (0.2 - 0.5 s)
          const cur = registry.peek(key)
          if (bounded && !(complete && cur?.restSeen)) return
          const held = cur?.bars.length
          if (held == null) return          // nothing to join into: still due when the key is built
          // Before a server answer a settle never LOWERS the depth an earlier load reached (review of
          // #1884): a load refused by a saved copy that replaced the lake's rows would otherwise mark
          // the depth done while the chart is shallow, and it would come back in scroll-back steps.
          // An answered entry settles at what it holds (the answer proved it): no load loops.
          const prev = lakeSettled.get(key)
          const depth = !cur.restSeen && prev != null ? Math.max(prev, held) : held
          lakeSettled.delete(key)
          lakeSettled.set(key, depth)
          if (lakeSettled.size > LAKE_SETTLED_MAX) lakeSettled.delete(lakeSettled.keys().next().value)
          lakeAllHeld.delete(key)
          if (joined) lakeAllHeld.add(key)
          if (lakeAllHeld.size > LAKE_SETTLED_MAX) lakeAllHeld.delete(lakeAllHeld.values().next().value)
          lakeComplete.delete(key)
          lakeCompleteFirst.delete(key)
          // complete only when the rows joined (or added nothing new) on an entry the server answered in this life: a
          // seed before the answer can be discarded by it (another basis), so it never stamps the key
          if (complete && joined && cur.restSeen) {
            lakeComplete.set(key, held)
            if (lakeComplete.size > LAKE_SETTLED_MAX) lakeComplete.delete(lakeComplete.keys().next().value)
            // (review of #6617, nit 1) a complete load that gave NO rows: the lake holds nothing older than the held rows, so
            // their first row is the oldest the proof covers; one older landing later contradicts it, as for a load with rows
            const lakeFirst = lakeOldest != null ? lakeOldest : (cur.bars.length && finite(cur.bars[0].t) ? cur.bars[0].t : null)
            if (lakeFirst != null) {
              lakeCompleteFirst.set(key, lakeFirst)
              if (lakeCompleteFirst.size > LAKE_SETTLED_MAX) lakeCompleteFirst.delete(lakeCompleteFirst.keys().next().value)
            }
          }
          _noteSettled(key)
        })
      lakeFailed.delete(key)   // a load is out again: due, not unavailable
      lakeSeeds.set(key, p)
      if (bounded) lakeBounded.add(key); else lakeBounded.delete(key)
      return p
    },
    /** `cb` on each settle of `key`'s depth (its history join, its lake load), whatever it added; returns the unsubscribe. */
    subscribeSettled(key, cb) {
      let set = settleSubs.get(key)
      if (!set) { set = new Set(); settleSubs.set(key, set) }
      set.add(cb)
      return () => { set.delete(cb); if (!set.size && settleSubs.get(key) === set) settleSubs.delete(key) }
    },
    /** The lake load of `key` in flight (lakeSeed's shared promise), or null. Starts nothing. */
    lakeLoading(key) { return lakeSeeds.get(key) || null },
    /** (2026-12-30, review of #6845) Does `key` hold rows the lake's joined before any answer, and no answer since, WHICHEVER load
     *  joined them? A typed name's first frame joins while it is typed (`lakeSeed`): Enter's own load then adds nothing and
     *  resolves false, where it used to say 'seed'. An entry rebuilt with fewer rows does not. */
    lakeSeeded(key) {
      const s = registry.peek(key)
      return !!s && !s.restSeen && s.bars.length >= (lakeSeededAt.get(key) ?? Infinity)
    },
    /** Is the lake's whole depth still DUE for `key`: the lake carries it, it holds less than that
     *  depth, and its lake load has not finished on this page (in flight, or never asked)? The
     *  handoff's fast path then waits for the join instead of painting a shallow copy (prefetch). */
    lakePending(key) {
      if (!history?.olderBars || !lakeCarriesKey(key)) return false
      const held = registry.peek(key)?.bars.length ?? 0
      if (held >= lakeTargetBars(parseKey(key)?.tf)) return false
      const settled = lakeSettled.get(key)
      // (follow-up of #3391, the #3388 warm trap) a key settled deeper than its cap and TRIMMED to it off screen reads due
      // again (held < settled): correct ONLY because the press back's subscribe starts a fresh load (index._start ->
      // lakeSeed, which loads an entry shallower than its settled depth) and that load's settle ends the hold. Rail:
      // useBarSnapshotBars.tfViewShortIntraday T1.
      return settled == null || held < settled
    },
    /** (follow-up of #3391, F1) Is the lake's depth UNAVAILABLE for `key` now: its last load failed (not aborted), and none is
     *  out again? Not settled ("nothing more exists"): a chart short of its view says so (useBarSnapshotBars). */
    lakeUnavailable(key) {
      return lakeFailed.has(key) && !lakeSeeds.has(key) && !!lakeCarriesKey(key)
    },
    /**
     * ⭐ (2026-12-10) IS THERE NOTHING OLDER TO COME for intraday `key`, by both sources that could bring it? The held rows reach
     * back to the first row the SERVER holds (`heldFrom`: its full answer was not cut), and the history LAKE loaded and
     * brought all it has: not due, not a failed load (which says nothing), and ⛔ NO ROW OF IT REFUSED (`lakeAllHeld`): a
     * server holding only today's few rows while it backfills shares no bar with a lake that ends yesterday, the
     * reducer keeps none of it, and the history that exists would fill in after the paint. False without a lake.
     * ⛔ Not the proof of a whole series (reducer `wholeFrom`, historyComplete): the server may still be fetching more.
     * ⭐ A WINDOW (a chart at a past date) is read ONCE (`_nextDelay`): once answered, and not `filling`, nothing more of its
     * READ is coming, however wide the view (the sweep's dated charts under a 5,800-bar zoom, 600 and 4,000 rows: held 4 s
     * every time). Not while a read of it is out, or rows of the lake's wait to join it. ⚠️ (2026-12-26) "nothing older" is
     * about the switch's wait only: a window does scroll back afterwards (the chart's `scrollBack` and its dwell
     * re-landing, useBarSnapshotBars `_histPrependOn`), which is how rows a trimmed landing left out (`_trimWindow`) come
     * in when the member zooms out past them.
     */
    nothingOlder(key) {
      const p = parseKey(key)
      if (!p || !isIntradayTf(p.tf)) return false
      if (p.window) {
        const w = registry.peek(key)
        const r = keys.get(key)
        // ⛔ (review of #6571 R2-2) ...nor while a read of it is queued (`r.timer`: `start`'s re-read for a wider view), or a
        // view of it asks more drawn rows than a trimmed landing kept (`_windowShort`: its read is owed)
        return !!w?.restSeen && w.bars.length > 0 && !w.error && !r?.inflight && !r?.side && !r?.filling && !r?.pendingDeepen && !fillRounds.has(key)
          && r?.timer == null && !(r && _windowShort(key, r.drawn))
      }
      if (!history?.olderBars) return false
      const from = heldFrom.get(key)
      const s = registry.peek(key)
      // ⭐ (2026-12-10) ...or a scroll-back asked both and both said there is none (`olderNone`): a thin name whose lake LOAD failed was
      // held 4 s for rows that do not exist. Only at that very bar, in that life of the entry, and no load of it out.
      const none = olderNone.get(key)
      if (none && s?.restSeen && s.bars.length > 0 && s.bars[0].t === none.oldest && s.gen === none.gen && !lakeSeeds.has(key)) return true
      return from != null && !!s?.restSeen && s.bars.length > 0 && s.bars[0].t <= from
        && !api.lakePending(key) && !api.lakeUnavailable(key) && lakeAllHeld.has(key)
    },
    /**
     * Is the deep sealed history of D/W/M `key` still DUE (see `deepPrimes`)? The split applies, the
     * entry holds no more than one tail answer's rows (a deeper copy, here or saved in this browser,
     * had its history joined), and its join has not settled on this page at the depth it holds now.
     */
    /**
     * ⛔ (2026-11-28, #3034; the owner: a short chart must be impossible) THE HANG GUARD'S LAST LOOK. A D/W/M key whose tail
     * was cut to EDGE_TAIL_BARS, still holding no more rows than that, its deep history still due and its cover never
     * asked: the cover is asked NOW and this answers true (the guard then waits for it, bounded); otherwise false.
     */
    coverNow(key) {
      if (!api.cutShort(key)) return false
      const r = keys.get(key)
      if (!r.edgeFallback) _fireEdgeFallback(r)
      return true                                   // asked now, or still out (in flight beside the edge, or queued)
    },
    /**
     * ⛔⛔ (review of #3034, the owner's decision) A CUT SHORT IS NEVER A COMPLETE CHART: a D/W/M key whose tail was cut to
     * EDGE_TAIL_BARS, still holding no more rows than that, its deep history still due and its cover page not answered.
     * The chart refuses to paint it (useBarSnapshotBars: its loading state, then the honest "full history" note) and the
     * hang guard waits on it (coverNow).
     */
    cutShort(key) {
      const r = keys.get(key)
      // (lead's ruling on the re-review of #3381) a deep history that failed, was shed or answered partial is NOT waited for:
      // the cut tail paints at once, never silently (deepUnavailable: the chart's unavailable note, useBarSnapshotBars)
      if (!r || r.edgeCutAt == null || r.coverAnswered || !api.deepPending(key)) return false
      return (registry.peek?.(key)?.bars?.length ?? 0) <= EDGE_TAIL_BARS
    },
    /**
     * ⭐ (2026-11-28, zoomed-out short shadows) IS `key`'s WHOLE HISTORY HERE, honestly? Not "nothing is due" (a failed,
     * partial or pending read can leave that), but proved: D/W/M, the deep SEALED history joined at the depth held (the
     * split on; a partial or unsealed answer never settles it); intraday, a lake load that read the index and took every
     * older piece (`complete`), settled at the depth held, with the server's answer of this life held. Unknown is false.
     */
    historyComplete(key) {
      const p = parseKey(key)
      const r = keys.get(key)
      const cur = registry.peek(key)
      if (!p || p.window || !cur || !cur.bars.length) return false
      const held = cur.bars.length
      if (isDateTf(p.tf)) {
        const at = deepComplete.get(key)
        return barsHistorySplitEnabled() && !r?.splitOff && _deepJoinedAt(key, held) && at != null && held >= at
      }
      if (!isIntradayTf(p.tf) || !cur.restSeen) return false
      const at = lakeComplete.get(key)
      if (!(at != null && held >= at && !api.lakePending(key))) return false
      // ⛔⛔ (2026-12-27, DD 60m Origin, 6 cloud A/B sides) "ALL THE LAKE HOLDS" IS NOT "ALL THERE IS". The lake's DD 60e
      // series starts later than the server's (`held_from` 2014-12-23): the lake settled complete, each REST scroll-back
      // page then landed OLDER rows (3,103 -> 5,098 -> 7,093 rows, back to 2024-04-30), the depth only grew, and
      // `held >= at` read whole at every new first row. Origin framed that row in the click; the next page landed 161 ms
      // later into the blank half. So the proof stands only where nothing held contradicts it:
      //   * the server stated the first row it holds (`heldFrom`, its last full answer): the held rows reach it;
      //   * no such statement: no held row is older than the oldest the complete lake load gave (one older is history the
      //     lake lacked, so its "complete" says nothing about where the series starts).
      const first = cur.bars[0].t
      const from = heldFrom.get(key)
      if (finite(from)) return first <= from
      const lakeFirst = lakeCompleteFirst.get(key)
      return !finite(lakeFirst) || first >= lakeFirst
    },
    /**
     * ⭐ (2026-12-31, a range press on a young monthly chart waited 6 s) D/W/M: DID `key`'s DEEP HISTORY SETTLE HERE WITH NOTHING OLDER
     * TO JOIN, at the depth held now? Its sealed answer joined (as historyComplete), or the server's own answer said where the
     * series starts and the rows held reach it (`_statedWhole`): that one may leave the history unasked, so historyComplete
     * never comes. ⛔ Never a row count, and not once a history failed or answered partial, whatever was stated before (its rows
     * may be the ones the statement did not know of).
     */
    historySettled(key) {
      const r = keys.get(key)
      return !r?.splitOff && !r?.partialSettled && _deepJoinedAt(key, registry.peek(key)?.bars.length || -1)
    },
    /**
     * ⛔ (2026-12-31, review of #7029) D/W/M: ARE OLDER ROWS OF `key` STILL TO COME THOUGH NO READ MAY BE OUT THIS MOMENT? Its history failed
     * and the full read asked instead is due (`fullDue`: not brought yet, or refused under load and asked again) or failed too (`fullFailed`:
     * the key's loop asks it again 0.03 to 1.5 s later, and mostly gets it), or its history answered partial and is asked again within
     * PARTIAL_RETRY_MS[0]. A read of the newest bars that ends meanwhile is not the history's last word. With the server down for good a
     * press waits out its timer. False once that full read answered, and from the second partial answer on (asked again too late).
     */
    historyComing(key) {
      const r = keys.get(key)
      return !!r && (r.splitOff ? !!r.fullDue || !!r.fullFailed : !!r.partialSettled && (r.partialTries || 0) <= 1)
    },
    /**
     * ⛔ (follow-up of #3381, F1) D/W/M: is the deep history UNAVAILABLE for `key` now, as opposed to settled? deepPending
     * reads false in three cases that are not "nothing more exists": the split-off key's full read failed, or was shed
     * (`fullFailed`), or a partial answer was the last word while its retry is due (`partialSettled`). A chart short of its
     * view says so honestly instead of reading as the complete history. False while the depth is due, and once it joined.
     */
    deepUnavailable(key) {
      const p = parseKey(key)
      const r = keys.get(key)
      if (!p || !r || !isDateTf(p.tf) || p.window || !barsHistorySplitEnabled()) return false
      if (r.splitOff) return !r.fullDue && !!r.fullFailed
      return !!r.partialSettled
    },
    deepPending(key) {
      const p = parseKey(key)
      if (!p || !isDateTf(p.tf) || p.window || !barsHistorySplitEnabled()) return false
      // ⛔ (F1, 2026-11-28) the edge failed, so the full depth comes from the origin: due until that read settles. It read
      // false at once, and the daily hold took "nothing more is coming" and painted the 30-row tail page, then the full
      // read filled it in (a short paint, then the jump).
      if (keys.get(key)?.splitOff) return !!keys.get(key).fullDue
      // (review of #3050) a partial answer was the last word: nothing more is coming NOW (its retry still asks)
      if (keys.get(key)?.partialSettled) return false
      if (_whole(key)) return false                // the entry holds the whole series: nothing older to join
      const held = registry.peek(key)?.bars.length ?? 0
      if (held > dateCoverMaxFor(p.tf)) return false
      return !_deepJoinedAt(key, held)
    },
    /**
     * Fetch `key`'s deep history NOW, ahead of the tail answer its job waits for (the job takes this
     * answer, see `_historyJob`). `want`: a display is waiting on the join, so the job leaves at
     * `visible` rank. Resolves true when the history arrived; never rejects. Nothing when the history
     * is not due or its URL cannot be known (the split off; W and M are dated by the calendar, bars or none).
     * `skipFetched`: a list's warm, which waits on nothing: a history this page fetched and could not keep is not asked.
     * ⭐ (2026-11-28, cold-arch 3.3 item 2) `signal`: the typed warm's own. Every keystroke that spells a known ticker now
     * primes its history, and a prime with no way to stop held one of the lane's two slots after its text was gone, so
     * the NEWEST text's tail queued behind the older texts' histories. An aborted prime leaves the lane and is forgotten
     * (the history job then asks for itself, as for a prime that failed).
     */
    deepPrime(key, { priority = 'urgent', want = false, signal = null, wantSignal = null, skipFetched = false } = {}) {
      if (!signal?.aborted) _partialPoke(key)
      if (signal?.aborted || !api.deepPending(key)) return Promise.resolve(false)
      // `wantSignal` (review of #3012, F-D): the waiting display's own ask; when every such waiter has given up, the key
      // is no longer wanted (its cover fallback then sends nothing)
      if (want && !wantSignal?.aborted) {
        wantRank.set(key, _wantedNow(key) ? _best(wantRank.get(key) ?? priority, priority) : priority)
        if (wantRank.size > 500) wantRank.delete(wantRank.keys().next().value)
        deepWanted.set(key, steady() + DEEP_WANT_MS)
        if (wantSignal) {
          let set = wantHolders.get(key)
          if (!set) {
            set = new Set()
            wantHolders.set(key, set)
            while (wantHolders.size > WANT_HOLDERS_MAX) wantHolders.delete(wantHolders.keys().next().value)
          }
          set.add(wantSignal)
          // ⛔ an abort counts only against the waiters it was one of: after a settle (the set gone) or a newer want (a new
          // set), an old prepare's late abort must not take the key's want away
          wantSignal.addEventListener?.('abort', () => {
            if (wantHolders.get(key) !== set) return
            set.delete(wantSignal)
            if (set.size) return
            wantHolders.delete(key)
            deepWanted.delete(key)
          }, { once: true })
        }
      }
      // ⭐⭐ (2026-11-28, the cloud sweep: zoomed-out W/M waited on /api/bars-history 5-22 s server-side while the origin's
      // /api/bars?tf=W&bars=2000 answered in 467 ms) ANY DISPLAY WAITING ON A DEEP JOIN gets the cover fallback, not only a
      // tail cut to EDGE_TAIL_BARS: still unjoined EDGE_FALLBACK_MS later, the origin is asked the whole page a view can
      // draw (the deepest tail page, DATE_COVER_MAX), so the hold's hang-time commit is nearly whole, not ~600 rows
      if (want && isDateTf(parseKey(key)?.tf)) { const rw = _rec(key); if (!rw.edgeFallback) _armEdgeFallback(rw) }
      // The depth was lost since the key's last join (the entry was evicted and rebuilt): ask again.
      const r = keys.get(key)
      if (r?.histAsked && !r.back && !(r.inflight?.kind === 'scroll') && deepSettled.has(key)) r.histAsked = false
      const url = _deepUrl(key)
      if (!url) return Promise.resolve(false)
      // (2026-12-02) the key's history job is already out on this URL: it is raised to this caller's rank, never asked twice
      // beside itself (the second answer was nobody's: the job kept waiting on its own request)
      if (r?.hist && r.hist.url === url && (r.back || r.inflight?.kind === 'scroll')) {
        _raiseHistory(r, priority, want)
        // ⛔ (review of #3665) the job is the KEY's: when the key's last subscriber leaves (a hidden layer that held it
        // alone), `stop` aborts it, and a caller with no subscription of its own (the symbol hand-off) would lose the
        // answer it was promised. It then asks for itself, as it did before it could join the job.
        return (r.back || r.inflight).promise.then((res) => {
          if (res?.aborted && !signal?.aborted && api.deepPending(key)) return api.deepPrime(key, { priority, want, signal, wantSignal })
          return !!res?.ok
        }, () => false)
      }
      // ⛔ (2026-11-28, lead's capacity rules) A JOINED PRIME IS DETACHED, NEVER ABORTED. Each caller attaches with its own
      // signal (none: held for good, as the switch's own and the history job's are); the request is aborted only when every
      // attached caller has aborted, so the next text cancels a prime nobody else is waiting on, and never Enter's.
      const attach = (e) => {
        if (!signal) { e.pinned = true; return }
        if (signal.aborted) return
        e.holders += 1
        signal.addEventListener?.('abort', () => {
          if (--e.holders > 0 || e.pinned) return
          e.ac?.abort()
          // (review of #3708) every caller has left: an ANSWERED prime stays for a return inside its TTL, but as the first
          // to leave a full map, never holding a slot at the rank of the chart that is gone (`_evictPrimes`)
          e.rank = 'background'
        }, { once: true })
      }
      let held = deepPrimes.get(url)
      // ⛔ (review of #3665) A PRIME EVERY CALLER GAVE UP IS NO PRIME: its request is already aborted (or will leave with
      // an aborted signal when its yield ends), so a press joining it inside those 1.5 s was refused at once.
      if (held?.ac?.signal.aborted) { deepPrimes.delete(url); held = null }
      const have = held ? _primed(url) : null
      const arrived = () => { if (want) _joinWanted(key); return true }
      if (have) { attach(held); _raisePrime(url, held, priority, want); return have.then(arrived, () => false) }
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
      // ⭐ (2026-12-01) a LIST's deep read waits while a shown chart's first answer is out (LIST_DEEP_YIELD_MAX_MS at most);
      // the shown chart's own (visible / urgent) and a display that waits on the join (`want`) never wait
      const yieldFirst = (priority === 'grid' || priority === 'background') && !want
      // (`_evictPrimes`) a list's WARM of a history this page already fetched and could not keep: nothing to ask. Only the
      // caller that says so (`skipFetched`: prefetch `_warmFromEdge`, which waits on nothing): a shown chart's own ask, a
      // display waiting on the join and a neighbour row's join (`_joinDeepDate`, which waits for the key's history job,
      // review of #3708) always ask (the HTTP cache answers them).
      if (skipFetched && yieldFirst && _fetchedLately(url)) return Promise.resolve(true)
      // (`rank`: the best rank asked of this request so far, read when it leaves; `go`: ends the yield, `_raisePrime`)
      const entry = { p: null, at: steady(), ac, holders: 0, pinned: false, rank: priority, go: null, done: false }
      const yielded = yieldFirst
        ? Promise.race([_afterShownFirst(LIST_DEEP_YIELD_MAX_MS), new Promise((resolve) => { entry.go = resolve })])
        : Promise.resolve()
      const p = yielded.then(() => {
        entry.go = null
        // (given up only when EVERY caller has: a display that joined during the yield keeps it)
        if (signal?.aborted && entry.holders <= 0 && !entry.pinned) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        return request(url, { priority: entry.rank, ...(signal && ac ? { signal: ac.signal } : {}) })
      })
      entry.p = p
      attach(entry)
      deepPrimes.set(url, entry)
      p.then(() => { entry.done = true }, () => { if (deepPrimes.get(url)?.p === p) deepPrimes.delete(url) })
      _evictPrimes()
      return p.then(arrived, () => false)
    },
    /** Resolves true when `key`'s history join settles (at once when it is not due), false after
     *  `ms`. Never rejects. */
    deepJoined(key, ms = DEEP_WANT_MS) {
      if (!api.deepPending(key)) return Promise.resolve(true)
      return new Promise((resolve) => {
        let set = deepSubs.get(key)
        if (!set) deepSubs.set(key, (set = new Set()))
        let timer = null
        const done = (v) => {
          if (timer != null) clearTimer(timer)
          set.delete(cb)
          if (!set.size && deepSubs.get(key) === set) deepSubs.delete(key)
          resolve(v)
        }
        const cb = () => done(true)
        set.add(cb)
        timer = setTimer(() => done(false), Math.max(0, ms))
      })
    },
    /** Would a scroll-back of `key` ask the history lake (intraday, not a replay window, the lake on
     *  and not found exhausted for this key)? Sets the background depth target (historyPrepend). */
    lakeCarries(key) { return lakeCarriesKey(key) },
    /** Does a read of window `key` ask the lake first (a chart at a past date: `_windowFromLake`)? */
    lakeCarriesWindow(key) { return lakeCarriesWindow(key) },
    /** Where window `key`'s last read was answered on this page: 'lake' | 'origin' | null (diagnostics, the rig). */
    windowSource(key) { return windowSources.get(key) ?? null },
    /** (2026-12-26) The depth a dated window's held rows stand for when its answer was trimmed to its views' drawn rows
     *  (`_trimWindow`), while the entry holds those rows; 0 otherwise. store.ensure reads it as the held depth. */
    windowStands(key, drawn = 0) { return windowStands(key, drawn) },
    /** (R2-1) Are `key`'s rows a trimmed landing that kept fewer than `drawn` drawn rows (a view's hold)? */
    windowShort(key, drawn = 0) { return _windowShort(key, drawn) },
    /** (R2-1) A view of `key` needs `drawn` drawn rows: when the rows held are a trimmed landing that kept fewer, its kept
     *  whole answer lands now (true), in this task; false when it is not kept (the caller asks a read). */
    widenWindow(key, drawn = 0) {
      if (!_windowShort(key, drawn)) return false
      const r = keys.get(key)
      if (r) _noteDrawn(r, 0, drawn)
      return _landWhole(key)
    },
    /** Poll `key` now. `abort`: drop the request in flight first (invalidate). `again`: a request that has been out too
     *  long is not trusted (STALE_ASK_MS: the stream reconnected, or the member's Retry); `spread`: at a random moment. */
    kick(key, { abort = false, again = false, spread = false } = {}) {
      const r = keys.get(key)
      if (!r || r.refs <= 0) return
      if (again && lineGuard) {
        if (spread) {
          r.spreadT ??= setTimer(() => { r.spreadT = null; if (keys.get(key) === r) api.kick(key, { again }) }, Math.random() * RECONNECT_SPREAD_MS)
          return
        }
        if (_askBeside(r)) return
      }
      if (abort && r.inflight) { r.inflight.ac?.abort(); r.inflight = null }   // its answer is dropped
      if (abort && r.back) { r.back.ac?.abort(); r.back = null }
      // (#3034 a1) a retry of a cut short needs no mark of its own: the tail it asks is deeper than EDGE_TAIL_BARS, and
      // ANY such answer ends the cut short (_tailJob). One guard, not two: a mark here was a second copy (mutant S13
      // survived it) that hid the one that matters (mutant S2 survived that).
      // An explicit kick (stream reconnect, invalidate) still never sends two requests
      // inside the repair dedupe window — unless it aborted the one in flight.
      _schedule(r, abort ? 0 : Math.max(0, REPAIR_DEDUP_MS - (steady() - r.lastStart)))
    },
    /**
     * One request for `key` (ensure / prefetch), sharing the key's single slot.
     * `signal`: the caller's abort (a symbol switch). One-shot waiters are REF-COUNTED like
     * the lane's joiners: a caller's abort only detaches that caller, and the tail request in
     * flight is aborted only when the last one-shot waiter has left AND no subscriber holds
     * the key — a prefetch or a mounted chart riding the same request never loses it.
     */
    // `beside` (2026-12-14): a `since=` ask that may go out beside a full read in flight (`_besideDelta`)
    // `race` (2026-12-19, the date box's read-ahead: chart/dateWarm): a WARM of a dated window does not wait on the lake first
    // (`_windowReadOne`): it races the lake against the server's `to=` read at once (`_windowRace`, no head start), the first
    // whole answer lands. Sticks to the record (a later chart's read of the key races anyway).
    // `wanted` (2026-12-22, the date box's read-ahead of the FRONT chart's own window): the lake pieces of this warm are asked
    // as a waiting chart's (`_windowReadOne`: at once, never among the background places). Sticks to the record too.
    fetchOnce(key, { priority = 'urgent', depth = 0, session = 'rth', signal = null, warm = false, front = false, full = false, cover = 0, newest = false, beside = false, race = false, wanted = false, drawn = 0, need = 0 } = {}) {
      if (signal?.aborted) return Promise.resolve({ aborted: true })
      const r = _rec(key)
      if (need > 0) r.need = Math.max(r.need || 0, Math.ceil(need))   // (the widest view's of the key, kept as `depth` is)
      if (race) r.raceWarm = true
      if (wanted) r.wantedWarm = true
      r.depth = Math.max(r.depth, depth || 0)
      _noteDrawn(r, depth, drawn)
      // ⛔ (review of #3093) THE ONE GUARD: a D/W/M key's cover never sticks beyond one page (DATE_COVER_MAX); the cover page
      // and every tail read it from here, and the deep join brings the rest of a dated need
      const _c = Number.isFinite(cover) ? cover : 0
      r.cover = Math.max(r.cover || 0, isDateTf(parseKey(key)?.tf) ? Math.min(_c, dateCoverMaxFor(parseKey(key).tf)) : _c)
      if (!r.sessions.size) r.sessions.set(session, 0)
      // (FIX E, `_pageSession`) an extended one-shot ask counts while it waits, whatever session was asked first
      const eth = session === 'eth'
      if (eth) r.ethOnce = (r.ethOnce || 0) + 1
      // A key a chart is subscribed to is LIVE: a one-shot ask of it rides the chart's rank and
      // never goes out as a shed-able `&warm=1` warm.
      const live = r.refs > 0
      const out = _tail(r, live ? _best(r.priority, priority) : priority, live ? { front, full, newest, beside } : { warm, front, full, newest, beside })
      r.once = (r.once || 0) + 1
      let left = false
      const leave = () => { if (!left) { left = true; r.once--; if (eth) r.ethOnce = Math.max(0, (r.ethOnce || 0) - 1) } }
      const onAbort = () => {
        leave()
        // Still QUEUED (behind a scroll-back): the job is this caller's alone — drop it, so it
        // never reaches the network.
        const qi = out.job ? r.queue.indexOf(out.job) : -1
        if (qi >= 0) {
          if (--out.job.waiters > 0) return            // another caller still waits on it
          r.queue.splice(qi, 1); out.job.resolve({ aborted: true }); return
        }
        if (r.once > 0 || r.refs > 0) return
        const running = out.job ? out.job.started : out
        if (r.inflight?.kind === 'tail' && r.inflight.promise === running) { r.inflight.ac?.abort(); r.inflight = null }
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      out.finally(() => { signal?.removeEventListener?.('abort', onAbort); leave(); _raisedLate(r); _gc(r) })
      return out
    },
    /** (2026-12-30) A 429 met by a read made for a guess (prefetch `_guessAsk`) is not the name's: its round is given back, so the
     *  read a member waits for has every one of them. */
    forgetRound(key) { limitRounds.delete(key) },
    /** Prepend one older window. Serialized behind the key's tail request. */
    // `session` ('rth' | 'eth'): the session the asking chart shows (`_pageSession`: 'eth' asks the extended window)
    scrollBack(key, { bars = HISTORY_WINDOW_BARS, priority = 'urgent', session = null } = {}) {
      const r = _rec(key)
      const run = () => _scrollJob(r, { bars, priority, session })
      _flushIdle(r)   // a window waiting for idle lands first (its rows are what this scroll reads its oldest bar from)
      // (2026-12-10) a member scrolling waits on it, and on the window before it in the queue (`scrollers`, `_lakeScrollJob`);
      // nobody does on one asked ahead (a list's row, or a chart's own older bars while the member rests)
      const waits = priority !== 'grid' && priority !== 'background'
      if (waits) { r.scrollers = (r.scrollers || 0) + 1; _lakeRaise() }
      const out = r.inflight || r.back ? new Promise((resolve) => { r.queue.push({ run, resolve }) }) : run()
      out.finally(() => { if (waits) r.scrollers--; _gc(r) })
      return out
    },
    /**
     * ⚡ (2026-12-28) A MEMBER WAITS ON `key`'s OLDER ROWS (a range button pressed, or the pointer resting on it): the window
     * already on its way for the resting chart ('grid': historyLake's own turn, joined in idle time, up to
     * DEEPEN_IDLE_TIMEOUT_MS after its bytes came) is read at a waiting chart's rank and joins as it arrives; one whose bytes
     * wait for idle joins now. Nothing is asked. Returns the release (once), after which windows join in idle time again.
     */
    raiseOlder(key) {
      const r = keys.get(key)
      if (!r) return () => {}
      r.scrollers = (r.scrollers || 0) + 1
      _lakeRaise()
      _flushIdle(r)
      let held = true
      return () => { if (held) { held = false; r.scrollers = Math.max(0, (r.scrollers || 0) - 1) } }
    },
    /**
     * ⭐ THE DELAYED SIGNAL. True while `key`'s fast catch-up budget (intradayTailPoll
     * TAIL_CATCHUP_MAX_TRIES) is SPENT: the tail is still behind / unverified after every fast
     * retry and the loop has fallen back to the 30 s cadence. It clears when a poll finds the
     * tail current (nextTailPollMs resets the budget) or the key stops. The chart maps it onto
     * its currentness badge (UPDATING → DELAYED).
     */
    tailExhausted(key) { return _exhausted(keys.get(key)) },
    /** ⭐ (2026-11-29) True while a full answer of another row series is HELD past STAGE_DEEP_MAX_MS for its deeper rows
     *  (`_fetchStaged`): the chart shows the held frame and may say its history is loading. False otherwise. */
    historyStaging(key) { return !!keys.get(key)?.historyStaging },
    /** The pages a CLAIMED rise's floor pager holds for `key` (0: none; a chain's pages are released once handed over,
     *  or when the key is evicted). */
    pagerPagesHeld(key) { return pageRuns.get(key)?.pages.length ?? 0 },
    /** Listen to `historyStaging(key)` flips. Returns the unsubscribe function. */
    subscribeHistoryStaging(key, cb) {
      let set = stagingSubs.get(key)
      if (!set) { set = new Set(); stagingSubs.set(key, set) }
      set.add(cb)
      return () => { set.delete(cb); if (!set.size && stagingSubs.get(key) === set) stagingSubs.delete(key) }
    },
    /** Was `key`'s last tail request a `since=` delta? null when none is known. (prefetch._reaskWhole: a full read is
     *  never followed by another full read, review of #2708 LOW a) */
    askedDelta(key) { return lastDelta.has(key) ? lastDelta.get(key) : null },
    /** (2026-12-14, diagnostics) what `key`'s last tail ANSWER was ('since' | 'full' | 'to' | 'full+to' | 'full+history'), or
     *  null (`answeredKinds`). Read by the switch's record (prefetch `settledBy`), by nothing that decides. */
    answeredBy(key) { return answeredKinds.get(key) ?? null },
    /** (2026-12-14, diagnostics) what `key` asks now: its requests in flight, the slot's first ('full' | 'since' | 'to'), then
     *  one beside it and a scroll-back set aside ('full|since'), and 'staging' while a full answer waits for its deeper
     *  windows; null when none. Read by the switch's record (prefetch.prepareWaitOf `asking`), by nothing that decides. */
    asking(key) {
      const r = keys.get(key)
      if (!r) return null
      const out = [r.inflight, r.side, r.back].filter(Boolean).map(_askKindOf)
      if (r.historyStaging) out.push('staging')
      return out.length ? out.join('|') : null
    },
    /** (diagnostics) how `key`'s last tail request ended, or null (see `tailEnds`). */
    tailEnd(key) { return tailEnds.get(key) ?? null },
    /** Listen to `tailExhausted(key)` flips. Returns the unsubscribe function. */
    subscribeTailBudget(key, cb) {
      let set = budgetSubs.get(key)
      if (!set) { set = new Set(); budgetSubs.set(key, set) }
      set.add(cb)
      return () => { set.delete(cb); if (!set.size && budgetSubs.get(key) === set) budgetSubs.delete(key) }
    },
    /**
     * ⭐ HAS THE SERVER SPOKEN IN THIS LIFE? True once a tail request of `key` settled (rows,
     * no_data or an error — never an aborted request, never a shed `&warm=1` a subscriber
     * ignores) since the key's record was created: its first `start`, or a one-shot ask still
     * riding. A record dies with its last ref (`stop`), so a key re-subscribed later starts
     * unanswered again — whatever its snapshot still holds (an answer or an error from an
     * EARLIER life, taken while no live feed and no poll kept it) is not this life's word.
     * The chart's timeframe-switch hold keys on it (useBarSnapshotBars).
     */
    answered(key) { return !!keys.get(key)?.answered || _keptAnswer(key) },
    /** Is `key` on a chart the member can see now, not only on hidden layers'? */
    onScreen: _onScreen,
    /** When this life's newest SUCCESSFUL tail answer landed (ms, the network clock), or null. An error answer is no
     *  proof of rows: it sets `answered` but never this. */
    /** Which answer (the `steady` clock at its landing): one value per answer, so a chart may subscribe to it. */
    answeredAt(key) { const t = keys.get(key)?.answeredAt; return typeof t === 'number' ? t : null },
    /** ⛔ ...and WHAT TIME IT WAS, on the server's clock as it is known now, for a rule that sets it against a bar: stamped
     *  with `now` at the landing, an answer from before a fast PC's clock was learned lay up to its error in the future */
    answeredTime(key) { return _timeOf(api.answeredAt(key)) },
    /** What time it was (as `answeredTime`) when the server last answered `key` on this page, or null: the record's own
     *  answer, or, once the record is gone, the one kept past it (present keys, bounded). */
    lastAnsweredAt(key) { return _timeOf(api.answeredAt(key) ?? plainAnsweredAt.get(key)) },
    /** (review of #3187) Has a tail request of `session` ('rth' | 'eth') settled for `key` in this life? */
    answeredIn(key, session) { return !!keys.get(key)?.answeredIn?.has(session) },
    /** (review of #2947, M1) The key's last tail answer was the server's `filling` one: a window still landing, its rows
     *  short of what it will hold. A later complete answer clears it. */
    // (N1) ...also after the key's record went (a one-shot ask's record is collected when it settles): a repeat still due
    /** (diagnostics, rails) live waiters on the key's deep join that passed a wantSignal */
    wantHolders(key) { return wantHolders.get(key)?.size ?? 0 },
    filling(key) { return !!keys.get(key)?.filling || fillRounds.has(key) },
    /** Listen to `answered(key)` turning true. Returns the unsubscribe function. */
    subscribeAnswered(key, cb) {
      let set = answerSubs.get(key)
      if (!set) { set = new Set(); answerSubs.set(key, set) }
      set.add(cb)
      return () => { set.delete(cb); if (!set.size && answerSubs.get(key) === set) answerSubs.delete(key) }
    },
    /** Requests in flight for `key` (0|1, or 2 while the edge fallback's cover runs beside a stuck history: `r.side`, or a
     *  chart's own read beside a scroll-back: `r.back`), or across all keys. */
    inflight(key) {
      const of = (r) => (r?.inflight ? 1 : 0) + (r?.side ? 1 : 0) + (r?.back ? 1 : 0)
      if (key != null) return of(keys.get(key))
      let n = 0
      for (const r of keys.values()) n += of(r)
      return n
    },
    stats() { return { keys: keys.size, requests, inflight: api.inflight() } },
    dispose() {
      offVisible?.()
      offAcquire?.()
      offEvict?.()
      for (const k of [...keys.keys()]) { const r = keys.get(k); r.refs = 1; api.stop(k) }
    },
  }
  return api
}

/** Index of the first bar of ascending `rows` with `t >= x` (rows.length when none). */
function _lowerBound(rows, x) {
  let lo = 0, hi = rows.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].t < x) lo = m + 1; else hi = m }
  return lo
}
/** Do ascending `held` and `rows` agree (historyPrepend's 2% close rule) on their first and last shared bar? True when
 *  they share none. */
export function _seamAgrees(held, rows) {
  if (!held?.length || !rows?.length) return true
  const lo = rows[0].t, hi = rows[rows.length - 1].t
  const i0 = _lowerBound(held, lo)
  const i1 = _lowerBound(held, hi + 1) - 1
  for (const i of i0 <= i1 ? [i0, i1] : []) {
    const h = held[i]
    const j = _lowerBound(rows, h.t)
    if (j < rows.length && rows[j].t === h.t && _closeMismatch(h, rows[j])) return false
  }
  return true
}

/** Do intraday `rows` agree with held `daily` bars (unix t, a UTC-midnight date)? Each ET day both hold: its last bar
 *  starting before 16:00 ET closes inside the day's [low, high] with 2% slack. True when they share no day. Reads at
 *  most the first and the last shared day (a split moves them all). */
export function _dailyAgrees(daily, rows) {
  if (!daily?.length || !rows?.length) return true
  const byDay = new Map()
  for (const b of daily) byDay.set(new Date(b.t * 1000).toISOString().slice(0, 10), b)
  const closes = new Map()   // ET day -> its last regular-session close
  for (const r of rows) {
    const d = etDateOf(r.t)
    if (!d || !byDay.has(d)) continue
    const m = _etMinute(r.t)
    if (m >= 570 && m < 960) closes.set(d, r.c)
  }
  const days = [...closes.keys()].sort()
  for (const d of days.length > 1 ? [days[0], days[days.length - 1]] : days) {
    const b = byDay.get(d), c = closes.get(d)
    if (!(c >= b.l * 0.98 && c <= b.h * 1.02)) return false
  }
  return true
}
let _etMinFmt = null
function _etMinute(unixSec) {
  if (!_etMinFmt) _etMinFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
  const parts = _etMinFmt.formatToParts(new Date(unixSec * 1000))
  const h = Number(parts.find((x) => x.type === 'hour')?.value), mi = Number(parts.find((x) => x.type === 'minute')?.value)
  return h * 60 + mi
}

const _RANK = { visible: 0, urgent: 1, grid: 2, background: 3 }
function _best(a, b) { return (_RANK[b] ?? 3) < (_RANK[a] ?? 3) ? b : a }

export { etDateOf, HISTORY_WINDOW_BARS }
