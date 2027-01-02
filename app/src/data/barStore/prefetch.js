// app/src/data/barStore/prefetch.js — ensure / prefetch / peek over the BarStore, and the
// drop-in facade of utils/prefetchBars.js (P2c; docs/architecture/barstore.md §Prefetch).
//
// ⭐ ONE PATH, NOT A SECOND WARMER. Every request this module causes is `store.ensure` →
// network.fetchOnce → prefetchBars.barsLaneRequest: the key's single slot (≤1 request per
// key, S9) and THE lane gate (visible > urgent > grid > background, `_MAX_CONCURRENT`, the
// 503 backoff, the pack-ingest hold for background). No queue, no `_seen` set, no URL of its
// own — the legacy warmer's queues, dedupe sets and four URL builders have no equivalent here.
//
// ⭐ WHAT "WARM" MEANS. A key is warm when its snapshot is DISPLAYABLE (status context |
// current — the store's one freshness verdict, status.js). A warm key costs no request; a
// local copy (mem / IDB) is hydrated first, so a key the caches already hold current costs
// none either. A key the server has ANSWERED for and that is still not displayable (behind,
// unverified — a halt) is re-asked at most once per COOLDOWN (one bucket, ≥ 60 s; D/W/M:
// the daily poll) — the legacy repair cooldown, keyed by the store key + `gen` (an
// invalidate resets it). A request that got no answer (aborted, shed, failed) gives its
// slot back; the lane's 503 backoff is what paces a shedding server.
//
// ⭐ PERSISTED, LIKE THE LEGACY DURABLE WARM. Every answer a warm or prepare gets is written
// to mem + IDB by persist.js (store.ensure → persist.writeOnce when nobody subscribes), and a
// hydrate promotes an IDB copy into mem — so legacy synchronous readers (memPeek: the handoff's
// daily fast path, useDayFacts) see what the facade fetched, and a warm survives the
// registry's LRU (200 keys) for lists of 500. The cooldown only holds while the key's answer
// is still held — in the store, or re-hydrated from what persist wrote.
//
// ⭐ THE LEGACY WIRE SHAPE. `&warm=1` exactly where legacy sends it (prefetchBars non-urgent,
// prefetchBar, the durable / deep / replay warms, prepareForDisplay), never on urgent rows,
// intent, typed or daily-prepare requests; `priority: true` puts a job at the FRONT of its
// lane rank (barsLaneRequest `front`).
//
// ⭐ THE HANDOFF (useSymbolHandoff's contract, unchanged outcomes):
//   peekDisplayable(sym, tf)   SYNCHRONOUS: peek()?.status ∈ {context, current}. The mem half
//                              of a hydrate is synchronous, so a neighbour the warmer left in
//                              memory commits in the same tick, exactly as before.
//   prepareForDisplay(sym, tf, {signal})  ensure(until context | current | unavailable) →
//                              'current' | 'authoritative' | 'nodata' | 'error'. A LOCAL copy
//                              (no server answer yet) is 'current' only when the legacy paint
//                              rule accepts it (`isCacheCurrentForView` with the view's session
//                              — legacy `_paintCurrent`); otherwise the server is asked.
//   prepareDailyForDisplay(sym, tf, {signal})  D/W/M: any held set paints → 'current' |
//                              'nodata' | 'error'. Legacy also offered the answer to SWR
//                              (`preload` of the chart URL); the store has no SWR key — under
//                              BARSTORE the chart (S1) reads the store key `keyOf({sym, tf})`
//                              through useBarSnapshot, and mem / IDB via persist.
//   warmTypedSymbol            legacy `_typedCachePaints` decides 'cache' (with the hydrated
//                              record's savedAt). S1 ADAPTER ITEM: 'stale-answer' is never
//                              returned — a late answer is merged monotonically by the reducer,
//                              so it reports 'network' (pinned by a test).
//   A prepare OWNS its key while it runs: a facade prefetch of the same key (the handoff's own
//   `prefetchBarsToIDB(..., {immediate})`) does not add a second waiter, so aborting the
//   prepare on a symbol switch really cancels the request (network.fetchOnce ref-counts its
//   one-shot waiters; a subscribed chart or another prepare keeps it alive).
//
// ⭐ WIRED BEHIND THE BARSTORE SWITCH (P3-S1, components/chart/barStoreSwitch.js): with it on,
// the symbol handoff (prepare / peek), useDayFacts, the type-to-search warm (ChartPane) and the
// chart's background warm of its other timeframes come here; every other warmer keeps
// `utils/prefetchBars` until P3-S3 (they fill mem / IDB, which the store hydrates from). The
// facade exports the SAME names with the SAME parameter shapes (prefetch.facade.test.js derives
// the list from the app's import graph), plus `peekBars` (the memPeek readers' replacement).

import { getBarStore } from './index'
import { COVER_ROWS, windowReadRows, windowDrawnRows } from './coverRows'
import { drawnRowsOn } from './drawnRows'
import { drawnWithLookback, pageWindowLookback } from './windowLookback'
import { keyOf, parseKey, normTf, isIntradayTf, isDateTf, isBreadthSymbol, PERIOD_SEC, STATUS, ACTION, unixToDateLabel } from './types'
import { bucketOf } from './reducer'
import { sessionClampApplies } from './extendedSession'
import { createIndexFeed, daySettleMs, dayAgainMs, dayOpensMs, dayGoodMs } from './indexFeed'
import { DAILY_POLL_MS, barsCountFor } from './network'
import { appHeldVouch } from './heldVouchSwitch'
import { legacyBars } from './adapter'
import { fullBarsFor, firstPaintBarsFor, RTH_VISIBLE_FRACTION } from '../../utils/barsBackfill'
import { PREFETCH_WINDOWS, HISTORY_WINDOW_BARS, prefetchTargetBars } from '../../utils/historyPrepend'
import { pageViewNeed } from '../../components/chart/paintLog'
import { viewShowExtended, viewShowOvernight } from '../../utils/viewSession'
import { isNativeTf, fetchTf, baseBarsFor } from '../../components/chart/timeframes'
import { isCacheCurrentForView, barsBehindFrontier, isHolidayISO, prevSessionCloseUnix, sessionRunningAt, closedSessionCloseUnix, TAIL_LAG_WINDOW_MS, proofLandedAfterClose, dailyCachePaintVerdict, expectedFormingBar, ALL_DAY } from '../../utils/marketSession'
import { sessionFor } from '../../utils/symbolSession'
import { tradingSessionTodayET } from '../../components/chart/tradingTodayMemo'
import { todayOpenOf } from '../../components/chart/liveBarClassify'
import { getTodayBar, todayPackDate, todayPackUsable } from '../../lib/todayPackClient'
import { getExtSessionCached } from '../../utils/extSession'
import { getSnapshot as livePriceSnapshot, leftOutAt } from '../../hooks/livePriceStore'
import { priceSays, packSays, quietVerdict, quietRecord, noteQuietAnswer, wholeToPrev, QUIET_GAPS } from './quietDaily'
import { pressQuietDaily } from '../../components/chart/pressSwitch'
import { deviceCopyFresh, inRegularSession, savedWmBehind, answeredDayBehind } from '../deviceStore/fresh'
import { pairCandidate } from '../../lib/cryptoPairs'
import { deviceDayProvenOf } from './status'
import { deviceTfOf, noteChartSession } from '../deviceStore/extHours'
import { ethOffSeen } from '../deviceStore/ethSwitch'
import { deviceSource } from '../deviceStore/source'
import { batchPhase } from '../deviceStore/readSchedule'
import { deviceStoreKillSeen } from '../../lib/chartSpeed'
import { isAppVisible } from '../../lib/deskVisibility'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { bucketStartUnix, etDateOf, etMinuteOfDay, rthRowCount, rthWalk } from '../../components/chart/barTime'
import { pressExtHourOn, pressExtHourMode, pressDayReturnOn, pressTurnOn, pressDeviceWordOn, pressOffHoursOn } from '../../components/chart/pressSwitch'
import { serverNow, steadyNow } from '../../lib/serverClock'
import { BARSTORE } from '../../components/chart/barStoreSwitch'
import { isKnownTicker } from '../../lib/tickerUniverse'
import { isRatioSymbol } from '../../lib/ratioSymbol'
import { isPairShaped } from '../../lib/pairShape'
import { INDICES_PRESET } from '../../components/chart/symbolSearchModel'
import { packsSkipped } from '../../lib/lightPacks'
import { prefetchTickerMeta as _defaultTickerMeta } from '../../hooks/useTickerMeta'
import { quoteAhead as _defaultQuoteAhead } from '../../hooks/livePriceStore'
import { msSincePressure } from './serverPressure'
import {
  _packStillIngesting, URGENT_MAX_PER_CALL, GRID_WARM_TFS, listPrewarmDisabled, _typedCachePaints,
  tellSymbolWarmers, TYPED_REASK_MS, scanTracing, scanTrace,
} from '../../utils/prefetchBars'

// Lane plumbing the chart imports from the same module — re-exported unchanged so one import
// line can be swapped wholesale.
export {
  _packStillIngesting, _url, joinPendingBars, setPrefetchShowExtended, barsBeforeUrl, barsLaneRequest,
  URGENT_MAX_PER_CALL, GRID_WARM_TFS, listPrewarmDisabled,
  // ⭐ ONE REGISTRY OF COMPANION WARMERS (2026-11-12): a lane with its own per-symbol data (the
  // server-computed indicator columns) registers with the legacy module and is told the symbols
  // BOTH warmers are about to warm. The entry points below announce exactly what the legacy
  // ones do (`prefetch.symbolWarmers.test.js` holds the two side by side).
  registerSymbolWarmer,
} from '../../utils/prefetchBars'

export const DISPLAYABLE = Object.freeze([STATUS.CONTEXT, STATUS.CURRENT])
export const PREPARED = Object.freeze([STATUS.CONTEXT, STATUS.CURRENT, STATUS.UNAVAILABLE])
// ⭐ WHAT THE HANDOFF MAY COMMIT ON: every status in which the chart paints the held rows as its
// candles (chart/useBarSnapshotBars.js PAINTS). `updating` is in it: a key a warm answered
// earlier in this page life, now a few buckets behind, is a full chart the member's own request
// catches up. Measured on production 2026-11-15 (5m, 8 flips): such a key was refused here, the
// handoff waited on a lane-held warm request and the candles came 546-1,180 ms after the key,
// while keys the store judged `context` painted in ~30 ms. `provisional` (a local-only copy
// behind the frontier) stays out: that is the legacy handoff's rule too (`seriesDisplayable`).
/** (2026-12-10) The backstop of a switch's pin (pinForSwitch): past the longest a switch is held (its 4 s guard, and the grace). */
export const SWITCH_PIN_MS = 8000
export const HANDOFF_PAINTS = Object.freeze([STATUS.CONTEXT, STATUS.CURRENT, STATUS.UPDATING])
/** The most linked charts' keys a typed warm fetches beside its own (_fetchLinked): a board's linked group is 2-4 charts. */
export const LINKED_TYPED_MAX = 3
/** (2026-11-29) The linked intraday keys a typed text joins the lake depth of before Enter (the typed warm's byte budget:
 *  each is one key's lake target, network lakeTargetBars). */
export const LINKED_LAKE_MAX = 2
/** (2026-11-28, zero-network plan 1.4) How many of the typed text's likeliest completions are warmed at once
 *  (warmTypedCandidates). The top one also takes the typed slot (warmTypedSymbol: linked charts, the hidden pane). */
export const CANDIDATE_POOL_K = 2   // (2026-11-28, the lead's budget: at most two symbols in flight; SymbolSearch tells two)
/** (2026-12-14) The switch tails asked ahead (`tailAhead`) in flight at once, every lane together: a typed exact ticker's
 *  linked charts (a board's group is 2-4 charts), a hovered row, the list's next rows. */
export const TAIL_AHEAD_MAX = 4
/** (2026-12-30) The bars asked for a name the text is only likely on its way to (`tailAhead`, lane 'guess'): at most this many
 *  reads in any GUESS_QUIET_MS, and none for that long after the server refused this page for asking too fast (a 429). */
export const GUESS_READS_MAX = 40
export const GUESS_QUIET_MS = 60_000
/** (2026-12-29) `liveAhead`: a name on the live stream ahead of its chart leaves it this long after it was last told... */
export const EARLY_LIVE_MS = 5000
/** ...and at most this many of its charts are there (a board's linked group is 2-4). */
export const EARLY_LIVE_MAX_KEYS = 4
/** ...and a ticker the text is most likely only passing through (AA on the way to AAPL) goes on it once the text held this long. */
export const EARLY_PASSING_MS = 160
/** (2026-12-30) ...and at most this many other tickers the text may be share the connection of its likeliest one (`typedBeside`; two of them
 *  until 2026-12-31: components/chart/typedLocal TYPED_LIVE_K). */
export const EARLY_BESIDE_MAX = 4
/** (2026-12-31) `rowsNear`: the list rows beside the one the mouse came to that share its connection (two above, two below)... */
export const ROWS_BESIDE_MAX = 4
/** ...and how often in ROWS_SETS_MS a mouse on its way down a list may take one for them. A pool of quick connections gives four in that
 *  time (lib/streamRebuildDelay QUICK_MAX_EARLY): two are left for the row it stops on, as before. */
export const ROWS_SETS_MAX = 2
export const ROWS_SETS_MS = 2000
/** (2026-12-30) `tfsAhead`: the ticker on show leaves the live stream at its other timeframes this long after the mouse was last on their
 *  buttons... */
export const TFS_LIVE_MS = 15_000
/** ...and these are all there are: 1, 5, 15, 30 and 60 minutes (a custom timeframe is drawn from one of them). */
export const TFS_LIVE_MAX_KEYS = 5
/** (2026-12-14) The keys one `keepTails` call keeps warm: the shown symbol's other intraday timeframes (1, 5, 15, 30, 60). */
export const KEEP_TAILS_MAX = 5
/** (2026-12-14) `keepTails` asks a key's tail this long after its bucket rolled at the earliest (jittered up to
 *  TAIL_LAG_MAX_MS): the server serves the closed minute 1.4-4.2 s after the close (RECHECK_UNTIL_MS), so an earlier ask
 *  comes back a bucket short and spends the key's one ask of the bucket. */
export const KEEP_TAIL_LAG_MIN_MS = 4500
/** (2026-12-14) Of the TAIL_AHEAD_MAX slots, at most this many are `keepTails`' own at once: the rest stay free for the
 *  lanes a switch is about to read (a typed exact ticker's charts, a rested row, the next rows). */
export const KEEP_TAILS_INFLIGHT = 2
/** (2026-12-14) A `keepTails` pass that found its slots full looks again this long after. */
export const KEEP_TAIL_RETRY_MS = 1000
/** `until` for an ensure that must ask the server whatever the held status says (no status satisfies it). */
const ASK_AGAIN = Object.freeze([])
/** ⚰️ (2026-11-25) How long the handoff USED to wait for the tail of a copy behind the clock before it painted the copy as
 *  it is. The switch no longer does (_untilClosed: a copy lacking a closed bar is never painted as it is); kept as a named
 *  interval for the tests that serve a press for one hold. */
export const BEHIND_HOLD_MAX_MS = 250
/** An answer this recent that is still behind the clock is the name not printing: it is not asked again. */
export const BEHIND_RECHECK_MS = 5000
/** D/W/M handoff: a held set paints (the daily paint gate decides how), so it is prepared. */
const DAILY_PREPARED = Object.freeze([STATUS.PROVISIONAL, STATUS.CONTEXT, STATUS.CURRENT, STATUS.UNAVAILABLE, STATUS.UPDATING])

// The legacy timeframe sets (same order: the common switches warm first).
export const ALL_TFS = Object.freeze(['D', '5', '60', '30', '15', 'W', 'M', '1'])
export const SCAN_WARM_TFS = Object.freeze(['D', '5', '60', '30', '15'])
const SCAN_WARM_CAP = 100
const DEEP_WARM_TFS = Object.freeze(['D', 'W', 'M'])
const DEEP_WARM_CAP = 120
const REPLAY_WARM_TFS = Object.freeze(['5', '15', '30', '60'])
/** The rows ahead a date's windowed warm takes (prefetchViewWindow): the list's next rows, never a whole list. */
const VIEW_WINDOW_WARM_MAX = 3
// The typed warm's re-ask window is the legacy module's TYPED_REASK_MS (imported above), never a
// number of this module's: both warmers skip a re-ask on the same rule.
const COOLDOWN_MAX_KEYS = 400
/** The lane of the member's own ask (see `_hydrate`). */
const URGENT = Object.freeze({ urgent: true })
/** ⚡ (2026-12-02) Nothing waits on this hydrate (persist.hydrate `warm`): its IndexedDB reads are held until input is
 *  quiet. Passed ONLY by a warm no display waits on: the list's background warm (`_warmOne` at 'background'),
 *  the list's warm from the edge (never the shown symbol's `own`), the IDB -> memory promotion. Every other hydrate passes nothing and is never held. */
const WARM = Object.freeze({ warm: true })
/** ⭐ (review of #2558, P4-L2) A re-read of a device copy the rule REFUSED: urgent, and asking the device for a copy newer
 *  than the one held (persist.refreshDevice `newer`), so the client's recently-read cache (20 s) cannot answer it with the
 *  very copy just refused. Only where the rule says 'stale'; every other read keeps the cache. */
const URGENT_NEWER = Object.freeze({ urgent: true, newer: true })
/** (2026-12-09) the prepare's one device read where the key holds a saved copy behind the clock (prefetch `_deviceRead`) */
const URGENT_BEHIND = Object.freeze({ urgent: true, behind: true })

/** TERM-033: what a FAILED device-cache hydrate resolves to (`_hydrate`). "Nothing was hydrated",
 *  never an answer: the caller takes its verdict on the store as it stands, so the key is asked of
 *  the server like any key the cache does not hold. */
const NOTHING_HYDRATED = null
const nothingHydrated = () => NOTHING_HYDRATED
/** TERM-033: what a neighbor hold's deep window resolves to when the store's `scrollBack` THREW
 *  (`createNeighborHold` → `deepen`). "This window did not arrive", never "nothing older": it ends
 *  that ROW's deepening for now (the chart's own loader asks again when the member lands on it),
 *  and the hold goes on to the next row. Shaped like a refused window (`ok: false`) so the one
 *  stop rule there reads it; `failed` says which kind of stop it was. */
const DEEP_WINDOW_FAILED = Object.freeze({ ok: false, failed: true, added: 0 })
const deepWindowFailed = () => DEEP_WINDOW_FAILED

/** Re-ask cooldown of a key the server already answered (see header). */
export function cooldownMs(tf) {
  const t = normTf(tf)
  if (isIntradayTf(t)) return Math.max(60_000, PERIOD_SEC[t] * 1000)
  return DAILY_POLL_MS
}

const _isSym = (s) => typeof s === 'string' && /^[A-Z0-9][A-Z0-9.^-]{0,11}$/i.test(s.trim())

/**
 * ⭐ THE ONE VIEW → STORE KEY FUNCTION. The store key a chart showing (sym, tf) with extended
 * hours `showExtended` reads — a custom tf reads its native base, `window` is a replay slice.
 * The chart (useBarSnapshotBars.chartKeyFor) and every facade call (keyFor) go through it, so a
 * prepare / peek can never name a different key than the pane it is for: only 60m differs by
 * session (`_60` RTH grid vs `_60e` clock grid), and the pane's own setting decides — never a
 * process-global guess. Null when (sym, tf) has no store key.
 */
export function viewKeyFor(sym, tf, { showExtended = false, window = null } = {}) {
  if (!sym || tf == null) return null
  const native = normTf(tf) ? tf : (isNativeTf(String(tf)) ? null : fetchTf(String(tf)))
  if (native == null || !normTf(native)) return null
  // (2026-12-31, `uct.press.offHours`) a coin's chart shows every hour whatever its board says (StockChart `_pairId`), so its 1h key is that one
  try { return keyOf({ sym: String(sym), tf: native, session: showExtended || _allDay({ sym }) ? 'eth' : 'rth', window }) } catch { return null }
}

/**
 * @param {object} [o]
 * @param {object} [o.store]   createBarStore() instance (default: the app's one store)
 * @param {(sym:string) => void} [o.tickerMeta]  company-meta warm (legacy side effect)
 * @param {(sym:string) => void} [o.quoteAhead]  the header's quote of the likeliest typed name (`tailAhead`)
 * @param {() => boolean} [o.packIngesting]
 * @param {() => boolean} [o.extended]  the view's session (utils/viewSession, the one owner)
 * @param {() => number} [o.now]
 * @param {(fn:Function, ms:number) => any} [o.setTimer]
 * @param {(fn:Function, ms:number) => any} [o.setTrimTimer]  the neighbour trim's one-shot (createNeighborHold `trimPass`);
 *   default `setTimer`. Its own hook, so a caller counting the tail's timers counts them alone (prefetch.tailCurrent M2a)
 * @param {(h:any) => void} [o.clearTrimTimer]  its clear; default `clearTimer`
 */
// ⚡ A SHORT STORED INTRADAY SERIES IS NOT WARM (#1314, ported from utils/prefetchBars.js
// `_shortIntraday`). Measured on production: 34 of 40 hourly charts first drew with fewer than 200
// bars, because the intraday pack seeds a short series for every name and every warmer counted any
// displayable series as warm, however short. A stored intraday series shorter than half the chart's
// first-paint window is warmed to the full window (the store merges under what it holds: nothing
// gets shallower). ⛔ ONCE PER KEY: after this module got an answer for the key, a series still that
// short is all the server holds (a recent listing, a shallow timeframe); the rule stands down for
// SHORT_FULL_TTL_MS, so the load is exactly an empty store's: one full window per key.
export const SHORT_FULL_TTL_MS = 6 * 3600 * 1000

/** How long the symbol handoff waits for the cache read before it asks the server anyway (the
 *  legacy chart's `_IDB_TAIL_WAIT_MS`). */
export const HYDRATE_WAIT_MS = 120
/** How long the typed warm waits on a cache read before it asks anyway (see _warmTypedIntraday). */
export const INTENT_HYDRATE_RACE_MS = 60
/** How long a list selection must rest before the hold deepens the next rows (createNeighborHold
 *  `deep`). Past the chart's own DEEP_ARM_MS (250) and its first window, so the visible chart's
 *  deep history always goes first. */
export const NEIGHBOR_DEEP_MS = 500
/** How long a switch's prepare must still be waiting before it starts a lake load its view does not need (`_lakeDue`: the
 *  slow-answer race). The chart's own rule for its older history, useBarSnapshotBars DEEP_ARM_MS ("how long a chart must
 *  rest on (symbol, timeframe) before its older history starts loading"); prefetch.passThrough.test.js holds them equal. */
export const LAKE_REST_MS = 250
/** The margin of a first frame's lake read (`_frameBars`): one extended session, 04:00-20:00 ET, in seconds. */
export const FRAME_MARGIN_SEC = 16 * 3600
/** The most server windows the hold asks per row ahead, deepening it to the page's widest view (pageViewNeed). */
export const NEIGHBOR_DEEP_MAX_WINDOWS = 6
/** D/W/M: how long a list selection must rest before the hold fetches the next rows' deep sealed
 *  history (createNeighborHold `deepenDates`). The visible daily chart joins its own history before
 *  it paints (~100 ms after the key when nothing was primed), so this follows it; a held key (rows
 *  ~33 ms apart) never starts one. */
export const DATE_NEIGHBOR_DEEP_MS = 150
/** D/W/M: the longest the hold waits for one row's history join before it goes on to the next. */
export const DATE_NEIGHBOR_JOIN_MS = 3000
/** How many of the shown symbols' OWN deep histories (a chart's dwell, `prefetchAllTimeframes` `ownSignal`) are out at
 *  `urgent` at a time on the page: one symbol's D, W and M. The lane gives non-visible requests two slots, urgent ones
 *  first in the order asked: a board of nine charts dwelling at once put 18 - 27 histories ahead of every real urgent
 *  read. The rest ask at `grid` and are raised by the press that shows them. */
export const OWN_URGENT_MAX = 3
/** The neighbor deepening's switch: on unless 'uct.deepNeighbors' (or the chart's whole intraday
 *  deep history, 'uct.intradayDeepBackfill.enabled') is '0' in this browser. */
export function deepNeighborsEnabled() {
  try {
    if (typeof localStorage === 'undefined') return true
    return localStorage.getItem('uct.deepNeighbors') !== '0'
      && localStorage.getItem('uct.intradayDeepBackfill.enabled') !== '0'
  } catch { return true }
}
const LOCAL_PAINTS = Symbol('local copy paints')
const LAKE_PAINTS = Symbol('lake copy painted')
/** (2026-12-14) a prepare's race won by the held copy, a server answer on it proving it current and covering the view
 *  (createPrefetch `_coverWatch`) */
const HELD_COVERS = Symbol('held copy covers the view')
/** How long after Enter a lake copy may be committed ALONE (the server has not answered): a normal
 *  answer (~70-300 ms) lands first and the chart paints it with the lake's depth already joined. */
export const LAKE_ALONE_MS = 450
/** A lake copy whose newest bars are NOT current for the view (during the session the lake never
 *  holds today's bars) waits for the server's answer, so the chart paints once with the newest bars
 *  in place; past this it is committed anyway (the answer then adds the newest bars). Measured
 *  2026-11-18 on production: never-opened tickers' first answers 485-926 ms. */
export const LAKE_BEHIND_MAX_MS = 1200
/** After an answer (or a saved copy) that paints, how long the handoff waits for the lake's whole
 *  depth to join it, so the first paint is the whole chart and nothing loads in view afterwards.
 *  550, not 350 (2026-11-18): on production, never-opened 5m tickers' lake loads landed 441-458 ms
 *  after the key (4/4), so a held copy painted alone at ~370 ms and the depth redrew the averages
 *  ~80 ms later. A lake already in the browser joins in tens of ms; only a cold load waits. */
/** ⛔ (review of #3063) A DEVELOPING BAR NOTHING FEEDS IS NOT THE FRONTIER FOR LONG: a copy whose forming bar no stream
 *  keeps live and that was last written (its `rev`, ms) more than this ago shows the bucket as it was then (a 60m bar read
 *  at 10:35, pressed at 11:20: 45 minutes of trades missing). The press then holds for its own answer (the timeframe
 *  hold, useBarSnapshotBars). ⛔ NOT the symbol switch: its rules for a saved / warmed copy at the frontier (prefetch
 *  typedStale, scanWarmTrace, useSymbolHandoff.deviceNoKey) paint it and let the answer update it; a symbol-path change
 *  is its own decision (review of #3063). */
export const DEV_STALE_MS = 10_000
/** Was `dev` (a snapshot's developing bar) last written more than DEV_STALE_MS before `nowMs`? (no rev: its answer's
 *  verified-through time; neither: stale) */
export function devWrittenStale(dev, s, nowMs) {
  if (!dev) return false
  const at = Number.isFinite(dev.rev) ? dev.rev : (Number.isFinite(s?.verifiedThrough) ? s.verifiedThrough * 1000 : null)
  return at == null || nowMs - at > DEV_STALE_MS
}
// ── THE CLOSED SESSION'S EDGE (2026-11-28, the cloud A/B's ACGLN M -> 1m presses: 125-252 ms, all of it the hold waiting on
// a 570-byte `since=` delta answered with one row, on a Saturday) ────────────────────────────────────────────────────
// (the closed-session calendar, prevSessionCloseUnix / sessionRunningAt / closedSessionCloseUnix, lives in
// utils/marketSession since 2026-12-08: the currentness rule there judges a copy against the same close. Re-exported.)
export { prevSessionCloseUnix, sessionRunningAt, closedSessionCloseUnix }
/** Does snapshot `s` carry the SERVER'S PROOF that its rows are complete through the close `closeUnix`: `verified_through`
 *  (the provider asked after that close and nothing newer was published: server bars_fetch `_mark_tail_verified`) at or
 *  past it, its newest answer not `unverified`? Never rows alone: a thin name's last print is often not the session's last
 *  bucket (ACGLN 1m 12:58 on a 13:00 half day). The proof is the snapshot's own (one key: one symbol, timeframe and
 *  session) and travels with its saved copy (persist encodeMeta / decodeEntry `verified_through`). */
export function provenThroughClose(s, closeUnix) {
  return closeUnix != null && !!s && Number.isFinite(s.verifiedThrough) && s.verifiedThrough >= closeUnix
    && s.tailStatus !== 'unverified'
}

export const LAKE_JOIN_WAIT_MS = 550
/** D/W/M: the longest the daily handoff's prepare waits, from Enter, for the deep history to join
 *  the tail answer (prepareDailyForDisplay). Just under the handoff's own bound (useSymbolHandoff
 *  DAILY_HOLD_MAX_MS = 400), so the prepare's outcome, not the hang guard, commits. */
export const DEEP_JOIN_WAIT_MS = 380
/** (2026-12-30) The date note's days (`askDays`): asked again for the same ticker this long after the last ask, no sooner. */
export const DAYS_ASK_AGAIN_MS = 60_000
/** (2026-12-10) The most older windows a prepare asks for a view wider than its rows (`_olderForView`). */
export const OLDER_READS_MAX = 8
/** ⛔ (2026-12-14, the extended-hours sweep of 12-14: XLPM 5m, JHMC 15m, ZCBG 15m held to the 4 s hang guard with the prepare
 *  still on its older windows, `wait=older:3578-3971`) THE LONGEST A PREPARE WAITS FOR ITS OLDER WINDOWS, counted from the
 *  prepare's start (`_olderForView`): past it the prepare reports on the rows held, and the window still out lands behind the
 *  view's left edge when it comes (the switch's own bound, useSymbolHandoff REPORTED_HOLD_MAX_MS, decides what is shown). A
 *  wide view covered in a few windows reports inside it, as before (prefetch.olderForView O1). */
export const OLDER_WAIT_MAX_MS = 1000
/** The edge warm of a list (edgeWarmList): the chart timeframes that warm (the chart's own, then 60m,
 *  the deepest and slowest cold), the rows per list, the keys per page (each ~1 index GET + 2-23 HEADs),
 *  and how long after the latest list it starts. */
export const EDGE_WARM_TFS = Object.freeze(['60', '30', '5'])
export const EDGE_WARM_CAP = 40
export const EDGE_WARM_PAGE_BUDGET = 200
export const EDGE_WARM_DELAY_MS = 1500
/** historyFeed.edgeWarm's answer when the edge refused the member (401/403): the warm stops for the page. */
export const EDGE_WARM_REFUSED = -1
/** How long a typed text the daily pack does not know may wait for the lake's answer to "is it a
 *  ticker?" (its index: one edge round trip) before the warm gives up on it. */
export const INTENT_LAKE_INDEX_WAIT_MS = 400
/** A neighbour hold's boundary ask waits this long after a bucket boundary (so the server holds the bucket that closed),
 *  JITTERED per hold per boundary, uniform in [MIN, MAX]: a fleet's holds never ask in the same instant (review of #2619). */
export const TAIL_LAG_MIN_MS = 2000
export const TAIL_LAG_MAX_MS = 8000
/** A neighbour hold re-asks one row's tail at most this often per bucket (a name that is not printing stays behind)... */
export const TAIL_REASKS_PER_BUCKET = 2
/** ...and its second ask in a bucket at least this long after the first. */
export const TAIL_REASK_SPACING_MS = 4000
/** A boundary ask that left a row still behind (the server had not stored the closed bucket yet) is tried once more, this
 *  long after it, inside the same bucket. */
export const TAIL_RETRY_MS = 5000
/** The boundary timer runs only this long after the member last CHANGED the selection (a key press, a click on a row). */
export const TAIL_ACTIVE_MS = 3 * 60_000
/** (re-review of #2619 (B)) A HARD cap: at most this many tail asks of one hold in flight at once. */
export const TAIL_MAX_INFLIGHT = 3
/**
 * ⭐ THE ROWS AHEAD STAY RESIDENT UNTIL THE MEMBER REACHES THEM (replay of the minute feed, 2026-11-24, store off, 1m + 15m,
 * S&P 500, one press per 2.5 s: 55% of next-row presses waited because the row's server answer had been EVICTED before the
 * press). The registry keeps DEFAULT_MAX_KEYS entries, least recently used out first (registry.js `_evict`). The list
 * warms a row when it scrolls into view, ~26 rows before the member reaches it, and every press adds the pressed row's
 * other timeframes and the next rows' keys (~8 a press): a row ahead, last used at its warm, is OLDER than every row
 * just pressed, so it went first (prefetch.keepAhead.test.js K1: from press 16, one row a press, each just before the
 * hold's +-6 reached it) and came back as a LOCAL copy the switch refuses and asks for IN FULL. A list's hold now also
 * PINS the next NEIGHBOR_KEEP_AHEAD rows in the scan direction (`keep`), released as the member passes them, on a reversal
 * (only the new direction's rows are kept) and on a jump: the eviction takes the rows the member has passed and the keys
 * no list is about to show, never the ones ahead.
 * ⛔ ONLY AN ENTRY HOLDING ROWS IS PINNED (the list's warm filled it). `acquire` of an absent key makes an EMPTY entry,
 * and an entry can exist EMPTY (a hydrate's IndexedDB read in flight, a shed or failed warm: review of #2691, LOW-2); the
 * first looks that hydrate only a key the registry does not hold (peekBars, holdsBars) would never see that row's mem
 * and IndexedDB copies past a pinned empty entry. A row not filled yet is pinned at the first `set` after its warm
 * filled it. Nothing is read or asked for a kept row: the list's own warm fills it.
 * No cap changes: at most this many more entries per hold (each the warm's first-paint bars, 960-1,199 rows).
 */
export const NEIGHBOR_KEEP_AHEAD = 30
/**
 * ⛔ ...AND AT MOST THIS MANY IN ALL, ON THE WHOLE PAGE (review of #2691, MEDIUM-1). One hold per timeframe of a list: a
 * colour with five chart timeframes had five holds pinning 30 rows each, ~185 of the registry's 200 keys with their +-6,
 * and every warm no list pins (the typed and hover warms, the dwell's, another list's) was evicted within a few later
 * warms. The holds keeping rows share this total, nearest rows first: 30 each for one or two holds (the 1m + 15m board
 * unchanged), 20 for three, 15 for four, 12 for five. A hold that joins trims the others at once; one that leaves
 * (clear, or a `set` with no keep) gives its share back at their next `set`.
 */
export const NEIGHBOR_KEEP_TOTAL = 60
/** (2026-12-11) The views' worth of newest rows a pinned row that is not about to be shown keeps (createNeighborHold `set`):
 *  newest rows enough that its view DRAWS twice the page's widest view (`_rawRowsForView`: a regular-hours view of a key
 *  with extended rows draws ~41% of them), so a press onto it is never short of its view. */
export const NEIGHBOR_TRIM_VIEWS = 2
/** (2026-12-11, review of #4776) ...and only a row out of the hold's `deep` rows for this many selection changes (two rows
 *  past them, one row a press; a caller that names no selection counts each `set`) ... */
export const NEIGHBOR_TRIM_MOVES = 2
/** ...and for this long: arrowing back and forth at the deep rows' edge never trims and re-deepens a row in turn. */
export const NEIGHBOR_TRIM_AFTER_MS = 5000
/** Does the entry hold rows (closed or the developing one)? What a kept row must hold to be pinned (see above). */
const _holdsRows = (s) => !!s && (s.bars.length > 0 || !!s.developing)
/** (review of fb6fed4328, MEDIUM-1) THE SERVER'S WRITE LAG. A tail answer that lands exactly ONE bucket behind within
 *  TAIL_LAG_WINDOW_MS of the boundary means the server has not stored the bucket that just closed: the hold asks that row
 *  again TAIL_LAG_RETRY_MS after the landing, then twice that, at most TAIL_LAG_RETRIES times per row per bucket, on its
 *  own timer, which a press does not cancel. A row more than one bucket behind is a name not printing: never retried. */
export const TAIL_LAG_RETRY_MS = 1000
export const TAIL_LAG_RETRIES = 2
// (2026-12-09) defined beside the one currentness rule that reads it too (marketSession intradayBarCurrentness)
export { TAIL_LAG_WINDOW_MS }
/** (2026-12-10) A name holding this many bars in a row, up to the one the server has not proved, trades in every bar
 *  (createPrefetch `_tradesEveryBar`). */
export const ACTIVE_BARS = 10
/** (2026-12-10) A SWITCH HELD ON ITS NEWEST CLOSED BAR ASKS AGAIN this long after its last answer (createPrefetch
 *  `recheckBehind`). Measured on production, pre-market, nine 1m closes: the market's minute (the bar of an active name, the
 *  proof of a quiet one) is served 1.4 to 4.2 s after the close, the proof 5.3 to 5.6 s after it (2026-12-11).
 *  ⭐ (2026-12-15) WHILE THE HOLD STANDS: the 4.3 s (8 s for 'proof-short') limits after the close are gone. They stranded a
 *  switch made later in the minute (TSHA 1m, 10.9 s after the close, its answer in 83 ms: held to the 4 s guard).
 *  ⛔ COST: only a switch still held after its prepare reported asks; RECHECK_MAX (hooks/handoffBudget) small `newest` reads
 *  of it at most, none past its own hang guard, spread over the second by each member's own click. */
export const RECHECK_MS = 1000
/** ⭐ (2026-12-13) How long after a session's close the server's answer is that session's last word on it (newestBarWhy):
 *  its proof of "no trade" trails its clock by LIVE_LATE_S (30 s, api/services/bars_live_store) and its store lands a minute
 *  7-42 s late at worst; past both, nothing more of the closed session is coming before the next one opens. */
export const CLOSED_ANSWER_SETTLE_MS = 60_000
/** The refusals of `newestBarWhy` that the bar, or its proof, landing can end (and null, recheckBehind: only the newest bar
 *  unproved). ⛔ Not 'gap': the re-ask starts at the newest row (the forming one), after the missing bar, and cannot bring it. */
const RECHECK_WHY = Object.freeze(new Set(['proof-short', 'active', 'printing', 'open']))
/** ⭐ (review of #2721; owner: "no lag, proper instant feeling") The longest a switch holds the previous chart for a copy
 *  lacking a closed bar (_untilClosed): its own ask or the row's push stream, whichever brings the bar first; then what the
 *  server answered paints, under its honest status (UPDATING while it still lacks the bar). */
export const ROLL_HOLD_MAX_MS = 400
/** ⛔ (review of #2721 round 2) Rule a ("no frame for M = no trade") holds for the NEWEST closed bucket only this long after
 *  its end: until then "no frame" can mean "not delivered yet" (the server's 0.25 s ahead poll plus 100-300 ms delivery). Inside
 *  it the copy is behind: the roll hold, then UPDATING. (Every missing bucket older than M closed a bucket ago: no margin.) */
export const RULE_A_MARGIN_MS = 1500
/** ⭐⭐ (2026-12-30, `uct.press.turn`) A BAR THAT CLOSED A MOMENT AGO IS NOT WAITED FOR (createPrefetch `_justTurned`). How long after a turn
 *  the server's answer may show without it (the market's last minute, and with it the proof, was 4 to 10 s late on 2026-12-30)... */
export const TURN_ANSWERED_MS = 15_000
/** ...while that answer landed no longer ago than this (a later look asks again: recheckBehind)... */
export const TURN_ANSWER_AGE_MS = 1000
/** ...and how long a copy answered before the press may. ⛔ Under 3 s: from there on the server has most of these bars. */
export const TURN_HELD_MS = 2500
/** ...and how long the chart itself draws the device's (deviceRefusalOf `turnMs`): what the switch has just shown is not refused there. */
export const TURN_DRAWN_MS = TURN_HELD_MS + 500
/** Entry fields that say more is amiss than one bar: a repair due, a gap, local rows kept (heldVouch's list, less the forming candle). */
const TURN_REFUSES = Object.freeze(['needsFull', 'error', 'pendingHistoryRev', 'stagedRise', 'liveGapFrom', 'extGapFrom', 'localHoleFrom', 'keptFrom'])
/** ...for a copy no server has answered (`_deviceSettled`): `needsFull` is true on every one of them; a repair due is named by `invalidatedFor`. */
const JOINED_REFUSES = Object.freeze(['error', 'pendingHistoryRev', 'stagedRise', 'liveGapFrom', 'extGapFrom', 'localHoleFrom', 'keptFrom', 'awaitingClosed', 'priceDispute'])
/** (2026-12-31) How old the coin server's own copy may be for its answer to be the last word (`_coinSaid`; api/crypto_bars BEHIND_S: an older
 *  one it reads again, and the next answer waits for that). */
export const COIN_READ_MS = 60_000
/** The no-trade watermark's `since` must precede the first missing bucket's open by this much (review of #4354, N1). */
export const PROOF_EDGE_GUARD_MS = 1000
/** (review of #2721, LOW) How often a hold re-checks its rows ahead on the push stream: released when the page turns hidden
 *  or the session ends; a row the page cap refused is asked once more. */
export const LIVE_RECHECK_MS = 10_000
/** ⭐ (2026-11-25) The travel-direction rows a hold puts on the push stream (`set(..., { live })`), per hold. The page's own
 *  cap is the store's NEIGHBOR_LIVE_MAX_KEYS. */
export const NEIGHBOR_LIVE_ROWS = 2
/** (re-review of #2619 (B)) Selection changes closer than this are a SWEEP (a held arrow repeats every 30-90 ms): the tail
 *  asks nothing while it lasts, and asks its rows this long after the last change (the row the member stops on).
 *  (review of fb6fed4328, LOW-MEDIUM-2) 120 ms, not 250: deliberate tapping is ~150-250 ms between presses and is not a
 *  sweep (each tap asks its rows, ~150 ms ahead of the next tap); an OS key repeat (~33 ms Windows, ~90 ms macOS) is. */
export const TAIL_SWEEP_MS = 120
const SHORT_FULL_MAX = 4000

/**
 * ⛔ THE ONE DEVICE REFUSAL (reviews of #2549 P2-M1, #2554 P3-M1 / P3-M2): why an entry holding a device copy's rows
 * (reducer `deviceRows`) and no server answer may not be a first frame now, or null. PURE: the snapshot, the view's
 * session, the stamp of the device copy the entry holds (persist.deviceThroughOf) and the clock. Asked by every door of
 * the switch (createPrefetch `_deviceRefusal`) AND by the chart's own paint rule (useBarSnapshotBars: a first mount, a
 * timeframe change), so the two can never disagree. Null for an entry with no device rows: never anything with the
 * store off.
 *   'ext-hours' an EXTENDED view of a key both sessions share (1/5/15/30): the device copy is the regular-session view
 *               (review of #2189), and the server's answer would add the pre/post-market bars after the paint.
 *               ⛔ (2026-12-26) Not the ones OLDER than the answer: those days kept the device's regular-session rows alone
 *               and the lake joins only deeper rows, so they lacked their pre/post-market bars for good. The answer's
 *               first extended read now cuts that band (reducer applyRest rule 1, extBand.js) before this rule lets go.
 *               Not a copy of both sessions (2026-12-10, the extended-hours packs: reducer `deviceExt`), which is held to the
 *               extended clock instead; the 24-hour view is refused still (its night bars are in no pack): the chart that
 *               shows it by its own word (`overnight`), and at a switch every chart while one on the page does
 *   'stale'     not complete through the last 2 minutes / the last closed session (deviceStore/fresh.js), and, while
 *               the regular session is open, not complete through the START of the key's current bucket (P3-M1): the
 *               device then lacks (part of) the bucket that just ended. A 1m copy never carries a forming row, so in
 *               the first seconds of every minute it simply LACKED the minute that just closed and painted; a 5m-60m
 *               copy short of the bucket that just rolled is the same case, which a separate 'rolling' rule used to
 *               catch: this one covers it (the push-closed short row included: its bucket ended at the current
 *               bucket's start, after the stamp), so 'rolling' is gone.
 *               ⭐ (2026-12-30, `uct.press.turn`) ...but for the first `turnMs` after a bucket ends: then complete through
 *               the minute BEFORE that end is enough (_deviceTurn; the server's answers: createPrefetch _justTurned).
 * `nowMs`: the SERVER'S time (lib/serverClock.serverNow), named by every caller; none named reads 'stale' (fresh.js).
 */
export function deviceRefusalOf(s, { extended = false, through = null, nowMs, killed = false, ethOff = ethOffSeen(), overnight = viewShowOvernight(), turnMs = TURN_HELD_MS } = {}) {
  if (!s || s.deviceRows !== true || s.restSeen) return null
  // ⛔ A KILL SEEN ON THIS PAGE (review of #2565, P6-L2): the device's rows stop painting with its worker. The rollback for
  // wrong device data must reach the rows an open page already holds, not only its next reload. `killed`: the caller's
  // lib/chartSpeed.deviceStoreKillSeen(), a plain boolean the client's beat sets (no cookie read per switch).
  // (2026-12-30) `ethOff`: the server took the extended copies back while this page was open (deviceStore/ethSwitch.ethOffSeen):
  // their rows stop as every device row does at a kill, on any view; the ordinary copies' paint on.
  if (killed || (ethOff && s.deviceExt === true)) return 'killed'
  const p = parseKey(s.key)
  if (!p) return null
  const intraday = isIntradayTf(p.tf)
  const ext = intraday && (p.session === 'eth' || (p.session == null && extended === true))
  if (ext && (s.deviceExt !== true || overnight || viewShowOvernight())) return 'ext-hours'
  if (!deviceCopyFresh(through, p.tf, nowMs, { extended: ext })) return 'stale'
  if (intraday && (ext ? sessionRunningAt(Math.floor(nowMs / 1000), true) : inRegularSession(nowMs))) {
    const start = bucketOf(Math.floor(nowMs / 1000), s)
    if (!(through >= start) && !_deviceTurn(through, start, s, ext, nowMs, turnMs)) return 'stale'
  }
  return null
}
/**
 * ⭐ (2026-12-30, `uct.press.turn`) THE DEVICE'S COPY IN THE FIRST SECONDS AFTER A BAR CLOSES. The device has a minute 7 to 10 s after it
 * ends, so on a 1m chart its copy was refused for that long in every minute: of 43 presses in the first 6 s none was shown from it, of 100 later
 * in the minute about 14; with the server's answer, only 21 of 100 of the first 2.5 s' presses were in time (the runs of that day).
 * The candle that closed less than 3 s ago is not one the chart must have yet. It is allowed when it is ALL that is missing:
 * complete through the minute before `start`, and the bar that just closed not the session's first (it can rescale the chart).
 * ⛔ The guard is there for WRONG pictures (a copy minutes old, a hole, yesterday's), and there it stands, as it does from `turnMs` on.
 */
const _deviceTurn = (through, start, s, ext, nowMs, turnMs) => pressTurnOn() && nowMs - start * 1000 < turnMs && through >= start - 60
  && etMinuteOfDay(bucketOf(start - 1, s)) > (ext ? 240 : 570)

/** The refusals of a delta answer that only a full read repairs (reducer.applyRest), and that prefetch.ensure repairs. */
export const FULL_READ_FOR = Object.freeze(new Set(['history_rev', 'cache_key', 'adj_basis', 'restored_seal']))
/** (diagnostics) how many keys' last prepare-error reasons are kept (`prepareErrorWhy`). */
export const ERR_WHY_MAX = 300
/** (2026-12-30, createPrefetch `typedAhead`) how many timeframes a typed text's first completions are read at, and how many names at D / W / M */
export const AHEAD_TFS = 3
export const AHEAD_DEEP_NAMES = 4

/** (2026-12-30) A KEY'S CANDLES ARE COUNTED ON THE KEY'S OWN GRID (`p`: types.parseKey). The extended 1h chart's (`_60e`) are the clock's
 *  hours, with `uct.press.extHour` (chart/pressSwitch); every other's is barTime's default. */
const CLOCK_HOURS = Object.freeze({ grid: 'clock' })
const _gridOf = (p) => (p.grid === 'clock' && pressExtHourOn() ? CLOCK_HOURS : undefined)
/** (2026-12-31, `uct.press.offHours`) Is it a coin's chart, which is always in its session (marketSession ALL_DAY)? */
const _allDay = (p) => sessionFor(p?.sym, false) === ALL_DAY
/** Where the candle of `p`'s chart that holds `sec` starts, and where it ends (unix s). */
const _startOf = (sec, p) => bucketStartUnix(sec, p.tf, _gridOf(p))
const _endOf = (sec, p) => bucketEndUnix(sec, p.tf, _gridOf(p))

/** Could the chart state `sym`'s daily bar of today itself, with no request (its today seed: chart/useLegacyChartBars
 *  resolveDailyTodaySeed: a trading day, not in pre / post market, the live-price row or the today pack)? Its price-sanity
 *  check is the chart's own and is not asked: a seed it would reject reads as one here (the hold is then not taken, as
 *  before it existed). */
function _dailySeedable(sym) {
  try {
    if (!tradingSessionTodayET()) return false
    const sess = getExtSessionCached()?.session
    if (sess === 'pre' || sess === 'post') return false
    const q = livePriceSnapshot()?.[sym]
    if (q && !q.ext_session && todayOpenOf(q) && q.day_high > 0 && q.day_low > 0) return true
    return todayPackUsable() && !!getTodayBar(sym)
  } catch { return true }
}

/** The two witnesses of the page for `sym` at `nowMs` (quietDaily.js header): { price, pack }. Any doubt is 'none'. */
function _quietWitnesses(sym, nowMs) {
  let price = 'none', pack = 'none'
  try { price = priceSays(livePriceSnapshot()?.[sym], leftOutAt(sym), nowMs) } catch { price = 'none' }
  try { pack = packSays({ usable: todayPackUsable(), date: todayPackDate(), bar: getTodayBar(sym) }, nowMs) } catch { pack = 'none' }
  return { price, pack }
}
/** (diagnostics) when a record looks for the server's answer again, beside the network's own signal (`quietSeen`), ms after the press */
const QUIET_LOOKS_MS = [1000, 2500, 6000, 15_000]

export function createPrefetch(o = {}) {
  const S = () => o.store ?? getBarStore()
  const tickerMeta = o.tickerMeta ?? _defaultTickerMeta
  const quoteAhead = o.quoteAhead ?? ((sym) => _defaultQuoteAhead(sym))
  // (may the daily pack still be on its way, so that a ticker it lacks says nothing? On a browser it never reaches, always)
  const packIngesting = o.packIngesting ?? (() => packsSkipped() || _packStillIngesting())
  const extended = o.extended ?? viewShowExtended
  // ⭐ (2026-11-25) THE SERVER'S CLOCK (lib/serverClock.js): every roll and bucket decision below reads it, never the
  // member's own clock (6 s slow on the session-open test PC: copies a closed bar short painted in the key task).
  const now = o.now ?? serverNow
  // ⭐ (2026-12-10) HOW LONG AGO, AND HOW LONG STILL: the steady clock (lib/serverClock steadyNow), for every age, cooldown
  // and wait. `now` says what time it is (a bar's close): it stands still while a fast PC is being corrected, and steps back
  // once. ⛔ The two are never subtracted from each other.
  const steady = o.steady ?? o.now ?? steadyNow
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = o.clearTimer ?? ((h) => clearTimeout(h))
  const setTrimTimer = o.setTrimTimer ?? setTimer
  const clearTrimTimer = o.clearTrimTimer ?? clearTimer
  const deepNeighbors = o.deepNeighbors ?? deepNeighborsEnabled
  const visible = o.visible ?? isAppVisible
  const inSession = o.inSession ?? (() => inRegularSession(now()))
  /** May a list ask ahead for `key` now: in the regular session, a coin's row at every hour. */
  const _tradesNow = (key) => inSession() || _allDay(parseKey(key))
  const random = o.random ?? Math.random
  const seedable = o.seedable ?? _dailySeedable
  const quietWitnesses = o.quietWitnesses ?? _quietWitnesses
  const quietMode = o.quietMode ?? pressQuietDaily

  /** key → {at, gen} of the last request this module caused (cooldown). */
  const asked = new Map()
  /** key → Set of the waiters `watch` holds for it: woken once more when `ensure` notes the key's answer (see watch). */
  const watchers = new Map()
  const _wakeWatchers = (key) => { const set = watchers.get(key); if (set) for (const fn of [...set]) fn() }
  /** (2026-12-30, pressSwitch `indexClock`) an index name's copy, judged by when the server read its source (indexFeed.js) */
  const idx = createIndexFeed({ now, startOf: _startOf, endOf: _endOf, clockHours: _gridOf, sessionOpen: _sessionOpenUnix })
  /** ⭐ (2026-12-29, `uct.press.vouch`) WHO SAYS THAT NOTHING TRADED SINCE A HELD COPY (heldVouch.js: the rule), or null: off. */
  const vouch = (o.heldVouch ?? appHeldVouch)({
    peek: (key) => S().peek(key), keys: () => S().registry.keys(), answeredAt: (key) => S().network?.lastAnsweredAt?.(key) ?? null,
    wake: _wakeWatchers, now, visible, source: o.deviceSource ?? deviceSource,
  })
  /** key → number of prepares running (they own the key's request; see header). */
  const preparing = new Map()
  /** Deferred prefetch batch: key → {priority, depth} (flushed on a microtask). */
  let batch = null
  /** key → { c: AbortController, owners: Set } of the latest urgent prefetchBars calls that asked it. ⛔ (review of #3024)
   *  OWNED PER CALLER: six embedded <Watchlists> (WatchlistWidget, the scanner's results, a list subscription, the period
   *  sort, ETF holdings, a breadth drill) share this one map, so one list dropping a family (or passing a row) aborted
   *  another list's in-flight urgent rows. A key is aborted only when the LAST owner that asked it gives it up. */
  const urgentCtl = new Map()
  /** The owner of an urgent call that names none (the screener, the neighbour warm): they share one, as before. */
  const URGENT_ANON = Symbol('urgent-anon')
  /** `owner` gives up `k` (its row passed, its family dropped): aborted when nobody else still wants it. ⛔ THE ONE GUARD:
   *  a caller that never asked `k` gives up nothing (deleting an absent owner leaves the set as it was); no pre-check
   *  repeats it (review of #3064: two copies, and mutants O1/O2 could not tell them apart). */
  const _giveUpUrgent = (k, e, owner) => {
    e.owners.delete(owner)
    if (e.owners.size) return false
    e.c.abort(); urgentCtl.delete(k)
    return true
  }
  /** key → the bucket a next row was asked again in after a roll (_reaskNext: once per row per bucket). */
  const nextReasked = new Map()
  /** The opt-in scan-warm trace's urgent call counter (utils/prefetchBars scanTrace; 0: not traced). */
  let traceCalls = 0
  /** What the trace says of a copy: held at all, its status, server answer or local, rows, tail, buckets behind the clock. */
  function _traceCopy(key, s) {
    if (!s) return { held: false }
    const rows = s.bars?.length ?? 0
    return {
      held: true, status: s.status ?? null, rest: !!s.restSeen, rows,
      tail: rows ? s.bars[rows - 1].t : null, dev: s.developing?.t ?? null, behind: _bucketsBehind(key, s),
    }
  }
  const intentTimers = new Map()
  let intentSym = null   // the row the pointer came to last
  /** The neighbour holds keeping rows ahead now (`keep`): they share NEIGHBOR_KEEP_TOTAL. */
  const keepers = new Set()
  const _keepShare = () => Math.min(NEIGHBOR_KEEP_AHEAD, Math.floor(NEIGHBOR_KEEP_TOTAL / Math.max(1, keepers.size)))
  /** key -> when this module last got an answer for an intraday key (the short-series stand-down) */
  const shortFullAt = new Map()
  function _noteFull(key) {
    shortFullAt.delete(key)
    shortFullAt.set(key, steady())
    if (shortFullAt.size > SHORT_FULL_MAX) shortFullAt.delete(shortFullAt.keys().next().value)
  }
  /** The full window to warm `key` to when its stored series is short, else 0. */
  function _shortWant(key, s) {
    const p = parseKey(key)
    if (!p || p.window || !isIntradayTf(p.tf) || !s?.depth) return 0
    const full = firstPaintBarsFor(p.tf, p.session ? p.session === 'eth' : !!extended())
    if (s.depth >= full / 2) return 0
    const at = shortFullAt.get(key)
    return at != null && steady() - at < SHORT_FULL_TTL_MS ? 0 : full
  }
  let typed = null   // { key, ctl, kept }
  const guessReads = []   // when each read of a guessed name left, newest last (`_guessMay`)
  /** key -> { ctl, lane, sym }: the switch tails asked ahead in flight (`tailAhead`, at most TAIL_AHEAD_MAX) */
  const aheadTails = new Map()
  let typedGen = 0   // (review of #4848, L1) bumped by every new typed slot: a deferred tell scheduled under an older one is superseded

  // The session of a call: the PANE's own extended setting when the caller passes it
  // (`showExtended`, the handoff of one chart widget); else the view-global fallback (list
  // warmers, which serve whichever chart is open).
  const extOf = (showExtended) => (typeof showExtended === 'boolean' ? showExtended : !!extended())
  const session = (showExtended) => (extOf(showExtended) ? 'eth' : 'rth')
  /** The store key the chart in this view reads for (sym, tf); null when it has none. */
  function keyFor(sym, tf, { showExtended, window = null } = {}) {
    const key = viewKeyFor(sym, tf, { showExtended: extOf(showExtended), window })
    // (a chart that names its own session: what the device is asked for this key, below in the same call, is that session's)
    if (key && !window && typeof showExtended === 'boolean') noteChartSession(key, showExtended)
    return key
  }

  const peek = (key) => S().peek(key)
  // (2026-12-06) a PROVISIONAL no-data state (reducer applyAbsent: the build's proof, no server answer) satisfies nothing:
  // every ask that would have gone to the server still goes
  const _satisfied = (s, until, depth = 0) => !!s && until.includes(s.status) && !s.absentProvisional
    && (!depth || s.depth >= depth || s.status === STATUS.UNAVAILABLE)

  /** `p`, or undefined when it has not settled within `ms` (the read goes on; nothing waits on it). */
  const _raced = (p, ms) => Promise.race([p, new Promise((resolve) => setTimer(() => resolve(undefined), ms))])

  /**
   * ⭐ THE SWITCH'S OWN DEVICE READ, for a key that already holds rows (review of #2438, M2). `_hydrate` returns an
   * entry that holds anything without reading the device, and the commonest such entry is the universe pack's rows
   * (no claim: a fresh device copy joins them, persist `_joinRefused`). On /charts the key press has already asked
   * (deviceWarm, from handoffGroups.primeGroup). A host with no linked group never primes (the screener's focus
   * chart, the breadth drill), so its switch's read was whatever a warm had queued on the background lane, behind
   * every other warm, through the whole D/W/M hold. The two prepares ask here, urgently, exactly as deviceWarm
   * does. Nothing with the device store off (persist.refreshDevice: no source).
   */
  function _deviceNow(key, how = URGENT) {
    try { return Promise.resolve(S().persist?.refreshDevice?.(key, how)).catch(() => false) } catch { return Promise.resolve(false) }
  }
  /**
   * ⭐ (2026-12-09, #4402 + #4419 folded: ONE device read per prepare, ONE contestant, ONE paint rule) THE INTRADAY
   * PREPARE'S DEVICE READ. Always urgent; it says the copy is BEHIND (persist.refreshDevice `behind`, URGENT_BEHIND) only
   * where the key holds a saved copy (no server answer this life, not the device's) that is behind by the handoff's own
   * measure (`_behindClock`, the session grid: off hours a copy complete through the close is NOT behind, and the read
   * is the plain urgent one, which reads nothing for a stamped saved copy). That copy shut the device out (persist
   * `_deviceMay`) and the switch waited ~90 ms for the server with a good device copy in the browser (the whole-feed
   * ledger's "local copy held" bucket, `pre=held:idb`); vouched, a fresh device copy on one price basis joins it (persist
   * _joinRefused, _deviceHit). Where the entry the read may move is none of those, the flag changes nothing (persist
   * `vouched` needs `!_deviceMay` and `_savedHeld`). ⛔ Exactly one refreshDevice call per prepare: the race below
   * judges THIS read's landing, there is no second read to race it (a held DEVICE copy is re-read by `_hydrate` itself,
   * urgently: that is the prepare's one read, and this one is not made).
   */
  function _deviceRead(key, tf, showExtended, date) {
    let behind = false
    try {
      const s = S().peek(key)
      // ⭐ (2026-12-10) ...OR ONE THE DEVICE RULE REFUSES AS 'stale' (_deviceRefusal): the device's own rows, which the lake or a
      // saved copy joined since and named theirs. Inside its bucket no bar is missing, so the clock does not call it behind,
      // and nothing read the device again: such a copy over two minutes old waited for the server at every press.
      behind = !date && !!s && !s.restSeen && s.source !== 'device' && isIntradayTf(normTf(tf) ?? fetchTf(String(tf)))
        && (_behindClock(key, s, showExtended) || _deviceRefusal(s, showExtended) === 'stale')
    } catch { behind = false }
    return _deviceNow(key, behind ? URGENT_BEHIND : URGENT)
  }
  /**
   * ⭐ (2026-12-09, typed intraday `prepare`) THE SWITCH'S OWN DEVICE READ RACES THE ANSWER. The prepare asks the device
   * (`_deviceRead`, urgent) beside the server, but the hydrate waits for the device only DEVICE_HYDRATE_WAIT_MS (persist):
   * a copy that landed after that never took part, and the switch waited for the server's answer although the copy it
   * would paint was in (production records, typed stage: `rest|held:rest|why=ext:ok`, the device copy fine and committed
   * from the server ~100 ms later). Now the read's landing is one more contender, judged EXACTLY as a hydrated local copy
   * (`localFirst`: `_localPaints`, behind the clock held up to ROLL_HOLD_MAX_MS), and the report it wins is the local
   * copy's (`_markShort`, the lake's join, and a copy still short of the view unproved waits for the answer: never a short
   * paint). A device copy JOINED onto a saved one (the vouched read above: the reducer marks its rows `deviceRows`) is
   * judged by the same rule, on the same contender. An entry the rule refuses once the read settled never resolves (the
   * answer decides, as before). Created ONCE per prepare and raced by both races (one of them runs).
   */
  function _deviceFirst(dev, key, tf, showExtended) {
    // (judged on the entry once the read settled: the hydrate's own device read may be the one that put the copy in)
    return Promise.resolve(dev).then(() => {
      const h = S().peek(key)
      // ...and only on a DEVICE copy's rows (reducer `deviceRows`): a saved copy still being read is the hydrate's race
      if (!_deviceRows(h) || !_localPaints(h, fetchTf(String(tf)), showExtended)) return new Promise(() => {})
      if (!_behindClock(key, h, showExtended)) return DEVICE_WON
      return new Promise((resolve) => setTimer(() => resolve(DEVICE_WON), ROLL_HOLD_MAX_MS))
    }).catch(() => new Promise(() => {}))
  }
  /** _deviceFirst's win (the switch's own device read landed first and its copy paints) */
  const DEVICE_WON = Symbol('device-won')

  /** A synchronous look at a key whose entry already exists starts no read: a warm read of it held for input quiet
   *  (persist.hydrate `warm`) goes now. */
  function _looking(key) { try { S().persist?.wakeRead?.(key) } catch { /* nothing held */ } }

  /** Hydrate a key nothing has loaded yet (mem part synchronous, IDB part async).
   *  ⭐ `URGENT` (2026-11-22): the member's own ask, whose device read goes ahead of every warm's (deviceStore/
   *  client.js, TWO LANES). Passed only by the switch itself (deviceWarm at the key press, the two prepares, the
   *  device rule) and by the same key press's reads made early, when a typed ticker's text settles (deviceWarm through
   *  pages/charts/widgets/typedIntentPrime.js: at most one in flight and one waiting per linked chart, latest-only);
   *  every other warm passes nothing, so the ~80 keys a scrolled list asks for wait their turn. */
  function _hydrate(key, lane) {
    const st = S()
    const s = st.peek(key)
    // a held DEVICE copy (no server answer) is brought forward to the device's newest first
    if (_deviceHeld(s)) return Promise.resolve(st.persist.refreshDevice?.(key, lane)).catch(() => false).then(() => st.peek(key))
    if (s && (s.depth || s.restSeen || s.developing)) return Promise.resolve(s)
    // Pinned while it reads, so a herd hydrating more keys than the LRU holds cannot evict
    // the entry between its cache read and the verdict taken on it.
    // (2026-12-02) a WARM read held for input quiet is pinned only once it is released (`onRead`): a pin through the
    // wait would read as "something holds this key" to network.js for as long as the member keeps pressing
    let pinned = false
    const pin = () => { if (!pinned) { pinned = true; st.registry.acquire(key) } }
    const warm = lane?.warm === true
    if (!warm) pin()
    // TERM-033: a FAILED device-cache read hydrates nothing (NOTHING_HYDRATED). It is never read as
    // an answer: the verdict below is taken on what the store holds, so the warm asks the server.
    return st.persist.hydrate(key, warm ? { ...lane, onRead: pin } : lane).catch(nothingHydrated)
      .then(() => st.peek(key))
      .finally(() => { if (pinned) st.registry.release(key) })
  }

  /**
   * Is `key` inside its re-ask cooldown? Only while its last ANSWER is still held: in the
   * store (restSeen), or re-hydrated from the copy persist wrote (rows held). A key the LRU
   * evicted before anything was persisted holds nothing — it is re-asked.
   */
  function _cooling(key, s) {
    const a = asked.get(key)
    // ⛔ A REQUEST STILL WAITING IS NOT AN ANSWER (2026-11-17). The ask is noted when the request
    // STARTS; a background warm held in the lane (`_holdBackgroundWarm`: the daily pack still
    // ingesting, a first visit's 90 s+) therefore read as "asked recently" and made every later
    // warm of the key skip — the URGENT next-row warm included, the one meant to bypass that
    // hold. Measured (debug build, flip proof 60m): the rows ahead held a 180-bar copy hours
    // behind (`provisional`), never re-asked, and the flip fetched them itself (129 ms). Only an
    // answered ask cools; a later ask of a key still in flight joins / promotes that request
    // (network.fetchOnce, promoteLaneRequest), so nothing is fetched twice.
    if (!a || !a.answered) return false
    // An INVALIDATE since the answer resets it (gen moved on an entry that says so); a fresh
    // entry re-hydrated after an LRU eviction has a new gen but was never invalidated.
    const invalidated = s?.invalidatedFor != null && s.gen !== a.gen
    const expired = invalidated || steady() - a.at >= cooldownMs(s?.tf ?? key.split('_')[1])
    if (expired || !s || !(s.restSeen || s.depth > 0)) { asked.delete(key); return false }
    return true
  }
  function _noteAsked(key) {
    const a = { at: steady(), gen: S().peek(key)?.gen ?? 0, answered: false }
    asked.delete(key)
    asked.set(key, a)
    if (asked.size > COOLDOWN_MAX_KEYS) {
      for (const [k, x] of asked) if (steady() - x.at >= DAILY_POLL_MS) asked.delete(k)
      // …and by SIZE: the oldest entries go first (Map order = insertion order).
      for (const k of asked.keys()) { if (asked.size <= COOLDOWN_MAX_KEYS) break; asked.delete(k) }
    }
    return a
  }

  /**
   * Make `key` reach a status in `until` (default: context | current | unavailable): a held
   * or hydrated snapshot that already does costs nothing (`local: false` — a local copy
   * never satisfies, only a server answer); otherwise ONE request through the store (joined
   * with any request of the key in flight), hydrated ONCE (here). Never rejects.
   */
  async function ensure(key, {
    until = PREPARED, depth = 0, priority = 'urgent', signal = null, session: sess = session(),
    warm = false, front = false, local = true, _s0 = null, own = false, full = false, _trace = 0, cover = 0, beside = false,
    drawn = 0, need = 0, again = false,
  } = {}) {
    const s0 = _s0 ?? await _hydrate(key)   // a caller that already hydrated passes its snapshot
    // (2026-12-30) a D / W / M answer from before the last close reads 'current' for good and stands for no ask: the server is asked
    const day = _dayBehind(key, s0)
    if (!day && _satisfied(s0, until, depth) && (local || s0.restSeen)) {
      if (_trace) scanTrace({ ev: 'warm-done', call: _trace, key, outcome: 'held', copy: _traceCopy(key, s0) })
      return s0
    }
    if (signal?.aborted) {
      if (_trace) scanTrace({ ev: 'warm-done', call: _trace, key, outcome: 'aborted-before-ask' })
      return S().peek(key)
    }
    if (_trace) scanTrace({ ev: 'warm-ask', call: _trace, key, priority, front })
    const prev = asked.get(key)   // (the row's last record: an aborted ask gives it back, see below)
    const a = _noteAsked(key)
    // `own`: the SWITCH's own ask (prepareForDisplay, askForDisplay). Only its answer starts the "name not printing" grace
    // of `_behindClock`; every other answer (a list's, a warm's, the tail's) cools the key and lends nothing: see there.
    if (own) a.own = true
    if (again) a.again = true   // (the switch's one repeat in full, `_reaskWhole`: a coin's last word, `_coinSaid`)
    // `beside` (2026-12-14): a `since=` ask that goes out beside a full read in flight rather than ride it (network
    // `_besideDelta`); the full re-ask below never names it
    // (`drawn`, 2026-12-26: a dated window's view, the drawn rows it needs: network `_trimWindow`)
    // (`need`, 2026-12-30: the rows a chart the member sees, or is about to, will draw: a regular-hours read asks for them, drawnRows.js)
    const dr = { ...(drawn > 0 ? { drawn } : {}), ...(need > 0 && drawnRowsOn() ? { need } : {}) }
    let s = await S().ensure(key, { until: day ? [] : until, depth, priority, signal, session: sess, hydrated: true, warm, front, full, cover, beside, ...dr })
    // ⭐ (2026-11-25) A DELTA REFUSED FOR A NEW HISTORY IS READ IN FULL, NOW, ONCE (live session-open test: the biggest wait
    // class, 12 presses, was a FULL ask at the press on rows warmed 5 s before). The warm's own since= answer carried a
    // higher history_rev (the open's gap fills bump it), another cache_key or price basis, or voided restored seals:
    // reducer.applyRest refused the delta, marked the entry `needsFull` and applied nothing. A key no chart subscribes to
    // has nobody to repair it, and this answer would start its cooldown: the press then asked in full itself. So the same
    // ask is made again here, in the same lane, without since= (`until: []`: asked whatever the entry's status says).
    if (s && !full && s.needsFull && FULL_READ_FOR.has(s.invalidatedFor) && !signal?.aborted && !s.error) {
      s = await S().ensure(key, { until: [], depth, priority, signal, session: sess, hydrated: true, warm, front, full: true, cover, ...dr })
    }
    // Only an ANSWER starts the cooldown: an aborted request or a shed / failed one gives
    // the slot back (the lane's 503 backoff is what paces a shedding server).
    // ⭐ (review of fb6fed4328, LOW) AN ABORTED ASK WAS NEVER AN ASK: the row keeps the record it had before (its last
    // answer's cooldown, neither lost nor restarted). A tail ask aborted when its row left the tail used to delete it, so
    // a list or urgent warm re-asked a row answered seconds before.
    // (2026-12-06) ...and so does one that left a provisional no-data state standing: its `no_data` is the build's claim,
    // the server has not answered (a failed request leaves the claim as it is: reducer applyError)
    if (signal?.aborted || (s?.error && s.error !== 'no_data') || s?.absentProvisional) {
      if (_trace) scanTrace({ ev: 'warm-done', call: _trace, key, outcome: signal?.aborted ? 'aborted' : 'error', error: s?.error ?? null })
      if (asked.get(key) === a) { if (signal?.aborted && prev) asked.set(key, prev); else asked.delete(key) }
    } else if (s) {
      a.gen = s.gen   // the gen the answer landed under
      a.answered = true
      if (_trace) scanTrace({ ev: 'warm-done', call: _trace, key, outcome: 'answered', copy: _traceCopy(key, s) })
      a.at = steady()    // the cooldown runs from the ANSWER, not from when the request was queued
      if (isIntradayTf(s.tf ?? parseKey(key)?.tf)) _noteFull(key)   // every request asks a full window
      // ...and a waiter reads the rules that key on this answer (`_behindClock`) only from here on: wake it (see watch)
      _wakeWatchers(key)
      vouch?.landed(key)
    }
    return s
  }

  /**
   * Warm `keys` to DISPLAYABLE at `priority` (default background). Deduped within a tick,
   * skips keys a prepare owns, respects the re-ask cooldown. Resolves when every warm settles.
   */
  // `dwell`: the dwell's all-timeframes warm (registry `_evict`): an entry this warm MAKES is marked once it has its
  // answer, so it goes first out of the registry once no chart shows its symbol; any other warm of the key makes it
  // ordinary.
  // `session` ('rth' | 'eth'; default: the global session): the warm's own, where a pane's differs (review of #3004, LOW)
  // `need`: the rows the chart about to show it draws (`ensure`); a list's warm names none
  function prefetch(keys, { priority = 'background', depth = 0, signal = null, warm = false, front = false, dwell = false, _trace = 0, session: sessOpt = undefined, need = 0 } = {}) {
    return Promise.all((keys || []).filter(Boolean).map(async (key) => {
      const R = S().registry
      const made = !!dwell && !R?.has?.(key)
      if (!dwell) R?.setDwell?.(key, false)
      const s = await _warmOne(key, { priority, depth, signal, warm, front, _trace, session: sessOpt, need })
      if (made) R?.setDwell?.(key, true)
      return s
    }))
  }
  async function _warmOne(key, { priority, depth, signal, warm, front, _trace = 0, session: sessOpt = undefined, need = 0 }) {
    const s0 = await _hydrate(key, priority === 'background' ? WARM : undefined)
    const full = _shortWant(key, s0)            // a short series is not warm (see SHORT_FULL_TTL_MS)
    const flip = _flipPaints(key, s0)
    // (the opt-in scan-warm trace: what the warm read, hydrated, and what it decided; see utils/prefetchBars scanTrace)
    const decide = _trace ? (d, extra) => scanTrace({ ev: 'warm-decide', call: _trace, key, decision: d, copy: _traceCopy(key, s0), short: full, flip, ...extra }) : null
    // (2026-12-30) ...nor is an old day's answer warm (`_dayBehind`): the rows ahead, a typed name and a hover ask it once after the
    // close, so the press finds it (its answer's own cooldown began before the close and says nothing)
    const day = _dayBehind(key, s0, true)
    if (!full && !day && _satisfied(s0, DISPLAYABLE, depth) && flip) { decide?.('satisfied'); return s0 }
    const prep = preparing.get(key)
    if (prep || (!day && _cooling(key, s0))) {
      decide?.(prep ? 'preparing' : 'cooling', prep ? null : { answeredAgoMs: steady() - (asked.get(key)?.at ?? steady()) })
      return S().peek(key) ?? s0   // s0: the LRU may have evicted it since
    }
    decide?.('ensure')
    // A local copy the flip would refuse never satisfies the warm: only a server answer does
    // (`local: false`, exactly as prepareForDisplay asks).
    return ensure(key, { until: DISPLAYABLE, depth: Math.max(depth, full), priority, signal, warm, front, local: flip, _s0: s0, _trace, ...(sessOpt ? { session: sessOpt } : {}), ...(need > 0 ? { need } : {}) })
  }

  /** Queue warms for the next microtask: one ensure per key; the best priority / depth, front
   *  if any asker wanted it, warm only if every asker sent warm (a non-warm ask is not shed). */
  const RANK = { visible: 0, urgent: 1, grid: 2, background: 3 }
  function _defer(key, priority, { depth = 0, warm = false, front = false, dwell = false, session: sessOpt = undefined } = {}) {
    if (!key) return
    if (!batch) {
      batch = new Map()
      queueMicrotask(() => {
        const b = batch
        batch = null
        for (const [k, j] of b) prefetch([k], j)
      })
    }
    const have = batch.get(key)
    if (!have) { batch.set(key, { priority, depth, warm, front, dwell, ...(sessOpt ? { session: sessOpt } : {}) }); return }
    if (sessOpt === 'eth') have.session = 'eth'   // (an extended asker's rows include the regular session's)
    if (RANK[priority] < RANK[have.priority]) have.priority = priority
    have.depth = Math.max(have.depth, depth)
    have.warm = have.warm && warm
    have.front = have.front || front
    have.dwell = have.dwell && dwell   // a dwell's only if every asker was the dwell
  }

  // ⚡ A COPY IS JUDGED ON THE CLOCK, NOT ON ITS SAVED STATUS (owner 2026-11-20: typing SPY / QQQ / IWM on a 1m
  // chart "loads a candle or two behind", then takes a second to reach the live candle). A held key's status was
  // derived when its answer landed, and a key off screen is never polled, so a 1m answer from minutes ago still
  // read CURRENT and Enter painted it as it was; a saved copy passed on its one-bucket tolerance. A copy whose
  // newest CLOSED row is a bucket or more behind the session frontier is behind here: the typed warm asks it
  // again while the member types, and the handoff waits for that answer before it paints (_untilClosed, 2026-11-25:
  // never the copy as it is). An answer that landed within BEHIND_RECHECK_MS and is still behind is the name not printing (an
  // illiquid minute, a late seal): it paints as it is and is not asked again on every keystroke.
  // ⭐ (2026-12-30) THE EXTENDED 1h CHART TOO, on the clock's hours it draws. It was left out (the count walked the 09:30 grid),
  // so a copy read at 10:05 and pressed at 13:05 was shown with 10:00, 11:00 and 12:00 missing. With `uct.press.extHour`
  // off it is left out again.
  /** How many buckets `s` is behind the session frontier by the clock (0: not behind, or not judged by the clock). */
  function _bucketsBehind(key, s, showExtended) {
    const rows = s?.bars
    if (!rows?.length) return 0
    // a DEVICE copy is judged by its own complete-through stamp (devicePaints / deviceStore/fresh.js)
    if (_deviceHeld(s)) return 0
    const p = parseKey(key)
    if (!p || p.window || !isIntradayTf(p.tf)) return 0
    const ext = _allDay(p) ? ALL_DAY : session(showExtended) === 'eth'
    if (ext && Number(p.tf) >= 60 && !_gridOf(p)) return 0
    const ix = idx.copy(s, p)
    if (ix) return idx.behind(ix, s, p, ext)
    // the DEVELOPING row counts too: at a bucket roll the just-closed bucket is still the forming row until its
    // seal lands, and a copy holding it holds the frontier (a copy whose forming row is OLDER is still behind).
    // ⛔ ...ONLY A COPY READ AFTER THAT BUCKET CLOSED (live session 2026-11-24, 6 of 146 presses). A copy read BEFORE the
    // roll (the urgent next-row warm's answer, ~5 s before the press) holds that bucket as it was while it formed, and
    // its sealed close is missing: counted as the frontier, the press showed it in the key task one closed bar short
    // (the chart draws no forming bar of a bucket that has closed) and the minute came 34-250 ms later.
    // ⭐ ...OR A COPY THE PUSH STREAM KEPT CURRENT THROUGH THE ROLL (2026-11-25; owner's standard for a switch's first frame:
    // "as current as the chart on screen"). A row ahead rides the stream (createNeighborHold `live`); when its stream has
    // delivered without a break since BEFORE the current bucket opened, its developing bar is what the chart on screen
    // shows at this instant: bar M with the server's own push values, provisional until the push final. It holds the
    // frontier. A copy WITHOUT bar M is still behind (bar M absent is never "current")...
    let tailT = rows[rows.length - 1].t
    const dev = s.developing
    const live = _pushState(key, showExtended)
    if (dev && Number.isFinite(dev.t) && (_devHoldsFrontier(dev, p) || (live && live.since <= _rollMs(p)))) tailT = Math.max(tailT, dev.t)
    // (with no session running, counted at the view's last close: marketSession barsBehindFrontier, the paint rules' own count)
    let n = barsBehindFrontier(tailT, p.tf, now(), { session: sessionFor(p.sym, ext) })
    if (n == null || n < 1) {
      // ⭐ (2026-11-25, #2733) THE SESSION'S FIRST BUCKET. The count above walks CLOSED buckets only, so inside the session's
      // first bucket (09:30-09:45 on 15m; 5m, 30m and 60m alike) a copy ending yesterday read 0 behind and painted
      // yesterday's bar as the newest (live session-open test, p-1 press 71, GLW 15m: the 'one chart only' frame). Once the
      // view's session has opened, a copy with no row and no developing bar at or after today's open is behind: one bucket
      // (then judged by rule a below, like any other copy behind).
      const opened = _sessionOpenUnix(now(), ext)
      if (!(opened != null && tailT < opened)) return 0
      n = 1
    }
    // ⭐ ...UNLESS THE STREAM PROVES NO TRADE PRINTED THERE (review of #2721, rule a; it rests on lib/barsStreamManager's
    // `liveSince` breaking across a roll inside a rebuild gap, 1-A). The stream has delivered without a break since BEFORE the
    // first bucket the copy lacks opened, and sent no frame for that bucket or later (`lastBarT`): every trade there would
    // have been one. The copy is complete, as the chart on screen would show it (a thin minute).
    // ...ONLY RULE_A_MARGIN_MS AFTER THE ROLL: the newest closed bucket M is always among the missing (the copy's tail is its
    // newest row), and right after M's end its last prints may still be on the way. (Merge of #2721 into #2733: `now` is
    // the server's clock, lib/serverClock, and so is the stream's `liveSince`; the first bucket a copy from an EARLIER
    // session lacks is today's open, never the bucket after its tail: the overnight gap is not buckets.)
    if (live && now() - _rollMs(p) >= RULE_A_MARGIN_MS) {
      const first = _firstMissingUnix(tailT, s, p, ext)
      if (Number.isFinite(first) && live.since <= first * 1000 && !(Number.isFinite(live.lastBarT) && live.lastBarT >= first * 1000)) return 0
    }
    // ⭐ ...OR THE SERVER SAYS SO ON THE STREAM (2026-12-08, the no-trade watermark: lib/barsStreamManager `proof`, stream.py
    // `event: through`). The same sentence, with the server's own word for "delivered without a break" instead of a recent
    // frame: every frame of this pair from `since` through `through` went out on this connection within one unbroken vendor
    // epoch (the server's quiet-name proof, `verified_through`'s, delivered by the stream). So a QUIET name (no frame for
    // minutes, never `delivering`) is current without asking, when: the statement started at or before the first bucket the
    // copy lacks (a copy older than it still asks), it reaches the newest closed bucket's end (`through` >= the roll: the
    // server makes it only LIVE_LATE_S after a minute closes), and no frame came for that bucket or later. RULE_A_MARGIN_MS
    // holds here too.
    // "The first bucket the copy lacks" is read as the reducer reads it (liveGapStart): a bucket the copy's own server proof
    // (`verifiedThrough`) vouched for is proven EMPTY, not missing. ⛔ Only TAIL_LAG_WINDOW_MS short of that proof (the
    // server can stamp it just past a roll before the closed bucket is stored: _ownGrace), never with a tail the server
    // marked `unverified`, and the bucket the shortened proof ends inside is still missing.
    if (now() - _rollMs(p) >= RULE_A_MARGIN_MS) {
      const pr = _pushProof(key, showExtended)
      if (pr && pr.through >= _rollMs(p)) {
        let first = _firstMissingUnix(tailT, s, p, ext)
        const vt = s.tailStatus !== 'unverified' && Number.isFinite(s.verifiedThrough) ? s.verifiedThrough - TAIL_LAG_WINDOW_MS / 1000 : NaN
        if (Number.isFinite(first) && Number.isFinite(vt) && vt > first) first = _startOf(Math.floor(vt), p)
        // (review N1) a statement that began at the very instant the bucket opened does not count: PROOF_EDGE_GUARD_MS before
        // it, on the safe side. (`through` >= the roll is exact by meaning: m is a minute boundary, "every minute ending at
        // or before m"; the server keeps m a second short of now - LIVE_LATE_S, ingest_runtime.WM_GUARD_MS.)
        if (Number.isFinite(first) && pr.since <= first * 1000 - PROOF_EDGE_GUARD_MS && !(Number.isFinite(pr.lastBarT) && pr.lastBarT >= first * 1000)) return 0
      }
    }
    return n
  }
  /** The start (unix s) of the first bucket a copy whose newest row is `tailT` lacks: the bucket after it, or, for a copy
   *  that reached the previous session's close (its last bucket ends there, or the server's proof / seal covers it), today's
   *  open: the overnight gap is not buckets. */
  function _firstMissingUnix(tailT, s, p, ext) {
    let first = _endOf(tailT, p)
    const opened = _sessionOpenUnix(now(), ext)
    // ⛔ (review of the merge) ONLY A COPY THAT REACHED THE PREVIOUS SESSION'S CLOSE skips the overnight gap: one whose tail
    // stopped mid-session yesterday (14:00) still lacks 14:01-15:59, and a stream live since this morning proves
    // nothing about them. Reached = its last bucket ends at that close, or the server's proof / seal covers it.
    if (opened != null && Number.isFinite(first) && first < opened) {
      const prevClose = _prevSessionCloseUnix(opened, ext)
      const covered = prevClose != null && (first >= prevClose
        || (Number.isFinite(s.verifiedThrough) && s.verifiedThrough >= prevClose)
        || (Number.isFinite(s.completeThrough) && s.completeThrough >= prevClose))
      if (covered) first = opened
    }
    return first
  }
  /** Today's open (unix s) of the view's session (09:30 regular, 04:00 extended) once it has opened on a trading day; else
   *  null (a weekend, a holiday, before the open; a coin, which has none). */
  function _sessionOpenUnix(nowMs, ext) {
    if (ext === ALL_DAY) return null
    const sec = Math.floor(nowMs / 1000)
    const iso = etDateOf(sec)
    const dow = new Date(`${iso}T12:00:00Z`).getUTCDay()
    if (dow === 0 || dow === 6 || isHolidayISO(iso)) return null
    const m = etMinuteOfDay(sec)
    const open = ext ? 240 : 570
    if (m < open) return null
    return (Math.floor(sec / 60) - (m - open)) * 60
  }
  /** The close (unix s) of the trading session before the one that opened at `opened` (16:00, the half-day 13:00, or the
   *  extended 20:00), or null when none is found within ten days. */
  function _prevSessionCloseUnix(opened, ext) { return prevSessionCloseUnix(opened, ext) }
  /** The server's no-trade watermark for `key` on its push stream: { since, through, lastBarT } (liveFeed pushProof), else null. */
  function _pushProof(key, showExtended) {
    try {
      const pr = S().live?.pushProof?.(key, session(showExtended)) ?? null
      return pr && Number.isFinite(pr.since) && Number.isFinite(pr.through) ? pr : null
    } catch { return null }
  }
  /** `key`'s push stream while it delivers without a break: { since, lastBarT } (liveFeed pushState), else null. */
  function _pushState(key, showExtended) {
    try {
      const st = S().live?.pushState?.(key, session(showExtended)) ?? null
      return st && Number.isFinite(st.since) ? st : null
    } catch { return null }
  }
  /** Does the developing bar `dev` hold the frontier: its bucket still open, or the bar itself written at or after its
   *  bucket's end (its `rev`, ms: the store's write of a server bar, a tick's time)? ⛔ Not "an answer of the key landed
   *  after the roll": an answer with no developing bar (the store's closed buckets only) leaves the OLD one in place, and
   *  it vouches for nothing. A `rev` that is not a time (absent, a counter) never passes: the copy is then behind and
   *  the switch asks, which is the safe side. */
  function _devHoldsFrontier(dev, p) {
    const end = _endOf(dev.t, p)
    if (!(end <= now() / 1000)) return true
    return Number.isFinite(dev.rev) && dev.rev >= end * 1000
  }
  /** When the current bucket of `p`'s chart opened (ms): the roll the server's write lag is measured from. */
  // ⛔ THE CURRENT BUCKET'S START, NOT "ITS END MINUS THE PERIOD" (review of #2708, round 3): on the 60m session grid the
  // last bar of the day runs 15:30-16:00 (12:30-13:00 on a half-day), so the end minus 60 min read 15:00. On every other
  // timeframe the two are the same number (the grid is regular: bucketEndUnix = bucketStartUnix + tf).
  const _rollMs = (p) => _startOf(Math.floor(now() / 1000), p) * 1000
  /**
   * ⛔ (2026-12-10, review of #4606) AN ANSWER OF ANOTHER DAY ON AN EXTENDED 1h VIEW (the default one), which
   * `_bucketsBehind` did not judge then (with `uct.press.extHour` off it still does not; this rule asks either way): does the
   * copy lack bars the view should have by now? With that session on: no row or
   * forming bar as new as its newest closed hour (its first hour: as the session's open). With it over: none as new as its
   * last hour, unless the answer came after its close. Today's answer ends it, so a press waits for one ask. ⛔ Every route's
   * rule (`_behindClock`), not the flip's alone: the switch the flip falls back to would paint the same old copy at once.
   */
  function _extHourBehind(key, s, showExtended) {
    const p = parseKey(key)
    if (!s?.restSeen || Number(p?.tf) !== 60 || p.window || !_viewExt(key, showExtended) || !(s.bars.length || s.developing)) return false
    const HOUR = 3600
    const sec = Math.floor(now() / 1000)
    const at = S().network?.lastAnsweredAt?.(key) ?? null
    if (at == null || etDateOf(Math.floor(at / 1000)) === etDateOf(sec)) return false
    const tail = Math.max(s.bars.length ? s.bars[s.bars.length - 1].t : -Infinity, s.developing?.t ?? -Infinity)
    if (sessionRunningAt(sec, true)) {
      const opened = _sessionOpenUnix(now(), true)
      return opened != null && tail < Math.max(opened, sec - (sec % HOUR) - HOUR)
    }
    const close = closedSessionCloseUnix(sec, true)
    return Number.isFinite(close) && at < close * 1000 && tail < close - HOUR
  }
  /** Bars missing before or after the regular session, under the live candle, in a view that draws them (reducer `extGapFrom`)? */
  const _extGap = (s, ext) => ext && !!s && s.extGapFrom != null && s.deviceRows !== true
  function _behindClock(key, s, showExtended) {
    if (_extGap(s, _viewExt(key, showExtended))) return true
    const n = _bucketsBehind(key, s, showExtended)
    if (n < 1) return _extHourBehind(key, s, showExtended)
    return !_ownGrace(key, s, n, showExtended)
  }
  /**
   * ⭐⭐ (2026-12-30, `uct.press.turn`) DOES THE COPY LACK NOTHING BUT THE BAR THAT CLOSED A MOMENT AGO? Then a switch shows it now, and the
   * bar comes when it lands, as on a chart that is open (the live stream's own closed candle, usually before the server has it).
   * The server proves a minute only once the whole market's has landed. Until then its answer is proven to the START of the minute
   * that just closed, exactly 60 s before the turn, and for a name that printed nothing no later answer said more: the switch asked
   * again after 1, 2 and 3 s and showed the same rows at its 4 s hang guard (21 presses in the runs of 12-30: FSMD, AMTM, HUYA,
   * MATE 5m...; with the old ticker on screen, and every chart linked to it).
   *   * proven up to the last minute before the turn; at 5m to 60m too, at their own turn
   *   * an answer that landed after the turn (TURN_ANSWERED_MS), or, for TURN_HELD_MS, any answer of this page
   * ⛔ NOT: a proof any older (COOL 5m: 5 minutes), a repair due, a gap, the session's first bar (it can rescale the chart: #2733), a session
   * that is over, a window, a saved, lake or device copy. ⛔ THE COPY STAYS "BEHIND" for everyone who asks for bars (`_behindClock`: the
   * warms, a list's tail asks) and reads UPDATING (_markShort). It only no longer keeps a chart back.
   * ⛔ This takes back, for these seconds, "never a newest bar that comes in after the picture" (#2708, #2721, #4554), which had no bound.
   */
  function _justTurned(key, s, showExtended) {
    if (!pressTurnOn() || !_answeredHere(s, key) || !s.bars.length || TURN_REFUSES.some((f) => s[f] != null && s[f] !== false)) return false
    const p = parseKey(key)
    if (!p || p.window || !isIntradayTf(p.tf)) return false
    const roll = _proofRoll(key, p, showExtended)
    const age = now() - roll.ms
    if (roll.out || !(age < TURN_ANSWERED_MS)) return false
    if (!(Number.isFinite(s.verifiedThrough) && s.verifiedThrough * 1000 >= roll.ms - 60_000)) return false
    const closed = _startOf(Math.floor(roll.ms / 1000) - 1, p)   // (the bar that just closed)
    const opened = _sessionOpenUnix(now(), _viewExt(key, showExtended))
    if (opened != null && closed <= opened) return false
    const at = S().network?.lastAnsweredAt?.(key) ?? null
    if (at != null && now() - at <= TURN_ANSWER_AGE_MS) return true
    // ⛔ An answer from before the turn: only with every bar BEFORE that one in it. Its own newest says so, or a proof that had had its time
    // when it landed (`_closeProofLanded`, the one landing rule: a heal in a minute's first seconds can prove it before its bar is stored).
    const newest = Math.max(s.bars[s.bars.length - 1].t, s.developing?.t ?? -Infinity)
    return age < TURN_HELD_MS && (newest >= _startOf(closed - 1, p) || _closeProofLanded(s, closed * 1000))
  }
  /**
   * ⭐⭐ (2026-11-28, B9: the cold-coverage run after the 11-27 half day, CRAI on a 1m + 15m board: the switch held the
   * previous chart to the 4 s hang guard) THE ROLL A PROOF MUST REACH IS THE VIEW'S NEWEST CLOSED BUCKET, NOT THE CLOCK'S.
   * In the session the two are one instant (the current bucket opened when the newest closed one ended). After the close
   * the clock keeps rolling every bucket while the session's frontier stays at its close (13:00 on a half day): an
   * illiquid name's tail (CRAI 1m 12:56, three buckets short of the close) came back `verified` by the server's proof
   * (the live stream's watermark, 20:00 ET), and the grace asked that proof to reach 20:49, the minute the member pressed
   * Enter. It never could, so the copy read behind all evening, the switch never painted it and nothing more was asked.
   * The earlier of the two: the clock's roll inside the session, the newest session close at or before now outside it
   * (today's once it has closed, else the previous session's; the half day's 13:00, the extended view's 20:00).
   * ⛔ Read on the ET calendar (barTime etDateOf / etMinuteOfDay), never a local Date: on a page east of New York the
   * evening is already the next day locally (utils/marketSession expectedLatestCompletedBar reads the local weekday).
   */
  function _proofRollMs(key, p, showExtended) { return _proofRoll(key, p, showExtended).ms }
  /** Is the view of `key` the EXTENDED session's? The key's own session when it names one ('60e' grid), else the pane's. ALL_DAY for a coin. */
  function _viewExt(key, showExtended) {
    const p = parseKey(key)
    if (_allDay(p)) return ALL_DAY
    return p?.session ? p.session === 'eth' : session(showExtended) === 'eth'
  }
  /** The proof roll (ms) and whether the view's session is over (`out`: its roll then stands still at the close). */
  function _proofRoll(key, p, showExtended) {
    const clock = _rollMs(p)
    const ext = _viewExt(key, showExtended)
    const sec = Math.floor(now() / 1000)
    if (sessionRunningAt(sec, ext)) return { ms: clock, out: false }   // in the session: the clock's roll IS the frontier's
    const close = (closedSessionCloseUnix(sec, ext) ?? NaN) * 1000       // (the one closed-session reader)
    return { ms: Number.isFinite(close) && close < clock ? close : clock, out: true }
  }
  /**
   * ⭐⭐ (2026-11-28, the cloud A/B's ACGLN M -> 1m: 125-252 ms per press, the hold waiting on a one-row `since=` delta on a
   * Saturday) IS THE HELD RIGHT EDGE OF `key` SETTLED, so that no answer can change it and a timeframe press may paint it
   * without asking (useBarSnapshotBars: the hold's `_edgeProvisional` term)? 'closed' | 'live' | null (ask). From proof:
   *   * the view's session is CLOSED: the snapshot's own server proof reaches that session's close (provenThroughClose:
   *     `verified_through` at or past 16:00 / the half day's 13:00 / the extended 20:00: the session the chart shows). A
   *     proof from an EARLIER session does not reach the last close, nor an RTH proof the extended one; no proof: ask.
   *   * the session is RUNNING: the push stream has delivered without a break (`pushState.since`, reset by any reconnect)
   *     since before the first bucket the stored rows lack (so also before the forming one opened), AND the copy is no
   *     bucket behind on that stream's proof
   *     (_bucketsBehind rule a: the stream delivered since before the first bucket the stored rows lack, so there is no
   *     gap between the rows and the stream). A key the stream does not feed, or one it joined late: ask.
   * Off (null) for a window, a device-only copy, D / W / M (and an extended 1h view with `uct.press.extHour` off).
   */
  function edgeSettled(key, { showExtended } = {}) {
    const p = parseKey(key)
    if (!p || p.window || !isIntradayTf(p.tf)) return null
    const s = S().peek(key)
    if (!s?.bars?.length || _deviceRows(s)) return null
    const ext = _viewExt(key, showExtended), run = sessionRunningAt(Math.floor(now() / 1000), ext)
    const ix = idx.copy(s, p)   // (an index: the server would answer with this very copy, or its day is over)
    if (ix && (idx.same(ix, s, p, ext) || idx.done(ix, s, p, ext))) return run ? 'live' : 'closed'
    if (!run) return _closedSettled(s, ext) ? 'closed' : null
    if (ext && Number(p.tf) >= 60 && !_gridOf(p)) return null
    const live = _pushState(key, showExtended)
    if (!live) return null
    // ⛔ NO GAP BETWEEN THE STORED ROWS AND THE STREAM: it has delivered since before the first bucket the ROWS lack (their
    // newest row, never the developing bar: a stream joined at 10:25 over rows ending 10:20 holds a current forming bar
    // and still lacks 10:21-10:24)
    const first = _firstMissingUnix(s.bars[s.bars.length - 1].t, s, p, ext)
    if (!(Number.isFinite(first) && live.since <= first * 1000)) return null
    return _bucketsBehind(key, s, showExtended) === 0 ? 'live' : null
  }
  /**
   * ⛔ THE ONE AFTER-CLOSE LAG GUARD (2026-11-28; shared by _ownGrace's out-of-session proof and edgeSettled 'closed'): a
   * proof reaching the close `closeMs` counts only from an answer the server built at least TAIL_LAG_WINDOW_MS after that
   * close. The server can stamp `verified_through` at or past the roll before it has stored the session's last bucket (a
   * heal asked at close+1 s), and such an answer paints the chart short. With the landing time of the answer that set the
   * proof (reducer `verifiedAt`) that is the time; with none (a saved copy) the proof itself must reach that far past the
   * close (the server stamps it no later than its ask instant less its lag).
   */
  // ⛔ (2026-12-08, review of #4348 F3) THE LANDING OF THE ANSWER THAT SET THE PROOF (reducer `verifiedAt`), never the key's
  // newest answer: an early answer's proof (close+3 s, the last bucket not stored yet) followed by a later answer that set
  // nothing (a delta the reducer refused) read as landed late, and the early proof counted.
  function _closeProofLanded(s, closeMs) {
    return proofLandedAfterClose(s?.verifiedThrough, s?.verifiedAt, closeMs)   // (2026-12-09) the ONE rule (marketSession)
  }
  /**
   * ⭐ THE ONE AFTER-CLOSE SETTLED RULE (2026-12-08, review of #4348 F1): is `s` settled because the view's session is CLOSED
   * and the server's proof (provenThroughClose: `verified_through` at or past that close, not `unverified`) landed at least
   * TAIL_LAG_WINDOW_MS after it (_closeProofLanded)? `ext`: the view's session (_viewExt). Read by BOTH doors that may paint a
   * copy without asking after the close: the chart's (edgeSettled 'closed', useBarSnapshotBars) and the switch's
   * (_ownGrace, through _behindClock / peekDisplayable). False while the session runs.
   */
  function _closedSettled(s, ext) {
    const sec = Math.floor(now() / 1000)
    if (sessionRunningAt(sec, ext)) return false
    const close = closedSessionCloseUnix(sec, ext)
    return close != null && provenThroughClose(s, close) && _closeProofLanded(s, close * 1000)
  }
  /**
   * ⭐ (2026-12-31, `uct.press.offHours`) A DEVICE COPY THE HISTORY FILES JOINED KEEPS ITS OWN PROOF WHILE THE VIEW'S SESSION IS CLOSED. The
   * device says up to which minute its copy is complete, and a switch shows the copy on that word whatever its newest candle: the name did not
   * trade after it. Once the lake's older candles had joined it, the same candles were counted short of the close, and a switch waited for the
   * server to say them again (the run of 12-31, names whose last trade was hours before the close: LQ 2.2 s, YHNAU 1.5, MVAL 0.9, ALDFU 0.5).
   * Only while the device rule itself passes the copy (`_deviceRefusal`: complete through that close, both sessions for an extended view, no
   * kill), nothing is amiss on the entry, and its newest candle is the device's own: a lake row (`lk`) or a saved one (a `rev`) after it, or in
   * its place, says that the device's copy lacked something. A server answer on the entry ends it: its own proof is read above.
   * ⭐ (2027-01-01, `uct.press.deviceWord`) ...AND WHILE IT RUNS: the device rule is then the stricter one (complete through the last two minutes
   * AND through the newest closed bucket's end), and the copy alone is shown on it all day. A name without a trade in its last bucket was not,
   * as soon as the lake's older candles had joined it.
   */
  function _deviceSettled(s, showExtended) {
    if (!_deviceRows(s) || !pressOffHoursOn() || JOINED_REFUSES.some((f) => s[f] != null && s[f] !== false)) return false
    if (s.invalidatedFor != null && s.invalidatedFor !== 'device_newer') return false   // (...: the device's newer copy took a saved one's place)
    if ((!pressDeviceWordOn() && sessionRunningAt(Math.floor(now() / 1000), _viewExt(s.key, showExtended))) || _deviceRefusal(s, showExtended)) return false
    const last = s.bars[s.bars.length - 1]
    return !!last && last.src === 'local' && last.lk !== true && last.rev == null
  }
  /**
   * ⭐ (2026-12-30, review of #6909) THE HOURS THE COPY LACKS ARE KNOWN TO BE EMPTY, WHOEVER ASKED: the extended 1h chart only
   * (`_gridOf`). Outside regular hours many names have an hour without a trade; held to the switch's own answer of the last
   * BEHIND_RECHECK_MS, every press on one asked again for as long as that hour was the newest. One answer an hour is enough:
   *   * the server's proof reaches the newest closed hour's end and LANDED TAIL_LAG_WINDOW_MS or more after it (the one landing
   *     rule, `_closeProofLanded`; never the key's newest answer: that one may have been refused). ⛔ Not in the session's first
   *     hour: a copy without a row of today is behind there on purpose (`_bucketsBehind`, THE SESSION'S FIRST BUCKET);
   *   * a name the server never judges (an index: no proof and no word on its tail) has no candle after its own session: while the
   *     regular session is closed (in it such an answer can lack the hour that just closed), a copy with that session's last hour,
   *     answered as long after the hour that follows it (VIX ends at 16:15). ⛔ Before the open only one that ENDS with that hour:
   *     SPX has nothing before 09:30 either, VIX trades from 03:15. ⛔ Never a coin or a currency pair, which trades all night.
   */
  function _hoursKnownEmpty(key, s, showExtended) {
    const p = parseKey(key)
    const ix = idx.copy(s, p)   // (every intraday chart of an index, not the 1h alone: by when the server read it)
    if (ix) return idx.done(ix, s, p, _viewExt(key, showExtended))
    if (!p || !_gridOf(p) || !s?.restSeen || s.error || s.needsFull || s.pendingHistoryRev != null || s.tailStatus === 'unverified') return false
    const opened = _sessionOpenUnix(now(), true)   // (today's 04:00, once it has passed)
    if (s.verifiedThrough != null) {
      const roll = _proofRollMs(key, p, showExtended)
      return !(opened != null && roll <= opened * 1000) && _closeProofLanded(s, roll)
    }
    if (s.tailStatus != null || !sessionClampApplies(p.sym)) return false
    const close = closedSessionCloseUnix(Math.floor(now() / 1000), false)   // (null while the regular session runs)
    if (close == null || !(S().network?.lastAnsweredAt?.(key) >= (close + 3600) * 1000 + TAIL_LAG_WINDOW_MS)) return false
    const last = _startOf(close - 1, p), newest = s.bars[s.bars.length - 1].t
    return opened != null && opened > close ? newest === last : newest >= last
  }
  /**
   * ⭐ (2026-12-31, `uct.press.offHours`) WHAT A COIN'S NEWEST ANSWER LACKS IS NOT THERE. Its server proves nothing (api/crypto_bars
   * `_contract_fields`: no `verified_through`, no word on the tail) and draws no candle for a minute without a trade, so nothing below could ever
   * pass a copy without its newest candle: a press on a coin that does not trade in every candle stood to the 4 s hang guard. Asked here:
   *   * did it land after that candle closed: KEEP_TAIL_LAG_MIN_MS or more (the server keeps the listed coins' prices every 5 s and builds the
   *     candle from them), or as the switch's own of just now?
   *   * had the server read its source COIN_READ_MS or less before (`refreshed_at` of the last answer taken)? ⛔ An older copy it is only reading
   *     again, 0.9 s of which an answer waits for (routers/crypto `first_answer`): the page's first answer, a full one too, can be hours old.
   *     The switch then asks once more, in full (`_reaskWhole`), and that answer counts whatever it says; no other does.
   * A server that says more of its coins one day is judged below, as for a stock.
   */
  function _coinSaid(key, s) {
    const p = parseKey(key)
    if (!_allDay(p) || s.verifiedThrough != null || s.tailStatus != null) return false
    const at = S().network?.lastAnsweredAt?.(key) ?? -Infinity
    const late = at - _rollMs(p)
    if (!(late >= KEEP_TAIL_LAG_MIN_MS || (late >= 0 && asked.get(key)?.own && _justAnswered(key)))) return false
    const a = asked.get(key)
    return at - s.refreshedAt * 1000 <= COIN_READ_MS || !!(a?.again && a.answered)
  }
  /** The switch's own answer, still `n` buckets behind (or, outside the session, any answer proved through the close): is it
   *  the name not printing (painted as it is), see below. */
  function _ownGrace(key, s, n, showExtended, witnessed = true) {
    if (_coinSaid(key, s)) return true
    // ⭐ (2026-12-08, the warm click on a quiet name after the close: WLCOW, GUAC, HACQU, IRAB... 40-90 ms each, every build)
    // OUTSIDE THE SESSION A PROOF THROUGH THE CLOSE THAT LANDED AFTER IT IS THE NAME NOT PRINTING, WHOEVER ASKED AND HOWEVER
    // LONG AGO. The view's frontier stands still at the close until the next session opens, so nothing the server could add
    // is missing (the one after-close lag guard, _closeProofLanded, is what makes the proof count). Held to the switch's own
    // answer and BEHIND_RECHECK_MS, a row the member had already viewed was asked again on every later click (the list's
    // next-row warm re-answers it without `own`), although the chart's own paint rule reads the same proof as settled all
    // evening (edgeSettled 'closed', useBarSnapshotBars): the one rule both read, _closedSettled. In the session the rule
    // below is unchanged.
    if (_closedSettled(s, _viewExt(key, showExtended)) || _deviceSettled(s, showExtended) || _hoursKnownEmpty(key, s, showExtended)) return true
    // ⭐ (2026-12-29, `uct.press.vouch`, heldVouch.js) IN THE SESSION, A WITNESS THAT NOTHING TRADED SINCE IS THE NAME NOT PRINTING
    // TOO: the device's copy of today, or the server's proof through the newest closed bucket, whoever asked for it, landed
    // TAIL_LAG_WINDOW_MS or more after that bucket's end. The reason written below for "own ask only" is an answer that came
    // back a few seconds after a boundary, still short; the 8 s after the roll measured at the landing removes that case, as
    // `_closedSettled` already does after the close.
    if (witnessed && vouch?.witness(key, s, _viewExt(key, showExtended))) return true
    const a = asked.get(key)
    // ⛔ (review of #2619, MEDIUM-1, and its re-review (A)) THE GRACE IS THE SWITCH'S OWN, BY CONSTRUCTION: only an answer to
    // an ask marked `own` (prepareForDisplay's and askForDisplay's, at `visible` rank) starts it. Any other ask made a few
    // seconds after a bucket boundary (the list's warm, the urgent next-row warm, the typed or hover-intent warm, the
    // neighbour hold's tail) can come back still behind (the server has not stored the bucket that just closed). Taken as
    // "the name is not printing", it let a press in the next BEHIND_RECHECK_MS paint that copy at once, MISSING the newest
    // closed bar, which then appeared (the owner's 2026-11-20 complaint, at every boundary). So such an answer stays behind
    // here: the press asks for itself and holds for the closed bar (_untilClosed). Its own answer, still
    // behind, is what says the name is not printing: the next presses inside BEHIND_RECHECK_MS paint it at once.
    if (!(a?.answered && a.own && steady() - a.at < BEHIND_RECHECK_MS)) return false
    if (s?.tailStatus === 'unverified') return false
    // ⭐ ...AND BY EVIDENCE (review of #2708, MEDIUM-1): the server's proof that nothing newer existed says the name did not
    // trade, at ANY number of buckets behind: a thin name's complete copy paints at once with one ask, not the hold and a
    // full read on every press. ⛔ BUT NEVER FOR THE BUCKET THAT JUST CLOSED (round 2): the server can stamp that proof at
    // or past the roll before the closed bucket is stored (a provider heal asked at roll+1 s, before the provider
    // published it; the live stream's market-wide watermark, flushed mid-burst). So the proof counts only once
    // TAIL_LAG_WINDOW_MS has passed since the roll, and (review of #2733) only when it reaches the roll itself, the newest
    // closed bucket's end. A thin name therefore paints at once from roll+8 s on (once the server's proof is stamped past
    // the roll) and holds only in the first 8 s of each bucket.
    const p = parseKey(key)
    const proof = p && Number.isFinite(s?.verifiedThrough) ? _proofRoll(key, p, showExtended) : null
    // (outside the session the proof was read by _closedSettled above: here only the session's own roll)
    if (proof && !proof.out) {
      const roll = proof.ms
      // ⛔ (review of #2733) the proof must reach the ROLL itself (the newest closed bucket's END): one reaching only its
      // start says nothing about that bucket, and only #2732's server would then stop the short paint. With the proof
      // through the roll the client proves the newest closed bucket itself, in either deploy order.
      // ⛔ (2026-11-28, hardening) OUTSIDE THE SESSION the roll stands still (the close), so "TAIL_LAG_WINDOW_MS since the
      // roll" is true all evening of any answer, even one the server built before it had stored the session's last
      // bucket. There the ANSWER itself must have landed that long after the close: _closedSettled, the first test of this
      // function.
      if (now() - roll >= TAIL_LAG_WINDOW_MS && s.verifiedThrough * 1000 >= roll) return true
    }
    // ⛔ ...BUT, WITHOUT THAT PROOF, NOT WHERE IT CANNOT MEAN THAT (live session 2026-11-24: AMD and AMAT 3-5 s after a roll,
    // RDDT two closed bars short; each painted short for 166 ms to ~1 s):
    //   * one bucket behind inside TAIL_LAG_WINDOW_MS of the roll: the server has not stored the bucket that just closed
    //     (its since= path reads the store, the heal lands later); that is the server's lag, not the name;
    //   * two buckets or more behind (a server that lags or failed, until it proves otherwise);
    //   * (above) the server itself marked the tail `unverified` (it served the store without its pending repair).
    // The press then asks again (_askOwn) and holds for the closed bar (_untilClosed, #2721), inside the window.
    // ⛔ (2026-11-25, #2733) AND WITHOUT THAT PROOF, NEVER (live session-open test, p-1 press 51: at the open the server's store
    // lagged its stream by 7-42 s, so an answer one bucket behind 8 s after the roll was the server's lag, not the name).
    // The bucket-count fallback (one bucket behind, past TAIL_LAG_WINDOW_MS: the name not printing) is gone; only
    // `verified_through` says a name did not trade (the server now stamps it with proof only: bars.py _apply_tail_status).
    return false
  }

  /**
   * The switch's own ask of a copy behind the clock, and ONE more WITHOUT since= when its answer is still behind and no
   * grace says the name is not printing (live session 2026-11-24, RDDT: the since= answer came back three minutes short,
   * racing the server's heal; the full read 130 ms later was current). Resolves with the last answer.
   */
  function _askOwn(key, { signal = null, s0 = null, showExtended, until = ASK_AGAIN, need = 0 } = {}) {
    const sess = session(showExtended)
    return ensure(key, { until, priority: 'visible', signal, warm: false, local: false, _s0: s0 || S().peek(key) || {}, session: sess, own: true, beside: true, need })
      .then((s1) => (_reaskWhole(key, s1, { signal, showExtended, need }) ?? s1))
  }
  /** The switch's own answer `s` (no copy painted meanwhile): still behind with no grace, it is asked once more in full,
   *  inside the roll hold (_untilClosed). */
  async function _wholeUntilClosed(key, s, { signal = null, showExtended, need = 0 } = {}) {
    const again = _reaskWhole(key, s, { signal, showExtended, need })
    const first = again ? again.then((s2) => s2 || S().peek(key) || s) : Promise.resolve(s)
    return _untilClosed(key, first, { signal, showExtended })
  }

  /**
   * ⭐ THE ROLL HOLD (review of #2721; owner: "no lag, proper instant feeling"). The switch's own ask `first` (with its one
   * full re-ask, `_askOwn`) and the row's push stream race for at most ROLL_HOLD_MAX_MS: whichever brings the closed bar first
   * ends the hold. An answer that comes back still without it paints at once, except on a row the stream delivers (a push
   * frame may still bring the bar inside the bound). What paints then is what the server answered, under its HONEST status:
   * a copy still lacking a closed bar is marked (ACTION.AWAIT_CLOSED) and reads UPDATING until it holds the bar or the next
   * answer lands, never 'current'. The next press (`signal`) ends the hold at once and asks nothing more. Resolves with the
   * copy.
   */
  async function _untilClosed(key, first, { signal = null, showExtended } = {}) {
    const t0 = steady()
    const left = () => ROLL_HOLD_MAX_MS - (steady() - t0)
    const s = await Promise.race([_bounded(first, left(), signal), _untilCurrent(key, left(), signal, showExtended)])
    if (!signal?.aborted && left() > 0 && _short(key, showExtended) && _pushState(key, showExtended)) {
      await _untilCurrent(key, left(), signal, showExtended)
    }
    if (!signal?.aborted) _markShort(key, showExtended)
    return S().peek(key) || s
  }
  /** The copy of `key` lacks a closed bar (behind the clock, no grace). */
  function _short(key, showExtended) {
    const cur = S().peek(key)
    return !!cur && _behindClock(key, cur, showExtended)
  }
  /** A copy painted while it lacks a closed bar reads UPDATING until it holds the newest closed bucket (ACTION.AWAIT_CLOSED). */
  function _markShort(key, showExtended) {
    if (!_short(key, showExtended)) return
    const p = parseKey(key)
    if (!p || !isIntradayTf(p.tf)) return
    // ⛔ (2026-11-28) the bucket the copy lacks is the one ending at the PROOF ROLL (_proofRollMs): in the session the newest
    // closed bucket by the clock, after the close the session's last one. The clock's previous bucket (#2721's rule) after
    // the close named a bucket no regular-session copy can ever hold, and it read UPDATING until the next answer.
    const t = _startOf(Math.floor(_proofRollMs(key, p, showExtended) / 1000) - 1, p)
    try { S().registry?.dispatch?.(key, { type: ACTION.AWAIT_CLOSED, key, payload: { t } }) } catch { /* a status only */ }
  }
  /** What the switch reports after painting `key`: 'updating' while its copy is marked short (see _markShort). */
  function _paintedOutcome(key) {
    return S().peek(key)?.status === STATUS.UPDATING ? 'updating' : 'current'
  }
  /** `p` (a failure counts as no answer), at most `ms`, or until `signal` aborts: undefined when it did not settle. */
  function _bounded(p, ms, signal) {
    return new Promise((resolve) => {
      let done = false
      const fin = (v) => { if (done) return; done = true; clearTimer(t); signal?.removeEventListener?.('abort', onAbort); resolve(v) }
      const onAbort = () => fin(undefined)
      const t = setTimer(() => fin(undefined), Math.max(0, ms))
      if (signal?.aborted) { fin(undefined); return }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      Promise.resolve(p).then((v) => fin(v), () => fin(undefined))
    })
  }
  /** Wait `ms`, or until the copy of `key` is no longer behind (any change of its entry: an answer, a push frame), or `signal`.
   *  ⭐ (2026-12-11, the market-hours sweep's "roll hold": 15 typed 60m presses held 75-209 ms, GOOGL 174, IONQ 116, LYB 106)
   *  ...JUDGED ON THE ENTRY AS IT STANDS WHEN THE WAIT BEGINS, TOO. The prepare decides "behind" on the snapshot its hydrate
   *  returned (`s0`), and the switch's own device read (`_deviceRead`, the vouched one) can join a fresh device copy onto that
   *  saved / lake copy in the same task, from the device's recently-read cache, BEFORE this wait subscribes: no change ever
   *  came after it, and the hold sat on the switch's own request with today's bars already in the entry.
   *  ⛔ "No longer behind" is `_closedHeld`: the clock's rule AND the device rule (`_deviceRefusal`: a device copy is
   *  complete through the current bucket's start, so no closed bucket is missing from it), never the clock's alone. */
  function _untilCurrent(key, ms, signal, showExtended) {
    return new Promise((resolve) => {
      let done = false
      let off = null
      const fin = () => {
        if (done) return
        done = true
        clearTimer(t)
        signal?.removeEventListener?.('abort', fin)
        try { off?.() } catch { /* ignore */ }
        resolve()
      }
      const t = setTimer(fin, Math.max(0, ms))
      if (signal?.aborted) { fin(); return }
      signal?.addEventListener?.('abort', fin, { once: true })
      const look = () => { if (_closedHeld(key, S().peek(key), showExtended)) fin() }
      try {
        off = S().registry?.subscribe?.(key, look) ?? null
      } catch { off = null }
      look()
    })
  }
  /** Does `cur` hold every closed bucket of `key`'s view: not behind the clock (`_behindClock`), and, holding a device copy's
   *  rows, one the device rule paints (`_deviceRefusal`: fresh, and complete through the current bucket's start)? */
  function _closedHeld(key, cur, showExtended) {
    return !!cur && (!_behindClock(key, cur, showExtended) || _justTurned(key, cur, showExtended)) && !_deviceRefusal(cur, showExtended)
  }
  /** The one full re-ask (see _askOwn), or null when the answer `s1` needs none. */
  function _reaskWhole(key, s1, { signal = null, showExtended, need = 0 } = {}) {
    const cur = S().peek(key)
    if (signal?.aborted || !s1 || !cur || s1.error || !_behindClock(key, cur, showExtended) || _justTurned(key, cur, showExtended)) return null
    // only after a `since=` delta: a full read would meet the same serve path again (review of #2708, LOW a). A coin's after either: its server
    // was still reading its source when it answered (`_coinSaid`)
    if (S().network?.askedDelta?.(key) === false && !_allDay(parseKey(key))) return null
    return ensure(key, { until: ASK_AGAIN, priority: 'visible', signal, warm: false, local: false, _s0: cur, session: session(showExtended), own: true, full: true, again: true, need })
  }

  /** The key's last answer (ANY ask's) landed less than BEHIND_RECHECK_MS ago: a warm asking again now would most likely
   *  get the same answer (re-review of #2619 (A): the typed warm's re-ask budget, exactly as before). Never a reason to SHOW
   *  a copy behind the clock: that grace is the switch's own (`_behindClock`). */
  function _justAnswered(key) {
    const a = asked.get(key)
    return !!(a?.answered && steady() - a.at < BEHIND_RECHECK_MS)
  }

  /** (2026-12-29, heldVouch.js) Who says that nothing traded since the held copy of (sym, tf): 'device' | 'server' | null. A
   *  timeframe press reads it. `ending`: only when that word is what ends a switch's wait (the copy is behind the clock and
   *  no other rule says the name did not print): the switch's record names it. Asks nothing. */
  function vouchedBy(sym, tf, { showExtended, viewWindow = null, ending = false } = {}) {
    const key = vouch && isNativeTf(tf) && isIntradayTf(tf) ? viewKeyFor(sym, tf, { showExtended: extOf(showExtended), window: viewWindow }) : null
    const s = key ? S().peek(key) : null
    if (!s) return null
    if (ending) {
      const n = _bucketsBehind(key, s, showExtended)
      if (n < 1 || _ownGrace(key, s, n, showExtended, false)) return null
    }
    return vouch.witness(key, s, _viewExt(key, showExtended))
  }

  // ── the handoff ─────────────────────────────────────────────────────────────
  function peekDisplayable(sym, tf, { showExtended, viewWindow = null } = {}) {
    if (!sym || !tf) return false
    if (!isNativeTf(tf) || !isIntradayTf(tf)) return true
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return true
    const held = S().peek(key)
    if (!held) _hydrate(key)   // the mem half lands synchronously
    // A held DEVICE copy is brought forward (its synchronous half lands now; a worker read, the poll sees)
    // ⭐ ...and one the rule refuses as 'stale' is re-read NEWER, here (review of #2565 against #2563). The switch's look
    // (its route, and every wake of its waiter) is the one door every member's switch goes through; the device rule's own
    // newer re-read (deviceVerdict) was reached on the intraday path only through the per-switch diagnostics, which #2563
    // runs on a tester's page alone. Without this a member on the default waited for the server's answer although the
    // device already had the minute (the client's 20 s recently-read cache answered the plain re-read with the copy just
    // refused). Only this facade's switch calls peekDisplayable: urgent, as deviceVerdict's re-read is.
    else if (_deviceHeld(held)) {
      const stale = _deviceRefusal(held, held.deviceExt === true ? showExtended : false) === 'stale'   // (its age; a copy of both sessions', at the view's clock)
      try { if (stale) S().persist.refreshDevice?.(key, URGENT_NEWER); else S().persist.refreshDevice?.(key) } catch { /* optional */ }
    }
    // An entry that holds no rows is looked up in mem again, SYNCHRONOUSLY and with no new IDB
    // read: the first peek made the entry, and a warmer may have promoted the key since (the
    // handoff's 25 ms poll exists to see exactly that).
    else if (!(held.depth || held.restSeen || held.developing)) { try { S().persist.hydrateMem(key) } catch { /* derived */ } }
    const s = S().peek(key)
    if (_deviceRefusal(s, showExtended)) return false
    // (A status in HANDOFF_PAINTS already means rows are held: status.deriveStatus answers
    // empty / unavailable for an entry with none. No second rows test here: it could not be
    // proved by a test, 2026-11-16 mutation run.)
    // ...and a copy behind the clock is not painted at once: prepareForDisplay asks for the tail first (but for the bar that
    // closed a moment ago: _justTurned)
    return !!s && HANDOFF_PAINTS.includes(s.status) && (!_behindClock(key, s, showExtended) || _justTurned(key, s, showExtended))
  }

  /**
   * (2026-12-06) SYNCHRONOUS: DOES THE CHART OF (sym, tf) SAY "NO DATA" NOW? True when the key's entry is UNAVAILABLE: the
   * server said so in this life, or the nightly build proved the symbol has no intraday bars (the provisional state:
   * reducer applyAbsent, persist `_deviceAbsent`). There is nothing to wait for then: the switch shows the chart's note
   * in the key's own task (useSymbolHandoff), and the chart's own request still asks the server, whose answer wins.
   * An unseen key is hydrated (its synchronous half is where the claim is made); an entry that holds nothing is looked
   * at again the same way, as peekDisplayable does (the list may have reached the page since the entry was made).
   */
  function noDataNow(sym, tf, { showExtended, viewWindow = null } = {}) {
    if (!sym || !tf) return false
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return false
    const held = S().peek(key)
    if (!held) _hydrate(key)
    else if (!(held.depth || held.restSeen || held.developing || held.error)) { try { S().persist.hydrateMem(key) } catch { /* derived */ } }
    return S().peek(key)?.status === STATUS.UNAVAILABLE
  }

  /** Is the entry the device's copy (no server answer yet, and no other copy has taken the key since)? What the
   *  device's own PAINT and its re-reads key on (deviceVerdict, refreshDevice). Its REFUSALS key on `_deviceRows`. */
  function _deviceHeld(s) { return !!s && s.source === 'device' && !s.restSeen }
  /** Does the entry hold a device copy's ROWS and no server answer, whatever joined them since (the lake, a saved
   *  copy)? (reducer `deviceRows`: set by a device copy, gone with its rows: a replacing copy, an invalidate, an
   *  eviction.) Never with the store off. */
  function _deviceRows(s) { return !!s && s.deviceRows === true && !s.restSeen }
  /** (2026-12-29, field data only: the switch report's `ethp`, lib/switchSpeed SWITCH_ETHP) Of what are the rows an EXTENDED
   *  chart of (sym, tf) draws now: 'copy' the device's extended-hours copy (reducer `deviceExt`) with no server answer on
   *  it, 'joined' that copy and a server answer, 'none' neither. null: no such copy exists for it (D/W/M, no key). Reads the
   *  held entry; asks, notes and decides nothing. */
  function extCopyIn(sym, tf) {
    const key = viewKeyFor(sym, tf, { showExtended: true })
    if (!key || !isIntradayTf(parseKey(key).tf)) return null
    const s = S().peek(key)
    return s?.deviceRows === true && s.deviceExt === true ? (s.restSeen ? 'joined' : 'copy') : 'none'
  }
  /** (2026-12-30, field data only: the switch report's `live`, lib/switchSpeed) Where the chart that shows (sym, tf) stands with its
   *  running candle, `ago` ms after its press: the live feed's word (`candleState`, 0 to 3), and 4 where the candle is one made after
   *  the press: its last trade came after it, and it has one price alone. (⛔ The last trade alone does not say so. For a ticker nobody
   *  else shows the server waits for its next trade, then a second more, and sends the whole candle so far: one with a range had traded
   *  before, it was there to be shown, and it is late.) null: it has none to wait for (D/W/M, a window at a date, its session is not
   *  running, the push feed off; an index, a breadth series, a ratio, a currency pair: no stock stream carries them).
   *  Asked once per frame while one waits. ⛔ IT LOOKS AND LEAVES NOTHING BEHIND: `viewKeyFor`, not `keyFor` (that one notes the
   *  chart's session for the device's reads), and the pool keeps nothing of the question (liveFeed `candleState`). */
  function liveCandle(sym, tf, { showExtended, viewWindow = null, ago = 0 } = {}) {
    const key = viewKeyFor(sym, tf, { showExtended: extOf(showExtended), window: viewWindow })
    const p = key ? parseKey(key) : null
    const st = S()
    if (isBreadthSymbol(sym) || isRatioSymbol(sym) || isPairShaped(sym)) return null
    if (INDICES_PRESET.some((x) => x.ticker === p?.sym)) return null
    if (!p || p.window || !isIntradayTf(p.tf) || !st.live?.candleState || !sessionRunningAt(Math.floor(now() / 1000), _viewExt(key, showExtended))) return null
    const at = st.live.candleState(key, session(showExtended))
    const d = at === 3 ? st.peek(key)?.developing : null
    return d?.tradeTs > now() - ago && d.h === d.l ? 4 : at
  }
  /** The one device refusal (`deviceRefusalOf`, module level), for this facade's view, stamps and clock. Checked at every
   *  door that commits a held copy: peekDisplayable (the switch's same-task route and its waiter), _localPaints (the
   *  intraday prepare, the warm's flip rule, the lake-alone commit), the lake-alone commit's fallback, and
   *  deviceVerdict. The chart's own paint rule asks the same function (useBarSnapshotBars). */
  function _deviceRefusal(s, showExtended) {
    if (!_deviceRows(s)) return null
    return deviceRefusalOf(s, { extended: extOf(showExtended), through: S().persist?.deviceThroughOf?.(s.key) ?? null, nowMs: now(), killed: deviceStoreKillSeen() })
  }

  /**
   * SYNCHRONOUS: the bars the store holds for (sym, tf) in the legacy shape (adapter.legacyBars,
   * sealed + developing), or null. The P3-S1 replacement of the `memPeek` readers (the handoff's
   * daily fast path, useDayFacts): an unseen key is hydrated, its mem half in this same call.
   */
  function peekBars(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return null
    if (!S().peek(key)) _hydrate(key); else _looking(key)
    const s = S().peek(key)
    const rows = s ? legacyBars(s) : null
    return rows?.length ? rows : null
  }

  /** SYNCHRONOUS: does the store hold any bars for (sym, tf)? `peekBars(...)?.length` without building the
   *  whole legacy array (a new object + date string per bar: ~11 ms on a deep daily set, on every daily
   *  switch, just to read its length; production CPU profile 2026-11-19). An unseen key is hydrated, its
   *  mem half in this same call, exactly as peekBars does. */
  function holdsBars(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return false
    if (!S().peek(key)) _hydrate(key); else _looking(key)
    const s = S().peek(key)
    return !!s && (s.bars.length > 0 || !!s.developing)
  }

  /**
   * ⛔ (2026-12-09, the 8-chart sweep: EFSC's daily chart drew 180 ms after the other seven) SYNCHRONOUS: WOULD THE CHART
   * REFUSE TO PAINT THE DAILY COPY HELD FOR `sym`? A copy saved in this browser on an earlier day (no server answer yet)
   * is refused by the chart's own daily paint authority (useBarSnapshotBars `_dailyLocalRefused`:
   * marketSession.dailyCachePaintVerdict, the same tail, saved time, clock and today seed): its newest session is missing.
   * The switch read such a copy as a whole held set, so it showed a chart with nothing to draw. D only, as there; false
   * for nothing held, an answered key, a breadth series (its own gap rule) and any doubt.
   * ⭐ (2026-12-10) W AND M WHERE THE DEVICE SERVES THEM: a local copy that lacks trading its newest candle must hold (the
   * chart's own rule too: deviceStore/fresh.savedWmBehind) is not shown and then changed. The device's current copy takes
   * its place (persist `_savedWm`); for a ticker the device does not hold the switch waits for the answer. Only in a browser
   * whose device serves W / M, and never once the request has failed or the wait run out (persist.wmRefuses): false.
   */
  function dailyCopyRefused(sym, tf) {
    if (dayAnswerBehind(sym, tf)) return true
    if (String(tf) === 'W' || String(tf) === 'M') {
      if (isBreadthSymbol(sym)) return false
      const key = keyFor(sym, tf)
      const s = key ? S().peek(key) : null
      if (!s || s.restSeen || s.error != null || !(s.bars?.length || s.developing)) return false
      return S().persist?.wmRefuses?.(key) === true && savedWmBehind(S().persist?.savedAtOf?.(key) ?? null, now())
    }
    if (String(tf) !== 'D') return false
    const key = keyFor(sym, 'D')
    const s = key ? S().peek(key) : null
    if (!s || s.restSeen) return false
    const last = s.developing ?? s.bars?.[s.bars.length - 1]
    if (!last || isBreadthSymbol(sym)) return false
    // (2026-12-12) a saved copy the device has not answered for yet (persist.dWaits, the chart's own rule too): not shown
    // and then changed; the device's copy takes its place a few ms later
    if (S().persist?.dWaits?.(key) === true) return true
    // ⭐ (2026-12-29) the device's copy, named the server's whole daily by the build: the chart paints it too (the same call)
    if (deviceDayProvenOf(s, now())) return false
    const v = dailyCachePaintVerdict(unixToDateLabel(last.t), S().persist?.savedAtOf?.(key) ?? null,
      { hasSeed: seedable(String(sym).toUpperCase()) }, now())
    return v !== 'ok' && !(QUIET_GAPS.includes(v) && quietDailyPaints(sym))
  }

  /**
   * ⭐ (2026-12-29) MAY THE DAILY CHART OF `sym` BE SHOWN FROM THE DEVICE'S COPY WITH NO CANDLE OF TODAY? The rule and its witnesses:
   * quietDaily.js. SYNCHRONOUS, a read only; false with the switch off (chart/pressSwitch pressQuietDaily), before anything else is
   * read. One answer for the switch (deviceVerdict, dailyCopyRefused) and the chart (useBarSnapshotBars `_dailyLocalRefused`).
   */
  function quietDailyPaints(sym) {
    const mode = quietMode()
    if (mode === 'off') return false
    const key = keyFor(sym, 'D')
    const s = key ? S().peek(key) : null
    if (!_deviceHeld(s) || s.error != null || deviceStoreKillSeen()) return false
    const last = s.developing ?? s.bars?.[s.bars.length - 1]
    if (!last) return false
    const at = now()
    const v = quietVerdict({ word: S().persist?.deviceNoDayOf?.(key) ?? null, through: S().persist?.deviceThroughOf?.(key) ?? null, tf: 'D',
      last: unixToDateLabel(last.t), whole: wholeToPrev(s, at), nowMs: at, ...quietWitnesses(String(sym).toUpperCase(), at) })
    return mode === 'word' ? v.word : v.two
  }

  /**
   * (diagnostics, a tester's page only: hooks/useSymbolHandoff) WHAT THE QUIET-DAILY RULE SAYS OF A PRESS ON `sym` / `tf` (D, W, M), as the
   * switch record's `quiet`; whatever the switch says. Null for a chart it is not about: an entry without the device's rows or already
   * answered, a day with no session begun, a D copy that holds today, a W / M copy without the word. The record's `answer` and `wrong`
   * are written when the server's answer lands (`noteQuietAnswer`). ⛔ Never by a subscription of the entry: that reads as a
   * chart holding the key (registry), and a measurement must not change what it measures.
   */
  function quietSeen(sym, tf) {
    if (!isDateTf(tf) || isBreadthSymbol(sym)) return null
    const key = keyFor(sym, tf)
    const s = key ? S().peek(key) : null
    if (!_deviceRows(s)) return null
    const at = now()
    if (!inRegularSession(at) && !(tradingSessionTodayET() && etMinuteOfDay(Math.floor(at / 1000)) >= 570)) return null
    const word = S().persist?.deviceNoDayOf?.(key) ?? null
    const last = s.developing ?? s.bars?.[s.bars.length - 1]
    if (!last || (String(tf) === 'D' ? unixToDateLabel(last.t) >= etDateOf(Math.floor(at / 1000)) : word == null)) return null
    const q = quietRecord({ s, tf: String(tf), word, through: S().persist?.deviceThroughOf?.(key) ?? null, mode: quietMode(), whole: wholeToPrev(s, at), nowMs: at,
      ...quietWitnesses(String(sym).toUpperCase(), at) })
    let off = null
    const look = () => { if (q.answer || !noteQuietAnswer(q, S().peek(key), String(tf), now())) return; const f = off; off = null; if (f) f() }
    // (the signal comes beside the dispatch that lands the rows: looked at now and once the task is over)
    try { off = S().network?.subscribeAnswered?.(key, () => { look(); setTimeout(look, 0) }) ?? null } catch { off = null }
    for (const ms of QUIET_LOOKS_MS) setTimeout(look, ms)
    setTimeout(() => { const f = off; off = null; if (f) f() }, QUIET_LOOKS_MS[QUIET_LOOKS_MS.length - 1] + 1)
    return q
  }

  /**
   * ⭐⭐ (2026-12-30, pressSwitch `dayReturn`) IS THE NEWEST CANDLE OF THIS D / W / M ANSWER FROM BEFORE THE LAST CLOSE (deviceStore/fresh
   * answeredDayBehind)? A key the server answered in this page's life reads 'current' for good, and every rule about an old
   * daily copy asked only the copies saved in the browser: come back to at 17:05, a chart read at 15:40 was shown with 15:40's
   * candle, by the switch and by the swap to a hidden chart, and the day's own came in after it. One rule for both (dailyCopyRefused,
   * savedHold), for the chart's own timeframe press, and for the asks that must not take the held answer for a new one (`ensure`,
   * `_warmOne`). ⛔ Never in the session (but for an index: `dayOpensMs`, `dayGoodMs`), for a request that failed, for a wait that ran out (persist.releasedNow), for a series
   * with no regular close of its own (breadth, a crypto pair), or for a window. A read only.
   */
  function _dayBehind(key, s, ahead = false) {
    if (!s?.restSeen || s.error != null || !(s.bars?.length || s.developing) || !pressDayReturnOn()) return false
    const p = parseKey(key)
    if (!p || p.window || !isDateTf(p.tf) || isBreadthSymbol(p.sym) || pairCandidate(p.sym)) return false
    return answeredDayBehind(S().network?.lastAnsweredAt?.(key), now(), { ahead, settleMs: daySettleMs(p.sym), againMs: dayAgainMs(p.sym), openMs: dayOpensMs(p.sym), goodMs: dayGoodMs(p.sym) }) && S().persist?.releasedNow?.(key) !== true
  }
  /** ...of the plain D / W / M chart of `sym`: for the switch (useSymbolHandoff) and the chart (useBarSnapshotBars). */
  function dayAnswerBehind(sym, tf) {
    if (!isDateTf(normTf(tf))) return false
    const key = keyFor(sym, tf)
    return !!key && _dayBehind(key, S().peek(key))
  }

  /** (2026-12-10) The switch's wait for `sym` ran out: an old saved W / M copy is shown (persist.releaseWm). */
  function releaseRefusedCopy(sym, tf) {
    const key = keyFor(sym, tf)
    if (key) S().persist?.releaseWm?.(key)
  }

  /** SYNCHRONOUS: how many rows (closed + the developing one) the store holds for the chart `sym` / `tf`
   *  would show, with no legacy array built. 0 for nothing held, and, with `answered`, 0 until the server
   *  has answered the key in this life (never a saved copy alone: `_answeredHere`). Never hydrates: the
   *  handoff asks it after its own peek, which already did. `viewWindow` ({to}): the window an INTRADAY chart reads at a
   *  past date (a replay cutoff, the date box's anchor: chart/useBarSnapshotBars chartKeyFor), so the rows counted are
   *  the ones that chart draws, never the plain key's newest rows (owner, 2026-11-27: charts at any date). */
  function heldRows(sym, tf, { showExtended, viewWindow = null, answered = false, upTo = COVER_ROWS } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const s = key ? S().peek(key) : null
    if (!s) return 0
    // ...and never a `filling` answer (review of #2947, M1): a window the server is still fetching is not its rows yet
    if (answered && !(_answeredHere(s, key) && !S().network?.filling?.(key))) return 0
    return _viewRows(s, key, extOf(showExtended), upTo)
  }
  /**
   * ⛔ (2026-12-09, the paired A/B of #4348 after every session had closed: no warm gain, A 177/195, B 178/196) DOES `s` HOLD
   * THE SERVER'S ANSWER OF THIS PAGE? D/W/M: the key's network record answered (network.answered), the only proof there
   * that the copy is not an earlier day's (the daily hold reads no currentness: peekDisplayable passes every D/W/M key).
   * INTRADAY: the entry's own server answer (`restSeen`, set only by a server answer reduced on this page: a saved,
   * lake or device copy never carries it). The network record is COLLECTED once its one-shot ask settles and no chart
   * holds the key (network `_gc`), so a thin name the member had viewed or the list had warmed read "never answered" on
   * every later click: its whole series (MWHS: 14 rows at 5m, 200 at 1h; TVIVU 20-22) is short of COVER_ROWS, the
   * switch's "nothing more is coming" rule (useSymbolHandoff paintsWholeNow) failed, and each click went through the
   * prepare (`gate=route:prepare out=current`, 35-50 ms) to paint the very rows it held. Its currentness is
   * peekDisplayable's, asked first on every intraday route (status, _behindClock, _closedSettled), never this.
   */
  function _answeredHere(s, key) {
    if (!s?.restSeen) return false
    if (S().network?.answered?.(key)) return true
    return isIntradayTf(parseKey(key)?.tf)
  }
  /** Does a view of parsed key `p` (`ext`: the extended session's) draw only the key's regular-session rows (`_viewRows`)? */
  function _rthView(p, ext) {
    return !ext && !!p && isIntradayTf(p.tf) && (p.session == null || p.session === 'rth') && !_allDay(p)
  }
  /**
   * ⭐ (2026-12-11, the paired ABBA of #4776: B's clicks onto trimmed rows went down the prepare and waited 50-220 ms on a lake
   * join, `gate=route:prepare wait=join:N`) HOW MANY OF THE NEWEST RAW ROWS OF `s` A VIEW NEEDS TO DRAW `want` OF THEM: the
   * neighbour trim's count (createNeighborHold `trimPass`). A regular-hours view of a key holding extended rows (5m / 15m,
   * and the 1h 'session' grid's pre- and post-market clock hours: ~41% drawn) drew ~490 of 1,200 raw rows kept for a
   * 600-row view, so the switch's own count (`_viewRows`, useSymbolHandoff paintsWholeNow `rows >= need`) read the row SHORT,
   * the trimmed key's lake depth read due again, and the switch waited for the join. Counted by the one walk `_viewRows`
   * counts with (barTime.rthWalk). ⭐ (follow-up of #4776, L1) ALWAYS BY THE REGULAR-HOURS RULE, whatever session the hold's
   * charts show: those rows are a SUPERSET of what an extended view needs for the same count, so a member who turns extended
   * hours off after a trim never lands on a short row. A key no regular-hours view reads (the extended '60e' grid): `want`.
   */
  function _rawRowsForView(s, key, want) {
    if (!s || !(want > 0)) return want
    if (!_rthView(parseKey(key), false)) return want
    return rthWalk(s.bars, s.developing, want).raw
  }
  /**
   * ⭐ (2026-11-26, review of #2871) THE ROWS THE VIEW DRAWS. A regular-hours view of an intraday key both sessions share
   * (1/5/15/30: `parseKey().session` null) draws only its regular-session rows (barTime.isRthBar, the chart's own test):
   * ~40% of the raw rows on a 5m key with extended hours, so COVER_ROWS raw rows were ~244 bars on screen, short of the
   * visible bars plus the longest average's lookback, and the later join changed visible values. Counted from the newest
   * row back and no further than COVER_ROWS (the only question asked of it: does it cover?). Any other view: every row.
   */
  function _viewRows(s, key, ext, upTo = COVER_ROWS) {
    if (!s) return 0
    const p = key ? parseKey(key) : null
    const all = s.bars.length + (s.developing ? 1 : 0)
    // ⛔ (2026-12-09, the 12-09 miss ledger: NDII, JUDB, IQEI committed in 7 ms and never painted) A REGULAR-HOURS VIEW OF
    // AN INTRADAY KEY COUNTS THE ROWS IT DRAWS, whatever session the key names: the chart's view keeps only those rows
    // (chartDerived.sessionBarsOf -> barTime.keepRthBars), and this count is the same rule (barTime.rthRowCount). The
    // `rth` key (1h) was counted whole, so a copy of pre-market rows read as rows the view would draw.
    // (2026-12-10: a dated window too. Its rows are the whole day's, and counted whole a view 40% drawn read as covered)
    const rthView = _rthView(p, ext)
    if (!rthView) return all
    // ...unless it holds what a read for this many rows asks (coverRows windowReadRows): an ordinary jump's first page draws
    // about 468 of the 600 the switch names, and going back to it would read it again for nothing
    if (p.window && all >= windowReadRows(upTo)) return Math.max(upTo, 1)
    const n = rthRowCount(s.bars, s.developing, upTo)
    // (2026-12-07) A SHORT COPY THAT IS THE WHOLE SERIES COVERS ANY VIEW. A thin or young ticker's device copy holds
    // every regular-session bar the server can serve of it (the pack says so: persist.deviceRthWhole), so there is
    // nothing to wait for: it covers whatever was asked (`upTo`). Measured 2026-12-07 on production: every typed
    // ticker that painted late was such a series (4 to 225 rows at 5m), each waiting 100-700 ms on the network.
    // (the 1h regular-session key too: desktop run 2026-12-07, thin typed tickers the pack names whole waited at 1h)
    // (2026-12-30) ...and any other copy, the server's answer first of all, that reaches back to the symbol's listing (persist.heldFromListing)
    if (n > 0 && n < upTo) { try { if (S().persist?.deviceRthWhole?.(key) === true || S().persist?.heldFromListing?.(key)) return upTo } catch { /* the count stands */ } }
    return n
  }
  /** (diagnostics, the switch record's `hold`) Is the listing day, with the lake's word (persist.heldFromListing 'day'), ALL that lets a copy of
   *  fewer than `need` rows through? Read by no decision. */
  function byListingDay(sym, tf, { showExtended, viewWindow = null, need = COVER_ROWS } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const s = key ? S().peek(key) : null
    return !!s && _rthView(parseKey(key), extOf(showExtended)) && rthRowCount(s.bars, s.developing, need) < need && !_wholeSeries(key)
      && S().persist?.deviceRthWhole?.(key) !== true && S().persist?.heldFromListing?.(key) === 'day'
  }
  /**
   * ⭐ (2026-12-09) SYNCHRONOUS: DOES THE VIEW DRAW NOTHING OF WHAT IS HELD for (sym, tf)? True when the key holds rows and
   * a regular-hours view draws none of them (barTime.rthRowCount 0: a listing that has traded pre-market only, a copy of
   * extended-hours rows). The switch reads it to tell that count from "a source that cannot count" (useSymbolHandoff
   * paintsWholeNow); the chart reads the same rule on the rows it chose (useBarSnapshotBars `_viewDrawsNone`). Never
   * hydrates (asked after the switch's own peek).
   */
  function viewDrawsNone(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const s = key ? S().peek(key) : null
    if (!s || !(s.bars.length || s.developing)) return false
    return _viewRows(s, key, extOf(showExtended), 1) === 0
  }

  function _own(key) { preparing.set(key, (preparing.get(key) || 0) + 1) }
  function _release(key) { const n = (preparing.get(key) || 1) - 1; if (n > 0) preparing.set(key, n); else preparing.delete(key) }

  /** Map a settled snapshot onto the legacy outcome. */
  function _outcome(s, { aborted = false, date = false } = {}) {
    if (aborted || !s) return 'error'
    // (2026-12-06) a provisional no-data state still standing is no answer: the request failed, as before the claim
    if (s.status === STATUS.UNAVAILABLE) return s.absentProvisional ? 'error' : 'nodata'
    if (s.error) return 'error'
    if (DISPLAYABLE.includes(s.status)) return 'current'
    if (!s.restSeen) return date && s.depth ? 'current' : 'error'
    if (s.status === STATUS.EMPTY) return 'nodata'
    // The server answered for this exact key and has nothing newer: the held tail IS the
    // frontier for this symbol (a halt, an illiquid name). D/W/M: the server's set paints.
    return date ? 'current' : 'authoritative'
  }

  /**
   * ⭐ A WARM IS WARM ONLY IF THE FLIP WILL PAINT IT (2026-11-17). The skip above reads the
   * store's status, where a LOCAL intraday copy is `context` by the data rule
   * (`status.deriveStatus`); the handoff (`prepareForDisplay`) paints a local copy only by the
   * view's paint rule (`_localPaints`). Where the two disagree the warm skipped a row the flip
   * then refused, and the chart waited on its own request (production 2026-11-16, 60m: FNGD,
   * SSG first candles 118 / 126 ms against ~35 ms for warmed rows). So a local intraday copy
   * counts as warm only when `_localPaints` accepts it; otherwise the server is asked now, and
   * its answer (held, `restSeen`) is what the flip paints at once. A server answer, a D/W/M
   * set and a windowed (replay) key keep the status rule.
   */
  function _flipPaints(key, s) {
    if (!s || s.restSeen) return true
    const pk = parseKey(key)
    if (!pk || pk.window || !isIntradayTf(pk.tf)) return true
    const ext = pk.session ? pk.session === 'eth' : extOf(undefined)
    return _localPaints(s, pk.tf, ext)
  }

  /** Legacy `_paintCurrent`: would the chart paint this LOCAL copy as current for the view? */
  function _localPaints(s, tf, showExtended) {
    if (!s || s.restSeen || !isIntradayTf(normTf(tf))) return false
    if (_deviceRefusal(s, showExtended)) return false
    // ⛔ (2026-12-10: MRVL, NEM 1h from the lake, SNOW 1h from a saved copy, 8 - 60 bars short inside the view) the live feed's
    // forming candle is not this copy's newest bar while bars are missing before it, or when it is all there is
    if (s.deviceRows !== true && (s.liveGapFrom != null || !s.bars.length)) return false
    if (_extGap(s, extOf(showExtended))) return false
    const rows = s.developing ? [...s.bars, s.developing] : s.bars
    const lastT = rows.length ? rows[rows.length - 1].t : null
    return isCacheCurrentForView(rows, lastT, normTf(tf), { session: sessionFor(s.sym, extOf(showExtended)), nowMs: now() })
  }

  /** (2026-12-09) The report of a prepare the switch's own device read won (_deviceFirst): as a hydrated local copy's
   *  (marked short where it lacks a closed bar, after the lake's join), and a copy still short of the view whose whole
   *  series is not proved waits for the server's answer (`req`): the switch never commits a short copy. */
  async function _deviceWon(key, showExtended, join, stillShort, req, signal, need = 0) {
    _markShort(key, showExtended)
    // ⭐ (2026-12-14) a device copy that reaches its pack's proven series start (`series_from`) waits on no lake (_joined)
    await _on(key, 'join', _joined(join(), key))
    // ⛔ (review of #4402, F1) ...and that answer is judged EXACTLY as the answer path judges it (_wholeUntilClosed: one full
    // re-ask of an answer lacking a closed bar, the roll hold, UPDATING while it still lacks it): reported 'current' as it
    // came, a roll's closed bar would land as a second paint
    // ⭐ (2026-12-14) ...unless an answer proves the held copy current and covering the view first (`_coverWatch`)
    if (stillShort()) {
      const raceAt = steady()
      const answered = await _on(key, 'race', _orCovered(key, req, showExtended, need))
      _noteSettle(key, answered, raceAt)
      if (answered === HELD_COVERS) return 'current'
      return _outcome(await _on(key, 'roll', _wholeUntilClosed(key, answered, { signal, showExtended, need })), { aborted: !!signal?.aborted })
    }
    return _paintedOutcome(key)
  }

  /**
   * ⭐⭐ (2026-12-14, the live pre-market sweep: the slow switches' prepares sat 1-3.5 s on a FULL page or a `to=` window read
   * while `since=` tails answered in 73 ms p50) A PREPARE NEVER WAITS ON A REQUEST ITS HELD COPY NO LONGER NEEDS. Resolves
   * HELD_COVERS the moment the copy of `key` paints the view whole and proven current, whichever request is still out (the
   * full read the switch's ask joined, a deeper window, a full re-ask): the prepare then reports, and those rows land after
   * the paint, as any later answer of the same history does. "Whole and proven current" (`_viewReady`) is every one of:
   *   * a SERVER answer reduced on this copy (`restSeen`: a `since=` delta on a saved / device / lake copy, or any answer),
   *     no error, and THE SAME HISTORY: no full read owed (`needsFull`: a refused delta, a new history_rev / cache_key /
   *     basis, voided restored seals), no newer history pending or staged (`pendingHistoryRev`, `stagedRise`), no deeper
   *     window staged for a replaced history (network.historyStaging);
   *   * NO GAP: no live gap under the forming candle, no local hole, no extended-hours gap (`liveGapFrom`, `localHoleFrom`,
   *     `_behindClock`'s `_extGap`);
   *   * CURRENT: the clock's rule and the device rule (`_closedHeld`: `_behindClock` with its own-answer grace, unchanged);
   *     a status the handoff paints;
   *   * COVERING THE VIEW: the rows the view draws (`_viewRows`) reach `need`, or the whole series is proved
   *     (`_wholeSeries`). ⛔ The 12-09 rule stands: a copy SHORT of the view and not proved whole never wins (no `need`
   *     named: only the whole-series proof).
   * Looked at now and on every answer of the key (network.subscribeAnswered, the depth settling, `ensure`'s own wake):
   * nothing is subscribed to the entry itself (a subscription marks the key shown). `off()` ends the watch.
   */
  function _coverWatch(key, showExtended, need) {
    return _watchFor(key, () => _viewReady(key, showExtended, need), HELD_COVERS)
  }
  /** Resolves `value` the moment `ready()` holds for the copy of `key`: now, and on every answer of the key, its depth
   *  settling and `ensure`'s own wake (see _coverWatch). `off()` ends the watch. */
  function _watchFor(key, ready, value) {
    const offs = []
    let done = false
    let fin = null
    const promise = new Promise((resolve) => { fin = resolve })
    const look = () => { if (!done && ready()) { done = true; fin(value) } }
    const st = S()
    try { const u = st.network?.subscribeAnswered?.(key, look); if (u) offs.push(u) } catch { /* no network: no wake */ }
    try { const u = st.network?.subscribeSettled?.(key, look); if (u) offs.push(u) } catch { /* no network: no wake */ }
    let set = watchers.get(key)
    if (!set) { set = new Set(); watchers.set(key, set) }
    set.add(look)
    offs.push(() => { set.delete(look); if (!set.size && watchers.get(key) === set) watchers.delete(key) })
    look()
    return { promise, off: () => { done = true; for (const u of offs.splice(0)) { try { u() } catch { /* ignore */ } } } }
  }
  /** (see _coverWatch) does the copy of `key` paint the view whole, proven current, on the same history? */
  function _viewReady(key, showExtended, need) {
    const s = S().peek(key)
    if (!s?.restSeen || s.error || s.needsFull || s.pendingHistoryRev != null || s.stagedRise != null) return false
    if (s.liveGapFrom != null || s.localHoleFrom != null || !HANDOFF_PAINTS.includes(s.status)) return false
    try { if (S().network?.historyStaging?.(key)) return false } catch { return false }
    if (!_closedHeld(key, s, showExtended)) return false
    return (need > 0 && _viewRows(s, key, extOf(showExtended), need) >= need) || _wholeSeries(key)
  }
  /** `p`, or HELD_COVERS once the held copy covers the view proven current (`_coverWatch`), whichever is first. */
  async function _orCovered(key, p, showExtended, need) {
    const cw = _coverWatch(key, showExtended, need)
    try { return await Promise.race([p, cw.promise]) } finally { cw.off() }
  }
  /** The report of a prepare whose full read of a short copy (`shortAsk`) settled, or whose copy covered the view first. */
  function _fullAskOutcome(s, signal) {
    return s === HELD_COVERS ? 'current' : _outcome(s, { aborted: !!signal?.aborted })
  }

  /** (2026-12-08, diagnostics) Why `_outcome` read the settled snapshot `s` of `key` as 'error': 'left' (the switch's own
   *  signal), 'no-entry', 'absent-provisional', 'rest-error:<error>', 'no-answer:<how the key's last tail ended>'
   *  (network `tailEnd`: aborted, refused:gen, ...), else 'other'. */
  function _errorWhy(key, s, aborted) {
    if (aborted) return 'left'
    if (!s) return 'no-entry'
    if (s.status === STATUS.UNAVAILABLE && s.absentProvisional) return 'absent-provisional'
    if (s.error) return `rest-error:${s.error}`
    if (!s.restSeen) { let end = null; try { end = S().network?.tailEnd?.(key) ?? null } catch { end = null } return `no-answer:${end ?? 'none'}` }
    return 'other'
  }
  /**
   * ⭐ (diagnostics, 2026-12-09: the 12-09 miss ledger's 4 s hangs, FBLLU 4016 ms and LTGR 4026 ms, `outcome=hang
   * gate=route:prepare`: the 60m answer had landed at +153 ms and the prepare still had not reported at the hang guard,
   * HANDOFF_HANG_MS) WHICH AWAIT THE INTRADAY PREPARE SITS ON, per key: 'hydrate' (the saved copy's read, bounded
   * HYDRATE_WAIT_MS), 'race' (its own request against a local copy and the lake), 'roll' (the closed-bar roll hold, bounded
   * ROLL_HOLD_MAX_MS), 'join' (the lake's depth, bounded LAKE_JOIN_WAIT_MS), 'full-ask' (the full read of a copy short of the
   * view: NOT bounded, only by the hang guard). Set before each await, dropped when the prepare reports. Read by the
   * switch's record at its commit (a hang commits while the prepare still waits: the record names the await), by nothing
   * that decides. The page's monotonic clock (an age, never a time of day).
   */
  const waits = new Map()
  const _monoMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
  function _on(key, on, p) { waits.set(key, { on, at: _monoMs() }); return p }
  /**
   * ⭐ (diagnostics, 2026-12-14: the live pre-market sweep's `race:N` was read as a request's time) WHAT SETTLED THE PREPARE'S
   * RACE, per key: `by` 'since' | 'full' | 'to' | 'full+to' | 'full+history' (an answer settled it: the kind of the key's last
   * tail answer, network.answeredBy), 'local' | 'device' | 'lake' (a copy that paints won), 'none' (no answer: left,
   * failed); `held` true when the held copy won, that answer proving it current and covering the view while the switch's
   * own request may still be out (`_coverWatch`); `ms`, from the race's start to its settle. `race:N` is the age of the
   * await, never a request's time: the requests out then are `asking` (prepareWaitOf). Kept until the key's next prepare
   * (bounded, oldest out); read by the switch's record, by nothing that decides.
   */
  const settles = new Map()
  function _noteSettle(key, won, at) {
    let by = 'none'
    if (won === LOCAL_PAINTS) by = 'local'
    else if (won === DEVICE_WON) by = 'device'
    else if (won === LAKE_PAINTS) by = 'lake'
    else if (won) {
      try { by = S().network?.answeredBy?.(key) ?? 'answer' } catch { by = 'answer' }
    }
    settles.delete(key)
    settles.set(key, { by, ms: Math.round(steady() - at), held: won === HELD_COVERS })
    if (settles.size > ERR_WHY_MAX) settles.delete(settles.keys().next().value)
  }
  /** (diagnostics) what the prepare of (sym, tf) waits on now: { on, ms, answered, asking, settledBy, settledMs } or null
   *  (none running, or no key). `asking`: the key's requests in flight (network.asking: 'full', 'since', 'full|since', ...);
   *  `settledBy` / `settledMs`: what settled its race, once it has (`settles`), else null. */
  function prepareWaitOf(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const w = key ? waits.get(key) : null
    if (!w) return null
    let answered = null
    try { answered = !!S().network?.answered?.(key) } catch { answered = null }
    let asking = null
    try { asking = S().network?.asking?.(key) ?? null } catch { asking = null }
    const st = settles.get(key)
    return { on: w.on, ms: Math.round(_monoMs() - w.at), answered, asking, settledBy: st?.by ?? null, settledMs: st?.ms ?? null }
  }
  /** (diagnostics) what settled the race of the last prepare of (sym, tf): { by, ms, held } (see `settles`), or null (none
   *  settled, or no key). Kept after the prepare reports, until the key's next one. */
  function prepareSettledOf(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const st = key ? settles.get(key) : null
    return st ? { ...st } : null
  }
  /** (diagnostics) What became of the device copies just offered to the chart's key (persist.deviceTrailOf), or null. */
  function deviceTrailOf(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return key ? S().persist?.deviceTrailOf?.(key) ?? null : null
  }
  /** key → why its last prepare reported 'error' (diagnostics: prepareErrorWhy; bounded, oldest out). */
  const errWhy = new Map()
  function _noteErrWhy(key, why) {
    errWhy.delete(key)
    errWhy.set(key, why)
    if (errWhy.size > ERR_WHY_MAX) errWhy.delete(errWhy.keys().next().value)
  }
  /** (diagnostics, the switch's record: hooks/useSymbolHandoff noteDeviceFor) why the last prepare of (sym, tf) reported
   *  'error', or null (it did not, or no key). Read by nothing that decides. */
  function prepareErrorWhy(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return key ? errWhy.get(key) ?? null : null
  }

  async function prepareForDisplay(sym, tf, opts = {}) {
    const key = keyFor(sym, tf, { showExtended: opts.showExtended, window: opts.viewWindow ?? null })
    if (key) { errWhy.delete(key); settles.delete(key); olderEmpty.delete(key) }
    // (2026-12-29) a hidden chart may hold this key, its later candles waiting for its answer: from here, 1 s at most
    if (key) S().live?.pressed?.(key)
    if (key) _pressedText(parseKey(key)?.sym, true)
    let out
    const until = Date.now() + OLDER_WAIT_MAX_MS   // (OLDER_WAIT_MAX_MS: from the prepare's start)
    pressesWaiting++
    try {
      out = await _prepareForDisplay(sym, tf, opts)
      if (key && out !== 'error' && out !== 'nodata' && out !== 'hang') {
        const left = until - Date.now()
        const older = _olderForView(key, { ...opts, until }).catch(() => {})   // (one left running past the bound is nobody's wait)
        if (left > 0) await _on(key, 'older', _raced(older, left))
      }
    } finally { pressesWaiting--; if (key) waits.delete(key) }   // (its report: no await left)
    if (out === 'error' && key && !errWhy.has(key)) _noteErrWhy(key, _errorWhy(key, S().peek(key), !!opts.signal?.aborted))
    return out
  }

  /**
   * ⛔⛔ (2026-12-10, a popular-names sweep: SLV 1m held 4.07 s on 1,155 of the 7,419 rows its view draws, SOXX 15m on 1,011 of
   * 6,851, with nothing asked after the first 100 ms) A PREPARE NEVER REPORTS SHORT WITH NOTHING ON ITS WAY. The switch never
   * commits a short page (useSymbolHandoff paintsWholeNow), so once the answer is in and the lake's load is over (it
   * failed, was given up by the hidden layer that began it, or was refused on another price basis), a view wider than the
   * first page waited for rows nobody had asked for, to the hang guard. So the rows just older than the held ones are
   * asked, the chart's own scroll-back (the lake, else the server's window, joined by its rules), until the view is
   * covered, there are none, or OLDER_READS_MAX. The switch's own watch commits the moment they cover it.
   */
  async function _olderForView(key, { signal = null, showExtended, need = 0, until = Infinity } = {}) {
    const p = parseKey(key)
    if (!(need > 0) || !p || p.window || !isIntradayTf(p.tf)) return
    const st = S()
    // (`until`, OLDER_WAIT_MAX_MS: past it the prepare has reported, and no further window is asked for it; the chart's own
    // scroll-back asks the rest once it is shown)
    for (let i = 0; i < OLDER_READS_MAX && !signal?.aborted && Date.now() < until; i++) {
      if (_viewRows(st.peek(key), key, extOf(showExtended), need) >= need || _wholeSeries(key) || st.nothingOlder?.(key)) return
      // (a lake load still out, whoever began it: waited for, and no longer a quiet one's)
      if (st.lakeLoading?.(key)) { try { await st.lakeSeed?.(key, { awaited: true }) } catch { /* it failed: asked below */ } continue }
      let res = null
      try { res = await st.scrollBack?.(key, { priority: 'visible' }) } catch { res = null }
      // ⛔ (2026-12-14) A WINDOW THE SERVER IS STILL FETCHING (`filling`: its vendor fill, Retry-After 3 s) IS NOT WAITED FOR. The
      // loop slept up to a second a round and asked again, up to OLDER_READS_MAX rounds: up to ~8 s, past the 4 s hang guard
      // (the 12-14 sweep's `wait=older` hangs, see OLDER_WAIT_MAX_MS). The shown chart's own scroll-back asks it again.
      if (res?.filling) return
      if (!res?.aborted && !(res?.added > 0)) {   // (aborted: the layer that had the key left it; asked again)
        // (the SERVER's window answered: a lake window that only met rows held already says nothing of the server's)
        if (res?.ok === true && res.source !== 'lake') _noteOlderEmpty(key)
        return
      }
    }
  }
  /**
   * ⭐ (2026-12-14, the live-market sweep of 12-14: 6 switches `hold=released:short`, p50 1,114 ms) THE PREPARE'S OLDER WINDOW CAME
   * BACK EMPTY: the scroll-back (the lake, then the server's window: network _scrollJob) answered and added no row older than
   * the held ones, and nothing of it is still filling (a window refused on another price basis reads the same: the rows held
   * are shown, as the bound would show them, and the new basis is the next answer's). Nothing older is on its way for the
   * switch to wait for: it shows its reported rows at once on it (useSymbolHandoff `releasable`, under the same rule,
   * reportedShows) instead of waiting out REPORTED_HOLD_MAX_MS for the same rows. key -> { oldest, gen } of the entry then; it holds only while the
   * entry still starts there in that life (any row joined since, any new life: no). Cleared at the key's next prepare.
   * Bounded, oldest out. Not the proof of a whole series (holdsWholeSeries), and never read by the 12-09 rule.
   */
  const olderEmpty = new Map()
  function _noteOlderEmpty(key) {
    const s = S().peek(key)
    if (!s?.bars?.length) return
    olderEmpty.delete(key)
    olderEmpty.set(key, { oldest: s.bars[0].t, gen: s.gen })
    if (olderEmpty.size > ERR_WHY_MAX) olderEmpty.delete(olderEmpty.keys().next().value)
    _wakeWatchers(key)   // (a switch already holding its reported rows looks now)
  }
  /** (see olderEmpty) did the last prepare of (sym, tf)'s older window come back empty, the entry still starting where it did? */
  function olderWindowEmpty(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const m = key ? olderEmpty.get(key) : null
    if (!m) return false
    const s = S().peek(key)
    return !!s?.bars?.length && s.bars[0].t === m.oldest && s.gen === m.gen
  }

  async function _prepareForDisplay(sym, tf, { signal = null, showExtended, viewWindow = null, need = 0 } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return 'error'
    if (typed && typed.key === key) typed.kept = true   // Enter on a typed text: never abort its warm
    _own(key)
    // ⭐ (review of #2935, D-1) pinned for the whole prepare (ensure's own pin ends when ITS answer settles, before this
    // reports) and then handed to the hold that lasts until the chart subscribes (finally, below)
    const reg = S().registry
    try { reg?.acquire?.(key, { display: true }) } catch { /* no registry: nothing to pin */ }
    let due = null
    let give = null
    let short = () => false
    try {
      const date = isDateTf(normTf(tf) ?? fetchTf(String(tf)))
      // ⭐ THE CACHE READ IS RACED, NOT AWAITED (2026-11-16). The IDB read can take 400-900 ms
      // while the list warm is writing to the same database; awaiting it held the request for
      // the chart the member just asked for that long (flip proof on the master build: the
      // first three flips' visible request left +412 / +862 ms after the key, first candles
      // ~1 s, while the legacy path, which waits at most `_IDB_TAIL_WAIT_MS` = 120 ms, painted
      // in 42 ms median). A read that answers within HYDRATE_WAIT_MS takes the old path below;
      // otherwise the request leaves now and a local copy that paints still commits if it lands
      // before the answer.
      const t0 = steady()
      // (a held DEVICE copy: _hydrate re-reads it itself, urgently, and that read is the one the race judges)
      const viaHydrate = _deviceHeld(S().peek(key))
      const hyd = _hydrate(key, URGENT)
      const dev = viaHydrate ? hyd : _deviceRead(key, tf, showExtended, date)
      const devWon = date ? new Promise(() => {}) : _deviceFirst(dev, key, tf, showExtended)
      // The lake's whole depth loads from here, in parallel with the server (after the saved-copy
      // read: a saved copy is never overtaken). See _lakeAlone / _joined.
      // ⭐⭐ (2026-12-04, production: a click on a 5m + 60m board made ~80-95 /api/hist requests, most for symbols the
      // member had already left) ...ONLY WHERE THE FIRST FRAME NEEDS IT. A view its first tail page covers with room to
      // spare (`_depthOnly`: an extended 5m view draws 600 rows, its page holds 960) is committed on that page
      // (hooks/useSymbolHandoff paintsWholeNow: rows >= need), and the lake's 20,000 - 50,000 bars are scroll-back the
      // shown chart reads once the member stays (network `_deferShown`). Its load here starts only when the rows that
      // land are SHORT of the view after all (`join`: a young listing, where only the lake's settle says nothing more
      // is coming) or while this prepare still waits LAKE_REST_MS on (`_lakeDue`). A view that needs more rows than its
      // page holds, and a caller naming no need, load it from here exactly as before.
      // (`signal`: a prepare LEFT before it committed gives its lake load up too, network.lakeSeed `own`)
      short = () => need > 0 && _viewRows(S().peek(key), key, extOf(showExtended), need) < need
      // ⭐⭐ (2026-12-04, production: 38-46 /api/hist requests a click remained) ...AND WHERE IT DOES, ONLY THE PIECES THE
      // FRAME DRAWS (`frame`: `_frameBars`, the newest pieces holding the view's rows), never the whole depth: a 5m
      // regular-hours view draws 600 rows, its page holds 468, and the load that covered the other 132 was every quarter
      // back to 20,000 bars. Rows still short of the view after it (a thin regular session): the whole depth, as before,
      // before the report. The rest of the depth is the shown chart's, once the member stays (network `_payShown`).
      const frame = date ? null : { bars: _frameBars(key, showExtended, need), short }
      due = !date && _depthOnly(key, showExtended, need) ? _lakeDue(key, hyd, signal, frame) : null
      // ⭐⭐ (2026-12-30, production, 41 names) ...AND THE REPORT WAITS FOR IT ONLY WHERE THE ROWS THAT LANDED ARE SHORT OF THE VIEW, as the
      // switch's own rule paints them (paintsWholeNow: rows >= need). A page is short for a liquid name (468 of 5m's 1,152 rows are
      // regular); one that trades little outside regular hours holds 600 drawn rows and more in it (32 of 33 mid and small names
      // at 5m, 21 at 1h), and each cold switch to one waited for a load that only added scroll-back. That load is given up at the
      // report (`give`, finally): nothing joins under the picture just painted, and the depth stays the shown chart's own.
      give = !date && !due && need > 0 ? new AbortController() : null
      if (give && signal) { if (signal.aborted) give.abort(); else signal.addEventListener?.('abort', () => give.abort(), { once: true }) }
      const lake = date ? Promise.resolve(false) : due ? due.promise : _lakeLoad(key, hyd, give ? give.signal : signal, frame)
      /** the lake load a report waits for (bounded, `_joined`): none for a view its rows cover */
      // ⭐ (2026-12-14) ...and none for a copy proved the name's whole series (_joined): a depth-only view's load is not even begun
      const join = due ? () => (short() && !_wholeSeries(key) ? due.start() : null) : () => (give && !short() ? null : lake)
      // ⛔ (2026-12-09) A COPY SHORT OF THE VIEW NOT PROVED THE WHOLE SERIES (_wholeSeries: a saved copy, a delta over one, a
      // full answer with no `series_from`) is asked for IN FULL, beside the lake's join: a `since=` delta adds the newest rows and
      // never covers the view, and the switch commits a short copy only on that proof (useSymbolHandoff
      // paintsWholeNow). The report waits for it while the rows stay short AND unproved, rechecked after the
      // join (a join that proved the series whole, or covered the view, reports at once). A copy that covers the view, the
      // whole series held (a thin name, reloaded too: reducer `wholeFrom`), or no need named: no request.
      const stillShort = () => short() && !_wholeSeries(key)
      // ⭐ (2026-12-10) A DATED WINDOW IS ASKED FOR THE ROWS ITS VIEW DRAWS: it is read once, so a wide view read at the
      // first-paint count (600 rows under a 5,800-bar zoom) stayed part empty until a scroll-back (the chart's own, or its
      // dwell re-landing: useBarSnapshotBars `_histPrependOn`) brought the rest
      const depth = viewWindow && !date ? windowReadRows(need, extOf(showExtended)) : 0
      // ⚡ (2026-12-26, R4) ...and lands only the drawn rows that view needs (coverRows windowDrawnRows; network `_trimWindow`),
      // raised by the page's charts' studies' lookback (review of #6571 F1: windowLookback; no chart mounted, or a study it
      // cannot bound: whole)
      const drawn = viewWindow && !date ? drawnWithLookback(windowDrawnRows(need, extOf(showExtended)), pageWindowLookback(tf, extOf(showExtended))) : 0
      const dr = { ...(drawn > 0 ? { drawn } : {}), ...(need > 0 && !date ? { need } : {}) }
      const shortAsk = (from) => (stillShort()
        ? ensure(key, { depth, ...dr, until: ASK_AGAIN, priority: 'visible', signal, warm: false, local: false, _s0: from, session: session(showExtended), own: true, full: true })
        : null)
      const s0 = await _on(key, 'hydrate', Promise.race([hyd, new Promise((resolve) => setTimer(() => resolve(undefined), HYDRATE_WAIT_MS))]))
      if (s0 === undefined) {
        const req = ensure(key, { depth, ...dr, until: date ? DAILY_PREPARED : PREPARED, priority: 'visible', signal, warm: false, local: false, _s0: S().peek(key) || {}, session: session(showExtended), own: true, beside: !date })
        // ⭐⭐ (2026-12-14, the live pre-market sweep: ALAB 60m waited 3,450 ms on a FULL page, CCL 1,911, ROP 1,963) ...AND THE
        // HELD COPY'S `since=` TAIL ONCE IT IS READ. The request above left while the saved copy was still being read, over an
        // entry holding nothing: a full page, a 1-3 s cold server read. The copy that lands a moment later takes a `since=`
        // delta (73 ms p50 on the same sweep), which now goes out beside the full read (network `_besideDelta`) the moment
        // it can; the race commits on it once the copy is proven current and covers the view (`_coverWatch`), and the full
        // read's rows land after the paint. Only while a full read of the key is what is in flight.
        let raced = false
        if (!date) {
          hyd.then(() => {
            if (raced || signal?.aborted) return
            let asking = null
            try { asking = S().network?.asking?.(key) ?? null } catch { asking = null }
            if (String(asking ?? '').split('|')[0] !== 'full') return
            ensure(key, { depth, ...dr, until: PREPARED, priority: 'visible', signal, warm: false, local: false, _s0: S().peek(key) || {}, session: session(showExtended), own: true, beside: true }).catch(() => {})
          }, () => {})
        }
        // a local copy behind the clock paints after ROLL_HOLD_MAX_MS if the answer has not won by then (UPDATING: _markShort)
        const localFirst = hyd.then((h) => {
          if (!_localPaints(h, fetchTf(String(tf)), showExtended)) return new Promise(() => {})
          if (!_behindClock(key, h, showExtended)) return LOCAL_PAINTS
          return new Promise((resolve) => setTimer(() => resolve(LOCAL_PAINTS), ROLL_HOLD_MAX_MS))
        })
        const raceAt = steady()
        let won
        try {
          won = await _on(key, 'race', date
            ? Promise.race([req, localFirst, devWon, _lakeAlone(lake, t0, key, fetchTf(String(tf)), showExtended)])
            : _orCovered(key, Promise.race([req, localFirst, devWon, _lakeAlone(lake, t0, key, fetchTf(String(tf)), showExtended)]), showExtended, need))
        } finally { raced = true }
        _noteSettle(key, won, raceAt)
        if (won === HELD_COVERS) return _on(key, 'join', _whole('current', join, key))
        if (won === LOCAL_PAINTS) { _markShort(key, showExtended); await _on(key, 'join', _joined(join(), key)); return _paintedOutcome(key) }
        if (won === DEVICE_WON) return _deviceWon(key, showExtended, join, stillShort, req, signal, need)
        if (won === LAKE_PAINTS) return 'lake'
        if (!date) won = await _on(key, 'roll', _wholeUntilClosed(key, won, { signal, showExtended, need }))
        return _on(key, 'join', _whole(_outcome(won, { aborted: !!signal?.aborted, date }), join, key))
      }
      // A SERVER answer is already held and the chart paints it (see HANDOFF_PAINTS): commit,
      // the chart's own request catches the tail up. A LOCAL-only copy is judged by the legacy
      // paint rule on the next line, never by this one (#2c).
      const heldPaints = !!s0 && !date && s0.restSeen && HANDOFF_PAINTS.includes(s0.status)
      const localPaints = !heldPaints && _localPaints(s0, fetchTf(String(tf)), showExtended)
      // (2026-12-30) ...and no longer than until the answer asked beside it covers the view: with `need` named it brings those rows
      // itself. An answered copy only: a device's or a saved one's first picture is made as before
      const joinHeld = () => (heldPaints && need > 0 && drawnRowsOn() ? _orCovered(key, _joined(join(), key), showExtended, need) : _joined(join(), key))
      if ((heldPaints || localPaints) && !date && _behindClock(key, s0, showExtended)) {
        // A paintable copy behind the clock: ask for the tail first (one request, ~50-110 ms) and paint the
        // answer (its answer still behind with no grace: one more ask, in full: _askOwn); the roll hold (_untilClosed) is at
        // most ROLL_HOLD_MAX_MS, its push stream racing the ask, and what paints after it says UPDATING while it lacks a bar.
        await _on(key, 'roll', _untilClosed(key, _askOwn(key, { signal, s0, showExtended, need }), { signal, showExtended }))
        const ask = shortAsk(S().peek(key))
        await _on(key, 'join', joinHeld())
        if (ask && stillShort()) await _on(key, 'full-ask', _orCovered(key, ask, showExtended, need))
        return _paintedOutcome(key)
      }
      if (heldPaints) {
        const ask = shortAsk(s0)
        await _on(key, 'join', joinHeld())
        if (ask && stillShort()) return _fullAskOutcome(await _on(key, 'full-ask', _orCovered(key, ask, showExtended, need)), signal)
        return 'current'
      }
      if (localPaints) {
        // ⛔⛔ (2026-11-28, B9: the cold-coverage run, a 1m + 15m board zoomed out, CRAI typed: the 15m chart held the
        // previous symbol to the 4 s hang guard) A LOCAL COPY SHORT OF THE VIEW IS ASKED FOR, AT ONCE. The device's copy
        // (~300 newest rows) passes the paint rule, so this branch asked nothing and reported 'current' after the lake's
        // join; where the lake added nothing (an illiquid name: no bar shared with the device rows) the rows stayed short
        // of the view the handoff waits to cover (`need`, useSymbolHandoff viewNeed), and no request was ever made for
        // the rows that would. Short, the switch's own ask leaves beside the lake's join, and the report waits for its
        // answer when the join leaves the copy short. A copy that covers the view, or a caller naming no need: no request.
        const ask = shortAsk(s0)
        await _on(key, 'join', _joined(join(), key))
        if (ask && stillShort()) return _fullAskOutcome(await _on(key, 'full-ask', _orCovered(key, ask, showExtended, need)), signal)
        return 'current'   // legacy: no request
      }
      // Otherwise only a SERVER answer prepares it. ⛔ NOT a `&warm=1` request and NOT in the
      // shared warm lane: this is the request for the chart the member just asked for. As a
      // warm it could be shed by the server (which committed an EMPTY chart: the blank frame
      // measured on 3 of 10 flips, production 2026-11-15) and it waited behind the list
      // warmers' two lane slots and their backoff (first candles 353 ms median against the
      // legacy path's 30 ms). At `visible` rank it leaves at once, and the chart's own request
      // for the same URL joins it.
      const req = ensure(key, { depth, ...dr, until: date ? DAILY_PREPARED : PREPARED, priority: 'visible', signal, warm: false, local: false, _s0: s0, session: session(showExtended), own: true, beside: !date })
      // (a D/W/M key never paints from the lake: network.lakeSeed carries intraday keys only)
      // ⭐ (2026-12-14) ...and an intraday one commits on its held copy the moment an answer proves it current and covering
      // the view (`_coverWatch`), whatever request is still out for it
      const raceAt = steady()
      const contest = Promise.race([req, devWon, _lakeAlone(lake, t0, key, fetchTf(String(tf)), showExtended)])
      let s = await _on(key, 'race', date ? contest : _orCovered(key, contest, showExtended, need))
      _noteSettle(key, s, raceAt)
      if (s === HELD_COVERS) return _on(key, 'join', _whole('current', join, key))
      if (s === DEVICE_WON) return _deviceWon(key, showExtended, join, stillShort, req, signal, need)
      if (s === LAKE_PAINTS) return 'lake'
      if (!date) s = await _on(key, 'roll', _wholeUntilClosed(key, s, { signal, showExtended, need }))
      return _on(key, 'join', _whole(_outcome(s, { aborted: !!signal?.aborted, date }), join, key))
    } catch (e) {
      _noteErrWhy(key, `threw:${e?.name || 'error'}`)
      return 'error'
    } finally {
      due?.end()
      if (!short()) give?.abort()
      _release(key)
      // ⭐ (review of #2935, D-1) the target stays pinned from this report until its chart subscribes (registry
      // holdUntilShown: bounded in time and count), so no other key's landing can drop it between prepare and commit;
      // the hold is taken BEFORE the prepare's own pin goes, so there is no moment the target is idle
      try { reg?.holdUntilShown?.(key) } catch { /* a hold is an optimisation */ }
      try { reg?.release?.(key) } catch { /* no registry */ }
    }
  }

  /**
   * ⭐ THE LAKE IS A CONTESTANT IN THE HANDOFF RACE (2026-11-17). The /charts handoff keeps the old
   * chart until this prepare reports, and the lake paint (store.lakeSeed) used to start only when the
   * NEW chart subscribed: after the commit, so a slow first answer (a cold bar-server read: FROG
   * 1,523 ms) was waited out with the lake's copy of the same history already in the browser. Now
   * the lake's newest bars land in the store while the server request is in flight, and the handoff
   * commits on them ('lake'): the chart paints that history at once (provisional: live paused, the
   * forming candle held back) and the answer completes it. Never resolves when the lake has nothing
   * to paint, so the server request decides as before. `after` (the cache read) goes first: a saved
   * copy is never overtaken by the lake.
   */
  //
  // ⭐⭐ ONE PAINT, THE WHOLE CHART (2026-11-17, owner: "it shows a good chunk, then the rest a quick
  // blink later. I want them ALL instant"). The server's first answer (~70-300 ms) usually beat the
  // lake, the handoff committed on its ~1,150 bars, and the depth came in a second, visible step
  // (DEEP_ARM_MS, then windows: ~1.9 s). Now the lake's whole depth loads from Enter (store.lakeSeed:
  // one load, LAKE_PREFETCH_TARGET_BARS), and the handoff commits ONCE:
  //   * the server answers: commit when the lake's depth has joined it, waiting at most
  //     LAKE_JOIN_WAIT_MS for the join (its pieces are primed at intent);
  //   * the server is slow: commit on the lake's history alone once LAKE_ALONE_MS has passed, if it
  //     is current for the view (overnight, a lake that reaches the close); a copy without the newest
  //     bars waits for the answer, up to LAKE_BEHIND_MAX_MS (2026-11-18: the answer added a whole
  //     session in view);
  //   * a saved copy that paints: the same bounded join before it commits.
  // A key the lake does not carry resolves the load false at once and nothing waits.
  function _lakeLoad(key, after = null, signal = null, frame = null) {
    // a key the lake cannot carry (no lake, D/W/M, a replay window, found exhausted) answers at once:
    // nothing waits on the cache read for it
    if (!S().lakeCarries?.(key)) return Promise.resolve(false)
    // ⭐ THE CACHE READ GOES FIRST, BUT FOR AT MOST HYDRATE_WAIT_MS (2026-11-18). Measured live (MDB 1h,
    // never opened): the lake's pieces were in the browser at 862 ms, but the IDB read the load waited
    // for answered at ~1,240 ms (the list warm writes to the same database), and the depth joined then.
    // A read that answers within the bound still lands first (never overtaken); a later one is merged
    // by the reducer's rule (applyLocal: a saved copy after the lake joins it only on a proven basis,
    // otherwise replaces it). The same bound the handoff gives the read before it asks the server.
    const bounded = Promise.race([
      Promise.resolve(after).catch(() => {}),
      new Promise((resolve) => setTimer(resolve, HYDRATE_WAIT_MS)),
    ])
    // a paint waits on it: its pieces never yield. (2026-12-04) `signal`: the prepare was left before it committed (a
    // newer symbol): the pieces still out are aborted and the join is not applied (network.lakeSeed `own`)
    return bounded
      .then(() => _seedFrame(key, frame, { awaited: true, ...(signal ? { signal, own: true } : {}) }))
      .catch(() => false)
  }

  /** One lake load for a first frame (`frame`: { bars, short }): the newest pieces holding `bars` (network.lakeSeed
   *  `bars`), then the whole depth only when they left the view short (`short()`) and more is due. No frame, or no bound:
   *  the whole depth, as before. Resolves as lakeSeed does ('seed' when either load painted before any answer). */
  function _seedFrame(key, frame, opts) {
    const seed = (bars) => Promise.resolve(opts.signal?.aborted ? false
      : S().lakeSeed?.(key, bars > 0 ? { ...opts, bars } : opts) ?? false).catch(() => false)
    if (!(frame?.bars > 0)) return seed(0)
    // (a bounded read that FAILED is not asked again at the whole depth: the chart says so at once, lakeUnavailable)
    return seed(frame.bars).then((r) => (frame.short() && S().lakePending?.(key) && !S().lakeUnavailable?.(key)
      ? seed(0).then((r2) => (r === 'seed' || r2 === 'seed' ? 'seed' : r2 || r)) : r))
  }

  /** ⭐ (2026-12-04) The lake rows a chart painted SHORT OF ITS VIEW asks for itself (useBarSnapshotBars: a first paint
   *  while the depth is due; the double buffer's shadow on a row just pressed): the pieces that view draws, the whole
   *  depth only if they leave it short (`_seedFrame`). It asked the whole depth, awaited and never cancelled, for every
   *  pressed row whose page landed before the switch's own lake rows. `need` 0 (a timeframe press, a custom timeframe
   *  whose rows are a resample): the whole depth, as before. `awaited`: a paint waits on it (network.lakeSeed);
   *  `ahead`: one the member has not come to yet (a hidden layer's). */
  function lakeForView(key, { showExtended, need = 0, awaited = true, ahead = false } = {}) {
    if (!key) return Promise.resolve(false)
    const frame = need > 0 ? { bars: _frameBars(key, showExtended, need), short: () => _viewRows(S().peek(key), key, extOf(showExtended), need) < need } : null
    return _seedFrame(key, frame, awaited ? { awaited: true, ...(ahead ? { ahead: true } : {}) } : {})
  }

  /** The store bars the newest lake pieces must hold for a first frame of `need` view rows of `key` (network.lakeSeed
   *  `bars`): the view's rows, grossed up by the regular session's share of the day where the view draws only that part
   *  of the key's rows (`_viewRows`; barsBackfill RTH_VISIBLE_FRACTION, the page's own rule), plus ONE
   *  extended session of the timeframe (04:00-20:00 ET: 192 bars on 5m): the lake is published a session behind, so its
   *  newest rows start a session back, and a half day carries a smaller regular share than the fraction. 0 (the whole
   *  depth, as before) for a caller naming no need, and for a key the lake does not paint. A bound at or past the lake's
   *  depth IS the whole depth (network). */
  function _frameBars(key, showExtended, need) {
    const p = key ? parseKey(key) : null
    const period = p && !p.window && isIntradayTf(p.tf) ? PERIOD_SEC[String(p.tf)] : 0
    if (!period || !(need > 0)) return 0
    // ⛔ (2026-12-30, the cloud rig: a typed ticker's 1h chart in regular hours) `_viewRows`' OWN RULE (`_rthView`): the 1h key names
    // its session and holds whole days all the same (production: 470 of the 1,138 rows of a page are regular). Counted whole, the
    // bound was 616 rows, the 1,138 held were past it, nothing was read, and the view still short had Enter wait for the whole depth
    const part = _rthView(p, extOf(showExtended))
    return Math.ceil(part ? need / RTH_VISIBLE_FRACTION : need) + Math.ceil(FRAME_MARGIN_SEC / period)
  }

  /** The rows of `key`'s first tail page a view draws, when the series holds that many: the page the network asks
   *  (barsCountFor), of which a regular-hours view draws only the regular-session share
   *  (`_viewRows`). 0 for a key the lake does not paint (D/W/M, a window). */
  function _tailViewRows(key, showExtended) {
    const p = key ? parseKey(key) : null
    if (!p || p.window || !isIntradayTf(p.tf)) return 0
    const page = barsCountFor(key, { session: session(showExtended) })
    return _rthView(p, extOf(showExtended)) ? Math.floor(page * RTH_VISIBLE_FRACTION) : page
  }
  /** Is the lake's depth of `key` only scroll-back for a view that draws `need` rows: its first tail page covers the
   *  view with room to spare (strictly more: a page of exactly `need` rows is one short the moment a bar is missing)?
   *  Never for a caller that names no need. */
  function _depthOnly(key, showExtended, need) {
    return need > 0 && _tailViewRows(key, showExtended) > need
  }
  /**
   * The lake load of a prepare whose view does not need it (`_depthOnly`). `start()` loads it now (the rows that landed
   * are short of the view); otherwise it starts by itself LAKE_REST_MS on, if the prepare is still waiting then (its
   * answer is slow: the lake is a contestant, `_lakeAlone`) and was not left (`signal`). `end()` (the prepare reported):
   * a load not started never is. `promise`: the load's result, false when it never started.
   */
  function _lakeDue(key, after, signal, frame = null) {
    let resolve = null
    let started = false
    let ended = false
    const promise = new Promise((r) => { resolve = r })
    const start = () => {
      if (!started && !ended) { started = true; resolve(_lakeLoad(key, after, signal, frame)) }
      return promise
    }
    const timer = setTimer(start, LAKE_REST_MS)   // (a left prepare: `_lakeLoad` asks nothing for it)
    const end = () => {
      if (ended) return
      ended = true
      clearTimer(timer)
      if (!started) resolve(false)
    }
    return { promise, start, end }
  }

  /** A warm's best-effort join of the lake's whole depth (store.lakeSeed). Never rejects. */
  // `bars`: only the newest pieces holding that many (a first frame's: `_frameBars`); the depth stays due
  function _joinLake(key, signal = null, bars = 0) {
    const opts = signal || bars > 0 ? { ...(signal ? { signal } : {}), ...(bars > 0 ? { bars } : {}) } : undefined
    try { if (S().lakeCarries?.(key)) Promise.resolve(S().lakeSeed?.(key, opts)).catch(() => {}) } catch { /* a warm only */ }
  }

  /** D/W/M: fetch `key`'s deep sealed history now and join it, the daily handoff's way with no
   *  display waiting (network.deepPrime beside a tail asked for the chart's full depth; the key's
   *  history job takes the primed answer). Resolves once joined, not due, or after `ms`; never
   *  rejects. The neighbor hold's next rows and a row the pointer rests on. */
  async function _joinDeepDate(key, { priority = 'grid', ms = DATE_NEIGHBOR_JOIN_MS, cover = 0, signal = null } = {}) {
    await _hydrate(key)                           // a copy saved whole in this browser is not due
    if (signal?.aborted) return false             // (review of #2938) a linked join the next text cancelled
    if (!S().deepPending?.(key)) return false     // already whole here (or saved whole), or the split is off
    const p = parseKey(key)
    S().deepPrime?.(key, { priority, signal })
    const s = await ensure(key, { until: DAILY_PREPARED, depth: fullBarsFor(p.tf) || 0, priority, local: false, cover, signal })
    return s?.restSeen && !s.error ? !!(await S().deepJoined?.(key, ms)) : false
  }

  /**
   * ⭐ A CURRENT DEVICE COPY IS A WHOLE FIRST PAINT (data/deviceStore, behind 'uct.deviceStore'). The
   * seed holds each timeframe's newest window (1m 600, 5m-30m 300, 60m 1000, D 350 bars) and its live
   * overlay carries today to the last closed minute: more than the chart's default view and an
   * indicator's warm-up. So when the key holds the device's copy (no server answer yet) and the
   * store's status says it is current enough to paint (HANDOFF_PAINTS), the switch paints it at once
   * instead of waiting for the lake's or the daily history's deep join; the depth joins behind the
   * view, and the server's answer joins or replaces the rows under the reducer's rules.
   * ⛔ Not on an EXTENDED view of a key both sessions share (1/5/15/30): the seed is the regular-session
   * view, and the server's answer would add the pre/post-market bars after the paint (a visible change).
   * ⛔ ONLY WHILE RECENT, for every tf (review of #2189): the copy must be complete through the last
   * 2 minutes during the session, or through the end of the last closed session outside it
   * (deviceStore/fresh.deviceCopyFresh, on the copy's `through`). The store's status alone cannot say
   * it: W and M are never "behind" by status, and a copy warmed hours ago would read current.
   */
  function devicePaints(sym, tf, opts = {}) { return deviceVerdict(sym, tf, opts).paints }

  /**
   * The device rule's whole answer, the ONE decision devicePaints returns the first half of:
   *   paints  true when the switch paints the device copy at once
   *   reason  'paints', or the rule that refused: 'no-key' | 'none' (nothing held) | 'held:<source>' (another
   *           copy holds the key: the device is not consulted) | 'server-answered' | 'ext-hours' (an extended
   *           view of a shared key) | 'status:<status>' (not current enough by the store's status) | 'stale'
   *           (not complete through the last 2 minutes / the last closed session, deviceStore/fresh.js)
   *   held    what the store holds for the key right now: 'device' | 'server' (the device copy joined by an
   *           answer) | another source | 'none'. What a chart committed now paints first.
   * `peekOnly` (2026-12-09, the chart's own timeframe press, useBarSnapshotBars `_devicePaints`): the verdict on the entry
   * as it stands and NOTHING else (no stale re-read, no dispatch), as deviceHold's: asked while a chart renders. The rule is
   * the same; only the newer re-read is the switch's own.
   */
  function deviceVerdict(sym, tf, { showExtended, viewWindow = null, peekOnly = false } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const p = key ? parseKey(key) : null
    if (!p) return { paints: false, reason: 'no-key', held: 'none' }
    // a held copy the device rule refuses for its age or a rolled bucket is brought forward first (its synchronous half
    // lands now): the device may hold a newer one
    const s0 = S().peek(key)
    const r0 = _deviceHeld(s0) ? _deviceRefusal(s0, s0.deviceExt === true ? showExtended : false) : null   // (its age, as in peekDisplayable)
    if (r0 === 'stale' && !peekOnly) {
      try { S().persist.refreshDevice?.(key, URGENT_NEWER) } catch { /* optional */ }
    }
    const s = S().peek(key)
    const held = !s ? 'none' : s.source === 'device' ? (s.restSeen ? 'server' : 'device') : String(s.source || 'unknown')
    if (!s) return { paints: false, reason: 'none', held }
    if (!_deviceHeld(s)) return { paints: false, reason: s.source === 'device' ? 'server-answered' : `held:${held}`, held }
    // (the one refusal, with the store's status rule between its first answer and the others, as the reasons read)
    const refusal = _deviceRefusal(s, showExtended)
    if (refusal === 'ext-hours' || refusal === 'killed') return { paints: false, reason: refusal, held }
    if (!HANDOFF_PAINTS.includes(s.status)) {
      // (2026-12-29) a daily copy behind only because today has no candle, and the page can say so (quietDaily.js; its switch)
      if (!refusal && p.tf === 'D' && !p.window && s.status === STATUS.PROVISIONAL && quietDailyPaints(sym)) return { paints: true, reason: 'quiet', held }
      return { paints: false, reason: `status:${s.status}`, held }
    }
    if (refusal) return { paints: false, reason: refusal, held }
    return { paints: true, reason: 'paints', held }
  }

  /**
   * ⭐⭐ THE CHART'S OWN REFUSAL, FOR THE SWITCH, AT THE MOMENT IT SHOWS THE CHART (review of #2558, P4-M1). The switch
   * decides on what the store holds and shows the chart later (its panes' columns, the lake join, its group); a bucket that
   * ends in between makes the chart's paint rule (useBarSnapshotBars `_deviceRefused`) refuse a device copy the switch had
   * accepted, and the chart, which has not shown that key yet, draws a blank. So the switch asks this, the same rule on the
   * same key and clock, right before it shows the chart. Returns the refusal ('ext-hours' | 'stale') or null: a key that
   * holds no device rows, a server answer, a D/W/M key (the chart's daily rule decides those, as it always has).
   * A 'stale' copy is re-read first, asking the device for a newer one than it holds (URGENT_NEWER): the frame of the minute
   * that just ended may be in.
   * `peekOnly` (2026-12-02, the double buffer's flip): the refusal as the entry stands, and NOTHING else: no re-read, no
   * dispatch, no promise. A flip decides while rendering a key press; refused, the press takes the switch, which asks
   * here again without it (and re-reads the device then).
   */
  function deviceHold(sym, tf, { showExtended, viewWindow = null, peekOnly = false } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const p = key ? parseKey(key) : null
    if (!p || p.window || !isIntradayTf(p.tf)) return null
    const r = _deviceRefusal(S().peek(key), showExtended)
    if (r !== 'stale' || peekOnly) return r
    try { S().persist?.refreshDevice?.(key, URGENT_NEWER) } catch { /* optional */ }
    return _deviceRefusal(S().peek(key), showExtended)
  }

  /**
   * ⛔⛔ (2026-12-10, the market-hours sweep: RAPP and HNRG painted yesterday's close with today's bars due, HMN a 60m chart
   * without today, IMTX a chart ending the morning before; 3 to 18 newer bars then popped in) THE SAME QUESTION OF A SAVED
   * COPY, for the double buffer's flip. A copy of this browser's (idb, mem) or the lake's, that no server answer has
   * confirmed, is painted by the switch only when it is current on the clock (peekDisplayable, _localPaints,
   * `_behindClock`; behind, it asks first). The flip's proof says the hidden chart drew the store's rows; it never asked
   * whether those rows may be shown. Returns 'stale' (no rule paints it) | 'behind' (a bar or more behind the clock) | null
   * (nothing held back: a server answer of today (an extended 1h chart: one since its newest closed hour ended), a device copy
   * (deviceHold above), a window, nothing held; D/W/M: anything but an answer from before the last close, `_dayBehind`). A read only.
   */
  function savedHold(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const p = key ? parseKey(key) : null
    if (!p || p.window) return null
    if (!isIntradayTf(p.tf)) return _dayBehind(key, S().peek(key)) ? 'behind' : null   // (2026-12-30) the day's candle, below
    const s = S().peek(key)
    if (!s || _deviceRows(s) || !(s.bars.length || s.developing)) return null
    // ⛔ (review of #4596) AN ANSWER OF ANOTHER DAY CONFIRMS NOTHING ABOUT TODAY. A page left open overnight holds yesterday's
    // answers; a hidden chart drawn from one was flipped to with yesterday's candles. The same ET day's: not questioned
    // (the chart's own polls keep it). When it was answered is not known: not questioned, as before.
    // ⛔ (2026-12-30, `uct.press.extHour`) ...BUT A CHART PUT ON THE NAME JUST NOW HAS NOT POLLED YET: an extended 1h copy read at
    // 10:05 was swapped to at 13:05, three candles short, until that chart's own request answered. One last answered before
    // the newest closed hour ended, or in the seconds after it in which the server may not have stored it (TAIL_LAG_WINDOW_MS),
    // is asked the clock as well. The other timeframes: only with the value 'all'.
    if (s.restSeen) {
      const at = S().network?.lastAnsweredAt?.(key) ?? null
      if (at == null) return null
      const today = etDateOf(Math.floor(at / 1000)) === etDateOf(Math.floor(now() / 1000))
      const asks = _gridOf(p) || pressExtHourMode() === 'all'
      // (an index's answer can be read from its source before it was sent, or come from a source that is late: always asked)
      if (today && !(asks && (at < _proofRollMs(key, p, showExtended) + TAIL_LAG_WINDOW_MS || idx.copy(s, p)))) return null
      return _behindClock(key, s, showExtended) ? 'behind' : null
    }
    if (!HANDOFF_PAINTS.includes(s.status) && !_localPaints(s, p.tf, showExtended)) return 'stale'
    return _behindClock(key, s, showExtended) ? 'behind' : null
  }

  /**
   * ⭐ (2026-12-11, the typed-ticker render probe on four linked charts: 31 of 198 typed Enters were refused
   * 'shadow-other-row', every one over 60 ms, median 79; in 29 the hidden layers never held the typed ticker at all, and in
   * 22 its chart held a copy SAVED earlier this session) WOULD THE SWITCH PAINT `sym` AT ONCE FROM WHAT THE STORE HOLDS NOW?
   * The typed text's names (chart/typedLocal, ChartPane handleTypedIntent) waited for a DEVICE copy that paints, or for the
   * warm's answer and the lake's join; a saved copy (mem, idb) or a server answer held is what Enter paints just as well,
   * and its ticker was never named before Enter, so Enter ran four normal switches in its key task (~55 ms of it).
   * True only where the flip's own rules let it through: a device copy the device rule paints (devicePaints), or a copy
   * that neither rule holds back (deviceHold, savedHold: one behind the clock is held, and the flip asks again at the
   * press) and that the switch paints: a server answer the handoff paints (HANDOFF_PAINTS, no error) or a local copy
   * `_localPaints` accepts. Whether its rows cover the view is the caller's (`covers`, the switch's own count).
   * Intraday, the plain key only (D/W/M and a dated window keep their own lanes). A read only: no hydrate, no dispatch.
   */
  function heldPaints(sym, tf, { showExtended } = {}) {
    const key = keyFor(sym, tf, { showExtended })
    const p = key ? parseKey(key) : null
    if (!p || p.window || !isIntradayTf(p.tf)) return false
    const s = S().peek(key)
    if (!s || s.error || !(s.bars?.length)) return false
    if (_deviceRows(s)) return devicePaints(sym, tf, { showExtended }) === true
    if (savedHold(sym, tf, { showExtended }) != null) return false
    return s.restSeen ? HANDOFF_PAINTS.includes(s.status) : _localPaints(s, p.tf, showExtended)
  }

  /** ...and while it holds, THE bars request for that key, now (the chart's own when it is shown, which then joins it): the
   *  prepare's request, at `visible` rank, never a warm. Resolves with the snapshot; never rejects. */
  /** The copy held of the chart a switch is about to show stays held until it does (registry `pinFor`): the release, or null. */
  function pinForSwitch(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (key) _pressedText(parseKey(key)?.sym)
    return key && S().peek(key) ? S().registry?.pinFor?.(key, SWITCH_PIN_MS) ?? null : null
  }

  /** (diagnostics) the bars the store holds now: `held` no budget may drop (a chart or a pin on them), `idle` it may, of `budget`. */
  function barsNow() {
    const r = S().registry, s = r.stats()
    return { held: s.held, idle: s.bars - s.held, keys: s.keys, budget: r.limits().barBudget }
  }

  function askForDisplay(sym, tf, { showExtended, viewWindow = null, signal = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return Promise.resolve(null)
    return ensure(key, { until: PREPARED, priority: 'visible', signal, warm: false, local: false, _s0: S().peek(key) || {}, session: session(showExtended), own: true })
  }

  /**
   * ⭐ (2026-11-21, the cold switch) START THE DEVICE READ NOW: the key handler's, before the chart has rendered
   * the request (hooks/handoffGroups.primeGroup). A copy the device client already holds lands synchronously (its
   * recently-read cache); otherwise one worker read leaves now and lands when it lands, instead of after the
   * render and the handoff's effect (persist.refreshDevice: only an entry with no server answer). Resolves true
   * when the entry moved. Nothing when the device store is off (no source).
   */
  //
  // ⛔ THE HYDRATE FIRST, FOR A KEY THE REGISTRY DOES NOT HOLD (review of #2407). refreshDevice makes the entry, and
  // every first look hydrates only a key that has none (holdsBars, peekBars, peekDisplayable): made empty here, a
  // deep copy in the mem cache (a row visited earlier whose entry the LRU evicted) was no longer found by the
  // decision that follows in the same key press, the switch read "deep history still due" and the whole linked
  // group took the round instead of one same-task render. So the hydrate runs here exactly as the first look would
  // have run it (its mem half in this call; IndexedDB and the device read beside it), and the device read below is
  // for an entry that already exists.
  // ⛔ ...AND NOTHING AT ALL FOR A KEY THE DEVICE DOES NOT SERVE (review of #2537, H1: W, M, the extended 60m grid).
  // The hydrate above exists only because the device read would make the entry; with no device read there is nothing
  // to do, and the key press leaves that key exactly as the store-off key press does (hooks/useSymbolHandoff
  // primeDeviceFor is never called then).
  // (review of #3723, A) `background`: the same two steps on the device client's BACKGROUND lane (no `urgent`), for a read
  // that is not a key press's (the typed text's second and third completions). The hydrate still goes first: a caller
  // going to persist.refreshDevice itself makes the empty entry this function exists to prevent.
  // (2026-12-10) `dwell`: a read for a row a member rests on (with `background`): the entry it makes goes first out of the
  // registry once no chart shows the symbol, as every dwell warm's does (registry _evict).
  function deviceWarm(sym, tf, { showExtended, viewWindow = null, background = false, dwell = false } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key || deviceTfOf(parseKey(key)?.cacheTf) == null) return Promise.resolve(false)
    const st = S()
    const made = dwell && !st.peek(key)
    let read = null
    const lane = background ? undefined : URGENT
    // (two literal calls, not `_hydrate(key, lane)`: prefetch.hydrateLanes.test.js L1 classifies each call site by its
    // arguments, so each lane is pinned: the key press's URGENT, the typed text's later completions plain, never held)
    try {
      if (!st.peek(key)) {
        if (background) read = _hydrate(key)
        else _hydrate(key, URGENT)
      }
    } catch { /* a store with no registry: the read below still leaves */ }
    // ⭐ (review of #6215, deviceStore/readSchedule) INSIDE A BOARD'S BATCH, THE READ LEAVES IN THE BATCH'S OWN TASK: the same
    // key's device read, into the client's cache (deviceAhead: no entry, nothing held), asked synchronously here, so it is in
    // the batch's one message posted at the end of its `fn`, before any microtask (a React render) queued meanwhile. The
    // store's own read below reaches the client a hop later and JOINS it (client.getBars: one read per key in flight).
    if (!background && !viewWindow) {
      let ph = null
      try { ph = batchPhase() } catch { ph = null }
      if (ph === 'sync') { try { deviceAhead(sym, tf, { showExtended, urgent: true }) } catch { /* the store's read still leaves */ } }
    }
    let moved
    try { moved = Promise.resolve(st.persist?.refreshDevice?.(key, lane)).catch(() => false) } catch { moved = Promise.resolve(false) }
    if (made) Promise.allSettled([read, moved]).then(() => { try { st.registry?.setDwell?.(key, true) } catch { /* ordinary */ } })
    return moved
  }

  /**
   * ⭐ (2026-12-17, the slow-PC typed sweeps: a typed ticker's device read started at its LAST key and landed 80-500 ms later,
   * so about half the names reached the hidden layers after Enter) THE NAME THE MEMBER IS MOST LIKELY STILL TYPING, READ A KEY
   * EARLY INTO THE DEVICE CLIENT'S RECENTLY-READ CACHE ONLY: one worker read on its BACKGROUND lane (behind every urgent read
   * of a chart on screen or a key press), no registry entry, no hydrate, no subscriber told, nothing painted or named. When
   * the member then types that name, the key's own urgent look (deviceWarm: hydrateMem / refreshDevice peek the same cache)
   * finds the copy in the keystroke's task instead of a worker round trip behind the page's work. A wrong guess costs one
   * background read and one cached copy (the client's LRU, SYNC_CACHE_TTL_MS). Resolves true when a copy is held.
   * (Never a key the device does not serve, a window at a date, or with the store off or killed.) `o.deviceSource`: tests.
   */
  // (2026-12-17) `urgent`: on the device client's URGENT lane (the typed text's own reads: the member's typing), else background
  // (2026-12-23, deviceStore/readSchedule) ...and its answer is handed over the moment it lands (`handNow`): a cache fill has no
  // continuation to put off, and the typed lane's guess slot (one guess at a time) waits for it
  function deviceAhead(sym, tf, { showExtended, urgent = false } = {}) {
    const key = keyFor(sym, tf, { showExtended })
    const p = key ? parseKey(key) : null
    const dtf = p && !p.window ? deviceTfOf(p.cacheTf, key) : null
    if (dtf == null || deviceStoreKillSeen()) return Promise.resolve(false)
    let src = null
    try { src = (o.deviceSource ?? deviceSource)() } catch { src = null }
    if (!src) return Promise.resolve(false)
    try { return Promise.resolve(urgent === true ? src.read(p.sym, dtf, { urgent: true, handNow: true }) : src.read(p.sym, dtf)).then((c) => !!c, () => false) } catch { return Promise.resolve(false) }
  }

  /**
   * ⭐ (2026-12-30, deviceStore/aheadMemory) THE TYPED TEXT'S FIRST COMPLETIONS, from the second letter on: their device copies at the
   * typing chart's timeframe (`tfs[0]`) and the linked ones' (AHEAD_TFS in all), into the page's memory, so the letter that decides a name finds its copy
   * there. No server is asked, no entry made, nothing named or drawn. AHEAD_DEEP_NAMES at D / W / M: a daily copy is a whole history (up to
   * ~590 KB, an intraday one ~60 to 140), and one letter's copies may cost the page a few ms at most.
   */
  function typedAhead(syms, tfs, { showExtended } = {}) {
    if (deviceStoreKillSeen()) return
    let src = null
    try { src = (o.deviceSource ?? deviceSource)() } catch { src = null }
    if (typeof src?.readAhead !== 'function') return
    const by = new Map()
    for (const tf of [...new Set(tfs)].slice(0, AHEAD_TFS)) {
      const names = /^[DWM]$/.test(String(tf)) ? syms.slice(0, AHEAD_DEEP_NAMES) : syms
      for (const sym of names) {
        const key = keyFor(sym, tf, { showExtended })
        const p = key ? parseKey(key) : null
        const dtf = p && !p.window ? deviceTfOf(p.cacheTf, key) : null
        if (dtf == null) continue
        if (!by.has(dtf)) by.set(dtf, [])
        by.get(dtf).push(p.sym)
      }
    }
    if (by.size) src.readAhead([...by].map(([tf, list]) => ({ tf, syms: list })))
  }
  /** The typing is over (`chosen`: on a name, whose copies the switch may still ask for). */
  function typedAheadEnd({ chosen = false } = {}) {
    let src = null
    try { src = (o.deviceSource ?? deviceSource)() } catch { src = null }
    src?.endAhead?.({ chosen })
  }

  /**
   * ⭐⭐ (2026-12-14, the live pre-market sweep 08:05-08:30 ET: 81 of 89 typed switches over 60 ms, p50 221) THE SWITCH'S
   * TAIL, ASKED AHEAD. While a session runs, a saved / device / lake copy the push stream has not fed is behind the clock
   * (`_behindClock`: GLD's saved copy ended 06:25 at an 08:11 switch), so the prepare at Enter asks its `since=` tail and
   * the switch races that request (`race` on every slow switch: p50 133 ms, p95 906 at the commit). A typed ticker's own
   * warm asks it only once the text held (the origin gate), ~75 ms before Enter: too late to land first. Here the SAME
   * request (ensure at the caller's rank, never a `&warm=1` warm, the held copy as `_s0`: its `since=` delta) leaves the
   * moment the caller knows the name: the text IS an exact ticker (ChartPane: the typing chart's key, and every linked
   * chart's through handoffGroups.tailGroup), a list row's pointer rested (prefetchBarOnIntent), a next row's copy was
   * read (prefetchBars `urgent`). The prepare's own ask JOINS it (network fetchOnce: the key's one slot), or finds its
   * answer held and paints at once.
   * ⛔ IT PAINTS NOTHING AND LOOSENS NO RULE: a copy is still never shown before its tail proves it (`_behindClock` is the
   *    judge, unchanged: this only makes the proof arrive sooner). Its answer lends no grace (never `own`: `_ownGrace`).
   * ⛔ ONLY WHILE THE KEY'S VIEW HAS A SESSION RUNNING (`sessionRunningAt`), only for an intraday key that HOLDS rows behind
   *    the clock (nothing for a copy that paints, a cold key, a window at a date, a key a prepare already owns), and not
   *    again for a key answered since its current bucket opened (still behind: the server's lag or a name not printing,
   *    which the switch's own ask decides).
   * ⛔ BOUNDED: a newer name on a `lane` abandons that lane's older names (`abort`: the request is dropped unless the
   *    prepare already joined it; network fetchOnce ref-counts its waiters), `signal` abandons it too, and at most
   *    TAIL_AHEAD_MAX run at once. Resolves true when it asked and the answer landed, else false. Never rejects.
   * ⭐ (2026-12-29) THE NAME THE TEXT IS MOST LIKELY ON ITS WAY TO asks on a lane of its own, 'guess' (ChartPane handleTypedLocal):
   *    a letter or two before the text IS that ticker, so on a 1m chart, whose copy is nearly always a candle behind, the answer
   *    (~190 ms) is there at Enter. Its tails never take a slot from a ticker the text is.
   *    (2026-12-30) ...and its header's quote with it, at every timeframe and hour (hooks/livePriceStore `quoteAhead`).
   * ⭐⭐ (2026-12-30, 141 typed presses, a 5m and a 60m chart) ...AND ITS FIRST ROWS WHEN NOTHING HERE WOULD PAINT. The picture was
   *    late when a chart's first read landed after Enter: 1 of 36 within 60 ms (p50 190), 97 of 105 when it had landed before.
   *    The typed warm asks a name this browser never opened once the text has HELD, one to three letters later. Here the same
   *    read, by its own two rules (`_warmTypedIntraday`: an answer that paints, or a local copy that covers the view, asks
   *    nothing), its frame's lake pieces with it, at any hour (so does the tail of a copy that is behind). The typed warm and
   *    Enter join it or find it held: a right guess adds no request. ⛔ It paints nothing and names nothing. Only a ticker of the
   *    symbol list, at most GUESS_READS_MAX reads in GUESS_QUIET_MS (the tails included), none that long after a 429; one refused
   *    itself leaves no mark on its name (network `forgetRound`).
   * ⭐ (2026-12-30, the open, new browsers) ...AND THE OLDER ROWS OF A NAME WHOSE COPY IS SHORT, with its tail. A regular-hours view
   *    draws 600 rows, the intraday pack's copy has about 300: AMZN 264 ms after Enter, CRWD 175, MSTR 108, MSFT 68, where names
   *    without a copy took 2. The pool asks the same pieces, but only once its own read of the copy is done, 45 to 370 ms later.
   * ⛔ (2026-12-14, B3b) `once` (internal, never through the facade): a once-per-row-per-bucket record the ask is CLAIMED
   *    in (`_claimBucket`), shared with the caller's own re-ask. The urgent next-row warm passes `nextReasked`, so this
   *    tail and `_reaskNext` together ask a next row at most once per bucket: a re-ask that FAILED in this bucket (no
   *    answer, so `_answeredThisBucket` cannot see it) is not made again here.
   * ⛔ (2026-12-14) `press` (internal, `keepTails` only): the copy is judged by the TIMEFRAME PRESS's rule too
   *    (`_pressHolds`), which holds a copy the switch's clock passes (a device copy, a copy ending at the last closed bucket
   *    with no forming bar): the timeframe a member presses next on the shown symbol waits on exactly that.
   */
  function tailAhead(sym, tf, { showExtended, viewWindow = null, lane = null, priority = 'visible', signal = null } = {}, once = null, press = false) {
    if (!sym || !tf || viewWindow) return Promise.resolve(false)
    if (lane === 'guess' && !S().live?.earlyOn?.()) return Promise.resolve(false)   // (its switch off: nothing asked for a guess, as before it)
    if (lane) liveAhead(sym, tf, { showExtended, lane })
    const T = String(sym).trim().toUpperCase()
    const guess = lane === 'guess'
    if (guess) { try { quoteAhead(T) } catch { /* a warm never breaks search */ } }
    // a newer name on this lane: the older names' tails are no longer wanted
    if (lane) for (const [k, e] of [...aheadTails]) if (e.lane === lane && e.sym !== T) { aheadTails.delete(k); e.ctl.abort() }
    const key = keyFor(T, tf, { showExtended })
    const p = key ? parseKey(key) : null
    if (!p || p.window || !isIntradayTf(p.tf) || signal?.aborted) return Promise.resolve(false)
    const runs = sessionRunningAt(Math.floor(now() / 1000), _viewExt(key, showExtended))
    if (!runs && !guess) return Promise.resolve(false)
    const out = guess ? aheadTails.size : [...aheadTails.values()].filter((e) => e.lane !== 'guess').length
    if (aheadTails.has(key) || preparing.get(key) || out >= TAIL_AHEAD_MAX) return Promise.resolve(false)
    const ctl = new AbortController()
    const mine = { ctl, lane, sym: T }
    aheadTails.set(key, mine)
    if (signal) signal.addEventListener?.('abort', () => ctl.abort(), { once: true })
    const live = () => !ctl.signal.aborted && aheadTails.get(key) === mine && !preparing.get(key)
    // (an entry already holding rows is judged as it is, and one that exists without rows is being read by its caller, the
    // typed warm or the key press's device prime: that read is waited for, HYDRATE_WAIT_MS at most, never made twice)
    const held = S().peek(key)
    // (a guess is mostly a name with no copy: its wait is over when that read is, rows or not; an entry nobody reads is read)
    const reading = guess && held && !held.bars?.length ? S().persist?.reading?.(key) ?? null : null
    const read = held?.bars?.length ? Promise.resolve(held)
      : reading ? Promise.race([_untilRows(key, HYDRATE_WAIT_MS, ctl.signal), reading.then(() => S().peek(key))])
        : held && !guess ? _untilRows(key, HYDRATE_WAIT_MS, ctl.signal) : _hydrate(key)
    return read.then((h) => {
      const s = S().peek(key) || h
      if (!live()) return false
      if (guess && !(s?.bars?.length && _behindClock(key, s, showExtended))) return _firstRows(T, tf, key, s, { showExtended, priority, signal: ctl.signal })
      if (!s?.bars?.length || _answeredThisBucket(key, p)) return false
      if (!_behindClock(key, s, showExtended) && !(press && _pressHolds(key, s, showExtended))) return false
      if (once && !_claimBucket(once, key, p)) return false
      if (guess && !_guessMay()) return false
      // (a copy shorter than the view: the older rows its frame draws are read beside its tail, as `_firstRows` reads them)
      const frame = guess && S().lakePending?.(key) && _viewRows(s, key, extOf(showExtended)) < COVER_ROWS ? _linkedFrame(T, key, [tf], showExtended) : 0
      if (frame) _primeFrame(key, frame, ctl.signal)
      return (guess ? _guessAsk : ensure)(key, { until: ASK_AGAIN, priority, warm: false, local: false, signal: ctl.signal, _s0: s, session: session(showExtended), beside: true, need: _linkedNeed(T, key, [tf], showExtended) })
        .then((s1) => {
          if (ctl.signal.aborted || !s1?.restSeen || s1.error) return false
          if (frame && S().lakePending?.(key)) _joinLake(key, ctl.signal, frame)
          return true
        })
    }).catch(() => false).finally(() => { if (aheadTails.get(key) === mine) aheadTails.delete(key) })
  }
  /** May a guess read bars now (GUESS_READS_MAX, a 429)? Yes counts as one. */
  function _guessMay() {
    const t = steady()
    while (guessReads.length && t - guessReads[0] >= GUESS_QUIET_MS) guessReads.shift()
    if (guessReads.length >= GUESS_READS_MAX || msSincePressure() < GUESS_QUIET_MS) return false
    guessReads.push(t)
    return true
  }
  /** (`tailAhead`, lane 'guess') The read the typed warm makes once the text has held, made now, for `key` with no copy or one that
   *  is not behind. True once its rows are in. */
  function _firstRows(T, tf, key, s, { showExtended, priority, signal }) {
    const paints = !!s && ((s.restSeen && HANDOFF_PAINTS.includes(s.status))
      || (_localPaints(s, fetchTf(String(tf)), showExtended) && _viewRows(s, key, extOf(showExtended)) >= COVER_ROWS))
    if (paints || isKnownTicker(T) !== true || _justAnswered(key) || !_guessMay()) return false
    const frame = _linkedFrame(T, key, [tf], showExtended)
    _primeFrame(key, frame, signal)
    return _guessAsk(key, { until: DISPLAYABLE, priority, local: false, signal, _s0: s || {}, session: session(showExtended), need: _linkedNeed(T, key, [tf], showExtended) }).then((s1) => {
      if (!s1?.restSeen || s1.error) return false
      if (S().lakePending?.(key)) _joinLake(key, signal, frame)
      return true
    })
  }
  /** A guess's read of `key`. Refused for asking too fast (a 429), it leaves no mark on the name: the typed ticker's own tail is
   *  asked all the same (`_answeredThisBucket`), and its read has every round (network `forgetRound`). */
  function _guessAsk(key, opts) {
    const before = asked.get(key)
    const answer = ensure(key, opts)
    const mine = asked.get(key)
    return answer.then((s) => {
      if (S().network?.tailEnd?.(key) === 'limited') {
        if (mine && asked.get(key) === mine) { if (before) asked.set(key, before); else asked.delete(key) }
        S().network.forgetRound?.(key)
      }
      return s
    })
  }
  /** lane -> { sym, offs: key -> release, timer }: the name each lane has on the live stream ahead of its charts (`liveAhead`) */
  const earlyLive = new Map()
  function _endEarly(lane) {
    const e = earlyLive.get(lane)
    if (!e) return
    earlyLive.delete(lane)
    clearTimer(e.timer)
    for (const off of e.offs.values()) { try { off?.() } catch { /* ignore */ } }
  }
  /** Do these intraday charts take both connections a page may open beside its own (lib/barsStreamManager QUICK_MAX_EXTRA)? A 1h chart in the
   *  extended hours beside another one does: the server is told the session per connection. */
  const _both = (keys) => new Set([...keys ?? []].map((k) => parseKey(k)?.session === 'eth')).size > 1
  /**
   * ⭐⭐ (2026-12-29, live: a typed ticker's candle was right 67 ms after the press at p50, 308 at p90: its pair left with the hidden
   * layer, ~80 ms before Enter, and a connection and its first price take ~150-200) THE CHART A MEMBER IS ABOUT TO OPEN GOES ON
   * THE LIVE STREAM NOW, on the key its switch will read (the store's `watchEarly`): whatever a lane asks the tail of
   * (`tailAhead`: the ticker being typed as soon as it is the likeliest one, the text once it is a ticker), and the list row the
   * pointer rests on or presses (prefetchBarOnIntent). The press then finds the current candle there.
   * ⛔ IT PAINTS NOTHING AND ASKS NO BARS. One name a lane: a newer one lets the older go, and a name nobody opened goes
   *    EARLY_LIVE_MS after it was last told. Only while its view's session runs, only an intraday key, never a window at a date.
   * ⛔ A TICKER THE TEXT IS ONLY PASSING THROUGH TAKES NO CONNECTION (AA and AAP on the way to AAPL, each a ticker; three
   *    connections in two seconds are all the pool gives, lib/streamRebuildDelay): it goes on the stream once the text held
   *    EARLY_PASSING_MS, while the 'guess' lane has the likelier name there from the first letter that tells it.
   * ⭐⭐ (2026-12-30, production: BA typed, its picture there 4 ms after Enter and its current candle ~180, at any typing speed; 25 of
   * the 300 busiest tickers) ...BUT THE GUESS'S CONNECTION CARRIES EVERY NAME THE TEXT MAY BE (`typedBeside`): the ticker the text is,
   * which a likelier longer one extends (BA, the guess BAC), and the next likeliest. The guess alone took the room there is for a
   * name not opened yet (two connections, barsStreamManager `_quick`), so BA found none and was asked for once its chart stood. The
   * connections are as many as before. A name the next letter still allows stays on; one it rules out leaves.
   * ⛔ (2026-12-31, production, extended hours: QQQ and SPY asked for at their LAST letter, 40 to 90 ms before Enter, AAPL and MSFT 500) SO
   * DOES THE TICKER AN EARLIER TEXT WAS. Q is a ticker and QQ is none: nobody told 'typed' again, and Q's two connections (5m, and 1h in
   * extended hours) were all the room there is until QQQ stood there whole. The text's own ticker is always among the names told with it.
   * ⛔ (the same board) AND SO DOES THE LIST ROW THE POINTER RESTED ON, WHERE IT TAKES BOTH (`_both`): with it held, for EARLY_LIVE_MS
   * no typed ticker was asked for before Enter. Where it takes one it stays: a member may click it yet.
   */
  function liveAhead(sym, tf, { showExtended, lane = 'typed' } = {}) {
    const T = String(sym || '').trim().toUpperCase()
    if (!T || !tf) return
    const rows = lane === ROWS_LANE
    const guess = lane === 'guess' || rows                      // (one of several names, `beside`: they share a connection)
    if (lane !== TFS_LANE) _endEarly(TFS_LANE)                  // (`tfsAhead`: the member is on another ticker now, the room is its)
    if (lane === 'typed' || lane === 'guess') {
      // (a text begins: the names a mouse told are none of its, nor is the ticker chosen last. Told a guess, they leave with it, below)
      if (!texted && lane === 'typed') for (const e of _textNames()) if (e.sym !== T) _endEarly(TEXT_LANE + e.sym)
      texted = true
    }
    // (the mouse on another row has left the one it rested on. Not the one just clicked: its chart may still wait for its bars)
    const rested = earlyLive.get('hover')
    if ((guess || lane === 'typed') && rested && rested.sym !== T && (rows ? rested.sym !== chosen : _both(rested.offs.keys()))) _endEarly('hover')
    const told = guess && beside?.of === T
    const others = told ? beside.names : []
    const passed = () => {
      for (const e of _textNames()) if (e.sym !== T && !others.includes(e.sym)) _endEarly(TEXT_LANE + e.sym)
      const was = told ? earlyLive.get('typed')?.sym : null
      if (was && was !== T && !others.includes(was)) _endEarly('typed')
    }
    if (guess) _endPassing()                                    // (told with every text: the older one's ticker is passed)
    else if (earlyLive.has(lane) && earlyLive.get(lane).sym !== T) _endEarly(lane)
    const key = keyFor(T, tf, { showExtended })
    const p = key ? parseKey(key) : null
    // (2026-12-30, every hour and timeframe) ...and its rows stay in the store meanwhile, whatever else lands (registry `expected`)
    if (p && S().live?.earlyOn?.()) S().registry?.expect?.(lane, p.sym)
    // (`!!`: a coin by the stocks' hours, as before: this stream carries none)
    if (!p || p.window || !isIntradayTf(p.tf) || !sessionRunningAt(Math.floor(now() / 1000), !!_viewExt(key, showExtended))) { if (guess) passed(); return }
    if (guess) {
      // (told again, it stays on as it is: the others go on the stream only with a connection the guess itself takes)
      const takes = !earlyLive.get(TEXT_LANE + T)?.offs.has(key)
      _goEarly(T, key, showExtended, TEXT_LANE + T)
      for (const n of others) {
        const k = keyFor(n, tf, { showExtended })
        if (k && (takes || earlyLive.get(TEXT_LANE + n)?.offs.has(k))) _goEarly(n, k, showExtended, TEXT_LANE + n)
      }
      passed()                                                  // (last: a name an older one's connection carries finds it open)
      return
    }
    if (lane === 'typed' && earlyLive.has(TEXT_LANE + T)) { _goEarly(T, key, showExtended, TEXT_LANE + T); return }   // one of those names
    if (lane === 'typed' && _textNames().length) {
      if (passing?.sym !== T) {
        _endPassing()
        passing = { sym: T, asks: new Map(), timer: setTimer(() => {
          const q = passing
          passing = null
          for (const [k, ext] of q.asks) _goEarly(q.sym, k, ext, 'typed')
        }, EARLY_PASSING_MS) }
      }
      passing.asks.set(key, showExtended)
      return
    }
    if (lane === TFS_LANE) _endEarly('hover')                   // (the pointer has left the list)
    _goEarly(T, key, showExtended, lane)
  }
  /**
   * ⭐⭐ (2026-12-30, production, a hand's mouse on the timeframe buttons, 24 presses: the picture 24-63 ms after the click on most, its
   * current candle 84-879 ms behind it) THE MOUSE IS ON A CHART'S TIMEFRAME BUTTONS (ChartTfBar `onTfsNear`): the ticker on show goes on
   * the live stream at every intraday timeframe of the row NOW. A timeframe's pair left 48-250 ms after its press, and a connection and its
   * first candle take 50-640 more; the way to the button is as long.
   *   * ONE LANE FOR THE PAGE, however many charts it has: one ticker, 5 pairs at most, in one connection (a second one for the 1h candle
   *     of an extended-hours chart). The timeframe on show is on the stream as it is: nothing is asked for it, and it stays there when
   *     the chart leaves it (5m, 1h, and back).
   *   * Told again while they are on, it asks nothing: they go TFS_LIVE_MS after the last time.
   *   * ⛔ Another ticker chosen (`_pressedText`), typed, or its row under the pointer (`liveAhead`): they go at once.
   * ⛔ IT PAINTS NOTHING AND ASKS NO BARS, by `liveAhead`'s rules and its switch.
   */
  function tfsAhead(sym, tfs, { showExtended } = {}) {
    for (const tf of tfs || []) liveAhead(sym, tf, { showExtended, lane: TFS_LANE })
  }
  const TFS_LANE = 'tfs'
  /** `earlyLive`'s lanes of the names the typed text may be: one each */
  const TEXT_LANE = 'text:'
  const _textNames = () => [...earlyLive].filter(([l]) => l.startsWith(TEXT_LANE)).map(([, e]) => e)
  /**
   * ⭐⭐ (2026-12-31, review: a switch decided in the press's own task asks for no rows and pins none, so `_pressedText` never heard of it.
   * The other names stayed on the stream for EARLY_LIVE_MS; on a 5m and 1h board with the extended hours they are both connections, and the
   * next ticker found none, 180 ms) THE CHARTS GO TO `sym`, whatever path they take (hooks/useSymbolHandoff): what was asked ahead for
   * any other ticker leaves the stream, whose room is the next one's.
   * ⛔ Not the list row the pointer rests on (review): a row clicked, the arrow keys down and up again to it, or a click on it after a key, and
   * its candle came 80 to 180 ms late with it gone.
   */
  function switchedTo(sym) {
    const T = String(sym || '').trim().toUpperCase()
    if (!T) return
    chosen = T
    texted = false
    if (passing && passing.sym !== T) _endPassing()
    for (const [lane, e] of [...earlyLive]) if (e.sym !== T && lane !== 'hover') _endEarly(lane)
  }
  /** The other tickers the newest typed text may be, told right before its likeliest one (`of`) asks its tails: { of, names } */
  let beside = null
  function typedBeside(of, names, most = EARLY_BESIDE_MAX) {
    const up = (s) => String(s || '').trim().toUpperCase()
    beside = of ? { of: up(of), names: [...new Set((names || []).map(up))].filter((s) => s && s !== up(of)).slice(0, most) } : null
  }
  const ROWS_LANE = 'rows'
  /** when a mouse on a list last took a connection for the rows there (`rowsNear`), oldest first */
  let rowsAt = []
  /** Is a text being typed, until a press chose a ticker? Its names on the stream are no mouse's to take back. */
  let texted = false
  /** the ticker the charts last went to (`switchedTo`) */
  let chosen = null
  /** the switches whose rows are on their way (`prepareForDisplay`) */
  let pressesWaiting = 0
  /**
   * ⭐⭐ (2026-12-31, production in a session, clicks from far away: the picture there at once, its current candle 24 to 77 ms behind it; on
   * some days half of all switches are clicks) THE MOUSE HAS COME TO A LIST ROW (components/chart/useRowPress ROW_NEAR_MS): the row goes on
   * the live stream NOW, 80 ms before the rest its bars wait for, AND THE ROWS BESIDE IT SHARE ITS CONNECTION, so the one the mouse stops on
   * is there already.
   *   * They are the names the member may open next, as the tickers a typed text may be are, and go by the same rules (`liveAhead`,
   *     `typedBeside`): the next row among them asks nothing, one left behind leaves, the press keeps its own and lets the others go.
   *   * ⛔ A MOUSE DRAWN SLOWLY DOWN A LIST TAKES ROWS_SETS_MAX OF THEM AT MOST: from there on nothing is asked before a rest, as
   *     before, and the room is that row's.
   *   * ⛔ NOTHING WHERE A ROW TAKES BOTH CONNECTIONS (`_both`; review: the next click, a mouse drawn down the list and a typed ticker found no
   *     room, up to 160 ms late): there a row is asked for once the mouse has rested on it, as before.
   *   * ⛔ WHAT THE MEMBER CHOSE KEEPS ITS PLACE: while a press waits for its rows, or a text is being typed, a mouse asks nothing here and
   *     takes nothing back (its rest does what it did).
   * ⛔ IT PAINTS NOTHING AND ASKS NO BARS.
   */
  function rowsNear(sym, names, tfs, { showExtended } = {}) {
    const T = String(sym || '').trim().toUpperCase()
    if (!T || pressesWaiting || (texted && (earlyLive.has('typed') || _textNames().length))) return
    if (_both((tfs || []).filter((tf) => isIntradayTf(tf)).map((tf) => keyFor(T, tf, { showExtended })))) return
    texted = false
    const t = steady()
    rowsAt = rowsAt.filter((at) => t - at < ROWS_SETS_MS)
    if (!earlyLive.has(TEXT_LANE + T)) {
      if (rowsAt.length >= ROWS_SETS_MAX) { for (const e of _textNames()) _endEarly(TEXT_LANE + e.sym); return }
      rowsAt.push(t)
    }
    typedBeside(T, names, ROWS_BESIDE_MAX)
    for (const tf of tfs || []) liveAhead(T, tf, { showExtended, lane: ROWS_LANE })
  }
  /** A PRESS CHOSE `T`, one of the names the text may be: the others leave the live stream, whose room is T's. `waits`: its chart waits for
   *  rows, and T, if it was still waiting for the text to hold, goes on the stream now (a chart that paints at once asks by itself, never
   *  in front of its own paint). (Another symbol prepared meanwhile, a ratio's leg, is not the text's press.) */
  function _pressedText(T, waits = false) {
    if (earlyLive.has(TFS_LANE) && earlyLive.get(TFS_LANE).sym !== T) _endEarly(TFS_LANE)   // (`tfsAhead`: another ticker is chosen)
    if (!earlyLive.has(TEXT_LANE + T) && earlyLive.get('typed')?.sym !== T && passing?.sym !== T) return
    texted = false
    for (const e of _textNames()) if (e.sym !== T) _endEarly(TEXT_LANE + e.sym)
    if (!waits || passing?.sym !== T) return
    const q = passing
    _endPassing()
    for (const [k, ext] of q.asks) _goEarly(T, k, ext, 'typed')
  }
  /** the ticker the text is passing through, until the text held: { sym, asks: key -> showExtended, timer } (`liveAhead`) */
  let passing = null
  function _endPassing() {
    if (passing) clearTimer(passing.timer)
    passing = null
  }
  function _goEarly(T, key, showExtended, lane) {
    let e = earlyLive.get(lane)
    const [most, ms] = lane === TFS_LANE ? [TFS_LIVE_MAX_KEYS, TFS_LIVE_MS] : [EARLY_LIVE_MAX_KEYS, EARLY_LIVE_MS]
    if (!e) { e = { sym: T, offs: new Map(), timer: null }; earlyLive.set(lane, e) }
    if (!e.offs.has(key) && e.offs.size < most) e.offs.set(key, S().watchEarly?.(key, { session: session(showExtended) }))
    if (e.timer != null) clearTimer(e.timer)
    e.timer = setTimer(() => _endEarly(lane), ms)
  }
  /** `key`'s entry once it holds rows (any change of it: a read landing), at most `ms`, or until `signal`: as it stands then. */
  function _untilRows(key, ms, signal) {
    return new Promise((resolve) => {
      let done = false
      let off = null
      const fin = () => {
        if (done) return
        done = true
        clearTimer(t)
        signal?.removeEventListener?.('abort', fin)
        try { off?.() } catch { /* ignore */ }
        resolve(S().peek(key))
      }
      const t = setTimer(fin, Math.max(0, ms))
      if (signal?.aborted) { fin(); return }
      signal?.addEventListener?.('abort', fin, { once: true })
      const look = () => { if (S().peek(key)?.bars?.length) fin() }
      try { off = S().registry?.subscribe?.(key, look) ?? null } catch { off = null }
      look()
    })
  }
  /** Did an answer of `key` (any ask's) land since its current bucket opened? (its age, read on the clock) */
  function _answeredThisBucket(key, p) {
    const a = asked.get(key)
    return !!a?.answered && now() - (steady() - a.at) >= _rollMs(p)
  }
  /**
   * Would a TIMEFRAME PRESS onto `key` hold for its server answer (useBarSnapshotBars `_behindUnanswered`, the in-session
   * rules)? While the view's session runs: the copy's newest row (the forming one included) is older than the bucket
   * forming now, or its forming row was written more than DEV_STALE_MS ago. Not when the server answered the key since the
   * current bucket opened (`lastAnsweredAt`): one ask a bucket; what is newer than that answer, the press's own read brings. Pure.
   */
  function _pressHolds(key, s, showExtended) {
    const p = parseKey(key)
    if (!p || p.window || !isIntradayTf(p.tf) || !s?.bars?.length) return false
    const f = expectedFormingBar(p.tf, now(), { session: _viewExt(key, showExtended) ? 'extended' : 'rth' })
    if (f == null) return false
    const at = S().network?.lastAnsweredAt?.(key)
    if (Number.isFinite(at) && at >= _rollMs(p)) return false
    const tail = s.developing?.t ?? s.bars[s.bars.length - 1].t
    if (!(tail >= f)) return true
    return !!s.developing && devWrittenStale(s.developing, s, now())
  }
  /**
   * ⭐ (2026-12-14) DID A TAIL ASKED AHEAD PROVE THIS COPY CURRENT? A timeframe press holds a copy behind the forming bucket
   * until this network life answers the key (useBarSnapshotBars `_behindForming`). A tail asked ahead (`keepTails`,
   * `tailAhead`) is a one-shot ask: its record is collected when it settles (network `answered` reads it ~5 s more), so a
   * press a minute later read the warmed copy as unanswered and held it for its own ask, the same request again. True when
   * the entry holds a server answer, the server answered the key since the current bucket opened (`lastAnsweredAt`, kept
   * past the record), the view's session runs, the copy is not behind by the switch's own rule (`_behindClock`: every
   * closed bucket held, or the server's word that none printed), and its newest bar is not stale by the press's own measure
   * (a forming row written within DEV_STALE_MS; with no forming row, an answer that recent). The press then paints it.
   * Nothing is read or asked (a render may call it). ⛔ In session only: off hours the press's own proof (edgeSettled) decides.
   */
  function tailWarmed(sym, tf, { showExtended, viewWindow = null } = {}) {
    if (viewWindow) return false
    const key = viewKeyFor(sym, tf, { showExtended: extOf(showExtended) })
    const p = key ? parseKey(key) : null
    if (!p || p.window || !isIntradayTf(p.tf)) return false
    const s = S().peek(key)
    if (!s?.restSeen || s.error || !(s.bars?.length || s.developing)) return false
    if (!sessionRunningAt(Math.floor(now() / 1000), _viewExt(key, showExtended))) return false
    const at = S().network?.lastAnsweredAt?.(key)
    if (!(Number.isFinite(at) && at >= _rollMs(p))) return false
    if (_behindClock(key, s, showExtended)) return false
    // ⛔ NEVER A STALE NEWEST BAR (the press's own rule, devWrittenStale): a forming row written more than DEV_STALE_MS ago is
    // the bucket as it was then; and a copy with NO row in the forming bucket is the server's "nothing printed yet" only as
    // of its answer, so that answer must be as recent. Either way the press then holds for its own read, as before.
    const f = expectedFormingBar(p.tf, now(), { session: sessionFor(p.sym, _viewExt(key, showExtended)) })
    if (f == null) return false
    const dev = s.developing
    if (dev && dev.t >= f) return !devWrittenStale(dev, s, now())
    return now() - at <= DEV_STALE_MS
  }

  /**
   * ⭐⭐ (2026-12-14, the live-market sweep at 16:33 UTC: every slow GRID timeframe press, 107-901 ms, held
   * `empty+behind+unanswered`, 1.3-3.5 s after its symbol showed) THE SHOWN SYMBOL'S OTHER TIMEFRAMES STAY CURRENT. The
   * dwell's warm (prefetchAllTimeframes `edge: 'tail'`, the worked cell's) reads a timeframe's copy from the device and
   * asks the server only for a key with NO copy a chart may paint; a device / pack copy behind the forming bucket counts
   * as one, so nothing was asked, and the press held the previous timeframe for its own `since=` read. Here a chart names
   * its symbol's other intraday timeframes (the buttons a member presses next); each one's tail is asked (`tailAhead`
   * with the press's rule, `_pressHolds`: only a copy the press would hold) once its current bucket has been open
   * KEEP_TAIL_LAG_MIN_MS-TAIL_LAG_MAX_MS (the server holds the closed bucket by then; jittered so a fleet never asks in one
   * instant), then again once per bucket roll, while the chart keeps naming it. The press finds the answer
   * (`tailWarmed`) and paints at once.
   * ⛔ BOUNDED: at most ONE ask per key per bucket (`_claimBucket` on its own record, a failed ask included); only while the
   *    key's view has a session running and the page is visible; only for TAIL_ACTIVE_MS after the chart last named it (a
   *    symbol shown, a timeframe pressed); at most KEEP_TAILS_MAX keys a call; nothing for a copy that is current (fed by
   *    the push stream, answered this bucket), a cold key, a window at a date; at most KEEP_TAILS_INFLIGHT of its own in
   *    flight, inside the TAIL_AHEAD_MAX slots every tail asked ahead shares (a full pass looks again KEEP_TAIL_RETRY_MS
   *    later, inside the bucket). Charts naming one key share it (refs). Expected: per symbol a member stays on (the
   *    board's TF_DEPTH_DWELL_MS, the grid's worked cell), one ask per other intraday timeframe whose copy the press would
   *    hold (at most 4), then per bucket roll for TAIL_ACTIVE_MS: 1m 1/min, 5m 0.2, 15m 0.067, 30m 0.033, 60m 0.017 (at
   *    most 1.32 a minute with every other timeframe off the board); a key the board already shows costs nothing (its
   *    stream keeps it current).
   * ⛔ IT PAINTS NOTHING: the press's own rule decides (`tailWarmed` is its proof). Returns the release (also on `signal`).
   */
  const keptTails = new Map()     // key -> { sym, tf, ext, refs, until, mark, due }
  const keptClaims = new Map()    // key -> the bucket its one ask was made in (`_claimBucket`)
  let keptOut = 0                 // its asks in flight (KEEP_TAILS_INFLIGHT)
  let keepTimer = null
  const _stopKeep = () => { if (keepTimer != null) { clearTimer(keepTimer); keepTimer = null } }
  function keepTails(sym, tfs, { showExtended, signal = null } = {}) {
    if (!sym || !Array.isArray(tfs) || signal?.aborted) return () => {}
    const T = String(sym).trim().toUpperCase()
    const mine = []
    for (const tf of tfs) {
      if (mine.length >= KEEP_TAILS_MAX) break
      const key = keyFor(T, tf, { showExtended })
      const p = key ? parseKey(key) : null
      if (!p || p.window || !isIntradayTf(p.tf) || mine.includes(key)) continue
      let e = keptTails.get(key)
      if (!e) { e = { sym: T, tf: String(tf), ext: showExtended, refs: 0, until: 0, mark: null, due: 0 }; keptTails.set(key, e) }
      e.refs++
      e.until = steady() + TAIL_ACTIVE_MS
      mine.push(key)
    }
    let gone = false
    const release = () => {
      if (gone) return
      gone = true
      // (an ask in flight is not aborted: a press of that timeframe joins it)
      for (const k of mine) { const e = keptTails.get(k); if (e && --e.refs <= 0) keptTails.delete(k) }
      if (!keptTails.size) _stopKeep()
    }
    signal?.addEventListener?.('abort', release, { once: true })
    if (mine.length) _keepPass()
    return release
  }
  function _keepPass() {
    _stopKeep()
    let next = Infinity
    for (const [key, e] of [...keptTails]) {
      if (steady() >= e.until) continue                       // not named lately: nothing more until a chart names it again
      const p = parseKey(key)
      const mark = _bucketMark(p)
      const rollAfter = _endOf(Math.floor(now() / 1000), p) * 1000 + KEEP_TAIL_LAG_MIN_MS
      if (e.mark !== mark) { e.mark = mark; e.due = _rollMs(p) + KEEP_TAIL_LAG_MIN_MS + random() * (TAIL_LAG_MAX_MS - KEEP_TAIL_LAG_MIN_MS) }
      if (keptClaims.get(key) === mark) { next = Math.min(next, rollAfter); continue }   // asked in this bucket
      if (now() < e.due) { next = Math.min(next, e.due); continue }
      if (!visible() || !sessionRunningAt(Math.floor(now() / 1000), _viewExt(key, e.ext))) { next = Math.min(next, rollAfter); continue }
      if (keptOut >= KEEP_TAILS_INFLIGHT || aheadTails.size >= TAIL_AHEAD_MAX) { next = Math.min(next, now() + KEEP_TAIL_RETRY_MS); continue }
      if (aheadTails.has(key)) { next = Math.min(next, rollAfter); continue }   // another lane's ask of it is out
      keptOut++
      tailAhead(e.sym, e.tf, { showExtended: e.ext }, keptClaims, true).catch(() => {}).finally(() => { keptOut-- })
      next = Math.min(next, rollAfter)
    }
    if (next !== Infinity) keepTimer = setTimer(() => { keepTimer = null; _keepPass() }, Math.max(0, next - now()))
  }

  /**
   * ⭐ (2026-11-21) Call `cb` on every change of the entry `sym` / `tf` would show, WITHOUT starting its life cycle
   * (the registry's own subscription: no hydrate, no network). For a waiter that used to poll the entry (the
   * handoff's POLL_MS). Returns the unsubscribe, or null when this store has no registry to watch.
   * ⛔ ...AND WHEN THE KEY'S ANSWER IS NOTED (review of #2407). A poll reads whatever is true at its tick; a waiter
   * woken by the entry reads what is true INSIDE the dispatch. The network notes "a tail answer of this life has
   * landed" (network.answered, what `heldRows(..., { answered })` and the D/W/M hold's "the answer covers the
   * view" read) AFTER the dispatch that lands the answer, so the waiter read "not answered" and nothing woke it
   * again until the deep history joined or its wait ran out (devgates typed-onB, LPX: tail in at +223 ms,
   * committed at +392). The network's own signal for that moment wakes it too.
   */
  //
  // ⛔ ...AND WHEN THIS MODULE NOTES THE ANSWER (2026-11-23, the live-session read of the device store). In a session a held
  // intraday copy goes behind the clock at a bucket roll, and the switch prepares it ("ask for the tail first"). Whether
  // the answer then paints is `_behindClock`'s call: an answer that landed within BEHIND_RECHECK_MS is the name not
  // printing, and it paints as it is. That reads `asked` (`answered`, `at`), which `ensure` writes only after the await
  // that lands the answer: after the dispatch that woke the waiter, and after the network's own signal (which a key's
  // later answers do not even send: it is its FIRST answer of the key's life). An answer still a bucket behind woke the
  // waiter reading "behind", nothing woke it again, and the switch waited for the prepare's end (the lake's join, up to
  // LAKE_JOIN_WAIT_MS); the 25 ms poll it replaced read it on its next tick. So `ensure` wakes the key's waiters once more
  // right after it writes the answer (prefetch.watchBehindAnswer). Only a waiter of this function is woken, and the only
  // caller is the symbol handoff with the device store on (useSymbolHandoff watchEntry): with the store off nothing is
  // ever registered here.
  function watch(sym, tf, { showExtended, viewWindow = null } = {}, cb) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const st = S()
    const reg = st.registry
    if (!key || !reg?.subscribe) return null
    const wake = () => { try { cb() } catch { /* the watcher's */ } }
    try {
      const offEntry = reg.subscribe(key, wake, { wake: 'all' })
      let offAnswered = null
      try { offAnswered = st.network?.subscribeAnswered?.(key, wake) || null } catch { offAnswered = null }
      // (2026-11-28) ...and on its depth SETTLING (network.subscribeSettled): a history join or a lake load that added
      // nothing moves no entry, and is exactly how a waiter learns nothing more is coming (deepPending / lakePending false)
      let offSettled = null
      try { offSettled = st.network?.subscribeSettled?.(key, wake) || null } catch { offSettled = null }
      let set = watchers.get(key)
      if (!set) { set = new Set(); watchers.set(key, set) }
      set.add(wake)
      return () => {
        try { offEntry() } finally {
          if (offAnswered) offAnswered()
          if (offSettled) offSettled()
          set.delete(wake)
          if (!set.size && watchers.get(key) === set) watchers.delete(key)
        }
      }
    } catch { return null }
  }

  /** Is the lake's whole depth still due for the chart `sym` / `tf` would show (store.lakePending)?
   *  The handoff paints a held key at once only when it is not: otherwise it prepares, and the
   *  prepare waits for the join (bounded) so the first paint is the whole chart. */
  /** ⭐ (2026-11-26, review of #2868) Resolves once no lake load of the key `sym` / `tf` is in flight (true when one was
   *  waited for, false when none was running). Starts nothing; never rejects. The typed ticker's frame is prepared on
   *  the bars Enter will read, so the pane names it only after the typed warm's lake join has landed (a frame prepared on
   *  the rows before the join is filed under an array the switch no longer reads). */
  function lakeJoined(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const p = key ? S().lakeLoading?.(key) : null
    return p ? Promise.resolve(p).then(() => true, () => true) : Promise.resolve(false)
  }

  function lakePending(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return !!key && !!S().lakePending?.(key)
  }
  /** (review of #3391, a) the lake's depth for `sym` / `tf` failed to load and none is out again (store lakeUnavailable):
   *  nothing is expected within any bound, so nothing should wait on it. */
  function lakeUnavailable(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return !!key && !!S().lakeUnavailable?.(key)
  }

  /** LAKE_PAINTS once the lake has painted before any answer AND the server has had LAKE_ALONE_MS,
   *  if the copy is current for the view (`_localPaints`); a copy that is behind waits for the answer
   *  until LAKE_BEHIND_MAX_MS. ⛔ During the session the lake never holds today's bars: committed at
   *  LAKE_ALONE_MS, the chart drew yesterday's close as its edge and the answer then added the whole
   *  session in view (the step the owner sees). */
  function _lakeAlone(lake, t0, key, tf, showExtended) {
    const never = new Promise(() => {})
    // ⛔ (2026-12-30, review of #6845) ...or had joined before Enter: a typed name's first frame does (network `lakeSeed`), Enter's own
    // load then adds nothing, and on a slow answer the switch kept the old chart until its 4 s guard
    return lake.then((r) => (r === 'seed' || S().lakeSeeded?.(key)
      ? new Promise((resolve) => {
        const at = (ms, fn) => setTimer(fn, Math.max(0, t0 + ms - steady()))
        at(LAKE_ALONE_MS, () => {
          if (_localPaints(S().peek(key), tf, showExtended)) resolve(LAKE_PAINTS)
          // ⛔ ...and a behind copy paints after LAKE_BEHIND_MAX_MS, EXCEPT one the device rule refuses (device rows on an
          // extended view, stale, a rolled bucket: review of #2549, P2-M1): the server's answer decides that one
          else at(LAKE_BEHIND_MAX_MS, () => { if (!_deviceRefusal(S().peek(key), showExtended)) resolve(LAKE_PAINTS) })
        })
      })
      : never), () => never)
  }

  /**
   * The lake load, or LAKE_JOIN_WAIT_MS, whichever comes first. Never rejects.
   * ⭐⭐ (2026-12-14, the live-market sweep of 12-14: 72 slow switches on thin and young names, p50 268 ms, every one of them
   * on this await, `wait=join`) ...OR AT ONCE WHEN THE HELD COPY OF `key` IS THE NAME'S WHOLE SERIES, PROVED (`_wholeSeries`:
   * its rows reach the series' oldest row the server stated, `series_from`, on a full answer or in the device pack the copy
   * came from), now or the moment an answer proves it while the load is out. Nothing older exists for the lake to bring:
   * the wait could only end on the same rows. The rows a load still out brings land as they always did. A copy not proved
   * waits exactly as before (the 12-09 rule: a copy short of the view commits only on that proof).
   */
  function _joined(lake, key = null) {
    if (!lake) return Promise.resolve()   // (2026-12-04) no load to wait for: a depth-only view whose rows cover it
    if (key && _wholeSeries(key)) return Promise.resolve()
    const proved = key ? _watchFor(key, () => _wholeSeries(key), true) : null
    const bound = [lake, new Promise((resolve) => setTimer(resolve, LAKE_JOIN_WAIT_MS))]
    return Promise.race(proved ? [...bound, proved.promise] : bound).catch(() => {}).finally(() => proved?.off())
  }

  /** A server outcome the chart paints waits for the lake's depth to join it (bounded; none for a proved whole series). */
  async function _whole(outcome, lake, key = null) {
    if (outcome === 'current' || outcome === 'authoritative') await _joined(typeof lake === 'function' ? lake() : lake, key)
    return outcome
  }

  /** (diagnostics) prepareForDisplay's 'error' reason note, for the D/W/M prepare too (`prepareErrorWhy`). */
  async function prepareDailyForDisplay(sym, tf, opts = {}) {
    const key = keyFor(sym, tf, { showExtended: opts.showExtended, window: opts.viewWindow ?? null })
    if (key) errWhy.delete(key)
    const out = await _prepareDailyForDisplay(sym, tf, opts)
    if (out === 'error' && key && !errWhy.has(key)) _noteErrWhy(key, _errorWhy(key, S().peek(key), !!opts.signal?.aborted))
    return out
  }

  async function _prepareDailyForDisplay(sym, tf, { signal = null, showExtended, viewWindow = null, cover = 0, typedAhead = false } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return 'error'
    // Enter on a typed text: never abort its warm (`typedAhead`, the same prepare run AHEAD of Enter while the member types
    // (prepareTypedDaily), is not Enter: the next text still aborts the typed warm)
    if (!typedAhead && typed && typed.key === key) typed.kept = true
    _own(key)
    // (review of #2935, D2-b) pinned for the whole prepare and handed to the hold that lasts until the chart subscribes,
    // exactly as prepareForDisplay's (below, finally). Ahead of Enter: pinned while it runs, never a display pin and no hold
    // (no chart is about to show it yet; Enter's own prepare takes both)
    const reg = S().registry
    try { reg?.acquire?.(key, typedAhead ? {} : { display: true }) } catch { /* no registry: nothing to pin */ }
    // ⛔ (review of #4402) AHEAD OF ENTER IT IS A WARM, AT THE TYPED WARM'S RANKS: the network's `urgent` (warmTypedSymbol's
    // own), never `visible` (the rank of a chart on screen and of Enter's own prepare: a member's shown charts are never
    // queued behind text still being typed), and the device's background lane through the hydrate (the typed text's
    // device lane, typedLocal, already reads the top name urgently). Enter's prepare is unchanged.
    const rank = typedAhead ? 'urgent' : 'visible'
    try {
      // ⭐⭐ ONE PAINT, THE WHOLE DAILY CHART (2026-11-19, owner: "about 200 bars instantly and then
      // the rest shortly after, definitely in 2 phases. I want that all to load perfectly and
      // instantly"). Where the deep history is due (network.deepPending) it leaves NOW, beside the
      // tail (deepPrime), the tail is asked for the chart's full depth so its answer queues the join,
      // and the handoff commits once the join has settled, waiting at most DEEP_JOIN_WAIT_MS from here
      // (the handoff's own bound, DAILY_HOLD_MAX_MS, is just above it). The cache read is raced, not
      // awaited (the intraday prepare's rule, HYDRATE_WAIT_MS): a busy IndexedDB held the daily
      // request 0.15-0.7 s after Enter (production 2026-11-18). A shallow set already in memory has
      // its history due for certain, so it leaves before the read; a saved copy that turns out deep
      // (its history joined on an earlier visit) is not due, and takes the old path.
      const t0 = steady()
      if (S().peek(key)?.bars?.length && S().deepPending?.(key)) S().deepPrime?.(key, { priority: rank, want: true, wantSignal: signal })
      const viaHydrate = _deviceHeld(S().peek(key))   // a held DEVICE copy: _hydrate's own urgent read is the one read
      const hyd = _hydrate(key, typedAhead ? undefined : URGENT)
      if (!typedAhead && !viaHydrate) _deviceNow(key)
      const s0 = await Promise.race([hyd, new Promise((resolve) => setTimer(() => resolve(undefined), HYDRATE_WAIT_MS))])
      if (!S().deepPending?.(key)) {
        const s = await ensure(key, { until: DAILY_PREPARED, priority: 'urgent', signal, _s0: s0 ?? null, cover })
        return _outcome(s, { aborted: !!signal?.aborted, date: true })
      }
      S().deepPrime?.(key, { priority: rank, want: true, wantSignal: signal })   // (joins the one above, if it left)
      const depth = fullBarsFor(normTf(tf) ?? fetchTf(String(tf))) || 0
      const s = await ensure(key, { until: DAILY_PREPARED, depth, priority: rank, signal, local: false, _s0: s0 ?? S().peek(key) ?? {}, cover })
      if (!signal?.aborted && s?.restSeen && !s.error) await S().deepJoined?.(key, Math.max(0, DEEP_JOIN_WAIT_MS - (steady() - t0)))
      return _outcome(S().peek(key) ?? s, { aborted: !!signal?.aborted, date: true })
    } catch (e) {
      _noteErrWhy(key, `threw:${e?.name || 'error'}`)
      return 'error'
    } finally {
      _release(key)
      if (!typedAhead) { try { reg?.holdUntilShown?.(key) } catch { /* a hold is an optimisation */ } }
      try { reg?.release?.(key) } catch { /* no registry */ }
    }
  }

  /**
   * ⭐ (2026-12-09, members' field data: `daily-hold` 2 of 24 within 60 ms) THE D/W/M PREPARE, AHEAD OF ENTER. A typed name
   * on a D/W/M chart met the daily hold at Enter (useSymbolHandoff dailyHoldWhy (b): the deep history still due, no
   * answered rows covering the view, the device's copy not painting) and waited up to DAILY_HOLD_MAX_MS on the very
   * prepare Enter then started. Now the same prepare (_prepareDailyForDisplay: the deep history from the edge, the tail
   * at the chart's depth for its cover, the join) starts while the member types, for the text's top completion, so
   * Enter finds answered rows that cover the view and the deep join settled, and takes `now`.
   * ⛔ ONE PER SYMBOL, NOT PER KEYSTROKE: the same key asked again (every key of `CRBG` after `CRB` made it the top
   * name) is the prepare already running or done (`typedDaily`, per timeframe); a NEW name aborts the older one's
   * (latest-only: its signal reaches the requests it alone made; a fetch another caller joined is only detached,
   * network.js). Text no authority calls a ticker asks nothing (_typedIsTicker, the typed warm's own rule). A done
   * prepare stands for TYPED_REASK_MS, then the same name is prepared again.
   */
  const typedDaily = new Map()    // tf -> { key, ctl, p, doneAt }
  function prepareTypedDaily(sym, tf, { cover = 0, showExtended, originGate = null } = {}) {
    const t = String(tf)
    if (!['D', 'W', 'M'].includes(t) || !sym || !_isSym(String(sym))) return null
    const T = String(sym).trim().toUpperCase()
    const key = keyFor(T, t, { showExtended })
    if (!key) return null
    const slot = typedDaily.get(t)
    // (2026-12-11) ...the same prepare, unless it waits on ANOTHER text's origin gate (`originGate`, warmTypedSymbol)
    const sameGate = slot && (slot.passed || slot.gate === originGate)
    if (slot && slot.key === key && sameGate && (slot.doneAt == null || steady() - slot.doneAt < TYPED_REASK_MS)) return slot.p
    if (slot && slot.doneAt == null) slot.ctl.abort()
    const ctl = new AbortController()
    const mine = { key, ctl, p: null, doneAt: null, gate: originGate, passed: !originGate }
    typedDaily.set(t, mine)
    const gone = () => typedDaily.get(t) !== mine
    mine.p = (async () => {
      if (!(await _typedIsTicker(T, gone))) return gone() ? 'superseded' : 'unknown'
      if (gone()) return 'superseded'
      if (originGate) {
        const ok = await originGate
        if (gone()) return 'superseded'
        // the text moved on: nothing was asked, and the slot is free for the next text's prepare
        if (ok !== true) { typedDaily.delete(t); return 'held' }
        mine.passed = true
      }
      return await _prepareDailyForDisplay(T, t, { signal: ctl.signal, showExtended, cover, typedAhead: true })
    })().catch(() => 'error').finally(() => { mine.doneAt = steady() })
    return mine.p
  }

  /** D/W/M: is the deep sealed history still due for the chart `sym` / `tf` would show? The handoff
   *  then prepares instead of painting a held shallow set at once (see prepareDailyForDisplay). */
  /** (2026-11-28) Is the key's whole history here, proved (store historyComplete: a sealed deep join, or a lake load that
   *  took every older piece)? Keyed as heldRows keys it (a custom timeframe: its native base key). */
  /** (2026-12-10) The rows held for (sym, tf), ONLY where their silence means something: the server answered the key on this
   *  page, and nothing says a row may be missing or late (an error, a window still filling, a tail behind, a hole, a deep
   *  history due or failed, a re-read owed). Null otherwise. What a chart may say "did not trade then" from.
   *  ⛔ (2026-12-28, the date sweep of 2026-12-23: BNR, SMA, JCAP, RUN from the lake, SIXD, HF, CHNL from held rows, each before its final
   *  listing, all silent) A WINDOW AT A PAST DATE IS NOT JUDGED BY TODAY'S CLOCK. Its status asks whether the newest row is the
   *  newest there is NOW; only the server's own answer says "verified", so a window from the lake or from held rows read
   *  UPDATING for good and the note never showed. For a window that ends two days ago or earlier the clock's part of the status
   *  is not asked; what else makes a copy UPDATING (a closed bar it was painted without, rows the answer lacked) still is.
   *  ⛔ ONLY FOR A CALLER THAT ASKS (`pastWindow`; review of build 2): the date note, which paints nothing. Rail: anchorHistory.test. */
  function settledRows(sym, tf, { showExtended, viewWindow = null, pastWindow = false } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const s = key ? S().peek(key) : null
    if (!s?.restSeen || s.error || s.needsFull || s.pendingHistoryRev != null || s.localHoleFrom != null || s.liveGapFrom != null) return null
    const past = pastWindow === true && Number.isFinite(viewWindow?.to) && viewWindow.to * 1000 < now() - 2 * 86_400_000
    if (past ? s.awaitingClosed != null || s.keptFrom != null : s.status !== STATUS.CURRENT && s.status !== STATUS.CONTEXT) return null
    if (S().network?.filling?.(key) || S().deepPending?.(key) || S().deepUnavailable?.(key)) return null
    return s.bars
  }
  /** (2026-12-30) The days of `sym`, asked for a chart that must know whether it traded at a date while no daily chart is on the page
   *  (StockChart's date note): the server's own answer and the history behind it, as `settledRows` needs them. Nothing where they are held
   *  so already, and one fetch per ticker in DAYS_ASK_AGAIN_MS however many dates are typed, one that failed too. In the shared lane's
   *  places (`grid`: behind a press, never past the lane's limit as a `visible` ask goes). Resolves when that settled; never rejects. */
  const daysAsked = new Map()   // ticker -> { p, at }
  function askDays(sym) {
    const key = keyFor(sym, 'D')
    if (!key || settledRows(sym, 'D')) return Promise.resolve()
    const last = daysAsked.get(key)
    if (last && steady() - last.at < DAYS_ASK_AGAIN_MS) return last.p
    const p = (async () => {
      try {
        await ensure(key, { until: DISPLAYABLE, priority: 'grid', local: false })
        if (S().peek(key)?.bars?.length && S().deepPending?.(key)) S().deepPrime?.(key, { priority: 'grid', want: true })
        await deepJoinedFor(sym, 'D')
      } catch { /* the note stays unsaid */ }
    })()
    daysAsked.delete(key)
    daysAsked.set(key, { p, at: steady() })
    if (daysAsked.size > 200) daysAsked.delete(daysAsked.keys().next().value)
    return p
  }
  /** (2026-12-28) SYNCHRONOUS, D / W / M: does the store hold a copy of (sym, tf) that a DEVICE copy named the symbol's whole
   *  series (persist.deviceWhole: the entry still starts at that copy's first bar)? Then nothing older exists, however few
   *  bars it holds. ⛔ The pack's own proof, never "nothing is due" (deepPending is false after a failed read too). */
  function deviceWhole(sym, tf) {
    const key = keyFor(sym, tf)
    return !!key && S().persist?.deviceWhole?.(key) === true
  }
  function historyComplete(sym, tf, { showExtended } = {}) {
    const key = keyFor(sym, tf, { showExtended })
    return !!key && !!S().historyComplete?.(key)
  }
  /**
   * ⛔ (2026-12-09) DOES THE STORE HOLD THE NAME'S WHOLE SERIES FOR THE VIEW'S KEY, PROVED? The switch paints a copy short of
   * its view at once only on this (useSymbolHandoff paintsWholeNow), and the prepare asks such a copy in full otherwise
   * (`stillShort`). "Nothing more is coming" was read off a lake that was not DUE, and a lake whose load FAILED is not due: a
   * saved 300-row copy topped up by a `since=` delta then painted short as if it were the whole series. Proof is one of:
   *   * the server's full intraday answer STATED the series' oldest row (`series_from`, never inferred from a row count),
   *     and the held rows still reach back to it (reducer `wholeFrom`: saved with the copy, so a thin name reloaded is
   *     proved before any request; a delta keeps it; an entry rebuilt, saved or served shorter proves nothing);
   *   * the lake's join that took every older piece, settled at the depth held (store historyComplete).
   * A delta, a saved, device or lake copy alone proves nothing. Keyed as heldRows keys it (`viewWindow`: a dated view).
   */
  function holdsWholeSeries(sym, tf, { showExtended, viewWindow = null } = {}) {
    return _wholeSeries(keyFor(sym, tf, { showExtended, window: viewWindow }))
  }
  function _wholeSeries(key) {
    if (!key) return false
    try {
      const s = S().peek(key)
      const from = s?.wholeFrom
      return (Number.isFinite(from) && s.bars.length > 0 && s.bars[0].t <= from) || !!S().historyComplete?.(key)
    } catch { return false }
  }
  /** (diagnostics, 2026-12-19: the switch record's `prep`, useSymbolHandoff prepWhy) WHAT THE WHOLE-SERIES PROOF SAID for the
   *  key (holdsWholeSeries), named: 'yes', or 'no(from=<wholeFrom|->,first=<the first row held|->,src=<source>,rth=<0|1>)'
   *  (`rth`: persist.deviceRthWhole, the pack's `rth_whole` name the short-copy count reads). Read by no decision. */
  function wholeSeriesWhy(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return 'no(key)'
    if (_wholeSeries(key)) return 'yes'
    try {
      const s = S().peek(key)
      const first = s?.bars?.length ? s.bars[0].t : null
      const from = Number.isFinite(s?.wholeFrom) ? s.wholeFrom : null
      let rth = false
      try { rth = S().persist?.deviceRthWhole?.(key) === true } catch { rth = false }
      return `no(from=${from ?? '-'},first=${first ?? '-'},src=${s?.source ?? '-'},rth=${rth ? 1 : 0})`
    } catch { return 'no(error)' }
  }

  /** (diagnostics, 2026-12-26, review of #6538 F6) How many rows the first extended answer's band cut took from the key the
   *  chart `sym` / `tf` reads (reducer `extCut`, extBand.js), or 0: the switch record's hold reason names it, so a rig row
   *  can count the first paints that waited for the lake because of the cut. Read by no decision. */
  function extBandCutOf(sym, tf, { showExtended, viewWindow = null } = {}) {
    try {
      const key = keyFor(sym, tf, { showExtended, window: viewWindow })
      return (key && S().peek(key)?.extCut) || 0
    } catch { return 0 }
  }

  /** (2026-12-10) Intraday: neither the server nor the history lake has a row older than the ones held for the chart `sym` /
   *  `tf` shows (store.nothingOlder). Not the proof of a whole series (holdsWholeSeries): the switch reads it only once its
   *  prepare has reported (useSymbolHandoff). */
  function nothingOlder(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return !!key && !!S().nothingOlder?.(key)
  }
  /**
   * ⭐⭐ (2026-12-10, the extended-hours sweep: 4 s freezes on quiet names, FTI, MOH, TAP, SF, TME, SPXC...) IS ONLY THE NEWEST
   * CLOSED BAR OF THE HELD ANSWER UNPROVED? The server proves a name that printed nothing only LIVE_LATE_S (30 s) behind
   * its clock (api/services/bars_live_store proven_through_s), so for 30 s after every bar closes a quiet name's answer
   * reads `unverified` and the copy reads behind the clock (_behindClock). The prepare's contract is to paint it UPDATING
   * once its own ask and the roll hold are spent (_untilClosed); but the switch asked peekDisplayable again, read
   * "behind", and nothing could wake it: no request was due before its 4 s hang guard.
   * True when the server ANSWERED on this page and its proof (`verified_through`) reaches INTO the last minute before the
   * newest bar closed: every bar before that one is proved held or proved empty, and the market's data for that minute has
   * landed (the proof never passes the newest minute the stream delivered for the whole market). ⛔ A proof that stops any
   * earlier (a store that lags, 7-42 s at the open; a stream that broke; none) is false: a bar could land after the
   * paint, for any name. Read by the switch only once its prepare has reported (useSymbolHandoff), never as "current".
   */
  function onlyNewestUnproven(sym, tf, opts = {}) { return newestBarWhy(sym, tf, opts) === null }
  /**
   * The rule of onlyNewestUnproven that refuses (the switch's record: `hold`), or null when it holds:
   *   'unserved'   D / W / M, a dated window     'unanswered'  no server answer on this page
   *   'reread'     a full read of it is due, or it failed
   *   'no-proof'   the server proved nothing     'proof-short' its proof stops a minute or more before the newest bar closed
   *   ⛔ (review of #4554: a name that IS printing would show one bar short, and the bar pop in: the staged paint)
   *   'open'       the newest closed bar is the session's FIRST: a copy ending last session lacks it and the overnight gap
   *                (#2733), and the opening price can rescale the chart
   *   'gap'        the missing bar goes in BEFORE a forming one on screen (a live gap: reducer liveGapStart)
   *   the newest row is the bar just before the missing one, so the name is PRINTING and the store may not have landed the
   *   bar that just closed (_ownGrace's rule; 7-42 s late at the open). Split by how it trades (_tradesEveryBar):
   *   'active'     in every bar: refused, with no time limit, until the bar lands or is proved
   *   'printing'   in some bars: refused less than TAIL_LAG_WINDOW_MS after the roll
   * ⭐ (2026-12-30) 'no-proof', 'proof-short', 'active' and 'printing' are not asked of the bar that closed a moment ago (_justTurned).
   * All are read when they are ASKED, on the copy held then: the same answer whichever path the prepare reported on (a saved,
   * lake or device copy reports before the server's answer lands, with no roll hold spent on that answer).
   */
  function newestBarWhy(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const p = key ? parseKey(key) : null
    if (!p || p.window || !isIntradayTf(p.tf)) return 'unserved'
    const s = S().peek(key)
    if (!_answeredHere(s, key) || !s.bars.length) return 'unanswered'
    if (s.needsFull || s.pendingHistoryRev != null || s.error) return 'reread'
    const roll = _proofRoll(key, p, showExtended)
    const rollMs = roll.ms
    const newest = _startOf(Math.floor(rollMs / 1000) - 1, p)
    if (!Number.isFinite(newest)) return 'no-proof'
    // ⭐⭐ (2026-12-13, the extended-hours sweep on a Saturday: ADBE and PENN 1m, AEHR 5m froze 4 s, each held 'no-proof' /
    // 'proof-short' with the server's answer in ~50 ms) A CLOSED SESSION'S ANSWER ASKED AFTER IT CLOSED IS PROOF ENOUGH. Once the
    // view's session is over (`roll.out`) and this page's answer came CLOSED_ANSWER_SETTLE_MS or more after its close, no bar of
    // that session is still on its way: the bars it lacks are bars nobody traded. A quiet name's proof can stop short of the
    // close (or be absent) for good, and nothing could wake the switch (recheckBehind asks nothing once the session is over).
    // ⛔ Only then: in a running session, or on an answer from before the close plus the lag, the proof rules stand.
    const at = roll.out ? (S().network?.lastAnsweredAt?.(key) ?? null) : null
    const settled = roll.out && at != null && at >= rollMs + CLOSED_ANSWER_SETTLE_MS
    const turned = _justTurned(key, s, showExtended)
    if (!settled && !turned) {
      if (!Number.isFinite(s.verifiedThrough)) return 'no-proof'
      if (s.verifiedThrough * 1000 <= rollMs - 60_000) return 'proof-short'   // (verifiedThrough: unix s; it subsumes `< newest`)
    }
    const opened = _sessionOpenUnix(now(), _viewExt(key, showExtended))
    if (opened != null && newest <= opened) return 'open'
    if (s.liveGapFrom != null || (s.developing && s.developing.t > newest)) return 'gap'
    const tail = Math.max(s.bars[s.bars.length - 1].t, s.developing?.t ?? -Infinity)
    // (a settled closed session: the bar it lacks is not coming, however the name trades)
    if (!settled && !turned && _endOf(tail, p) >= newest) {
      if (_tradesEveryBar(s, p, newest, _viewExt(key, showExtended))) return 'active'
      if (now() - rollMs < TAIL_LAG_WINDOW_MS) return 'printing'
    }
    return null
  }
  /**
   * ⭐ (2026-12-10, the follow-up of #4554) WHEN TO LOOK AGAIN AT A SWITCH HELD ON ITS NEWEST CLOSED BAR: { inMs, ask } or null
   * (nothing can change it before its hang guard). Nothing on the page brings that bar: no stream runs for a name not yet
   * shown, and the device's minute feed lands 7-10 s after a close. So ask the tail again (`ask`: recheckTail; RECHECK_MS
   * after the last answer, RECHECK_MAX of one switch). ⛔ It never shows anything: the switch's own rule decides at each look.
   */
  // ⭐⭐ (2026-12-15, the live sweep's hangs) ...WHILE THE HOLD STANDS, NOT ONLY IN THE FIRST SECONDS AFTER THE CLOSE, AND ON A NULL
  // REASON TOO. TSHA 1m held `behind:active` to its 4 s guard though its answer came in 83 ms: the switch came 10.9 s after the
  // minute closed, past the 4.3 s limit it then had, so nothing asked again. AGYS breadth 5m held `behind:unknown` (a null reason, not in
  // RECHECK_WHY): nothing looked again until the guard. Now every refusal a landing can end, and null (only the newest bar
  // unproved: the proof is due), is asked again RECHECK_MS after the last answer while the session runs; the caller's
  // budget bounds the asks (RECHECK_MAX of one switch, none past its own hang guard: useSymbolHandoff). ...AND THE LOOK
  // COMES AT THE INSTANT A RULE OF THE CLOCK ALONE TURNS (no answer, no frame wakes the switch then): RULE_A_MARGIN_MS after the
  // roll (the push stream's "no trade" rule a, _bucketsBehind) and TAIL_LAG_WINDOW_MS after it ('printing', the server's
  // proof through the roll: _ownGrace), when either is sooner than RECHECK_MS.
  function recheckBehind(sym, tf, { showExtended, viewWindow = null } = {}) {
    const why = newestBarWhy(sym, tf, { showExtended, viewWindow })
    if (why !== null && !RECHECK_WHY.has(why)) return null
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    const roll = _proofRoll(key, parseKey(key), showExtended)
    if (roll.out) return null                                  // (the session is over: no bar is on its way)
    const age = now() - roll.ms
    const turns = [RULE_A_MARGIN_MS, TAIL_LAG_WINDOW_MS].map((t) => t - age).filter((d) => d > 0)
    return { inMs: Math.min(RECHECK_MS, ...turns), ask: true }
  }
  /** One more read of the held switch's tail (`recheckBehind` `ask`), at the switch's rank: only the rows from the server's
   *  newest one on (network `newest`), never a page, never a full re-ask behind it. Never rejects. */
  function recheckTail(sym, tf, { showExtended, viewWindow = null, signal = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    if (!key) return Promise.resolve(null)
    // TERM-033: a failed ask is logged with its cause and resolves null. Its answer is never read (the switch's own rule
    // decides at its next look, and the hang guard stands), so the null only ends the wait: it never says "no newer bar".
    // An ABORT is not a failure (a member switching fast aborts these routinely): null, and nothing logged.
    return Promise.resolve().then(() => S().network?.fetchOnce?.(key, { priority: 'visible', session: session(showExtended), signal, newest: true })).catch((e) => {
      if (e?.name === 'AbortError' || signal?.aborted) return null
      try { console.warn(`[bars] recheckTail ${key}: the tail could not be asked again (${e?.message || 'error'}); the switch keeps its own rule`) } catch { /* diagnostics only */ }
      return null
    })
  }
  /**
   * Does the name trade in EVERY bar: are all the ACTIVE_BARS buckets before `missing` (a bucket's start, unix s) held? Only
   * buckets of the session `missing` is in count, so the overnight gap never makes a busy name look sparse; on an extended
   * view the pre-market, the regular session and the after-hours are three (a busy name's thin pre-market says nothing
   * of it at 09:35). Fewer than ACTIVE_BARS of them so far: not known, so true (the safe side).
   */
  function _tradesEveryBar(s, p, missing, ext) {
    const from = Math.max(...[_sessionOpenUnix(missing * 1000, ext), _sessionOpenUnix(missing * 1000, false), closedSessionCloseUnix(missing, false)]
      .filter((t) => Number.isFinite(t) && t <= missing))
    let i = s.bars.length - 1
    let t = missing
    for (let n = 0; n < ACTIVE_BARS; n++) {
      t = _startOf(t - 1, p)
      if (!(t >= from)) return true
      while (i >= 0 && s.bars[i].t > t) i--
      if (!(i >= 0 && s.bars[i].t === t) && s.developing?.t !== t) return false
    }
    return true
  }
  function deepPending(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return !!key && !!S().deepPending?.(key)
  }
  /** (re-review of #3381, b) D/W/M: the deep history failed, was shed or answered partial for now (store deepUnavailable):
   *  not "nothing more exists". */
  function deepUnavailable(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    return !!key && !!S().deepUnavailable?.(key)
  }

  /** (review of #3093) D/W/M: resolves once the deep sealed history of `sym` / `tf` joined or settled (nothing more is
   *  coming), or after `ms`; true at once when nothing is due. Never rejects. */
  function deepJoinedFor(sym, tf, { showExtended, ms = DEEP_JOIN_WAIT_MS } = {}) {
    const key = keyFor(sym, tf, { showExtended })
    if (!key || !S().deepPending?.(key)) return Promise.resolve(true)
    return Promise.resolve(S().deepJoined?.(key, ms)).then(() => true, () => true)
  }

  /** (#3034) The hang guard's last look: true when a cut D/W/M tail's cover was asked just now (network.coverNow). */
  function coverIfCut(sym, tf, { showExtended, viewWindow = null } = {}) {
    const key = keyFor(sym, tf, { showExtended, window: viewWindow })
    try { return !!key && !!S().coverNow?.(key) } catch { return false }
  }

  // ── the legacy warmers, as store prefetches ────────────────────────────────
  function _many(tickers, tf, priority, opts = {}, showExtended = undefined) {
    for (const sym of tickers) { _defer(keyFor(sym, tf, { showExtended }), priority, opts); tickerMeta(sym) }
  }

  // `viewWindow` (zero-network PR 1.3): the urgent next rows are warmed on the window the group's charts read at the
  // member's date; the rows further out are left to the date's own window warm (chart/useDateWindowWarm)
  function prefetchBars(tickers, tf = 'D', { priority = false, urgent = false, viewWindow = null, owner = URGENT_ANON } = {}) {
    const wOpts = viewWindow && Number.isFinite(viewWindow.to) ? { window: { to: viewWindow.to } } : null
    if (!tickers?.length) return
    const syms = tickers.filter(Boolean)
    tellSymbolWarmers(syms, tf, { priority: priority || urgent })
    const nUrgent = urgent ? Math.min(URGENT_MAX_PER_CALL, syms.length) : 0
    if (urgent) {
      const call = scanTracing() ? ++traceCalls : 0   // the opt-in scan-warm trace (utils/prefetchBars scanTrace)
      // Only the LATEST urgent call stays urgent: rows the member already passed are aborted
      // (a waiting lane request never reaches the network). ⛔ PER TIMEFRAME (2026-11-19): a list
      // linked to a daily AND an hourly chart warms both on every press; aborting every other key
      // made the second call cancel the first timeframe's next rows.
      const keep = new Set(syms.slice(0, nUrgent).map((x) => keyFor(x, tf, wOpts || {})))
      const callTf = parseKey([...keep][0] || '')?.tf
      // (review of #3020) PER KEY FAMILY: a list warms one timeframe's plain AND window rows when charts on the colour read
      // both, and one call must not abort the other's rows
      const callTo = parseKey([...keep][0] || '')?.window?.to ?? null
      for (const [k, e] of [...urgentCtl]) {
        if (!keep.has(k) && parseKey(k)?.tf === callTf && (parseKey(k)?.window?.to ?? null) === callTo) {
          if (_giveUpUrgent(k, e, owner) && call) scanTrace({ ev: 'warm-abort', key: k, by: call })
        }
      }
      for (const sym of syms.slice(0, nUrgent)) {
        const k = keyFor(sym, tf, wOpts || {})
        if (!k) continue
        if (!urgentCtl.has(k)) urgentCtl.set(k, { c: new AbortController(), owners: new Set() })
        const e = urgentCtl.get(k)
        e.owners.add(owner)
        const c = e.c
        const done = () => { if (urgentCtl.get(k) === e) urgentCtl.delete(k) }
        const held = S().peek(k)
        const reask = _reaskNext(k, held)
        if (call) scanTrace({ ev: 'warm', call, key: k, path: reask ? 'reask' : 'warm', reg: _traceCopy(k, held) })
        if (reask) {
          // (a next row whose copy predates the current bucket: asked again, once per bucket, see _reaskNext)
          ensure(k, { until: ASK_AGAIN, priority: 'urgent', signal: c.signal, front: true, local: false, _s0: held, _trace: call }).catch(() => {}).finally(done)
        } else {
          // Legacy: the chart's own URL (no `&warm`), at the head of the queue.
          // ⭐ (2026-12-14) ...then, while the row's view has a session running, the switch's own tail of the copy the warm
          // read (tailAhead): a saved copy the registry did not hold at the press (`_reaskNext` judges held rows only) that
          // the warm's legacy rule let paint one bucket short, or the extended session's pre-market, which `_reaskNext`
          // (regular hours) never asks. Under this row's own signal: the row passed, its tail goes too.
          // ⛔ (B3b) ...claimed in `nextReasked`, the record `_reaskNext` keeps: at most ONE ask per next row per bucket
          // between the two, a FAILED re-ask included (a failure is no answer, so `_answeredThisBucket` cannot see it)
          prefetch([k], { priority: 'urgent', signal: c.signal, front: true, _trace: call })
            .then(() => (c.signal.aborted || wOpts ? false : tailAhead(sym, tf, { priority: 'urgent', signal: c.signal }, nextReasked)))
            .catch(() => {}).finally(done)
        }
        tickerMeta(sym)
      }
    }
    if (!wOpts) _many(syms.slice(nUrgent), tf, 'background', { warm: true, front: !!priority })
  }

  /** (review of #3020, follow-up) Abort the in-flight urgent next rows of ONE key family: `tf` plain, or `tf` at the window
   *  `viewWindow`. A list whose colour stops reading that family (Latest, a date change, a chart leaving the tf) gives
   *  up those rows at once instead of letting at most URGENT_MAX_PER_CALL requests per family run on for nothing.
   *  Returns how many it aborted. ⛔ (review of #3024) Only `owner`'s rows: another list's are its own to give up. */
  function abortUrgentFamily(tf, viewWindow = null, owner = URGENT_ANON) {
    const probe = keyFor('X', tf, viewWindow && Number.isFinite(viewWindow.to) ? { window: { to: viewWindow.to } } : {})
    const pp = probe ? parseKey(probe) : null
    if (!pp) return 0
    const to = pp.window?.to ?? null
    let n = 0
    for (const [k, e] of [...urgentCtl]) {
      const p = parseKey(k)
      if (p?.tf === pp.tf && (p.window?.to ?? null) === to && _giveUpUrgent(k, e, owner)) n++
    }
    return n
  }

  /**
   * ⭐ A NEXT ROW READ BEFORE THE ROLL IS ASKED AGAIN AFTER IT (live session 2026-11-24). The urgent next-row warm answers a
   * row ~5 s before the member reaches it, and its answer cools the row for a bucket; a press right after a minute roll then
   * found that copy one closed bar short (_bucketsBehind) and waited for its own ask. Here the next rows whose copy is
   * behind the clock and whose last answer predates the current bucket are asked again: ONCE per row per bucket (a re-ask
   * the server answered still behind is the server's lag, left to the switch's own ask), intraday, in the session.
   */
  function _reaskNext(k, s) {
    if (!s?.bars?.length || preparing.get(k) || !inSession()) return false
    const p = parseKey(k)
    if (!p || !isIntradayTf(p.tf) || _bucketsBehind(k, s) < 1) return false
    if (nextReasked.get(k) === _bucketMark(p)) return false
    const a = asked.get(k)
    if (a && !a.answered) return false                           // its ask is in flight
    if (a?.answered && now() - (steady() - a.at) >= _rollMs(p)) return false          // already answered in this bucket (its answer's age, on the clock)
    return _claimBucket(nextReasked, k, p)
  }
  /** The current bucket of `p`'s chart, as a once-per-bucket record holds it (its last second, unix s). */
  function _bucketMark(p) { return _endOf(Math.floor(now() / 1000), p) - 1 }
  /** Claim `key`'s ONE ask of the current bucket in `once` (nextReasked): false when an ask was already made in this
   *  bucket (whatever came of it: still behind, or FAILED), else it is recorded and true. The ONE place the record is
   *  written: `_reaskNext` and the next-row lane's `tailAhead` both claim through it. */
  function _claimBucket(once, key, p) {
    const b = _bucketMark(p)
    if (once.get(key) === b) return false
    once.delete(key)
    once.set(key, b)
    if (once.size > COOLDOWN_MAX_KEYS) once.delete(once.keys().next().value)
    return true
  }

  function prefetchBar(sym, tf = 'D') {
    if (!sym) return
    tellSymbolWarmers([sym], tf, { priority: true })
    _many([sym], tf, 'background', { warm: true })
  }

  function prefetchBarsToIDB(tickers, tf = 'D', { priority = false, immediate = false, visible = false, showExtended, dwell = false, edge = false, signal, warmers = true, own = false, keep = false } = {}) {
    if (!tickers?.length) return
    // (review of #2996, F1b) `warmers: false` (the chart's timeframe dwell): no companion warmer is told, so no server
    // indicator-column batch goes to the origin per timeframe on every rest, never aborted on leave
    if (warmers) tellSymbolWarmers(tickers.filter(Boolean), tf, { priority, visible })
    if (edge && !immediate) { _warmFromEdge(tickers.filter(Boolean), tf, showExtended, { network: edge === true, tail: edge === 'tail', signal, own, keep }); return }
    _many(tickers.filter(Boolean), tf, immediate ? 'urgent' : (visible ? 'grid' : 'background'), { warm: true, front: !!priority, dwell }, showExtended)
  }

  /**
   * ⭐⭐ (2026-11-28, zero-network plan 1.7) A LIST'S NEIGHBOUR ROWS, FROM THE DEVICE AND THE EDGE, NEVER THE ORIGIN.
   * The scan lists (watchlist, screener focus, theme tracker) warmed the ±6 rows around the selection with a background
   * `&warm=1` /api/bars ask on EVERY press: an origin request the edge cannot share (the tail cache refuses `warm=1`), ~2
   * origin requests a second per scanning member, ~200/s at 500 members (plan section C, "today's risk"). With `edge`
   * (`prefetchBarsToIDB(rows, tf, { priority: true, edge: true })`) each row is instead
   *   * read from the DEVICE into memory (_hydrate: IndexedDB / the device seed),
   *   * D/W/M: its deep sealed history from the EDGE (network.deepPrime, /api/bars-history, one request per key, joined
   *     by the flip's own tail),
   *   * intraday: the lake's index and newest pieces from the EDGE (primeLake),
   * and NOTHING goes to /api/bars. The rows the member reaches next keep their tail ahead of the press as before (the
   * list's urgent next-row warm, prefetchBars `urgent`: the chart's own URL, which the edge's tail cache shares across
   * members), so a flip still finds the row current; the press is what asks the origin. Not for `immediate` (the switch's
   * own ask). A key already held current and whole is left alone.
   */
  // (lane C, #2996 F1) `signal`: aborted when the member leaves the symbol (the chart's dwell), nothing more is asked
  // ⭐ (2026-12-02, cloud rig 46899862966) `own`: the symbol ON SCREEN's other timeframe (the chart's dwell), not a list's
  // row. Its deep history is asked at `urgent`: it never yields to a shown chart's first answer (it IS the shown chart's),
  // it leaves ahead of the neighbour rows' `grid` burst, and a full prime map drops a list's primes before it.
  let ownUrgentOut = 0
  // ⚡ (2026-12-02, cloud rig 46990435020) `keep`: the symbol on screen's INTRADAY lake prime, on the SYMBOL's signal (see
  // prefetchAllTimeframes). key -> the symbol signals whose kept warm of it is queued or running: one per key PER SIGNAL,
  // so a timeframe press that re-runs the dwell while that visit's warm is still out adds nothing (bound: the symbol's
  // intraday bases, <= 4 per chart showing it). ⛔ (review of #3776, F1) keyed by the signal, not the key alone: a warm of an
  // ABORTED visit (A, then B, then A again while A's first warm was held) or of ANOTHER chart on the symbol, which may
  // leave first, never stands in for this one.
  const _keptOut = new Map()
  function _warmFromEdge(tickers, tf, showExtended, { network = true, tail = false, signal = null, own = false, keep = false } = {}) {
    let n = 0
    // (2026-12-04) a LIST's rows (no signal: a chart's own dwell carries one): their lake primes wait for the rest
    const listRows = network && !tail && !signal
    const rested = []
    for (const sym of [...new Set(tickers)]) {
      const k = keyFor(sym, tf, { showExtended })
      const p = k ? parseKey(k) : null
      if (!p || p.window) continue
      const date = !isIntradayTf(p.tf)
      const held = S().peek(k)
      if (held?.restSeen && HANDOFF_PAINTS.includes(held.status) && !_behindClock(k, held)
        && !(date ? S().deepPending?.(k) : S().lakePending?.(k))) continue
      const kept = keep && !!signal && !date && !tail && network
      const rest = listRows && !date
      if (rest) rested.push(k)
      if (kept) {
        const out = _keptOut.get(k)
        if (out?.has(signal)) continue
        if (out) out.add(signal); else _keptOut.set(k, new Set([signal]))
      }
      n++
      Promise.resolve().then(async () => {
        if (signal?.aborted) return
        // (review of #3721, F1) `own` (the shown symbol's own D / W / M, #3709) is NOT a warm: its device read is never
        // held behind a list's, or the W -> 1M press waits on it for up to the hold's bound
        await _hydrate(k, own ? undefined : WARM)                            // the device
        if (signal?.aborted) return                                          // (lane C) the member left meanwhile
        // ('tail': a visible row's page in the chart's own URL, shared by the edge's tail cache; never `&warm=1`)
        if (tail) { if (!(S().peek(k)?.restSeen && HANDOFF_PAINTS.includes(S().peek(k).status))) await prefetch([k], { priority: 'grid', ...(signal ? { signal } : {}) }); return }
        if (!network) return                                                 // ('device': a whole list, the device alone)
        if (date) {                                                          // the edge's history
          if (!S().deepPending?.(k)) return
          // (review of #3709) a shown symbol's OWN history at `urgent`, OWN_URGENT_MAX of them out at a time on the page
          // (one symbol's D, W and M); any more (a board of many symbols dwelling at once) ask at `grid`, still on the
          // symbol's signal: the press that shows one joins it and raises it (network `_raisePrime`). A list's row is a
          // warm: a history this page fetched and could not keep is not asked again (`skipFetched`).
          const urgent = own && ownUrgentOut < OWN_URGENT_MAX
          if (urgent) ownUrgentOut++
          try { await S().deepPrime?.(k, { priority: urgent ? 'urgent' : 'grid', ...(own ? {} : { skipFetched: true }), ...(signal ? { signal } : {}) }) } finally { if (urgent) ownUrgentOut-- }
          return
        }
        if (rest) return                                                     // a list's row: `_primeRested`, below
        // the edge's lake pieces; a kept prime on the symbol's signal (leaving the symbol stops its pieces, and forgets it)
        try { if (kept && signal) S().primeLake?.(k, { signal }); else S().primeLake?.(k) } catch { /* a warm only */ }
      }).catch(() => {}).finally(() => {
        if (!kept) return
        const out = _keptOut.get(k)
        if (out) { out.delete(signal); if (!out.size) _keptOut.delete(k) }
      })
      tickerMeta(sym)
    }
    if (listRows && isIntradayTf(normTf(tf) ?? String(tf))) _primeRested(String(tf), rested)
    return n
  }
  // ⭐⭐ (2026-12-04, production, a watchlist + 5m + 60m board clicked at random 120-320 ms apart: ~1,700-1,950 /api/hist
  // requests in 20 clicks, and the click's own /api/bars at p50 78-92 ms behind them) A LIST'S ROWS PRIME THE LAKE ONLY
  // ONCE THE LIST RESTS. Every press primed the 8 rows around the selection at every linked timeframe, and a prime is
  // the lake's WHOLE depth (historyFeed `prime`: the pieces holding 20,000 bars, 50,000 on 60m: up to 24 pieces a key),
  // downloaded, never aborted, for rows the member was only passing. The primes of a press now wait NEIGHBOR_DEEP_MS
  // (the hold's own rule for "the member rests here": its `deepen` of the next rows waits the same) and the next press
  // of that timeframe drops them unasked; the same rows named again (a list refresh) keep the wait already running.
  // A row's device read, its D/W/M edge history and the next rows' urgent tail are unchanged.
  const _restPrimes = new Map()   // timeframe -> { id, timer }: the primes waiting for the list to rest
  const _restAsked = new Map()    // timeframe -> Map(key -> AbortController): the primes asked, for the rows around the selection
  function _primeRested(fam, rowKeys) {
    const id = rowKeys.join(' ')
    const prev = _restPrimes.get(fam)
    if (prev && prev.id === id) return
    if (prev) clearTimer(prev.timer)
    _restPrimes.delete(fam)
    // (2026-12-10) ...and what the last rest asked for the rows the member has left stops (historyFeed `prime`)
    const out = _restAsked.get(fam) ?? new Map()
    _restAsked.set(fam, out)
    for (const [k, c] of [...out]) if (!rowKeys.includes(k)) { out.delete(k); c.abort() }
    if (!rowKeys.length) return
    const rec = { id, timer: null }
    rec.timer = setTimer(() => {
      if (_restPrimes.get(fam) === rec) _restPrimes.delete(fam)
      for (const k of rowKeys) {
        if (!out.has(k)) out.set(k, new AbortController())
        try { S().primeLake?.(k, { signal: out.get(k).signal }) } catch { /* a warm only */ }
      }
    }, NEIGHBOR_DEEP_MS)
    _restPrimes.set(fam, rec)
  }

  /** The dwell's warm of every timeframe of `sym` (the watchlist, SCAN_DWELL_MS after a press; the chart's own dwell,
   *  ChartWidget): its entries go first once no chart shows `sym` (registry `_evict`). `tfs`: the NATIVE timeframes to
   *  warm (the chart's bar, a custom code already mapped to its base), first ones first; default every native one.
   *  ⭐ (lane C, PR 1.5) the same keys and the same lane as the list's dwell: device -> edge -> origin is each key's own
   *  load path (`_defer`); cancellation and single-flight are the queue's.
   *  ⭐⭐ (review of #2996, F1) `edge`: from the DEVICE and the EDGE only (_warmFromEdge: device copy, the edge's deep
   *  history / lake pieces), never an origin `&warm=1` /api/bars (~7 per 300 ms rest, nothing the edge tail cache can
   *  share); `signal` aborts what has not been asked yet when the member leaves the symbol. */
  // ⛔⛔ (2026-12-02, cloud rig 46899862966: the first W -> 1M press held 0.9 - 3.6 s on "the deep history is due", 8 of 8
  // passes, master and branch) `ownSignal`: THE SYMBOL ON SCREEN'S D / W / M ARE ITS OWN, NOT A LIST'S. The chart's dwell
  // asked them at `grid`, in the same burst as the 12 - 30 neighbour rows a watchlist press warms, on a signal the next
  // timeframe press aborted. With `ownSignal` (the SYMBOL's: aborted when the chart leaves the symbol, never by a
  // timeframe press) the D / W / M keys of an `edge: true` warm are asked at `urgent` (OWN_URGENT_MAX at a time) on that signal (`_warmFromEdge`
  // `own`); every other key, and every caller that passes none, is unchanged.
  // ⚡⚡ (2026-12-02, cloud rig 46990435020: B's first 1h press 920 - 1,522 ms in 4 of 4 runs, a refused flip that fetched
  // and loaded 1h's history inside the press) ...AND ITS INTRADAY HISTORIES TOO (`keep`). They went out on the dwell's
  // signal, which every timeframe press aborts: a walk 5m -> 15m -> 30m -> 1h ~2.4 s apart dropped 1h's lake prime at each
  // press. They ride the symbol's signal now, at the NORMAL lane (a warm device read, the lake prime, never `urgent`, not
  // counted against OWN_URGENT_MAX), one per key at a time (`_keptOut`). A press asks nothing new; leaving the symbol
  // aborts them, their pieces included.
  function prefetchAllTimeframes(sym, { tfs = ALL_TFS, showExtended, edge = false, signal, ownSignal = null } = {}) {
    if (!sym || signal?.aborted) return
    const list = [...new Set((Array.isArray(tfs) && tfs.length ? tfs : ALL_TFS).map(String))]
    // (2026-12-01) `edge: 'tail'`: each timeframe's TAIL page in the chart's own URL (the edge's tail cache shares it), not the lake
    for (const tf of list) {
      const symbols = edge === true && !!ownSignal
      const own = symbols && !isIntradayTf(normTf(tf))
      const keep = symbols && !own
      prefetchBarsToIDB([sym], tf, edge
        ? { edge: edge === 'tail' ? 'tail' : true, showExtended, signal: symbols ? ownSignal : signal, warmers: false, own, keep }
        : { dwell: true, showExtended })
    }
  }

  function prefetchListAllTimeframes(tickers, { tfs = SCAN_WARM_TFS, cap = SCAN_WARM_CAP } = {}) {
    if (!tickers?.length) return
    const list = [...new Set(tickers.filter(Boolean))].slice(0, cap)
    for (const tf of tfs) prefetchBarsToIDB(list, tf)
  }

  /** Multi-Chart grid: every cell × every tf, behind everything else in the lane.
   *  ⛔ (2026-12-10) It asked at `grid`, up to 64 `&warm=1` origin reads in arrival order through the lane's two slots, so
   *  the timeframes of the cell being worked in (useWorkedCellWarm, `grid`) waited behind all of them. */
  function prefetchGridWarm(tickers) {
    if (!tickers?.length) return
    const list = [...new Set(tickers.filter(Boolean))].slice(0, SCAN_WARM_CAP)
    for (const tf of GRID_WARM_TFS) _many(list, tf, 'background', { warm: true })
  }

  /**
   * ⭐ THE ROWS AROUND A LIST'S SELECTION STAY IN THE STORE (2026-11-17). A list warm loads
   * every row at the chart's tf AND daily — ~200 keys for a 100-row list, the registry's whole
   * LRU (`DEFAULT_MAX_KEYS`) — so the rows next to the selection were evicted before the
   * member reached them, and the flip re-read them from IndexedDB (400-900 ms while the warm
   * writes) and lost the race to its own request (flip proof 2026-11-17, 60m UVXY 109 ms, 5m
   * UVXY 100 ms, against ~35 ms for rows still held). A hold PINS its keys (registry refs, never
   * evicted) and hydrates them; `set` swaps the window, `clear` lets them go. One hold per list
   * (two lists on a board never release each other's rows); a dozen keys, a few thousand bars.
   */
  //
  // ⭐ AND THE NEXT ROWS ARRIVE DEEP (2026-11-17, `deep`). A flip painted the next row's first
  // window (~470 bars) in ~30 ms, but its older history came only after the chart had rested
  // DEEP_ARM_MS and asked two 2,000-bar windows in turn: 2,000+ bars at ~470 ms (production
  // flip proof, 60m/15m/5m), where daily paints its whole history in the first frame. So while
  // the member rests on a row, the hold asks the SAME windows the chart would (store scroll-back,
  // PREFETCH_WINDOWS of them, up to HISTORY_PREFETCH_TARGET_BARS) for the rows named in `deep`
  // (the next one or two): the flip then paints them deep. Bounded: only after the selection has
  // rested NEIGHBOR_DEEP_MS (a held key or a fast scan never starts one), one request at a time,
  // at `grid` rank (the chart's own deep windows' rank, behind the visible chart), a new `set`
  // abandons the rest. Intraday, non-replay keys only here; D/W/M below.
  // Off: localStorage 'uct.deepNeighbors' = '0' (or the chart's 'uct.intradayDeepBackfill.enabled'
  // = '0', which turns every intraday deep window off).
  //
  // ⭐ ...AND THE NEXT DAILY ROWS ARRIVE WHOLE TOO (2026-11-19, owner: "only some load instantly, then
  // some take time. Some load 400 candles or so and then load the rest a second later"). D/W/M were
  // left out on the belief that they "come whole from the daily pack", but the pack holds ~300 rows a
  // symbol: every daily flip onto a row not opened before waited for its deep sealed history at the
  // flip (production flip proof, Nasdaq 100 at 0.8 s a row: first frame median 112 ms, and a row whose
  // tail request stalled painted 600 bars at +443 ms and its 11,766 at +659). So once the selection has
  // rested DATE_NEIGHBOR_DEEP_MS, the hold fetches the next rows' deep history the way the daily
  // handoff does (network.deepPrime beside a tail asked for the chart's full depth, joined by the key's
  // history job), one row at a time, at `grid` rank; the flip then paints them whole from memory. The
  // history is one edge-cached request (~50-100 ms), so the rest is shorter than the intraday one.
  // Same switch ('uct.deepNeighbors' = '0').
  //
  // ⭐ ...AND THE ROWS ON EITHER SIDE STAY CURRENT ACROSS A BUCKET BOUNDARY (2026-11-23, `tail`; owner's bar: under 40 ms
  // from the key to pixels). A row's copy is asked once, when it enters the window, and its answer then COOLS for a
  // bucket (cooldownMs: 60 s on 1m): every later warm of it skips it. On a 1m board in a session the server's answer
  // often ends at the last CLOSED minute (no forming row yet), so the copy falls one bucket behind the clock at the next
  // minute boundary, the switch refuses it (peekDisplayable: `_behindClock`), and the press waits for its own `since=`
  // ask (measured: a third to a half of next-row presses at 80-200 ms instead of the key task). So the rows named in
  // `tail` (the next row, the one after, the previous row) are asked again, AT ONCE when the press finds one behind
  // (this `set`, after the paint), and at each bucket boundary of the hold's timeframe while the member rests: only a row
  // that HOLDS ROWS (a server answer, or the copy hydrated from the cache once the registry let that answer go: see
  // keepTailCurrent) and is behind the clock by the switch's own rule, in the background lane (a list warm's), in the
  // regular session only, intraday only. The rule the switch paints by is untouched: the row is simply current
  // when it is asked for (and a tail answer still behind lends no grace: only the switch's own answer does, `_behindClock`).
  // BOUNDED (review of #2619, MEDIUM-2):
  //   * ONLY WHILE THE MEMBER NAVIGATES: the boundary timer runs for TAIL_ACTIVE_MS after the last CHANGE of `selected`
  //     (a key press, a click on a row, and ⭐ since 2026-11-25 the list's FIRST selection: live session 2026-11-24, the
  //     first press of both runs waited 76-97 ms on a next row the list warm had read 60-100 s before; a live re-sort or a
  //     new list of visible rows open nothing). Outside that window: no timer and no ask. The first press after a rest
  //     asks at its own `set`.
  //   * NEVER WHILE HIDDEN: no ask, and the timer is not armed (lib/deskVisibility.isAppVisible); the next `set` arms it.
  //   * NEVER A HERD: each boundary's ask waits a lag drawn per hold per boundary, uniform in TAIL_LAG_MIN_MS to
  //     TAIL_LAG_MAX_MS after the boundary, so a fleet's holds spread their asks over seconds.
  //   * AT MOST TAIL_REASKS_PER_BUCKET asks per row per bucket, the second at least TAIL_REASK_SPACING_MS after the first:
  //     a boundary ask that left a row behind (the server had not stored the closed bucket) is tried once more
  //     TAIL_RETRY_MS later.
  //   * NEVER ONE PER ROW PASSED (re-review of #2619 (B)): each tail ask carries its own abort, and a `set` whose tail no
  //     longer holds the row aborts it (a queued ask never reaches the network; a sent one is cancelled). An aborted ask is
  //     not an answer: no cooldown, no grace, not counted against its row's bucket (asked again when the member comes back),
  //     no error. At most TAIL_MAX_INFLIGHT in flight per hold, a hard cap. While the selection changes faster than
  //     TAIL_SWEEP_MS (a held arrow), `set` asks nothing: the rows around the row the member stops on are asked
  //     TAIL_SWEEP_MS after the last change (the hold's one timer). A row's count is kept for its whole bucket.
  //   `clear` (unmount) and the next `set` cancel the timer; `clear` aborts every tail ask in flight.
  // Budget, per hold (one timeframe of one list): 0 outside the window; inside it 3 rows x 1 ask per bucket when the server
  // holds the closed bucket by the lag (<= 3 a minute on 1m), at most 3 x TAIL_REASKS_PER_BUCKET when it lags; none on D/W/M.
  // Per press: at most the tail's 3 rows (only those behind and not asked twice in the bucket), 0 during a sweep, and at
  // most TAIL_MAX_INFLIGHT in flight. The window opens on a selection change from ANY source while the symbol is in the
  // list (a typed ticker, another list's press or a linked chart's symbol counts: `selectedSym` follows the colour group),
  // and two lists on one colour group that both hold the symbol both open theirs (each bounded as above).
  function createNeighborHold() {
    let held = new Map()   // key → true
    let kept = new Map()   // key → true: the rows ahead pinned against the registry's LRU (`keep`), nearest first
    // this hold in the page's keep budget (NEIGHBOR_KEEP_TOTAL): trims its kept rows to `n`, the farthest released first
    const keeper = {
      trim(n) {
        if (kept.size <= n) return
        const st = S()
        const next = new Map()
        for (const k of kept.keys()) { if (next.size < n) next.set(k, true); else st.registry.release(k) }
        kept = next
      },
    }
    let deepTimer = null
    let dateTimer = null
    let deepGen = 0
    const deepCtl = new Map()   // key -> AbortController: the rows' lake loads, ended when the hold lets the row go (dropDeep)
    let tailTimer = null
    let tail = []          // the keys kept current across a boundary (see above)
    let tailExt = undefined
    let selSeen = false         // a `selected` was given before (the list's first selection opens the window too)
    let lastSel = undefined
    let activeUntil = -Infinity // the boundary timer runs until then (TAIL_ACTIVE_MS after the last selection change)
    let lastChangeAt = -Infinity // the last selection CHANGE (a sweep: changes closer than TAIL_SWEEP_MS)
    const reasked = new Map()   // key → { b: the bucket's start, n: re-asks in it, at: the last one } (this bucket's only)
    const tailCtl = new Map()   // key → the AbortController of its tail ask in flight (at most TAIL_MAX_INFLIGHT)
    const lagged = new Map()    // key → { b: the bucket, n: lag retries in it, due: when the next one is (0: none) }
    let lagTimer = null
    let lagTimerAt = Infinity
    // ⭐ THE ROWS AHEAD ON THE PUSH STREAM (2026-11-25, `live`): the travel-direction next NEIGHBOR_LIVE_ROWS rows ride the
    // bars stream as `ahead` pairs (the store's watchLive: held, push frames only, page cap NEIGHBOR_LIVE_MAX_KEYS), so the
    // first press after a roll finds the row as current as the chart on screen (_bucketsBehind, _pushLiveAtRoll). Only
    // while the member navigates (the selection window), in the session, on a visible page; released when the window ends.
    // (review of #2721) The rows change only with the SELECTION (a press, the first selection): a live re-sort would rebuild
    // the chart's own stream connection for nothing. Every LIVE_RECHECK_MS (and at the window's end) the hold re-checks: a
    // hidden page or the session's end releases them; a row the page cap refused is asked once more.
    const liveOff = new Map()   // key → its release
    const liveRefused = new Map()   // key → asked again already (a refused row is asked once more, at the next re-check)
    let liveTimer = null
    const stopLive = () => { if (liveTimer != null) { clearTimer(liveTimer); liveTimer = null } }
    const releaseLive = (keep = null) => {
      for (const [k, off] of [...liveOff]) if (!keep || !keep.includes(k)) { liveOff.delete(k); try { off() } catch { /* ignore */ } }
      for (const k of [...liveRefused.keys()]) if (!keep || !keep.includes(k)) liveRefused.delete(k)
    }
    const watchRow = (k) => {
      const off = S().watchLive?.(k, { session: session(tailExt) }) ?? null
      if (off && !off.refused) { liveOff.set(k, off); liveRefused.delete(k); return true }
      return false
    }
    function armLive() {
      stopLive()
      if (!liveOff.size && !liveRefused.size) return
      liveTimer = setTimer(() => { liveTimer = null; liveCheck() }, Math.max(0, Math.min(LIVE_RECHECK_MS, activeUntil - steady())))
    }
    function liveCheck() {
      if (!inSession() || !_active() || _hidden()) { releaseLive(); return }
      for (const [k, again] of [...liveRefused]) { if (again || !watchRow(k)) { if (again) liveRefused.delete(k); else liveRefused.set(k, true) } }
      armLive()
    }
    const dropDeep = () => { for (const [k, c] of [...deepCtl]) if (!held.has(k)) { deepCtl.delete(k); c.abort() } }
    // (2026-12-11) THE TRIM OF THE ROWS NOT ABOUT TO BE SHOWN, WITH HYSTERESIS. Every intraday row this hold pins (held or
    // kept) that is not one of its `deep` rows (the first ahead, the first behind, the urgent next: the rows a press lands
    // on) keeps its newest NEIGHBOR_TRIM_VIEWS x the page's widest view (registry.trimView: never one a chart or a hidden
    // layer reads), but only once it has stayed OUT of the deep rows for NEIGHBOR_TRIM_MOVES selection changes (two rows
    // past them, one row a press) AND NEIGHBOR_TRIM_AFTER_MS. Arrowing back and forth at the deep rows' edge re-enters them
    // before either holds, so nothing there is trimmed and deepened again in turn (lake loads, allocation, GC). Still never
    // SHORT of a view: a press onto a trimmed row paints at once, and its deep history joins from the lake left of the view
    // (network.lakePending reads it due again), as for any row the hold did not deepen.
    let trimDeep = new Set()
    const outOfDeep = new Map()   // key -> { since: steady(), moves }: how long, and over how many selection changes, it has been out
    let trimTimer = null
    const stopTrim = () => { if (trimTimer != null) { clearTrimTimer(trimTimer); trimTimer = null } }
    function trimPass(moved = false) {
      stopTrim()
      const st = S()
      const rows = new Set([...held.keys(), ...kept.keys()])
      for (const k of [...outOfDeep.keys()]) if (!rows.has(k) || trimDeep.has(k)) outOfDeep.delete(k)
      let wait = Infinity
      for (const k of rows) {
        if (trimDeep.has(k)) continue
        const p = parseKey(k)
        if (!p || p.window || !isIntradayTf(p.tf)) continue
        let o = outOfDeep.get(k)
        if (!o) { o = { since: steady(), moves: 0 }; outOfDeep.set(k, o) } else if (moved) o.moves++
        if (o.moves < NEIGHBOR_TRIM_MOVES) continue
        const left = NEIGHBOR_TRIM_AFTER_MS - (steady() - o.since)
        if (left > 0) { wait = Math.min(wait, left); continue }
        // (2026-12-11, the paired ABBA) the rows the VIEW draws, never raw rows: `_rawRowsForView`
        const want = NEIGHBOR_TRIM_VIEWS * Math.max(COVER_ROWS, pageViewNeed(p.tf) || 0)
        try { st.registry.trimView?.(k, _rawRowsForView(st.peek(k), k, want)) } catch { /* an optimisation */ }
      }
      if (wait !== Infinity) trimTimer = setTrimTimer(() => { trimTimer = null; trimPass(false) }, wait)
    }
    const stopDeep = () => {
      deepGen++
      if (deepTimer != null) { clearTimer(deepTimer); deepTimer = null }
      if (dateTimer != null) { clearTimer(dateTimer); dateTimer = null }
    }
    const stopTail = () => { if (tailTimer != null) { clearTimer(tailTimer); tailTimer = null } }
    /** Abort the tail asks of the keys `keep` does not hold (all of them when `keep` is null). */
    const abortTail = (keep = null) => {
      for (const [k, c] of [...tailCtl]) if (!keep || !keep.includes(k)) { tailCtl.delete(k); c.abort() }
    }
    const _bucketOfNow = _bucketMark
    /** The boundary that opened the current bucket of `p`'s chart (ms). */
    const _boundaryMs = _rollMs   // (the same roll: the 60m last bar opens at 15:30, not 15:00)
    const stopLag = () => { if (lagTimer != null) { clearTimer(lagTimer); lagTimer = null; lagTimerAt = Infinity } }
    const _hidden = () => { try { return visible() === false } catch { return false } }
    const _active = () => steady() < activeUntil
    /** Ask again each tail row that holds a server answer behind the clock (bounded and spaced per row per bucket).
     *  Returns how many it asked. */
    function keepTailCurrent() {
      if (!tail.some(_tradesNow) || !_active() || _hidden()) return 0
      // a row's count matters for its bucket only: the earlier buckets' go (the map holds this bucket's rows, never fewer)
      for (const [k, r] of [...reasked]) { const p = parseKey(k); if (!p || r.b !== _bucketOfNow(p)) reasked.delete(k) }
      for (const [k, L] of [...lagged]) { const p = parseKey(k); if (!p || L.b !== _bucketOfNow(p)) lagged.delete(k) }
      let asked = 0
      for (const k of tail) {
        if (tailCtl.size >= TAIL_MAX_INFLIGHT) break   // the hard cap
        if (tailCtl.has(k) || !_tradesNow(k)) continue  // its ask is in flight, or nothing new can be there
        const s = S().peek(k)
        // ⭐ A COPY THE REGISTRY LET GO COUNTS TOO (live session 2026-11-23, #2619 at 0f9b5e3769: the tail asked once a press
        // for ~45 s, then never again across three boundaries). The list warm answers a row ~65 s before the member reaches
        // it; in a sustained scan the registry passes its limits (keys / bars: each press adds the row's timeframes and the
        // charts' deep loads) and evicts that idle answer. The row is then hydrated again from mem / IndexedDB when it
        // enters the window: a LOCAL copy, one bucket behind after a boundary, which the switch refuses (`_behindClock`) and
        // the urgent next-row warm takes as painting (its legacy rule allows one pending bucket). Asking only `restSeen`
        // rows left exactly those rows to the press. Any row with rows that the switch would refuse is asked.
        if (!s?.bars?.length || preparing.get(k) || !_behindClock(k, s, tailExt)) continue
        const b = _bucketOfNow(parseKey(k))
        const r = reasked.get(k)
        const n = r && r.b === b ? r.n : 0
        if (n >= TAIL_REASKS_PER_BUCKET) continue
        if (n > 0 && steady() - r.at < TAIL_REASK_SPACING_MS) continue
        const mark = { b, n: n + 1, at: steady() }
        reasked.set(k, mark)
        // aborted (the row left the tail): it was never an ask, so its row may be asked again in this bucket
        askTail(k, s, () => { if (reasked.get(k) === mark) { if (r && r.b === b) reasked.set(k, r); else reasked.delete(k) } })
        asked++
      }
      return asked
    }
    /** One tail ask of `k`: its own abort (`undo` runs if it is aborted); on its landing, the server's write lag is
     *  looked for (lagRetryLater). */
    function askTail(k, s, undo) {
      const c = new AbortController()
      tailCtl.set(k, c)
      ensure(k, { until: ASK_AGAIN, priority: 'background', warm: true, local: false, signal: c.signal, _s0: s, session: session(tailExt) })
        .catch(() => {})
        .then(() => {
          if (tailCtl.get(k) === c) tailCtl.delete(k)
          if (c.signal.aborted) { undo?.(); return }
          lagRetryLater(k)
        })
    }
    /** (review of fb6fed4328, MEDIUM-1) A tail row whose answer just landed exactly ONE bucket behind, inside
     *  TAIL_LAG_WINDOW_MS of the boundary: the server has not stored the closed bucket yet. Ask it again TAIL_LAG_RETRY_MS
     *  after this landing (then twice that), at most TAIL_LAG_RETRIES times in the bucket, on the hold's lag timer: a
     *  press re-arms the boundary timer, never this one, so a scan faster than the lag no longer leaves the row behind
     *  until its own press. */
    function lagRetryLater(k) {
      if (!tail.includes(k) || !_tradesNow(k) || !_active() || _hidden()) return
      if (_bucketsBehind(k, S().peek(k), tailExt) !== 1) return   // current; or more than one behind: not printing
      const p = parseKey(k)
      if (!(now() - _boundaryMs(p) < TAIL_LAG_WINDOW_MS)) return  // past the server's write lag
      const b = _bucketOfNow(p)
      const L = lagged.get(k)
      const n = L && L.b === b ? L.n : 0
      if (n >= TAIL_LAG_RETRIES) return
      lagged.set(k, { b, n, due: steady() + TAIL_LAG_RETRY_MS * 2 ** n })
      armLag()
    }
    function armLag() {
      let due = Infinity
      for (const L of lagged.values()) if (L.due && L.due < due) due = L.due
      if (due === Infinity) { stopLag(); return }
      if (lagTimer != null && lagTimerAt <= due) return
      stopLag()
      lagTimerAt = due
      lagTimer = setTimer(lagFire, Math.max(0, due - steady()))
    }
    function lagFire() {
      lagTimer = null
      lagTimerAt = Infinity
      for (const [k, L] of [...lagged]) {
        if (!L.due || L.due > steady()) continue
        L.due = 0
        if (!tail.includes(k) || !_tradesNow(k) || !_active() || _hidden()) continue
        if (tailCtl.has(k) || tailCtl.size >= TAIL_MAX_INFLIGHT) continue
        const s = S().peek(k)
        if (!s?.bars?.length || preparing.get(k) || !_behindClock(k, s, tailExt)) continue
        L.n++
        askTail(k, s, () => { L.n-- })
      }
      armLag()
    }
    /** One timer per hold: the next bucket boundary of `p`'s chart plus a lag drawn for this hold and boundary (or, `retry`, one
     *  spaced retry inside the bucket after a boundary ask; or, `settle`, TAIL_SWEEP_MS after the last change of a sweep);
     *  armed only in the session, inside the selection window and while the app is visible. It re-arms itself under the
     *  same rules (a settle pass, like a press, is followed by the boundary). */
    function armTail(p, mode = 'boundary') {
      stopTail()
      if (!tail.some(_tradesNow) || !_active() || _hidden()) return
      const lag = TAIL_LAG_MIN_MS + random() * (TAIL_LAG_MAX_MS - TAIL_LAG_MIN_MS)
      const ms = mode === 'retry' ? TAIL_RETRY_MS
        : mode === 'settle' ? TAIL_SWEEP_MS
          : _endOf(Math.floor(now() / 1000), p) * 1000 - now() + lag
      tailTimer = setTimer(() => {
        tailTimer = null
        const n = keepTailCurrent()
        armTail(p, mode === 'boundary' && n > 0 ? 'retry' : 'boundary')
      }, Math.max(0, ms))
    }
    // D/W/M: the deep sealed history of each row, joined before the member gets there.
    async function deepenDates(keys, gen) {
      for (const k of keys) {
        if (gen !== deepGen || !held.has(k)) return
        // (2026-12-30) ...and one the server answered before the last close is asked again, so the press finds the day (`_dayBehind`)
        if (_dayBehind(k, S().peek(k), true)) { await prefetch([k], { priority: 'grid' }); if (gen !== deepGen || !held.has(k)) return }
        await _joinDeepDate(k, { priority: 'grid' })
      }
    }
    // (review of #3710, F2) `waited`: the rows a hidden layer prepares (the first row ahead, the first row behind). Their
    // lake load is asked `awaited`: a background lake join waits for input-quiet (network.lakeSeed, up to 2 s), and this
    // loop is one row at a time, so under arrowing each row's depth came that much later, in turn. Farther rows wait.
    async function deepen(keys, gen, waited = null) {
      for (const k of keys) {
        if (!deepCtl.has(k)) deepCtl.set(k, new AbortController())
        // (2026-12-10) ...and the member moving on ends it (`own`: network.lakeSeed), unless a chart has joined it. `ahead`:
        // no chart waits on a row ahead, so its pieces keep their turn behind one that does (historyLake/lane.js)
        const lakeOpts = { signal: deepCtl.get(k).signal, own: true, ...(waited?.has(k) ? { awaited: true, ahead: true } : {}) }
        // ⭐ (2026-11-28, the zoomed-out tc flip profile: the rows ahead held 1,635-4,201 rows under an 8,799-bar view, and the
        // flip refused 'view-short') AS DEEP AS THE PAGE'S WIDEST VIEW: the chart's own prefetch target, or the rows that
        // view draws (paintLog pageViewNeed) when it is wider, in at most NEIGHBOR_DEEP_MAX_WINDOWS server windows
        const need = pageViewNeed(parseKey(k)?.tf)
        const d0 = S().peek(k)?.depth || 0
        const windows = Math.min(NEIGHBOR_DEEP_MAX_WINDOWS, Math.max(PREFETCH_WINDOWS, Math.ceil(Math.max(0, need - d0) / HISTORY_WINDOW_BARS)))
        for (let i = 0; i < windows; i++) {
          if (gen !== deepGen || !held.has(k)) return
          let s = S().peek(k)
          // A window prepends to a SERVER answer (the urgent warm's), never to a local copy alone.
          if (!s?.restSeen) {
            await prefetch([k], { priority: 'grid' })
            if (gen !== deepGen || !held.has(k)) return
            s = S().peek(k)
          }
          // the chart's own target: deeper where the lake carries the key (historyPrepend)
          const lakeCarries = !!S().lakeCarries?.(k)
          // ⭐ A LOCAL COPY GETS THE LAKE'S DEPTH TOO (2026-11-19). A row that still holds only a saved
          // copy after the warm (it paints as it is, so the warm asked nothing; or the ask was cooling or
          // shed) stopped here, and on 5m the flip onto it waited the whole LAKE_JOIN_WAIT_MS for its lake
          // pieces and then painted ~1,000 bars with the rest ~200 ms later (production flip proof: AEP,
          // IDXX, HONA, every piece from the network). The lake joins a local copy only where its rows
          // prove the held basis (reducer applyLocal), exactly as on the typed and hovered paths.
          if (!s?.restSeen && lakeCarries && s?.bars?.length) {
            await Promise.resolve().then(() => S().lakeSeed?.(k, lakeOpts)).catch(() => false)
            break
          }
          if (!s?.restSeen || !s.bars?.length || s.status === STATUS.UNAVAILABLE || s.depth >= Math.max(prefetchTargetBars(lakeCarries, parseKey(k)?.tf), need)) break
          // ⭐ Where the lake carries it, the WHOLE depth in one load (store.lakeSeed), so the flip paints
          // the row as deep as the chart will ever hold it (2026-11-17: two windows left it at ~13,000 of
          // 20,000, and the chart's own deepening then showed in view). Server windows otherwise.
          if (lakeCarries) {
            const joined = await Promise.resolve().then(() => S().lakeSeed?.(k, lakeOpts)).catch(() => false)
            if (joined || gen !== deepGen || !held.has(k)) break
          }
          const res = await Promise.resolve().then(() => S().scrollBack(k, { priority: 'grid', session: session(tailExt) })).catch(deepWindowFailed)
          // Nothing older, refused at the seam, still filling or failed: this row is done for now
          // (the chart's own loader retries a filling window when the member lands on it).
          if (!res?.ok || !(res.added > 0) || res.filling) break
        }
      }
    }
    return {
      // `viewWindow` (zero-network PR 1.3): the window the group's charts read at the member's date ({to}: chart/viewWindow);
      // every key below is then THAT window's, the one a chart at the date subscribes (chartKeyFor). The tail, live and
      // deepening rows are plain-key work (they skip a window key by their own rules).
      set(syms, tf, { showExtended, deep = null, deepAwaited = null, tail: tailSyms = null, selected = undefined, keep: keepSyms = null, live: liveSyms = null, viewWindow = null } = {}) {
        const kOpts = viewWindow && Number.isFinite(viewWindow.to) ? { showExtended, window: { to: viewWindow.to } } : { showExtended }
        const st = S()
        const want = new Map()
        for (const sym of syms || []) { const k = keyFor(sym, tf, kOpts); if (k) want.set(k, true) }
        for (const k of want.keys()) if (!held.has(k)) { st.registry.acquire(k); _hydrate(k) }
        for (const k of held.keys()) if (!want.has(k)) st.registry.release(k)
        held = want
        // the rows ahead: pinned only (no read, no ask: the list's warm fills them), released once the member is past them;
        // only an entry holding rows (an empty pin would hide the row's copies from the first looks: see NEIGHBOR_KEEP_AHEAD)
        // this hold's share of the page's budget: joining trims the others to the new share at once (the total never
        // passes NEIGHBOR_KEEP_TOTAL), and a `set` with no keep leaves the budget
        if (keepSyms?.length) {
          if (!keepers.has(keeper)) { keepers.add(keeper); const n = _keepShare(); for (const h of keepers) if (h !== keeper) h.trim(n) }
        } else keepers.delete(keeper)
        const share = keepers.has(keeper) ? _keepShare() : 0
        const keepWant = new Map()
        for (const sym of (keepSyms || []).slice(0, share)) {
          const k = keyFor(sym, tf, kOpts)
          if (!k || keepWant.has(k)) continue
          if (kept.has(k)) keepWant.set(k, true)
          else if (_holdsRows(st.peek(k))) { st.registry.acquire(k); keepWant.set(k, true) }
        }
        for (const k of kept.keys()) if (!keepWant.has(k)) st.registry.release(k)
        kept = keepWant
        stopDeep()
        dropDeep()
        // the selection window (TAIL_ACTIVE_MS): opened by the member's first selection and by every CHANGE of it, never by
        // any other `set` (a live re-sort keeps the same selection)
        let sweeping = false
        let selChanged = false
        if (selected !== undefined) {
          if (!selSeen || selected !== lastSel) {
            selChanged = true
            activeUntil = steady() + TAIL_ACTIVE_MS
            sweeping = steady() - lastChangeAt < TAIL_SWEEP_MS   // a held arrow: the tail waits for the row it stops on
            lastChangeAt = steady()
          }
          selSeen = true
          lastSel = selected
        }
        // ⭐ (2026-12-11, the heap rig, 126 switches on a 4-chart board: the registry held ~1.2M bars, ALL pinned, 687k of them
        // this hold's rows and 196k its kept rows: the rows the member had arrowed past stayed in the window as deep as their
        // chart had made them) A ROW NOT ABOUT TO BE SHOWN KEEPS ITS VIEW, NOT ITS DEPTH: see `trimPass`.
        trimDeep = new Set()
        for (const sym of deep || []) { const k = keyFor(sym, tf, kOpts); if (k) trimDeep.add(k) }
        trimPass(selected === undefined || selChanged)
        // the rows kept current across a boundary (intraday, held by this hold): asked now if behind, then at each boundary
        tail = []
        tailExt = showExtended
        for (const sym of tailSyms || []) {
          const k = keyFor(sym, tf, kOpts)
          const p = k ? parseKey(k) : null
          if (p && !p.window && isIntradayTf(p.tf) && want.has(k) && !tail.includes(k)) tail.push(k)
        }
        abortTail(tail)                                  // a row that left the tail: its ask is no longer wanted
        if (!tail.length) stopTail()
        else if (sweeping) armTail(parseKey(tail[0]), 'settle')
        else { keepTailCurrent(); armTail(parseKey(tail[0])) }
        // the rows ahead on the push stream (see liveOff): chosen again only when the selection changed
        if (selChanged) {
          const liveKeys = []
          for (const sym of liveSyms || []) {
            if (liveKeys.length >= NEIGHBOR_LIVE_ROWS) break
            const k = keyFor(sym, tf, kOpts)
            const p = k ? parseKey(k) : null
            if (p && !p.window && isIntradayTf(p.tf) && want.has(k) && !liveKeys.includes(k)) liveKeys.push(k)
          }
          const liveOk = liveKeys.length > 0 && inSession() && _active() && !_hidden()
          releaseLive(liveOk ? liveKeys : null)
          if (liveOk) for (const k of liveKeys) if (!liveOff.has(k) && !watchRow(k)) liveRefused.set(k, false)
          armLive()
        }
        if (!deep?.length || !deepNeighbors()) return
        const next = []
        const dates = []
        for (const sym of deep) {
          const k = keyFor(sym, tf, kOpts)
          const p = k ? parseKey(k) : null
          if (!p || p.window || !want.has(k) || next.includes(k) || dates.includes(k)) continue
          if (isIntradayTf(p.tf)) next.push(k)
          else if (isDateTf(p.tf)) dates.push(k)
        }
        const gen = deepGen
        if (dates.length) dateTimer = setTimer(() => { dateTimer = null; deepenDates(dates, gen).catch(() => {}) }, DATE_NEIGHBOR_DEEP_MS)
        if (!next.length) return
        const waited = new Set((deepAwaited || []).map((sym) => keyFor(sym, tf, kOpts)).filter(Boolean))
        deepTimer = setTimer(() => { deepTimer = null; deepen(next, gen, waited.size ? waited : null).catch(() => {}) }, NEIGHBOR_DEEP_MS)
      },
      clear() {
        stopTrim()
        outOfDeep.clear()
        stopDeep()
        stopTail()
        stopLag()
        stopLive()
        releaseLive()
        liveRefused.clear()
        lagged.clear()
        abortTail()
        tail = []
        const st = S()
        for (const k of held.keys()) st.registry.release(k)
        held = new Map()
        dropDeep()
        for (const k of kept.keys()) st.registry.release(k)
        kept = new Map()
        keepers.delete(keeper)
      },
      keys: () => [...held.keys()],
    }
  }

  /** IDB → store, no network (the legacy IDB → mem promotion). */
  function warmMemFromIDB(tickers, tfs = SCAN_WARM_TFS) {
    if (!tickers?.length) return
    for (const sym of tickers) {
      if (!sym) continue
      for (const tf of tfs) { const k = keyFor(sym, tf); if (k) _hydrate(k, WARM) }
    }
  }

  function prewarmVisibleList(tickers, { chartTf = 'D', memTop = 24, cap = 500 } = {}) {
    if (listPrewarmDisabled()) return
    const list = [...new Set((tickers || []).filter(Boolean))].slice(0, cap)
    if (!list.length) return
    const tf = chartTf || 'D'
    // ⭐ (2026-11-28, zero-network plan 1.7 follow-up, review of #2984) FROM THE DEVICE, NEVER THE ORIGIN: a list opening
    // sent a `&warm=1` /api/bars for up to `cap` (500) rows, an origin ask per row the edge's tail cache cannot share. Now
    // each row is read from the DEVICE only (prefetchBarsToIDB `edge: 'device'`): no /api/bars, and no deep history either
    // (500 primed histories would be ~500 MB of edge reads, and the primes are kept 16 at a time). The rows around the
    // selection get the neighbour warm (device + edge history / lake, `edge: true`) and the next ones their urgent tail, as
    // before; a click on any other row asks its tail through the edge's shared tail cache. The intraday top rows still warm
    // the edge's lake tier (edgeWarmList, below).
    // ...and the rows ON SCREEN (memTop) also ask their page in the chart's own URL (no `&warm=1`), which the edge's tail
    // cache shares across members: a first click on a visible row of a list just opened finds its server answer, as
    // before (prefetch.keepAhead K1), without a per-member origin ask the edge cannot share.
    prefetchBarsToIDB(list.slice(0, memTop), tf, { priority: true, visible: true, edge: 'tail' })
    prefetchBarsToIDB(list.slice(memTop), tf, { priority: true, edge: 'device' })
    if (tf !== 'D') prefetchBarsToIDB(list, 'D', { priority: true, edge: 'device' })
    warmMemFromIDB(list.slice(0, memTop), tf !== 'D' ? [tf, 'D'] : ['D'])
    edgeWarmList(list, { chartTf: tf })
  }

  // ── the EDGE warm of a list's intraday history (2026-11-18) ──
  // Owner's standard: a ticker opened on 1h (any intraday tf), zoomed all the way out, shows its whole
  // history at once. Its pieces load in ~70 ms when this data center's edge already holds them and
  // 300-950 ms when it does not (measured live), so a list a member views on an INTRADAY chart warms
  // the edge for its top rows: HEADs, no bodies (historyFeed.edgeWarm). Bounded (review of #1880):
  //  - only intraday callers (a daily list such as Market Map warms nothing), and only the chart's own
  //    timeframe plus 60m (the deepest), for the first EDGE_WARM_CAP rows;
  //  - a new list REPLACES the queue (the old list is off screen); EDGE_WARM_PAGE_BUDGET keys per page;
  //  - one key at a time, EDGE_WARM_DELAY_MS after the latest list (its own bars go first);
  //  - a hidden tab pauses it; a 401/403 (no entitlement) stops it for the page.
  const edgeQueue = []
  const edgeDone = new Set()
  let edgeRunning = false
  let edgeBlocked = false
  let edgeSpent = 0
  let edgeListAt = 0
  const edgeHidden = () => { try { return typeof document !== 'undefined' && document.visibilityState === 'hidden' } catch { return false } }
  function edgeWarmList(tickers, { chartTf = 'D', cap = EDGE_WARM_CAP } = {}) {
    const st = S()
    const tf0 = String(chartTf)
    if (edgeBlocked || !st?.lakeEdgeWarm || !tickers?.length || !EDGE_WARM_TFS.includes(tf0)) return
    const list = [...new Set(tickers.filter(Boolean))].slice(0, cap)
    const fresh = []
    for (const tf of [...new Set([tf0, '60'])]) {
      for (const sym of list) {
        const k = keyFor(sym, tf)
        if (!k || edgeDone.has(k) || fresh.includes(k)) continue
        let carries = false
        try { carries = !!st.lakeCarries?.(k) } catch { carries = false }
        if (carries) fresh.push(k)
      }
    }
    // the list on screen replaces the one before it; the same list sent again (a retime, a refresh)
    // neither restarts the delay nor reorders the queue
    const same = fresh.length === edgeQueue.length && fresh.every((k, i) => k === edgeQueue[i])
    if (!same) {
      edgeQueue.length = 0
      edgeQueue.push(...fresh)
      edgeListAt = Date.now()
    }
    if (edgeRunning || !fresh.length) return
    edgeRunning = true
    const pause = (ms) => new Promise((r) => setTimeout(r, ms))
    ;(async () => {
      try {
        while (edgeQueue.length && !edgeBlocked && edgeSpent < EDGE_WARM_PAGE_BUDGET) {
          const wait = edgeListAt + EDGE_WARM_DELAY_MS - Date.now()
          if (wait > 0) { await pause(wait); continue }
          if (edgeHidden()) break      // the next list a visible page opens resumes it
          const k = edgeQueue.shift()
          if (edgeDone.has(k)) continue
          edgeDone.add(k); edgeSpent++
          let r = 0
          try { r = await S().lakeEdgeWarm(k) } catch { r = 0 }
          if (r === EDGE_WARM_REFUSED) edgeBlocked = true
        }
      } finally { edgeRunning = false }
    })()
  }

  // ⛔⛔ (2026-12-15, the breadth sweep: WD 5m 1,501 ms, AGYS 5m 2.3 s, MYGN 1m 3.7 s) AN INTRADAY LIST WARM ASKS THE FIRST
  // FRAME, NEVER THE WHOLE DEPTH. The breadth drill warms the rows on screen at its chart's timeframe through here, and this
  // asked `fullBarsFor(tf)` (20,000 bars on 1m, 30,000 on 5m/15m): a 1.4-3.7 s read on bars-api. A click on a row whose
  // warm was still waiting in the lane JOINED it (network `_tail`: one request per key) and raised it to the chart's rank,
  // so the chart's first read WAS that deep read, sent at the press. An intraday key's depth is scroll-back: the chart
  // reads it after its paint (the lake join / the older window), left of the view, as it does after a /charts list warm
  // (prewarmVisibleList asks no depth either). D/W/M keep their deep warm: a daily chart's first paint is its depth.
  function _listWarmDepth(tf) {
    const t = normTf(tf) ?? fetchTf(String(tf))
    return isIntradayTf(t) ? 0 : (fullBarsFor(tf) || 0)
  }
  function prefetchListDeep(tickers, { tfs = DEEP_WARM_TFS, cap = DEEP_WARM_CAP, priority = false } = {}) {
    if (!tickers?.length) return
    const list = [...new Set(tickers.filter(Boolean))].slice(0, cap)
    for (const tf of tfs) {
      const depth = _listWarmDepth(tf)
      for (const sym of list) _defer(keyFor(sym, tf), 'background', { depth, warm: true, front: !!priority })
    }
    for (const sym of list) tickerMeta(sym)
  }

  /** Replay: the windowed (`@to=`) key of each intraday tf for the cutoff date. */
  function prefetchReplayTimeframes(sym, cutoffIso, { bars = 4000 } = {}) {
    if (!sym || !cutoffIso || !/^\d{4}-\d{2}-\d{2}$/.test(String(cutoffIso))) return
    const [y, m, d] = String(cutoffIso).split('-').map(Number)
    const to = Date.UTC(y, m - 1, d, 17) / 1000   // 12:00/13:00 ET: its ET date is the cutoff
    for (const tf of REPLAY_WARM_TFS) _defer(keyFor(sym, tf, { window: { to } }), 'background', { depth: bars, warm: true })
  }

  /** ⭐ (review of #2947, H2: charts at any date) A date the member went to: the WINDOWED (`@to=`) key of `tf` for each
   *  of `syms` (the rows the list names next), the key the chart reads there (chart/viewWindow), as replay's warm does.
   *  Nothing on D/W/M (their charts read the plain key at a date) or without a window. */
  function prefetchViewWindow(syms, tf, viewWindow, { showExtended, bars = 4000 } = {}) {
    if (!viewWindow || !Number.isFinite(viewWindow.to) || !tf) return
    for (const sym of [...new Set((syms || []).filter(Boolean))].slice(0, VIEW_WINDOW_WARM_MAX)) {
      const key = keyFor(sym, tf, { showExtended, window: { to: viewWindow.to } })
      if (key && parseKey(key)?.window) _defer(key, 'background', { depth: bars, warm: true, ...(typeof showExtended === 'boolean' ? { session: session(showExtended) } : {}) })
    }
  }

  function prefetchBarOnIntent(sym, tf = 'D', { delay = 120 } = {}) {
    if (!sym || !tf) return
    const key = keyFor(sym, tf)
    if (!key) return
    const T = intentSym = String(sym).trim().toUpperCase()
    const ms = Math.max(0, Number(delay) || 0)
    // ⭐⭐ (2026-12-16, the live-market sweep of 12-16: 58 of 97 late row clicks were the normal switch, their row's request
    // leaving at the click; the row's hover warm is due 120 ms after the pointer entered, the press came 60 ms after it and
    // the click 70 ms later) A SOONER CALL TAKES OVER A WAIT STILL PENDING: a row PRESSED (Watchlists onRowPress, `delay`
    // 0) runs the warm now, not when the hover's debounce ends. Never twice: the hover's timer is cleared. An equal or
    // later call while one waits changes nothing, as before.
    const pending = intentTimers.get(key)
    if (pending) {
      if (ms >= pending.ms) return
      clearTimer(pending.t)
      intentTimers.delete(key)
    }
    // Held bars need nothing; the companion warmers are still told, after the same debounce
    // (legacy `prefetchBarOnIntent`).
    const held = DISPLAYABLE.includes(S().peek(key)?.status) && !_dayBehind(key, S().peek(key), true)
    const mine = { ms, t: null }
    intentTimers.set(key, mine)
    mine.t = setTimer(() => {
      if (intentTimers.get(key) === mine) intentTimers.delete(key)
      if (intentSym === T) liveAhead(T, tf, { lane: 'hover' })   // (never a row the pointer only crossed)
      tellSymbolWarmers([sym], tf, { priority: true })
      // the pointer rests on the row: its deep history from now too (a no-op off the lake), and its
      // whole depth joins the answer, so the click paints the whole chart at once
      // (2026-12-04) ...where the page's view of this timeframe NEEDS it (`_depthOnly`, the switch's own rule): depth
      // that is only scroll-back is read by the chart the member stays on, never for a row the pointer crossed
      const depthOnly = _depthOnly(key, undefined, pageViewNeed(parseKey(key)?.tf))
      // ⭐ (2026-12-14) ...and, while a session runs, the switch's own tail of a copy behind the clock (tailAhead), once the
      // warm has settled: a held copy (the warm asks nothing for it) or one the warm read and its legacy rule let paint (one
      // bucket short) is asked now, not at the click. Nothing for a copy that paints, off hours, or a D/W/M key.
      // (2026-12-29) ...and the pointer is still on it: a cold row's late answer took the lane back from the row it is on now
      const tailAfter = (w) => { Promise.resolve(w).then(() => { if (intentSym === T) return tailAhead(sym, tf, { lane: 'hover', priority: 'urgent' }) }).catch(() => {}) }
      if (depthOnly) { tailAfter(held ? null : Promise.resolve(prefetch([key], { priority: 'urgent' })).catch(() => {})); return }
      // (2026-12-04) ...and where it does, the pieces that view draws (`_frameBars`, the switch's own bound), not the
      // whole depth: the prime was every piece back to 20,000 bars, pinned for the page, for each row the pointer crossed
      const frame = _frameBars(key, undefined, pageViewNeed(parseKey(key)?.tf))
      try { if (frame > 0) S().primeLake?.(key, { bars: frame, pieces: 1 }); else S().primeLake?.(key) } catch { /* a warm only */ }
      // D/W/M: its deep sealed history joins now too (2026-11-19: a click onto a daily row not opened
      // before waited for it, ~100 ms, or painted the pack's rows first when the tail stalled)
      if (isDateTf(parseKey(key)?.tf) && S().deepPending?.(key)) { _joinDeepDate(key, { priority: 'urgent' }).catch(() => {}); return }
      const warm = Promise.resolve(held ? null : prefetch([key], { priority: 'urgent', need: _linkedNeed(T, key, [tf]) })).catch(() => {})
      warm.then(() => _joinLake(key, null, frame))
      tailAfter(warm)
    }, ms)
    if (!held) tickerMeta(sym)
  }
  // ⭐ TYPED INTRADAY (2026-11-17). The typed warm was D/W/M only, so a member who typed a ticker on a
  // 5m / 60m / 1m chart waited on the chart's own request after Enter (~70-110 ms: a cold first paint
  // measured on production, 40 random stocks) while the same Enter on daily painted from memory. The
  // intraday key of the typed text is now asked when the text settles (SymbolSearch
  // TYPED_INTENT_SETTLE_MS, 140 ms): by Enter it is held and the handoff paints it like a list flip.
  // ⛔ A PREFIX IS NOT A TICKER: the daily pack holds every symbol's daily set, so text with none is a
  // partial word on the way to one and costs nothing (the D path's rule, read from the D key).
  /** ⭐ (2026-11-23, review of #2624 section 2d) THE TYPED TEXT'S SERVER COLUMNS AT EVERY LINKED TIMEFRAME. Enter's
   *  one-render decision needs every linked chart's columns (useSymbolHandoff decisionGateFor), and this warm told the
   *  symbol warmers (the server-columns lane, engine/serverWarm.js) only about the typing chart's timeframe. So at the
   *  moment it has decided the text IS a ticker, it tells them about `alsoTfs` too (the host's linked charts:
   *  ChartPane `typedIntentTfs`): the same call a hovered list row makes for every linked timeframe
   *  (prefetchBarOnIntent), with the same budget (serverWarm: near-first, at most ACTIVE_MAX_NEAR requests at once,
   *  nothing for a timeframe no chart draws server columns at, nothing cached or in flight twice, a struggling server
   *  left alone). Never for a prefix: only where this warm itself tells its own timeframe. */
  function _tellTyped(T, tf, alsoTfs, originGate = null) {
    // (2026-12-11) the companions are origin asks: they wait for the text to hold (`originGate`, below)
    // ⛔ (review of #4848, L1) ...and only while the typed slot that scheduled them is still the live one: a newer warm (an
    // arrow-highlighted row told under its own open gate) supersedes it, and its own tell is the one that goes
    if (originGate) {
      // (a slot that FINISHED, its answer from the cache, has not been superseded: only a newer slot's start counts)
      const gen = typedGen
      Promise.resolve(originGate).then((ok) => { if (ok === true && typedGen === gen) _tellTyped(T, tf, alsoTfs) }, () => {})
      return
    }
    // `typed`: a companion queue drops an earlier typed text's asks (lib/symbolResourceWarm.js, F6)
    tellSymbolWarmers([T], tf, { priority: true, typed: true })
    const own = String(tf)
    const seen = new Set([own, String(fetchTf(own))])
    for (const t of Array.isArray(alsoTfs) ? alsoTfs : []) {
      const k = String(t)
      if (!t || seen.has(k)) continue
      seen.add(k)
      tellSymbolWarmers([T], k, { priority: true, typed: true })
    }
  }

  /** ⭐ (2026-11-26) ...AND THE LINKED CHARTS' KEYS. Enter shows the typed ticker on every chart of the linked group (the
   *  host's `alsoTfs`), and each of those keys that is already held with its lake depth still due had it joined only after
   *  Enter, by that chart's own subscribe: the same rule as the typing chart's held key (above), per linked intraday key.
   *  Starts nothing for a key not held (no entry to join into) or not carried by the lake. */
  // ⛔ (2026-12-10, the extended-hours sweep: 47 of 62 typed switches that waited on the lake waited for up to 50,000 rows of
  // the linked 1h chart, 227 ms against 140) ONLY THE PIECES ITS FRAME DRAWS (`_frameBars` of the charts on the page at that
  // timeframe), here and in `_fetchLinked`: a switch that presses Enter during the load waits for that load (one load per
  // key), and the rest of the depth is scroll-back the shown chart reads once the member stays (network `_payShown`).
  // ⛔ SIZED BY THE CHARTS' OWN TIMEFRAMES (`tfs`), never the key's: a custom one (2h, 4h, 10m) reads its base's key and needs
  // several of its rows a bar (the switch's own count: useSymbolHandoff routeView). Two charts on one key: the larger.
  const _linkedNeed = (T, k, tfs, showExtended = undefined) => Math.max(0, ...tfs.filter((t) => t && keyFor(T, t, { showExtended }) === k)
    .map((t) => baseBarsFor(String(t), pageViewNeed(t))))
  const _linkedFrame = (T, k, tfs, showExtended = undefined) => _frameBars(k, showExtended, _linkedNeed(T, k, tfs, showExtended))
  /** The lake's pieces for that frame, into the browser (the index, then the newest pieces). */
  const _primeFrame = (k, frame, signal) => { try { if (frame > 0) S().primeLake?.(k, { bars: frame, pieces: 1, signal }); else S().primeLake?.(k, { signal }) } catch { /* a warm only */ } }
  function _joinLinked(T, tf, alsoTfs) {
    const own = String(tf)
    const seen = new Set([own, String(fetchTf(own))])
    for (const t of Array.isArray(alsoTfs) ? alsoTfs : []) {
      const k0 = String(t)
      if (!t || seen.has(k0)) continue
      seen.add(k0)
      const k = keyFor(T, t)
      const p = k ? parseKey(k) : null
      if (!p || p.window || !isIntradayTf(p.tf) || !S().peek(k)) continue
      if (S().lakePending?.(k)) _joinLake(k, null, _linkedFrame(T, k, [tf, ...alsoTfs]))
    }
  }

  /** ⭐⭐ (2026-11-27, owner: "close to 30MS for everything always") ...AND THE LINKED CHARTS' KEYS ARE FETCHED, not only
   *  joined when held (`_joinLinked`) or told to the column warmers (`_tellTyped`). Enter shows the typed ticker on every
   *  chart of the linked group; a cold page takes 100-350 ms, so a linked key not asked before Enter cannot paint in the
   *  key's task. Each linked key not already held in a painting state is asked now (its first page, at `visible` rank so
   *  it never queues behind background work), then joined: the lake's depth for intraday, the deep sealed history for
   *  D/W/M. At most LINKED_TYPED_MAX keys; `signal` is the typed warm's own (a newer text aborts it, Enter keeps it). */
  let _linkedCtl = null   // the newest text's linked fetches (B2, review of #2934)
  function _fetchLinked(T, tf, alsoTfs, warmSignal, cover = 0, originGate = null) {
    // ⛔ (review of #2934, B2) EVERY TEXT'S LINKED FETCHES ARE CANCELLED BY THE NEXT TEXT'S. They run under one controller
    // per call, aborted by the next call, and by the typed warm's own signal when it has one. A warm that asked nothing
    // (its key already held) has no signal, and a warm that finished drops its controller, so without this a held
    // suggestion's linked fetches outlived the text: with the 0 ms highlight warm, three highlights in a row left nine
    // requests running. (A fetch another caller joined, the switch's own, is only detached, never aborted: network.js.)
    if (_linkedCtl) _linkedCtl.abort()
    const ctl = new AbortController()
    _linkedCtl = ctl
    if (warmSignal) {
      if (warmSignal.aborted) ctl.abort()
      else warmSignal.addEventListener?.('abort', () => ctl.abort(), { once: true })
    }
    const signal = ctl.signal
    const own = String(tf)
    const seen = new Set([own, String(fetchTf(own))])
    let n = 0
    // ⭐⭐ (2026-11-29, the typed Enter's 300-850 ms on a daily chart linked to intraday ones, profiled) A LINKED KEY THAT IS
    // ALREADY HELD STILL GETS ITS LAKE DEPTH. A held, current linked key was skipped here, so its depth (the lake: ~2,000
    // rows the 30m / 5m chart shows zoomed out) was loaded only after Enter: the pieces were asked 70-120 ms after the
    // key, decoded, joined (21-29 ms a join), and the switch's one-paint hold waited on them. The typing chart's own key
    // and the held keys of an intraday typing chart already joined theirs (_joinLinked); a DAILY typing chart's linked
    // intraday keys did not. Now every linked intraday key whose depth is due is joined while the member types, under the
    // linked fetches' own signal (the next text aborts the load: store.lakeSeed `signal`), at most LINKED_LAKE_MAX keys a
    // text (the byte budget: each load is one key's lake target, lakeTargetBars), its pieces decoded one per task
    // (an unawaited load yields). The join only adds older rows to the typed ticker's keys: nothing a visible chart holds
    // is replaced or evicted (a chart's own keys are pinned while it shows them).
    let lakes = 0
    const joinDepth = (k) => {
      if (lakes >= LINKED_LAKE_MAX || signal.aborted) return
      if (!S().lakePending?.(k)) return
      lakes++
      _joinLake(k, signal, _linkedFrame(T, k, [tf, ...alsoTfs]))
    }
    for (const t of Array.isArray(alsoTfs) ? alsoTfs : []) {
      const k0 = String(t)
      if (!t || seen.has(k0)) continue
      seen.add(k0)
      if (n >= LINKED_TYPED_MAX) break
      const k = keyFor(T, t)
      const p = k ? parseKey(k) : null
      if (!p || p.window || seen.has(k)) continue
      seen.add(k)                                  // (a 1h and a 4h chart read one key: asked once, at the larger frame)
      const held = S().peek(k)
      const date = !isIntradayTf(p.tf)
      const day = _dayBehind(k, held, true)   // (2026-12-30) a daily answered before the last close: its tail again (`prefetch` below)
      if (held?.restSeen && HANDOFF_PAINTS.includes(held.status) && !_behindClock(k, held) && !day) { if (!date) joinDepth(k); continue }
      n++
      Promise.resolve().then(async () => {
        if (signal?.aborted) return
        if (day) { prefetch([k], { priority: 'urgent', signal }).catch(() => {}); return }
        if (date) { _joinDeepDate(k, { priority: 'visible', cover, signal }).catch(() => {}); return }
        _primeFrame(k, _linkedFrame(T, k, [tf, ...alsoTfs]), signal)
        // (2026-12-11) the origin's rows once the text held (`originGate`); the edge's pieces above go at once
        if (originGate && (await originGate) !== true) return
        if (signal?.aborted) return
        const s = await ensure(k, { until: DISPLAYABLE, priority: 'visible', signal, local: false, _s0: S().peek(k) || {}, need: _linkedNeed(T, k, [tf, ...alsoTfs]) })
        if (!signal?.aborted && s?.restSeen && !s.error) joinDepth(k)
      }).catch(() => {})
    }
    return n
  }

  function _warmTypedIntraday(sym, tf, alsoTfs, cover = 0, viewWindow = null, showExtended = undefined, originGate = null) {
    if (!_isSym(String(sym))) return null
    const T = String(sym).trim().toUpperCase()
    // ⭐ (review of #2947, speed follow-up) A CHART AT A DATE WARMS THE WINDOW IT WILL READ: the typed ticker's window
    // ending at the member's date (chart/viewWindow), never the plain key's newest rows (another set of bars)
    // (review of #3004, LOW) on the PANE's session: its ETH can differ from the global (`showExtended`, the chart's own)
    const key = keyFor(T, tf, viewWindow ? { window: viewWindow, showExtended } : {})
    const p = key ? parseKey(key) : null
    if (!p || !isIntradayTf(p.tf) || (p.window && !viewWindow)) return null
    if (p.window) return _warmTypedWindow(T, tf, key, alsoTfs, viewWindow, showExtended, originGate)
    if (typed && typed.key !== key) {
      if (!typed.kept) typed.ctl.abort()
      typed = null
    }
    // A copy behind the clock (_behindClock, above the handoff) is asked again while the member types, so the
    // answer is usually held by Enter.
    const closedBehind = (s) => _behindClock(key, s)
    const held = S().peek(key)
    // ⛔ (2026-12-10) ITS FRAME'S PIECES, as a linked key's (_linkedFrame), never its whole depth: a regular-hours 5m
    // answer draws ~468 of the 600 rows a switch needs, so Enter waited for all 20,000 rows being read for the one piece
    // holding the rest (the two share one load), and that read competed with the linked charts'. The rest of the depth
    // is off the left edge: the shown chart reads it once the member stays (network `_payShown`).
    const ownFrame = _linkedFrame(T, key, [tf, ...(Array.isArray(alsoTfs) ? alsoTfs : [])])
    // the flip paints it as it is; or, behind, it was answered a moment ago (Enter asks for itself: prepareForDisplay)
    // ⭐ ...WITH ITS DEPTH (its whole depth 2026-11-26, its frame's since 2026-12-10; typed vs arrow on a board with a list). A typed LIST member is held this way
    // (the list's warm answered it, ~500-1,100 bars) and nothing joined its lake depth before Enter: the first frame drew
    // the answer's rows and the chart's own subscribe loaded the lake after it (pieces asked +31 ms, the whole chart drawn
    // a second time +85-400 ms), where an arrow onto the next row paints the whole depth at once (the neighbour hold's
    // join). So a held key whose lake depth is still due (store.lakePending: never loaded on this page, or loaded at a
    // smaller depth) has it joined now, the same load the chart's subscribe makes after Enter (store.lakeSeed: the same
    // rows, the same reducer rule), while the member is still typing. No bar request; nothing for a key already whole.
    if (held?.restSeen && HANDOFF_PAINTS.includes(held.status) && (!closedBehind(held) || _justAnswered(key))) {
      if (S().lakePending?.(key)) _joinLake(key, null, ownFrame)
      _joinLinked(T, tf, alsoTfs)
      _fetchLinked(T, tf, alsoTfs, null, cover, originGate)
      return null
    }
    if (typed && typed.key === key) {
      if (typed.passed || typed.gate === originGate) return null
      // (2026-12-11) the same key, waiting on ANOTHER text's origin gate (typed through and back): this text's warm replaces it
      if (!typed.kept) typed.ctl.abort()
      typed = null
    }
    const ctl = new AbortController()
    const mine = { key, ctl, kept: false, gate: originGate, passed: !originGate }
    typed = mine
    typedGen++
    return (async () => {
      // ⛔ NEVER WAIT ON THE CACHE HERE (production 2026-11-17, a profile ingesting the daily pack, its
      // IndexedDB busy): the daily and intraday reads outlasted the member's pause, the warm never
      // left before Enter, and NAGE / RIOT painted 229-237 ms after it. Each read gets
      // INTENT_HYDRATE_RACE_MS; one that has not answered by then does not hold the request up.
      // While the pack ingests it cannot vouch either way, so its read is skipped.
      // The lake's index and newest pieces are fetched NOW, before anything is decided (a prefix's
      // index is a cheap 404): by Enter the pieces are in the browser for the lake paint.
      _primeFrame(key, ownFrame, ctl.signal)
      // ⭐ (2026-11-28, cold-arch 3.3 item 2) A TICKER THE UNIVERSE HOLDS IS ASKED AT ONCE: neither the pack's daily read
      // (up to INTENT_HYDRATE_RACE_MS) nor the lake's index (up to INTENT_LAKE_INDEX_WAIT_MS, ~130 ms cold) is asked to
      // vouch for it. They stay the authorities for text the universe does not hold (an ETF or a name outside it).
      const known = isKnownTicker(T)
      // (2026-12-10) ...and so are its linked charts' keys: their rows do not wait on this chart's cache read below
      if (known === true) _fetchLinked(T, tf, alsoTfs, ctl.signal, cover, originGate)
      if (known !== true && (known === false || !packIngesting())) {
        const d = await _raced(_hydrate(keyFor(T, 'D')), INTENT_HYDRATE_RACE_MS)
        if (typed !== mine) return 'superseded'
        if (d !== undefined && !d?.depth) {
          // The daily pack does not know it. A partial word, or a real ticker the pack lacks
          // (2026-11-17: 4 of 10 never-opened tickers sent nothing before Enter): the lake's index
          // is the second authority.
          const inLake = await _raced(S().lakeHas?.(T) ?? Promise.resolve(false), INTENT_LAKE_INDEX_WAIT_MS)
          if (typed !== mine) return 'superseded'
          if (inLake !== true) return 'unknown'
        }
      }
      const s0 = (await _raced(_hydrate(key), INTENT_HYDRATE_RACE_MS)) ?? S().peek(key)
      if (typed !== mine) return 'superseded'
      _tellTyped(T, tf, alsoTfs, originGate)
      _joinLinked(T, tf, alsoTfs)
      if (known !== true) _fetchLinked(T, tf, alsoTfs, ctl.signal, cover, originGate)
      const behind = closedBehind(s0)
      // ⭐ (2026-11-26, the owner's cold typed Enter) A local copy that paints answers from memory ONLY when it covers the
      // view (COVER_ROWS: the switch then paints it at once and the depth joins behind the view). The device's copy of a
      // never-opened ticker holds ~300 newest 5m rows: it painted no request, the switch then waited for the lake's join
      // after Enter (owner board: 51-110 ms, the newest lake piece landing late), so a short copy is now asked from the
      // server too, here, like a ticker with no copy at all: by Enter its answer covers the view and the switch paints it.
      if (!behind && _localPaints(s0, fetchTf(String(tf))) && _viewRows(s0, key, extOf(undefined)) >= COVER_ROWS) { _joinLake(key, null, ownFrame); return 'cache' }
      // ⭐ (2026-12-12, the 1m typed misses of the 12-11 sweep: 10 of 38 switched the normal way, the typed name not on the
      // layers by Enter) ITS FRAME'S LAKE ROWS JOIN NOW, BEFORE ANY ORIGIN WAIT: an edge read the gate never held, which
      // made them wait for the text to hold and the origin's answer. The rows the view draws are then held while the member
      // still types (the early name and the flip read them: covers), and the join after the answer below finds them done.
      // (review of #4891) under the warm's own signal: a text typed through (a newer text, the gate cancelled) stops its pieces
      if (originGate && typed === mine && S().lakePending?.(key)) _joinLake(key, ctl.signal, ownFrame)
      // ⭐ (2026-12-11, typed-switch requests on live production) THE ORIGIN ONCE THE TEXT HELD (`originGate`, SymbolSearch:
      // TYPED_ORIGIN_HOLD_MS still, or Enter): a prefix typed through gets the device's copy and the edge's pieces only
      if (originGate) {
        const ok = await originGate
        if (typed !== mine) return 'superseded'
        // (review of #4891) the text moved on: what this warm started (its lake frame, its linked charts' asks) stops
        if (ok !== true) { if (!mine.kept) ctl.abort(); return 'held' }
        mine.passed = true
      }
      // a copy behind the clock is asked even when its status says it is satisfied (ASK_AGAIN: no status is)
      // ⭐ (2026-12-14) ...judged again on the entry as it stands once the text held: the switch's tail asked ahead at the
      // exact ticker (tailAhead) has usually landed by now, and an answer that brought the copy to the clock is not asked
      // for a second time (still in flight, this ask joins it: network fetchOnce)
      const cur = S().peek(key)
      const answered = behind && !!cur?.restSeen && DISPLAYABLE.includes(cur.status) && !cur.error && !closedBehind(cur)
      const s = await ensure(key, { until: behind && !answered ? ASK_AGAIN : DISPLAYABLE, priority: 'urgent', signal: ctl.signal, local: false, _s0: (answered ? cur : s0) || {}, need: _linkedNeed(T, key, [tf, ...(Array.isArray(alsoTfs) ? alsoTfs : [])]) })
      if (ctl.signal.aborted && !mine.kept) return false
      // ⭐ AND ITS FRAME'S DEPTH BEFORE ENTER (2026-11-17; the whole of it until 2026-12-10): the handoff paints a held key at once, so a
      // key held with only the answer's ~1,150 bars painted shallow and the depth joined a blink later
      // (production A/B: first frame ~1,100 bars, the lake's depth ~250 ms after). The rows its view
      // draws join it now, while the member is still typing.
      if (typed === mine) _joinLake(key, null, ownFrame)
      // (an intraday answer early in a bucket can be the forming bar alone: still the server's answer)
      return s?.restSeen && !s.error && (s.depth || s.developing) ? 'network' : false
    })().catch(() => false).finally(() => { if (typed === mine) typed = null })
  }

  /** (cold-arch 3.3 item 2) Is typed text that nothing holds a ticker? The search's universe first (lib/tickerUniverse,
   *  synchronous), then the lake's index (raced INTENT_LAKE_INDEX_WAIT_MS). With no universe held and the pack still
   *  ingesting, yes: nothing can vouch either way, so it is asked, as before. A universe that does not hold the text is a
   *  word against it: the lake decides, pack or no pack (a new member's prefixes no longer reach the origin).
   *  `gone()`: a newer text took the typed slot meanwhile. Never rejects. */
  async function _typedIsTicker(T, gone) {
    const known = isKnownTicker(T)
    if (known === true) return true
    if (known === null && packIngesting()) return true
    const inLake = await _raced(Promise.resolve().then(() => S().lakeHas?.(T) ?? false).catch(() => false), INTENT_LAKE_INDEX_WAIT_MS)
    return !gone() && inLake === true
  }

  /** The typed ticker's WINDOW at the member's date (an intraday chart the date box sent to a past date): its lake pieces
   *  primed now, its read asked (the window's lake-first read, network `_windowRead`), the linked intraday timeframes'
   *  windows warmed beside it. Superseded by a newer text like the plain warm. */
  function _warmTypedWindow(T, tf, key, alsoTfs, viewWindow, showExtended, originGate = null) {
    if (typed && typed.key !== key) {
      if (!typed.kept) typed.ctl.abort()
      typed = null
    }
    if (typed && typed.key === key) return null
    const held = S().peek(key)
    if (held?.restSeen && DISPLAYABLE.includes(held.status)) return null
    const ctl = new AbortController()
    const mine = { key, ctl, kept: false }
    typed = mine
    typedGen++
    try { S().primeLake?.(key) } catch { /* a warm only */ }
    const linkedWindows = () => {
      for (const t2 of alsoTfs || []) {
        if (String(t2) === String(tf) || !isIntradayTf(fetchTf(String(t2)))) continue
        try { prefetchViewWindow([T], t2, viewWindow, { showExtended }) } catch { /* a warm only */ }
      }
    }
    if (!originGate) linkedWindows()
    else Promise.resolve(originGate).then((ok) => { if (ok === true && typed === mine) linkedWindows() }, () => {})
    return (async () => {
      // the same vouching as the plain warm (`_typedIsTicker`): a partial word nothing knows asks nothing
      const isTicker = await _typedIsTicker(T, () => typed !== mine)
      if (typed !== mine) return 'superseded'
      if (!isTicker) return 'unknown'
      if (originGate) {
        const ok = await originGate
        if (typed !== mine) return 'superseded'
        if (ok !== true) return 'held'
        mine.passed = true
      }
      const s = await ensure(key, { until: DISPLAYABLE, priority: 'urgent', signal: ctl.signal, local: false, _s0: S().peek(key) || {}, ...(typeof showExtended === 'boolean' ? { session: session(showExtended) } : {}) })
      if (ctl.signal.aborted && !mine.kept) return false
      return s?.restSeen && !s.error && s.depth ? 'network' : false
    })().catch(() => false).finally(() => { if (typed === mine) typed = null })
  }

  /** `originGate` (2026-12-11): a promise of the typed text having HELD (SymbolSearch: TYPED_ORIGIN_HOLD_MS still, or Enter);
   *  true releases the warm's origin asks (the bars, the linked charts' rows, the companions), false (the text moved on)
   *  drops them ('held'). The device's copy and the edge's pieces never wait for it. None: as before. */
  function warmTypedSymbol(sym, tf = 'D', { alsoTfs = null, cover = 0, viewWindow = null, showExtended = undefined, originGate = null } = {}) {
    if (!sym || !tf) return null
    if (!['D', 'W', 'M'].includes(String(tf))) return _warmTypedIntraday(sym, tf, alsoTfs, cover, viewWindow, showExtended, originGate)
    if (!_isSym(String(sym))) return null
    const key = keyFor(String(sym).trim().toUpperCase(), tf)
    if (!key) return null
    if (typed && typed.key !== key) {
      if (!typed.kept) typed.ctl.abort()
      typed = null
    }
    const held = S().peek(key)
    const typedSym = String(sym).trim().toUpperCase()
    if (held?.restSeen && held.status === STATUS.CURRENT && asked.has(key) && steady() - asked.get(key).at < TYPED_REASK_MS) {
      _tellTyped(typedSym, tf, alsoTfs, originGate)   // a known name, bars current: its companions may not be
      _fetchLinked(typedSym, tf, alsoTfs, null, cover, originGate)
      return null
    }
    if (typed && typed.key === key) {
      if (typed.passed || typed.gate === originGate) return null
      // (2026-12-11) the same key, waiting on ANOTHER text's origin gate (typed through and back): this text's warm replaces it
      if (!typed.kept) typed.ctl.abort()
      typed = null
    }
    const ctl = new AbortController()
    const mine = { key, ctl, kept: false, gate: originGate, passed: !originGate }
    typed = mine
    typedGen++
    return (async () => {
      const s0 = await _hydrate(key)
      if (typed !== mine) return 'superseded'
      // Legacy `_typedCachePaints`: the chart's daily paint authority, with the record's savedAt.
      // ⭐ THE WHOLE DEPTH BEFORE ENTER (2026-11-19): a real ticker whose deep history is still due
      // has it fetched now (network.deepPrime) and its tail asked for the chart's depth, so the join
      // lands while the member is still typing and Enter paints the whole chart at once.
      const deep = !!s0?.depth && !!S().deepPending?.(key)
      if (deep) S().deepPrime?.(key, { priority: 'urgent', signal: ctl.signal })   // (the next text aborts it)
      if (s0?.depth) {
        // A held set exists, so the text IS a ticker (a prefix has none, see below).
        _tellTyped(typedSym, tf, alsoTfs, originGate)
        _fetchLinked(typedSym, tf, alsoTfs, ctl.signal, cover, originGate)
        const last = s0.developing ? s0.developing.t : s0.bars[s0.bars.length - 1].t
        // (2026-12-29) ...or the copy the build named the server's whole daily (status.deviceDayProvenOf): the chart paints it
        if (!deep && (deviceDayProvenOf(S().peek(key), now()) || _typedCachePaints(key.split('_')[0], String(tf), unixToDateLabel(last), S().persist.savedAtOf?.(key) ?? null))) return 'cache'
      }
      // ⛔ A PREFIX IS NOT A TICKER: uncached text is asked only when an authority says it is one.
      // ⭐⭐ (2026-11-28, cold-arch 3.3 item 2) ...AND THE UNIVERSE IS THE FIRST AUTHORITY. This line was
      // `if (!s0?.depth && !packIngesting()) return 'unknown'`: with the daily pack held, a never-opened ticker the pack lacks
      // sent NOTHING while it was typed, and its first frame waited on the origin after Enter (production, cold typed D:
      // the request left 27-50 ms after Enter, the first frame 209-315 ms after it). Now: a ticker of the search's universe
      // (lib/tickerUniverse) is asked at once; other text is asked once the lake's index knows the symbol (the intraday
      // warm's second authority: an ETF or a name outside the universe); while the pack ingests nothing can vouch either
      // way, so it is asked, as before.
      // ⭐ ...FROM THE EDGE. A cold key's deep sealed history is due: it is asked NOW (deepPrime, the calendar's `d`, D, W and
      // M alike) at the chart's full depth, so the origin answers only the newest rows of the view's cover (network
      // EDGE_TAIL_BARS) and the history the edge holds brings the rest; the warm reports once they joined, so Enter paints
      // the whole chart from memory. The next text aborts this one (the `typed` slot above): one typed tail at a time.
      let cold = false
      if (!s0?.depth) {
        if (!(await _typedIsTicker(typedSym, () => typed !== mine))) return typed !== mine ? 'superseded' : 'unknown'
        if (typed !== mine) return 'superseded'
        cold = !!S().deepPending?.(key)
        if (cold) S().deepPrime?.(key, { priority: 'urgent', signal: ctl.signal })
        _tellTyped(typedSym, tf, alsoTfs, originGate)
        _fetchLinked(typedSym, tf, alsoTfs, ctl.signal, cover, originGate)
      }
      const depth = deep || cold ? (fullBarsFor(String(tf)) || 0) : 0
      if (originGate) {
        const ok = await originGate
        if (typed !== mine) return 'superseded'
        if (ok !== true) return 'held'
        mine.passed = true
      }
      const s = await ensure(key, { until: DISPLAYABLE, depth, priority: 'urgent', signal: ctl.signal, local: false, cover })
      if (ctl.signal.aborted && !mine.kept) return false
      const answered = !!(s?.restSeen && !s.error && s.depth)
      // (the join of the history asked above lands a moment after the tail: the warm reports the whole chart, bounded)
      if (answered && (deep || cold) && typed === mine && S().deepPending?.(key)) await S().deepJoined?.(key, DEEP_JOIN_WAIT_MS)
      if (ctl.signal.aborted && !mine.kept) return false
      return answered ? 'network' : false
    })().catch(() => false).finally(() => { if (typed === mine) typed = null })
  }

  // ⭐⭐ (2026-11-28, zero-network plan 1.4) THE TYPED CANDIDATE POOL. The typed warm (above) starts when the text IS a
  // ticker or has ONE completion; a member typing a ticker whose prefix several tickers share (C, CR, CRB on the way to
  // CRBG) had nothing in flight until the last key, and Enter ~150 ms later met a cold page still on the wire
  // (production COV typed cells: 226-568 ms). The search now reports, on EVERY keystroke and on a paste, the text's
  // likeliest completions (lib/tickerUniverse rankedCompletions: exact > this member's history > popularity > A-Z), and
  // each of the first CANDIDATE_POOL_K is warmed here FROM THE DEVICE AND THE EDGE ONLY: its device copy is read into memory
  // (_hydrate), D/W/M ask the deep sealed history from the edge (network.deepPrime, /api/bars-history), intraday the
  // lake's index and newest pieces (primeLake, the edge's R2 tier). ⛔ NEVER THE ORIGIN: a candidate sends no /api/bars
  // (cold-arch capacity rule, kept under the owner's ruling: device -> edge -> origin, and only a PRESS, or the typed
  // slot's one tail ahead for the top candidate, asks the origin). So the ticker the member stops on has its deep rows in
  // memory keys before its last one, and its tail (30 rows) is the only thing the typed slot or Enter still asks.
  //   * Each candidate has its OWN AbortController; a list that no longer holds a candidate aborts it (a queued ask never
  //     reaches the network). A request another caller joined (the typed slot's, Enter's) is only detached (network.js
  //     holder counts), so the candidate that becomes the typed text keeps its fetch.
  //   * Nothing for a key already held current and whole.
  //   * At most ONE per candidate: a candidate the list keeps is not asked again.
  //   * The caller (ChartPane) gives the top candidate to the typed slot too, AFTER this call: the pool's entry for it is
  //     what keeps its fetch alive when the typed slot moves to the next text.
  const pool = new Map()   // key -> AbortController (the live candidates' warms)
  //   * ⭐ (2026-11-28, after #2947: charts at any date) AT A DATE an intraday chart reads the WINDOW ending there
  //     (chart/viewWindow, the `@to=` key), never the plain key: the caller passes that window (`viewWindow`; ChartPane:
  //     viewWindowOfMemberDate of the member's date) and each candidate is warmed at THAT key. ⛔ A window key has no edge
  //     copy (the lake carries no `@to=` key, network lakeCarriesKey), so after the device's copy it is asked from the
  //     origin in the shed-able background warm lane, exactly as the date's list warm asks its next rows
  //     (prefetchViewWindow): the pool's one origin ask, at most CANDIDATE_POOL_K, only while a date is set. D/W/M at a
  //     date read the plain key (their deep history covers any date), so a window changes nothing there.
  function warmTypedCandidates(syms, tf = 'D', { viewWindow = null, showExtended } = {}) {   // (review of #2979: no `cover`, the pool asks no tail)
    const to = viewWindow && Number.isFinite(viewWindow.to) && isIntradayTf(normTf(String(tf))) ? viewWindow.to : null
    const keys = []
    for (const s0 of Array.isArray(syms) ? syms : []) {
      if (keys.length >= CANDIDATE_POOL_K) break
      const T = String(s0 || '').trim().toUpperCase()
      if (!_isSym(T)) continue
      // (review of #2979) the PANE's session on both branches: 60m regular hours and extended are two keys (`_60` / `_60e`)
      const k = keyFor(T, tf, { showExtended, window: to != null ? { to } : null })
      const p = k ? parseKey(k) : null
      if (!p || (to != null) !== !!p.window || keys.includes(k)) continue
      keys.push(k)
    }
    for (const [k, c] of [...pool]) if (!keys.includes(k)) { pool.delete(k); c.abort() }
    let n = 0
    for (const k of keys) {
      if (pool.has(k)) continue
      const p = parseKey(k)
      const date = !isIntradayTf(p.tf)
      const held = S().peek(k)
      // (a window is a past date's rows: whole once answered, never behind the clock, no edge depth to join)
      if (held?.restSeen && HANDOFF_PAINTS.includes(held.status)
        && (p.window || (!_behindClock(k, held) && !(date ? S().deepPending?.(k) : S().lakePending?.(k))))) continue
      const ctl = new AbortController()
      pool.set(k, ctl)
      n++
      const signal = ctl.signal
      Promise.resolve().then(async () => {
        if (signal.aborted) return
        await _hydrate(k)                                  // the device's copy, into memory
        if (signal.aborted) return
        if (p.window) {                                    // a date's window: no edge copy, the background warm lane
          const h = S().peek(k)
          // (review of #2979) under the candidate's OWN signal (never the shared _defer batch, which carries none): a list
          // that drops the candidate aborts its window ask, so a ticker typed past never reaches the origin
          if (!(h?.restSeen && HANDOFF_PAINTS.includes(h.status))) await prefetch([k], { priority: 'background', depth: 4000, warm: true, signal })
          return
        }
        if (date) { if (S().deepPending?.(k)) await S().deepPrime?.(k, { priority: 'visible', signal }); return }   // the edge's history
        // the edge's lake pieces its view draws (2026-12-10; as the typed warm's that follows: one prime per key)
        _primeFrame(k, _linkedFrame(String(p.sym), k, [tf], showExtended), signal)
      }).catch(() => {})
    }
    return n
  }

  return {
    keyFor, typedAhead, typedAheadEnd, peek, ensure, prefetch, pinForSwitch, barsNow, peekDisplayable, edgeSettled, peekBars, holdsBars, dailyCopyRefused, dayAnswerBehind, quietDailyPaints, quietSeen, heldRows, prepareForDisplay, nothingOlder, onlyNewestUnproven, newestBarWhy, recheckBehind, recheckTail, prepareErrorWhy, prepareWaitOf, prepareSettledOf, olderWindowEmpty, prepareDailyForDisplay, lakePending, lakeForView, lakeUnavailable, lakeJoined, deepPending, deepUnavailable, deepJoinedFor, coverIfCut, deviceWhole, historyComplete, holdsWholeSeries, wholeSeriesWhy, extBandCutOf, viewDrawsNone, devicePaints, heldPaints, deviceVerdict, deviceWarm, deviceAhead, watch,
    deviceHold, savedHold, askForDisplay, noDataNow, deviceTrailOf,
    tfsAhead,
    prefetchBars, prefetchBar, prefetchBarsToIDB, prefetchAllTimeframes, prefetchListAllTimeframes,
    extCopyIn,
    liveCandle,
    prefetchGridWarm, warmMemFromIDB, prewarmVisibleList, prefetchListDeep, prefetchReplayTimeframes, prefetchViewWindow,
    prefetchBarOnIntent, warmTypedSymbol, warmTypedCandidates, prepareTypedDaily, typedBeside, switchedTo, rowsNear, createNeighborHold, abortUrgentFamily, edgeWarmList,
    releaseRefusedCopy, tailAhead, liveAhead, keepTails, tailWarmed, vouchedBy, byListingDay,
    settledRows, askDays,
    /** @internal */ _stats: () => ({ asked: asked.size, preparing: preparing.size, urgent: urgentCtl.size }),
  }
}

// ── the module facade: the app's one instance, created on first use ─────────
let _default = null
function _f() { if (!_default) _default = createPrefetch(); return _default }
/** Test hook. */
export function _resetPrefetchForTests() { _default = null }

export const peek = (key) => _f().peek(key)
export const ensure = (key, opts) => _f().ensure(key, opts)
export const prefetch = (keys, opts) => _f().prefetch(keys, opts)
export function peekDisplayable(sym, tf, opts = {}) { return _f().peekDisplayable(sym, tf, opts) }
/** Is `key`'s held right edge settled by proof ('closed' | 'live'), or null (ask)? (createPrefetch `edgeSettled`) */
export function edgeSettled(key, opts = {}) { return _f().edgeSettled(key, opts) }
export function peekBars(sym, tf, opts = {}) { return _f().peekBars(sym, tf, opts) }
export function holdsBars(sym, tf, opts = {}) { return _f().holdsBars(sym, tf, opts) }
/** Would the chart refuse to paint the daily copy held for `sym` (a saved copy behind today)? (createPrefetch `dailyCopyRefused`) */
export function dailyCopyRefused(sym, tf) { return _f().dailyCopyRefused(sym, tf) }
/** Is the server's own D / W / M answer held for `sym` from before the last close (createPrefetch `_dayBehind`)? */
export function dayAnswerBehind(sym, tf) { return _f().dayAnswerBehind(sym, tf) }
/** May the daily chart of `sym` be shown from the device's copy with no candle of today? (createPrefetch `quietDailyPaints`) */
export function quietDailyPaints(sym) { return _f().quietDailyPaints(sym) }
/** (diagnostics) the switch record's `quiet` (createPrefetch `quietSeen`) */
export function quietSeen(sym, tf) { return _f().quietSeen(sym, tf) }
/** The switch's wait ran out: show the copy it was refusing (createPrefetch `releaseRefusedCopy`). */
export function releaseRefusedCopy(sym, tf) { return _f().releaseRefusedCopy(sym, tf) }
export function heldRows(sym, tf, opts = {}) { return _f().heldRows(sym, tf, opts) }
export function prepareForDisplay(sym, tf, opts = {}) { return _f().prepareForDisplay(sym, tf, opts) }
/** (diagnostics) why the last prepare of (sym, tf) reported 'error', or null (createPrefetch `prepareErrorWhy`). */
export function prepareErrorWhy(sym, tf, opts = {}) { return _f().prepareErrorWhy(sym, tf, opts) }
/** Did the last intraday prepare of (sym, tf)'s older window come back empty (createPrefetch `olderWindowEmpty`)? */
export function olderWindowEmpty(sym, tf, opts = {}) { return _f().olderWindowEmpty(sym, tf, opts) }
/** (diagnostics) which await the intraday prepare of (sym, tf) sits on now, or null (createPrefetch `prepareWaitOf`). */
export function prepareWaitOf(sym, tf, opts = {}) { return _f().prepareWaitOf(sym, tf, opts) }
/** (diagnostics) what settled the race of the last intraday prepare of (sym, tf): { by, ms, held } or null (createPrefetch `settles`). */
export function prepareSettledOf(sym, tf, opts = {}) { return _f().prepareSettledOf(sym, tf, opts) }
/** (diagnostics) what became of the device copies just offered to the chart's key (createPrefetch `deviceTrailOf`) */
export function deviceTrailOf(sym, tf, opts = {}) { return _f().deviceTrailOf(sym, tf, opts) }
export function lakePending(sym, tf, opts = {}) { return _f().lakePending(sym, tf, opts) }
export function lakeForView(key, opts = {}) { return _f().lakeForView(key, opts) }
export function lakeUnavailable(sym, tf, opts = {}) { return _f().lakeUnavailable(sym, tf, opts) }
export function lakeJoined(sym, tf, opts = {}) { return _f().lakeJoined(sym, tf, opts) }
export function nothingOlder(sym, tf, opts = {}) { return _f().nothingOlder(sym, tf, opts) }
export function onlyNewestUnproven(sym, tf, opts = {}) { return _f().onlyNewestUnproven(sym, tf, opts) }
export function recheckBehind(sym, tf, opts = {}) { return _f().recheckBehind(sym, tf, opts) }
export function recheckTail(sym, tf, opts = {}) { return _f().recheckTail(sym, tf, opts) }
export function newestBarWhy(sym, tf, opts = {}) { return _f().newestBarWhy(sym, tf, opts) }
export function deepPending(sym, tf, opts = {}) { return _f().deepPending(sym, tf, opts) }
export function deepUnavailable(sym, tf, opts = {}) { return _f().deepUnavailable(sym, tf, opts) }
export function coverIfCut(sym, tf, opts = {}) { return _f().coverIfCut(sym, tf, opts) }
export function deepJoinedFor(sym, tf, opts = {}) { return _f().deepJoinedFor(sym, tf, opts) }
export function historyComplete(sym, tf, opts = {}) { return _f().historyComplete(sym, tf, opts) }
/** D / W / M: is the copy held the symbol's whole series, by the device's own mark (createPrefetch `deviceWhole`)? */
export function deviceWhole(sym, tf) { return _f().deviceWhole(sym, tf) }
export function settledRows(sym, tf, opts = {}) { return _f().settledRows(sym, tf, opts) }
export function askDays(sym) { return _f().askDays(sym) }
export function holdsWholeSeries(sym, tf, opts = {}) { return _f().holdsWholeSeries(sym, tf, opts) }
/** (diagnostics, 2026-12-19) What the whole-series proof said for (sym, tf), named (createPrefetch `wholeSeriesWhy`). */
export function wholeSeriesWhy(sym, tf, opts = {}) { return _f().wholeSeriesWhy(sym, tf, opts) }
/** (diagnostics, 2026-12-26) The rows the extended-hours band cut took from (sym, tf)'s key (createPrefetch `extBandCutOf`). */
export function extBandCutOf(sym, tf, opts = {}) { return _f().extBandCutOf(sym, tf, opts) }
/** (2026-12-09) Does a regular-hours view draw nothing of the rows held for (sym, tf)? (createPrefetch `viewDrawsNone`) */
export function viewDrawsNone(sym, tf, opts = {}) { return _f().viewDrawsNone(sym, tf, opts) }
export function devicePaints(sym, tf, opts = {}) { return _f().devicePaints(sym, tf, opts) }
export function deviceVerdict(sym, tf, opts = {}) { return _f().deviceVerdict(sym, tf, opts) }
export function deviceWarm(sym, tf, opts = {}) { return _f().deviceWarm(sym, tf, opts) }
/** (2026-12-17) the typed text's predicted name, read into the device client's cache only (createPrefetch `deviceAhead`) */
export function deviceAhead(sym, tf, opts = {}) { return _f().deviceAhead(sym, tf, opts) }
/** (2026-12-30) the typed text's first completions into the page's memory, and the end of the typing (createPrefetch `typedAhead`) */
export function typedAhead(syms, tfs, opts = {}) { return _f().typedAhead(syms, tfs, opts) }
export function typedAheadEnd(opts = {}) { return _f().typedAheadEnd(opts) }
/** (2026-12-14) the switch's `since=` tail of a copy behind the clock, asked ahead of the switch (createPrefetch `tailAhead`) */
export function tailAhead(sym, tf, opts = {}) { return _f().tailAhead(sym, tf, opts) }
/** (2026-12-30) the other tickers the typed text may be, told right before `tailAhead` of its likeliest one (createPrefetch `liveAhead`) */
export function typedBeside(of, names) { _f().typedBeside(of, names) }
/** (2026-12-31) the charts go to `sym` (useSymbolHandoff): what was asked ahead for other tickers leaves the live stream (createPrefetch `switchedTo`) */
export function switchedTo(sym) { _f().switchedTo(sym) }
/** (2026-12-31) the mouse has come to a list row: its running candles, and those of the rows beside it (createPrefetch `rowsNear`) */
export function rowsNear(sym, names, tfs, opts = {}) { _f().rowsNear(sym, names, tfs, opts) }
/** (2026-12-14) the shown symbol's other intraday timeframes' tails, kept current once per bucket roll (createPrefetch `keepTails`) */
export function keepTails(sym, tfs, opts = {}) { return _f().keepTails(sym, tfs, opts) }
/** (2026-12-14) a tail asked ahead proved the copy current in this bucket (createPrefetch `tailWarmed`): the press paints it */
export function tailWarmed(sym, tf, opts = {}) { return _f().tailWarmed(sym, tf, opts) }
export function vouchedBy(sym, tf, opts = {}) { return _f().vouchedBy(sym, tf, opts) }
export function byListingDay(sym, tf, opts = {}) { return _f().byListingDay(sym, tf, opts) }
export function deviceHold(sym, tf, opts = {}) { return _f().deviceHold(sym, tf, opts) }
export function extCopyIn(sym, tf) { return _f().extCopyIn(sym, tf) }
export function liveCandle(sym, tf, opts = {}) { return _f().liveCandle(sym, tf, opts) }
export function savedHold(sym, tf, opts = {}) { return _f().savedHold(sym, tf, opts) }
export function heldPaints(sym, tf, opts = {}) { return _f().heldPaints(sym, tf, opts) }
export function barsNow() { return _f().barsNow() }
export function pinForSwitch(sym, tf, opts = {}) { return _f().pinForSwitch(sym, tf, opts) }
export function askForDisplay(sym, tf, opts = {}) { return _f().askForDisplay(sym, tf, opts) }
/** Does the chart of (sym, tf) say "no data" now (the server's word, or the build's proof)? (createPrefetch `noDataNow`) */
export function noDataNow(sym, tf, opts = {}) { return _f().noDataNow(sym, tf, opts) }
export function watch(sym, tf, opts = {}, cb) { return _f().watch(sym, tf, opts, cb) }
export function prepareDailyForDisplay(sym, tf, opts = {}) { return _f().prepareDailyForDisplay(sym, tf, opts) }
export function prefetchBars(tickers, tf = 'D', opts = {}) { return _f().prefetchBars(tickers, tf, opts) }
export function prefetchBar(sym, tf = 'D') { return _f().prefetchBar(sym, tf) }
export function prefetchBarsToIDB(tickers, tf = 'D', opts = {}) { return _f().prefetchBarsToIDB(tickers, tf, opts) }
export function prefetchAllTimeframes(sym, opts = {}) { return _f().prefetchAllTimeframes(sym, opts) }
export function prefetchListAllTimeframes(tickers, opts = {}) { return _f().prefetchListAllTimeframes(tickers, opts) }
export function prefetchGridWarm(tickers) { return _f().prefetchGridWarm(tickers) }
export function warmMemFromIDB(tickers, tfs = SCAN_WARM_TFS) { return _f().warmMemFromIDB(tickers, tfs) }
export function prewarmVisibleList(tickers, opts = {}) { return _f().prewarmVisibleList(tickers, opts) }
export function prefetchListDeep(tickers, opts = {}) { return _f().prefetchListDeep(tickers, opts) }
export function prefetchReplayTimeframes(sym, cutoffIso, opts = {}) { return _f().prefetchReplayTimeframes(sym, cutoffIso, opts) }
export function prefetchViewWindow(syms, tf, viewWindow, opts = {}) { return _f().prefetchViewWindow(syms, tf, viewWindow, opts) }
export function prefetchBarOnIntent(sym, tf = 'D', opts = {}) { return _f().prefetchBarOnIntent(sym, tf, opts) }
export function warmTypedSymbol(sym, tf = 'D', opts = {}) { return _f().warmTypedSymbol(sym, tf, opts) }
export function warmTypedCandidates(syms, tf = 'D', opts = {}) { return _f().warmTypedCandidates(syms, tf, opts) }
/** (2026-12-09) the D/W/M prepare for a typed text's top name, ahead of Enter, one per symbol (createPrefetch `prepareTypedDaily`) */
export function prepareTypedDaily(sym, tf = 'D', opts = {}) { return _f().prepareTypedDaily(sym, tf, opts) }
/** (2026-12-30) the mouse is on a chart's timeframe buttons: its ticker's running candles at all of them (createPrefetch `tfsAhead`) */
export function tfsAhead(sym, tfs, opts = {}) { _f().tfsAhead(sym, tfs, opts) }
export function createNeighborHold() { return _f().createNeighborHold() }
export function abortUrgentFamily(tf, viewWindow, owner) { return _f().abortUrgentFamily(tf, viewWindow, owner) }
export function edgeWarmList(tickers, opts = {}) { return _f().edgeWarmList(tickers, opts) }

// ⭐ THE WARMERS' REGISTRY (2026-11-17, utils/barsWarm.js). Under BARSTORE the store's warmers
// stand in for the legacy ones on every list that warms through `barsWarm`, so a list's warm
// lands in the store the flip reads. Registered, not imported by them: an import edge from the
// page chunks split this module out of the chart chunk (first-open bytes, see barsWarm.js).
// The key is barsWarm's STORE_WARMERS_KEY (a test pins the two equal).
export const STORE_WARMERS = Object.freeze({
  prefetchBars, prefetchBar, prefetchBarsToIDB, prefetchAllTimeframes, prefetchListAllTimeframes,
  prefetchGridWarm, warmMemFromIDB, prewarmVisibleList, prefetchListDeep, prefetchReplayTimeframes,
  prefetchBarOnIntent,
  createNeighborHold,   // store only: the legacy caches have no LRU to pin against
  abortUrgentFamily,    // store only: the legacy warm has no key families
  keepTails,            // store only: the legacy caches have no tail to keep
  rowsNear,             // store only: the live stream ahead of a chart is the store's
})
if (BARSTORE && typeof globalThis !== 'undefined') globalThis.__uctStoreWarmers = STORE_WARMERS
/** The warmers in force (utils/barsWarm `warmers()`, which this module stands in for): this module's own. A list keys
 *  what it has warmed on this identity (Watchlists: a warm made through the legacy module before this one registered is
 *  made again through it), so a drop-in import of this module answers it as the door does once registered. */
export function warmers() { return STORE_WARMERS }
