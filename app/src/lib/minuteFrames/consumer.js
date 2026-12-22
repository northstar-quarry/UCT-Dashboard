// app/src/lib/minuteFrames/consumer.js — keeps a device current to the minute for EVERY symbol.
//
// Reads the universe minute frames stream-ingest publishes (api/services/minute_frame_publisher.py)
// through the edge (edge/bars-edge-router/live1m.js), applies them in sequence order to a rollup
// (rollup.js) that feeds a pluggable sink (the device store's append API, later). LAZY: nothing
// on a page's first open imports this module; `index.js` exposes a dynamic-import loader only.
//
// THE PROTOCOL (all GET, same origin, the member's edge cookie):
//   {base}/{YYYY-MM-DD}/head.json   newest seq published, newest seq inside today.bin
//   {base}/{YYYY-MM-DD}/{HHMM}.bin  one minute's frame (seq = minutes since 04:00 ET)
//   {base}/{YYYY-MM-DD}/today.bin   every frame of the day so far (refreshed every few minutes)
//
// IN ORDER, OR A GAP. Frames are applied strictly by seq. Before frame s is applied, every seq
// between the last applied one and s has been asked for; a seq that cannot be had is a GAP and
// the sink hears it (`sink.gap`), as it does for a frame the publisher marked INCOMPLETE (the
// vendor socket was down) and for a frame whose `prevSeq` says frames existed that this device
// never saw. A gap never stops the stream: the device stays current from the next minute, and
// the buckets that span the hole are PARTIAL until the device store repairs them.
//
// CATCH-UP. Opened mid-session, or back after a sleep: more than `maxMinuteFetches` behind, the
// consumer reads today.bin (one request) and replays its frames, then the minute files after it.
// Replaying the day's frames in order is exactly what a device that was live all day did, so
// the two end in the same state (rollup.test.js proves it).
//
// REFUSED IS A GAP, NOT A RETRY. A frame whose CRC holds but that this decoder cannot read (a flag bit it does
// not know, a section it cannot parse: codec FrameError.frame) is the publisher's own bytes, so asking again
// gets the same answer. It is applied as a GAP for its minute ('refused') and the stream goes on; before this a
// refused frame was asked for every 2 s, and in a catch-up the whole day file downloaded again each time.
// A frame that fails its CRC or is cut short (the bytes were damaged on the way) is still asked for again.
//
// THE SERVER'S DAILY ROWS (codec FLAG_DAILY). From the regular open (zero-network PR 3.4; was the close) a frame can carry the server's own day row per
// symbol. A publisher epoch's FIRST such frame carries every row, later ones only the rows that changed, so this
// device holds the server's rows exactly only when it applied that first frame and every frame after it. It
// knows a frame is its epoch's first only when it has every frame published before it: the first frame of a new
// epoch that follows an unbroken chain (a 'not-published' hole lost nothing). A not-received or link-mismatch gap,
// or a refused frame, may have lost rows: no trust until the next epoch's full set. The sink hears each section
// (`daily({ day, seq, minute, full, rows })`, `full`: it is that complete set) and, with every frame, whether its
// rows are now the server's (`frameDone({ ..., dailyOk })`).
//
// POLLS RESPECT VISIBILITY (CLAUDE.md speed rule 6): nothing is fetched while the app is hidden
// (`isVisible`, default lib/deskVisibility.isAppVisible); on becoming visible it catches up.
//
// ⭐ EVERY REQUEST AT LOW PRIORITY (2026-11-23, the live-session read of the device store). The feed shares the page's
// origin, so its requests (head.json, a minute file, and at a mid-session open today.bin, the whole day so far) share the
// connection with the chart's own: a switch's tail and its panes' columns. `priority: 'low'` (FEED_FETCH_PRIORITY) lets
// those go first. Each request keeps its cache mode (head.json `no-store`, the .bin files the default). The edge keys its
// cache on the path alone (edge/bars-edge-router/live1m.js), and a fetch that does not know the option ignores it
// (RequestInit is a dictionary).
//
// ⭐ TAIL ONLY (`tailOnly`, 2026-11-23: the bar store's page-side feed, data/barStore/minuteFeed.js). The device store
// wants the whole day (head.json, today.bin, a backlog of minute files). A reader that only keeps the copies it ALREADY
// holds current wants the newest minute and nothing else, so with `tailOnly` this consumer asks for ONE minute file a
// minute and never for head.json or today.bin (11-19 MB):
//   • the first step, a step after a pause (hidden, outside the caller's window) and a step after a minute it gave up
//     on all start again AT the minute now due. The minutes skipped are a GAP the sink hears when that frame is applied
//     (the same `applyChecked` as above: the format, the chain and the epoch are read by one piece of code);
//   • a minute file that is not there yet is asked again every `retryMs`, at most `tailRetries` times, then given up
//     (the next minute starts a new run).
// Off (the default), nothing here changes: the device store's consumer is the code above, as it was.
//
// ⭐ WHEN TO READ A MINUTE FILE: WHEN THE PUBLISHER SAYS IT IS OUT (2026-12-08, perf/minute-frame-lag). The device store's
// overlay is complete only through the newest minute applied (deviceStore/live.js `through`), and while the regular
// session is open a 5m-60m copy short of the bucket that just ended never paints (barStore/prefetch.deviceRefusalOf):
// every second between a bucket's end and its last minute's frame landing here is a switch that asks the server. The
// publisher builds a frame its grace after the minute (api/services/minute_frame_publisher.py MINUTE_FRAMES_GRACE_S,
// 5 s) and puts it up within a few hundred ms; this consumer used to ask 7 s + up to 3 s of jitter after the minute
// (~8.5 s on average: ~3 s of it waiting for a file that was already there). A head that names the grace
// (`grace_ms`) now sets the read: grace + PUBLISH_MARGIN_MS + up to TIMED_JITTER_MS, and a file not there yet is asked
// again after FIRST_RETRY_MS once, then every `retryMs` as before (a publisher that is down costs no more requests than
// it did). A head without it (an older publisher), or a caller that names `pollDelayMs`, keeps the fixed timing. It
// changes WHEN a frame is read, never what is applied: the same bytes, through the same check.
//
// ⛔⛔ A MINUTE IS NEVER SKIPPED (2026-12-10, market hours: the device copies ran a whole minute late for 5 to 8 minutes at a
// time, half of a 37-minute run, and 35% of the clicks in those minutes missed 60 ms against 11% in the others). Two faults:
//   • how it began: the clock this consumer reads (the worker's, corrected by each page's estimate of the server's time)
//     moves by a fraction of a second, so a read timed for 5.7 s after the minute could find the clock at 5.6: nothing
//     due yet, and the next look was a whole minute away. Now it is when that file IS due, a moment later;
//   • why it lasted: one minute behind, the read goes by head.json, which is published AFTER the minute file (and after
//     today.bin, when that rolls; and the edge keeps it 2 s). At 5.7 s it still named the minute before, which was
//     applied and taken for "current": one behind again, every minute, until a head happened to be early. Now the file due
//     is asked for by name when the head does not name it.
// A file that is not out is asked again up to LATE_TRIES times a minute, further and further apart (it was every 2 s for as
// long as it took); with the publisher stopped, that is one minute of it, then one head.json a minute.
//
// ⭐ A REPAIRED HOLE IS TAKEN (2026-12-09). A gap the PUBLISHER has (`not-published`, `incomplete`,
// `before-first-frame`) used to last the day: today.bin held it too. The publisher now repairs its own holes from the
// vendor's 1m aggregates, strictly, and DECLARES it in head.json (`repaired_at_ms`, and the seq ranges still
// `unproven`; api/services/minute_frame_publisher.py). While this device holds such a gap it reads the head at most
// every `repairCheckMs` (and at every catch-up); when the head names a repair and none of the gap's seqs is unproven
// any more and today.bin reaches past it, it tells the sink (`repaired`): the device store re-syncs through today.bin
// (deviceStore/liveFeed.js), which now holds the repaired minutes, so its overlay is whole again. A head that does not
// name a repair (an older publisher) changes nothing. tailOnly never reads the head, so never takes one.
//
// ⭐ ...AND ITS PATCHES, SYMBOL BY SYMBOL (2026-12-21). The whole repair reads ~12k symbols strictly (~20 minutes at its
// pace), and until it lands every intraday copy of every symbol was refused (12-21: one minute, 10:21 ET, after a
// stream-ingest deploy). The publisher now publishes each batch it proves as a PATCH (members' symbols first): head.json
// lists them (`patches`: [{id, n, minutes}], `patching` while the repair runs), each `patch-<id>-<k>.json` names the
// symbols proven and their vendor rows for the hole's NEVER-PUBLISHED minutes. While this device holds such a gap
// (`not-published`, `before-first-frame`) it reads the head every PATCH_CHECK_MS while `patching`, and for PATCH_EAGER_MS
// after it found such a gap (the repair starts its settle, ~2 minutes, after the hole; else every `repairCheckMs`), and at
// every catch-up, fetches the patches it has not read, and hands each symbol's rows to the rollup
// (`applyProven`), which tells the sink (`proven`): the device store serves THAT symbol again (deviceStore/live.js).
// Never an `incomplete` gap (its frame's partial rows are applied here; only the whole repaired frame replaces them).
// The EARLY file of the hole's minute, applied here before the hole (see below), is handed along (`olds`): a patch row
// replaces its row exactly, and a symbol it gave a bar the patch does not is not taken. A patch that is not there (an
// edge without the route: a 404) PATCH_MISSES_OFF times IN A ROW (a patch read resets the count) and none is asked again
// today. A parsed patch is applied and let go (only a refused one is remembered). tailOnly never reads one. The publisher
// patches a hole of at most PATCH_MINUTES_MAX (3) never-published minutes; a longer one waits for the whole repair, which,
// when declared, still re-syncs through today.bin as before.
//
// ⭐ THE EARLY FILE (2026-12-15, perf/closed-minute-at-boundary). The frame waits the publisher's whole grace (5 s) for the
// LAST symbol's bar, so every symbol's closed minute reached the device ~6-7 s after the boundary (the rig, 12-14/12-15:
// `lastAppliedAt` 5.9-6.8 s after each close), and every switch onto a 1m copy (a 5m-60m one at its bucket's end) in those
// seconds was refused (barStore/prefetch.deviceRefusalOf 'stale') and waited for the server, which serves an active name's
// closed bar 1.4-4.2 s after the close. A head naming `early_ms` (minute_frame_publisher.py: the bars of a minute that
// ARRIVED by then, `<HHMM>.early.bin`) has this consumer read that file once, `early_ms` + PUBLISH_MARGIN_MS (+ jitter)
// after the minute's end, when it holds every frame through the minute before, and apply its records to the rollup exactly
// as the frame's (the same applyMinute, block by block: its own minute's bars, then the late and replace records the frame
// will carry too; the frame then repeats them, or replaces one a correction changed since). It
// tells the sink (`early`), which may hand out THOSE symbols through that minute (deviceStore/live.js). It never claims a
// minute, a gap or the chain: lastSeq / lastMinute move only with the frame, which comes as before. A file not there is not
// asked again that minute; EARLY_MISSES_OFF in a row (an edge or a publisher without it) and it is not asked again until a
// head names it again. A caller's own `pollDelayMs`, tailOnly, and a head without `early_ms`: nothing of this runs.
//
// ⭐ ...ASKED FOR WHEN IT CAN BE OUT, AND AGAIN UNTIL IT IS (2026-12-21, perf/minute-roll-proof). It was asked ONCE, 3.2-3.7 s
// after the minute (`early_ms` + 0.7 s + jitter), and three misses in a row stopped it FOR THE DAY. Measured on production
// 12-21 (R2's own write times of the day's 792 early files): the file is out 2.9 s after the minute at the median (2.7-3.6 s
// for nine in ten, 5.4 s at worst), so the single ask came ~0.5 s after a file that was there and, in a slow patch, before
// one that was not. 11:24-11:29 ET the files were out 4.3-5.0 s after their minutes: a device open then counted three
// misses and asked for no early file again that day (the rig, run v2s-l0b-P3: `early.off` true after three), so every
// closed minute reached it ~7 s after the boundary instead of ~3.5 s, until a reload. Now:
//   • the first ask goes EARLY_MARGIN_MS (+ up to EARLY_JITTER_MS) after the earliest the file can be built: the head's
//     `early_min_ms` (the publisher builds it when the minute's burst of bars is in, from then on:
//     minute_frame_publisher.py THE BURST), else `early_ms`;
//   • a file not there is asked again every EARLY_RETRY_MS (the edge never caches a 404: live1m.js), at most EARLY_TRIES_MAX
//     times a minute, and not once the frame is due within STEP_MIN_MS + a retry (the frame's own read comes then);
//   • a minute whose early file never came counts one miss. EARLY_MISSES_OFF of them in a row and it PAUSES for
//     EARLY_PAUSE_MS, never for the day; the first minute after a pause is asked once, at the old time (`early_ms` +
//     PUBLISH_MARGIN_MS): there, asking is as before; not there (an edge or a publisher without it), it pauses again, so
//     a route that does not exist costs one request every EARLY_PAUSE_MS;
//   • ...and the first ask FOLLOWS WHERE THE FILE WAS LAST FOUND (review of #5783, C5): the file of a minute that leaves at
//     the publisher's deadline is out ~2.9 s in, and an ask timed from the earliest it CAN be out (~2.0 s) was three or
//     four certain 404s every such minute. The next minute's first ask goes EARLY_ADAPT_BACK_MS before the lag the last
//     file was found at (`early.outLag`), never before the earliest it can be built, never after the old time: one or two
//     asks a minute once it has seen one, and it walks back down a step a minute when the files come sooner again.
// What is applied, and the frame, are unchanged: the same bytes through the same check, once a minute.
//
// ⭐ A FRAME NOT OUT YET IS ASKED AGAIN SOONER (2026-12-21). In the regular session the frame is out 5.9 s after its minute at
// the median (5.4-7.1 s for nine in ten; R2's write times, 12-21: its encode shares the publisher's process with the feed
// reader), and the first read comes at 5.7-6.2 s: about every second one missed, and the next read was a whole second
// later (FIRST_RETRY_MS 1000), then two. Now TIMED_RETRIES_MS (0.4, 0.6, 1.0 s), then `retryMs` doubling as before: the
// same LATE_TRIES asks a minute, the first three closer together.
//
// ⭐ EACH CATCH-UP IS TIMED, IN PHASES (2026-12-08, diagnostics only: a mid-session open missed 60 ms on its first ~33 s of
// switches with the device copy refused not-fresh, and nobody knew WHERE that time goes). `status().catchUps` holds the
// newest CATCHUP_LOG catch-ups that had work to do (a step that found the device current is not one), each:
//   at          wall ms (`now`) the catch-up began
//   headMs      head.json's round trip
//   kept        null, or the frames this device kept across the reload (dayKeep.js): { ms, bytes, frames }
//   today       null, or the day file: { reqMs (from `at`), ms (request -> bytes inflated), bytes }
//   apply       null, or its replay: { ms (wall, first frame -> last), workMs, waitMs (yielded: other worker tasks ran,
//               a read included), yields, frames (applied), symbols (the rollup holds after it) }
//   minutes     { n (minute files asked), ms }
//   ms          the whole catch-up; lagS: `now - through` (s) at its end (through = the end of the newest minute applied)
// Read by no decision: the `stamp` clock and these numbers change nothing of what is fetched, applied or when.
//
// ⭐ THE REPLAY IS LAZY (`lazyReplay`, 2026-12-21; the device store's feed turns it on: deviceStore/liveFeed.js). Opened at
// 14:30 ET, a page read the day file (56 MB, 2.5 s) and then replayed its ~650 frames through the rollup, one row at a time
// into every timeframe of the overlay: 19.4 s of the worker (~30 ms a frame, measured on production 12-21), and until it
// neared the present the overlay's `through` lagged, so EVERY device copy was refused stale (W / M too: today's D row comes
// from the 09:30 frame on) and every switch of the page's first ~22 s asked the server. Now the replay QUEUES each
// symbol's rows in the rollup (rollup.js "THE REPLAY IS LAZY"); a frame is still checked, its gaps, its DAILY rows and
// `frameDone` told exactly as before, so `through` is the newest frame's the moment the frames are read (~1.2 s for that
// day file, against 15-18 s). A symbol's rows are applied when it is first read (the overlay asks: live.js `ensure`,
// ~1 ms) or by the background drain here, `drainSliceMs` at a time behind the same yield as the replay (~1.6 s of work
// for the whole universe). A minute file or an early file read before then queues behind a symbol's rows (a patch applies
// them first), so every symbol's rows go in the order they came: the sink ends exactly where one
// frame at a time takes it (rollup.lazy.test.js, liveFeed.lazyReplay.test.js; on production's 12-21 day file, all 96,552
// symbol-timeframe reads byte-identical).

import {
  KIND_ONTIME, decodeFrame, todayInfo, todayFrames, inflateIfGzip, hhmmOfSeq, dailyRows, FrameError, NO_SEQ, SESSION_MINUTES,
  SESSION_START_MIN,
} from './codec'
import { createMinuteRollup } from './rollup'
import { keptFrames } from './dayKeep'
import { etDateLabel, etMinuteOfDay } from '../../components/chart/barTime'
import { isAppVisible } from '../deskVisibility'

export const DEFAULT_BASE = '/api/hist/live1m/v1'
/** Fixed timing (a head that does not name the publisher's grace): ask this long after a minute's end, plus jitter. */
export const POLL_DELAY_MS = 7000
export const JITTER_MS = 3000
export const RETRY_MS = 2000
/** Timed by the head (see the header): the grace plus this (the publisher's build, encode and upload), plus jitter. */
export const PUBLISH_MARGIN_MS = 700
export const TIMED_JITTER_MS = 500
/** Timed by the head: the asks again for a file not there yet, in order (later ones: `retryMs`, doubling; see the header). */
export const TIMED_RETRIES_MS = Object.freeze([400, 600, 1000])
export const FIRST_RETRY_MS = TIMED_RETRIES_MS[0]
/** The minutes in a row whose early file never came after which none is asked for EARLY_PAUSE_MS (see the header). */
export const EARLY_MISSES_OFF = 3
/** THE EARLY FILE'S READ (see the header): its first ask this long after the earliest it can be built (the publisher's
 *  encode and upload: out 0.18-0.5 s after it was built for nine in ten, 12-21), plus up to EARLY_JITTER_MS. */
export const EARLY_MARGIN_MS = 450
export const EARLY_JITTER_MS = 150
/** ...asked again this often while it is not there, at most EARLY_TRIES_MAX times a minute. */
export const EARLY_RETRY_MS = 250
export const EARLY_TRIES_MAX = 16
/** ...and, EARLY_MISSES_OFF minutes in a row without one, not asked for this long. */
export const EARLY_PAUSE_MS = 10 * 60_000
/** ...its first ask this long BEFORE the lag (after its minute's end) the last one was found at (see the header). */
export const EARLY_ADAPT_BACK_MS = 300
/** A minute file that is due and not out: how many times it is asked again before the next minute's read (see the header). */
export const LATE_TRIES = 6
/** ...and the longest wait between two of them (ms). */
export const LATE_WAIT_MAX_MS = 16_000
/** The least wait after a step that found nothing new (ms). The clock can stand still (the worker's holds while a fast PC
 *  is corrected, up to minutes), and one standing just short of a due minute asked again every few hundred ms. */
export const STEP_MIN_MS = 1000
/** A head's grace is taken only inside this (ms): anything else keeps the fixed timing. */
export const MAX_HEAD_GRACE_MS = 30_000
/** The feed's fetch priority (see the header): never ahead of the page's own requests. */
export const FEED_FETCH_PRIORITY = 'low'
/** The gaps the PUBLISHER has (in today.bin too): only its declared repair can lift them (see the header). */
export const PUBLISHER_GAPS = new Set(['not-published', 'incomplete', 'before-first-frame'])
/** While such a gap is held: how often head.json is read for a repair (ms). */
export const REPAIR_CHECK_MS = 60_000
/** ...and while the head says the repair is publishing PATCHES (see the header), or for PATCH_EAGER_MS after such a gap
 *  was found here. */
export const PATCH_CHECK_MS = 15_000
export const PATCH_EAGER_MS = 10 * 60_000
/** The gaps a patch proves (minutes NO frame was published for; see the header). */
export const PATCH_GAPS = new Set(['not-published', 'before-first-frame'])
/** Patches not there (404) after which none is asked for again today (an edge without the route). */
export const PATCH_MISSES_OFF = 3
/** At most this many patches of one repair are read (the publisher writes ~15 for a whole market). */
export const PATCHES_PER_JOB_MAX = 64
/** The timed catch-ups `status()` keeps (see the header). */
export const CATCHUP_LOG = 8

class HttpError extends Error {
  constructor(status, url) { super(`${status} ${url}`); this.status = status }
}
class PatchError extends Error {}

/** A patch's bytes (see the header) -> { ranges, symbols, bySym: sym -> [[minute, o, h, l, c, v]] }, or PatchError when
 *  it is not the patch `id` / `k` names, or a row is not one of its symbols' in its minutes. */
export function parsePatch(bytes, id, k) {
  let o
  try { o = JSON.parse(new TextDecoder().decode(bytes)) } catch { throw new PatchError('unreadable') }
  if (!o || o.v !== 1 || o.id !== id || o.k !== k || !Array.isArray(o.symbols) || !Array.isArray(o.minutes) || !o.rows || typeof o.rows !== 'object') {
    throw new PatchError('not the patch named')
  }
  const ranges = []
  for (const r of o.minutes) {
    if (!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || !Number.isInteger(r[1]) || r[0] > r[1]) throw new PatchError('minutes')
    ranges.push([r[0], r[1]])
  }
  const symbols = o.symbols.filter((x) => typeof x === 'string' && x)
  const names = new Set(symbols)
  const bySym = new Map()
  for (const [mk, by] of Object.entries(o.rows)) {
    const m = Number(mk)
    if (!Number.isInteger(m) || !ranges.some(([a, b]) => m >= a && m <= b) || !by || typeof by !== 'object') throw new PatchError('row minute')
    for (const [sym, r] of Object.entries(by)) {
      if (!names.has(sym) || !Array.isArray(r) || r.length !== 5 || !r.every(Number.isFinite)) throw new PatchError('row')
      let list = bySym.get(sym)
      if (!list) { list = []; bySym.set(sym, list) }
      list.push([m, r[0], r[1], r[2], r[3], r[4]])
    }
  }
  return { ranges, symbols, bySym }
}

/**
 * @param {object} o
 * @param {object} o.sink                  rollup sink (see rollup.js)
 * @param {string} [o.base]
 * @param {Function} [o.fetchImpl]         fetch(url, init) -> Response
 * @param {Function} [o.now]               ms clock
 * @param {Function} [o.isVisible]         () => boolean (default lib/deskVisibility.isAppVisible)
 * @param {object} [o.rollup]              options for createMinuteRollup
 * @param {number} [o.maxMinuteFetches]    behind by more than this -> read today.bin
 * @param {number} [o.pollDelayMs]         after a minute's end, when its frame is expected
 * @param {number} [o.jitterMs]            spread over this many ms (so a crowd does not land at once)
 * @param {number} [o.retryMs]             frame not there yet: ask again after this
 * @param {Function} [o.setTimer] / [o.clearTimer]
 * @param {number} [o.sliceMs]             the today.bin replay yields after this much work (loadToday)
 * @param {Function} [o.yieldTo]           () => Promise: how it yields (default: a 0 ms timer, a new task)
 * @param {Function} [o.elapsed]           a monotonic ms clock for the slices (default performance.now)
 * @param {boolean} [o.tailOnly]           follow the newest minute only: never head.json, never today.bin (see the header)
 * @param {number} [o.tailRetries]         tailOnly: asks again for a minute file that is not there yet, before giving it up
 * @param {number} [o.repairCheckMs]       while a publisher gap is held: how often head.json is read for its repair
 * @param {object|null} [o.keep]           today's frames kept across a page reload (dayKeep.js): read before today.bin is,
 *                                         and given every frame read since. Never with `tailOnly`
 * @param {boolean} [o.lazyReplay]        a catch-up's replay QUEUES each symbol's rows (rollup `lazy`) and drains them in
 *                                         the background; a reader asks the rollup for a symbol first (`rollup.ensure`)
 *                                         (see the header: THE REPLAY IS LAZY)
 * @param {number|Function} [o.recheckMs]  while `isVisible` says no: when to look again (default a minute; a function
 *                                         is asked each time, so a caller can look sooner for a reason it knows).
 *                                         A value that names no time (null): tailOnly looks again when the next
 *                                         minute file is DUE, so the first poll after a "not now" is never a minute late
 */
export function createMinuteFrameConsumer({
  sink, base = DEFAULT_BASE, fetchImpl = (...a) => fetch(...a), now = () => Date.now(),
  isVisible = isAppVisible, rollup: rollupOpts = {}, maxMinuteFetches = 20, pollDelayMs: pollDelayOpt,
  jitterMs: jitterOpt, retryMs = RETRY_MS, setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t), random = Math.random,
  sliceMs = 8, yieldTo = () => new Promise((r) => setTimeout(r, 0)),
  elapsed = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  tailOnly = false, tailRetries = 3, recheckMs = 60_000, repairCheckMs = REPAIR_CHECK_MS, keep = null, lazyReplay = false,
  drainSliceMs = sliceMs,
  stamp = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  const rollup = createMinuteRollup({ sink, ...rollupOpts })
  // the read's timing: fixed, or set by the head's `grace_ms` when the caller named no delay (see the header)
  let pollDelayMs = pollDelayOpt ?? POLL_DELAY_MS
  let jitterMs = jitterOpt ?? JITTER_MS
  let timed = false
  /** THE EARLY FILE (see the header): the publisher's `early_ms` a head named (0: none), and this consumer's use of it. */
  let earlyMs = 0
  /** ...and the earliest it can be built (the head's `early_min_ms`, else `earlyMs`): its first ask is timed from it. */
  let earlyFromMs = 0
  // `seq`: the minute being asked for; `tries`: its asks; `done`: applied or given up; `misses`: minutes in a row given up;
  // `pausedUntil`: none is asked before this (`now`); `probe`: the next minute is asked once, at the old time (after a pause)
  // `outLag`: how long after its minute's end the last file was found (null: none seen since the timing was learnt)
  const early = { seq: null, tries: 0, done: false, misses: 0, pausedUntil: 0, probe: false, applied: 0, rows: 0, lastAt: null, asks: 0, outLag: null }
  let misses = 0            // asks in a row that found no file (or failed): the first ones again are TIMED_RETRIES_MS when timed
  let day = null            // 'YYYY-MM-DD' being followed
  let lastSeq = null        // newest seq applied (null = none today)
  let timer = null
  let running = false
  let busy = null
  const st = { frames: 0, refused: 0, todayLoads: 0, bytes: 0, gaps: [], errors: 0, lastError: null, lastAppliedAt: 0 }
  /** The timed catch-ups (see the header), newest last; `cu` the one in progress. */
  const catchUps = []
  let cu = null
  let lastMinute = null     // unix minute of the newest frame applied (its `through` is the end of that minute)
  /** The DAILY trust of the epoch being followed (see the header). */
  const dly = { epoch: null, knownStart: false, seen: false, ok: false }
  /** tailOnly: the seq being asked for and how often it was not there. */
  const tail = { want: null, tries: 0 }
  /** The kept frames' read, once a day: { day, p } (loadKept). */
  let kept = null
  /** askMinute: the reads asked so far, one after the other. */
  let asking = Promise.resolve()
  /** The publisher gaps this device holds today ({fromSeq, toSeq}) and when the head was last read for their repair. */
  const pubGaps = []
  let repairCheckedAt = -Infinity
  /** THE PATCHES (see the header): read ones by `${id}-${k}` (parsed, or 'bad'), those applied since the gaps last
   *  changed, and the head's `patching`. */
  const pat = { cache: new Map(), done: new Set(), gapsN: 0, misses: 0, off: false, patching: false, gapAt: -Infinity, applied: 0, symbols: 0, fetched: 0 }
  /** The EARLY file applied for the minute after the newest frame ({seq, minute, f}), and those a gap then covered
   *  (minute -> f): a patch replaces their rows (see the header). */
  let earlyHeld = null
  const earlyInGap = new Map()
  /** The head the newest catch-up read (its patches are taken once its frames are applied). */
  let lastHead = null
  /** THE REPLAY IS LAZY (see the header): the background drain of the rollup's queues in flight, and whether it may run. */
  let draining = null
  let halted = false

  const visible = () => {
    // A gate that THROWS: the device store's consumer goes on as it always did (its gate is only "is a tab visible").
    // tailOnly FAILS CLOSED (review of #2639, L2): there the caller's gate is also its kill switch, its session window
    // and its backoff, and a poll that goes because the gate broke is exactly what those exist to stop.
    if (typeof isVisible === 'function') { try { return isVisible() !== false } catch { return !tailOnly } }
    return true
  }

  async function getBytes(url, init) {
    const r = await fetchImpl(url, { credentials: 'same-origin', priority: FEED_FETCH_PRIORITY, ...init })
    if (!r.ok) throw new HttpError(r.status, url)
    const u8 = new Uint8Array(await r.arrayBuffer())
    st.bytes += u8.length
    return inflateIfGzip(u8)
  }

  async function getJson(url) {
    const r = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store', priority: FEED_FETCH_PRIORITY })
    if (!r.ok) throw new HttpError(r.status, url)
    return r.json()
  }

  function gap(fromSeq, toSeq, reason, minuteOf) {
    if (toSeq < fromSeq) return
    const info = { day, fromSeq, toSeq, reason }
    if (PUBLISHER_GAPS.has(reason)) pubGaps.push({ fromSeq, toSeq, reason, fromMinute: minuteOf(fromSeq), toMinute: minuteOf(toSeq) })
    if (PATCH_GAPS.has(reason)) pat.gapAt = now()
    if (earlyHeld && earlyHeld.seq >= fromSeq && earlyHeld.seq <= toSeq) earlyInGap.set(earlyHeld.minute, earlyHeld.f)
    st.gaps.push(info)
    if (st.gaps.length > 50) st.gaps.shift()
    rollup.markGap(minuteOf(fromSeq), minuteOf(toSeq), info)
  }

  /** Apply one decoded frame (or a refused one: `{ refused: true, ...header }`) after checking it follows what
   *  this device holds. */
  function applyChecked(f, file = false) {
    const fd = `${Math.floor(f.day / 10000)}-${String(Math.floor(f.day / 100) % 100).padStart(2, '0')}-${String(f.day % 100).padStart(2, '0')}`
    if (fd !== day) startDay(fd)                                     // a frame of another day starts it
    if (lastSeq != null && f.seq <= lastSeq) return false            // already applied
    // seq -> unix minute on this frame's day (wall-clock minutes from 04:00; DST-safe within a day)
    const minuteOf = (s) => f.minute - (f.seq - s)
    const expectedFrom = lastSeq == null ? 0 : lastSeq + 1
    let broke = false              // frames were published that this device did not apply
    if (f.seq > expectedFrom) {
      // Missing seqs. Who missed them: the publisher (prevSeq below them, or none) or this device
      // (prevSeq inside the hole: frames existed that never arrived here). A gap either way.
      const reason = f.prevSeq === NO_SEQ || f.prevSeq < expectedFrom ? 'not-published' : 'not-received'
      broke = reason === 'not-received'
      gap(expectedFrom, f.seq - 1, lastSeq == null && f.prevSeq === NO_SEQ ? 'before-first-frame' : reason, minuteOf)
    } else if (f.prevSeq !== NO_SEQ && lastSeq != null && f.prevSeq !== lastSeq) {
      broke = true
      gap(Math.min(f.prevSeq, lastSeq) + 1, f.seq - 1, 'link-mismatch', minuteOf)
    }
    if (f.epoch !== dly.epoch) Object.assign(dly, { epoch: f.epoch, knownStart: !broke, seen: false, ok: false })
    else if (broke) { dly.knownStart = false; dly.ok = false }
    if (f.refused) {
      // the publisher's own bytes, unreadable here: its minute is a gap, and anything it carried is lost
      gap(f.seq, f.seq, 'refused', minuteOf)
      dly.knownStart = false
      dly.ok = false
      st.refused++
    } else {
      rollup.applyFrame(f)
      if (!f.complete) gap(f.seq, f.seq, 'incomplete', minuteOf)
      // ⛔ C1 (review of PR 3.4): the publisher's daily feed went quiet, so the rows held here may be frozen while
      // the bar moves. No trust until the publisher's next FULL set (it forgets what it sent when it flags this,
      // so its next section carries every row: `seen` false makes that section the full one).
      if (f.dailyStale) { dly.ok = false; dly.seen = false }
      if (f.daily) {
        const full = !dly.seen && dly.knownStart
        if (full) dly.ok = true
        dly.seen = true
        sink.daily?.({ day, seq: f.seq, minute: f.minute, full, rows: dailyRows(f) })
      }
    }
    lastSeq = f.seq
    if (earlyHeld && f.seq >= earlyHeld.seq) earlyHeld = null      // its frame came, or a gap took it (gap above)
    if (Number.isFinite(f.minute) && (lastMinute == null || f.minute > lastMinute)) lastMinute = f.minute
    st.frames++
    st.lastAppliedAt = now()
    // withAv: the frame carried the vendor's accumulated day volume (FLAG_AV); the device store's forming
    // daily bar is painted only when every frame of the day did (deviceStore/forming.js). dailyOk: the DAILY
    // rows this device holds are the server's current ones (see the header).
    // file: this frame was read as ITS OWN minute file (a step, the catch-up's minute files), not replayed from
    // today.bin. Only such a minute is in the browser's HTTP cache under its own URL (lib/minuteFrames/applied.js).
    if (keep && f.raw) keep.add(day, f, f.raw)
    sink.frameDone?.({ day, seq: f.seq, minute: f.minute, withAv: !f.refused && !!f.withAv, dailyOk: dly.ok, file: file === true })
    return true
  }

  function startDay(d) {
    if (day === d) return
    day = d
    lastSeq = null
    lastMinute = null
    rollup.reset()
    Object.assign(dly, { epoch: null, knownStart: false, seen: false, ok: false })
    st.gaps = []
    pubGaps.length = 0
    repairCheckedAt = -Infinity
    Object.assign(pat, { cache: new Map(), done: new Set(), gapsN: 0, misses: 0, off: false, patching: false, gapAt: -Infinity })
    earlyHeld = null
    earlyInGap.clear()
    lastHead = null
    Object.assign(early, { misses: 0, pausedUntil: 0, probe: false, outLag: null })
    sink.reset?.({ day: d })
  }

  /** Does `head` declare a repair of EVERY publisher gap held here (see the header)? Fails closed on anything else. */
  function repairCovers(head) {
    if (!pubGaps.length || !head || !Number.isFinite(head.repaired_at_ms) || !Array.isArray(head.unproven)) return false
    if (head.day != null && String(head.day) !== day.replaceAll('-', '')) return false
    if (!Number.isInteger(head.today_seq)) return false
    for (const g of pubGaps) {
      if (g.toSeq > head.today_seq) return false                     // today.bin does not reach past it yet
      for (const r of head.unproven) {
        if (!Array.isArray(r) || !(g.fromSeq > r[1] || g.toSeq < r[0])) return false   // still unproven (or unreadable)
      }
    }
    return true
  }

  /** A head was read: tell the sink when it declares the repair of what this device holds. */
  function noteHead(head) {
    repairCheckedAt = now()
    if (tailOnly || !repairCovers(head)) return false
    st.repairs = (st.repairs || 0) + 1
    sink.repaired?.({ day, repairedAt: head.repaired_at_ms, todaySeq: head.today_seq, gaps: pubGaps.map((g) => ({ fromSeq: g.fromSeq, toSeq: g.toSeq })) })
    return true
  }

  /** THE PATCHES (see the header): read the ones `head` lists that touch a gap held here, and hand each symbol's rows to
   *  the rollup. Resolves how many symbols' minutes were newly proven. Never throws. */
  async function takePatches(head) {
    pat.patching = head?.patching === true
    if (tailOnly || pat.off || !head || !Array.isArray(head.patches) || !day) return 0
    if (head.day != null && String(head.day) !== day.replaceAll('-', '')) return 0
    const held = pubGaps.filter((g) => PATCH_GAPS.has(g.reason))
    if (!held.length) return 0
    if (pat.gapsN !== pubGaps.length) { pat.done.clear(); pat.gapsN = pubGaps.length }
    let n = 0
    for (const job of head.patches.slice(-8)) {
      if (!job || !Number.isSafeInteger(job.id) || !Number.isInteger(job.n) || job.n < 0 || !Array.isArray(job.minutes)) continue
      if (!job.minutes.some((r) => Array.isArray(r) && held.some((g) => !(r[1] < g.fromMinute || r[0] > g.toMinute)))) continue
      for (let k = 0; k < Math.min(job.n, PATCHES_PER_JOB_MAX); k++) {
        const key = `${job.id}-${k}`
        if (pat.done.has(key)) continue
        // (review of #5720) only a REFUSED patch is remembered; a parsed one is applied and let go (a later gap that needs
        // it again reads it again: the file is immutable, the browser's cache answers)
        let p = pat.cache.get(key)
        if (p === undefined) {
          try {
            p = parsePatch(await getBytes(`${base}/${day}/patch-${key}.json`), job.id, k)
            pat.fetched++
            pat.misses = 0                                          // the route answers: PATCH_MISSES_OFF counts in a row
          } catch (e) {
            if (e?.status === 404 && ++pat.misses >= PATCH_MISSES_OFF) pat.off = true
            if (e?.status === 404 || !(e instanceof PatchError)) break        // not there yet, or the network: next time
            p = 'bad'
            pat.cache.set(key, p)
          }
          if (day == null || pat.off) return n
        }
        if (p !== 'bad') n += applyPatch(p, held)
        pat.done.add(key)
      }
    }
    return n
  }

  /** One patch's symbols into the rollup, for the minutes of it inside the gaps `held` (see the header). */
  function applyPatch(p, held) {
    const ranges = []
    for (const [a, b] of p.ranges) {
      for (const g of held) { const lo = Math.max(a, g.fromMinute), hi = Math.min(b, g.toMinute); if (lo <= hi) ranges.push([lo, hi]) }
    }
    if (!ranges.length) return 0
    // the early file's rows of those minutes, by symbol (built once per minute, only when a gap took one)
    const earlyBy = []
    for (const [m, f] of earlyInGap) if (ranges.some(([a, b]) => m >= a && m <= b)) earlyBy.push([m, earlyRows(f)])
    let n = 0
    for (const sym of p.symbols) {
      let olds = null
      for (const [m, by] of earlyBy) { const r = by.get(sym); if (r) (olds ??= new Map()).set(m, r) }
      if (rollup.applyProven(sym, p.bySym.get(sym) || [], ranges, olds) > 0) n++
    }
    pat.applied++
    pat.symbols += n
    return n
  }

  /** An early file's own-minute rows: sym -> [o, h, l, c, v] (cached on it). */
  function earlyRows(f) {
    if (f._rows) return f._rows
    const out = new Map()
    for (const blk of f.blocks) {
      if (blk.kind !== KIND_ONTIME || blk.minute !== f.minute) continue
      for (let r = blk.start; r < blk.end; r++) out.set(f.symbols[f.sym[r]], [f.o[r], f.h[r], f.l[r], f.c[r], f.v[r]])
    }
    f._rows = out
    return out
  }

  /** A head naming the publisher's grace times the reads from it (see the header); a caller's own delay wins. */
  function learnTiming(head) {
    if (pollDelayOpt !== undefined) return
    const g = head?.grace_ms
    if (!Number.isFinite(g) || g < 0 || g > MAX_HEAD_GRACE_MS) return
    pollDelayMs = g + PUBLISH_MARGIN_MS
    jitterMs = jitterOpt ?? TIMED_JITTER_MS
    timed = true
    const e = head?.early_ms
    const ms = !tailOnly && Number.isFinite(e) && e > 0 && e < g ? e : 0
    // (a head naming the same value again does not undo a pause: a new value, or a new day, does)
    if (ms !== earlyMs) { earlyMs = ms; Object.assign(early, { misses: 0, pausedUntil: 0, probe: false, outLag: null }) }
    // the earliest the publisher builds it (THE BURST: minute_frame_publisher.py), when the head names one below `early_ms`
    const from = head?.early_min_ms
    earlyFromMs = ms > 0 && Number.isFinite(from) && from > 0 && from < ms ? from : ms
  }

  /** The seq whose frame should exist by `ms` (its minute ended pollDelayMs ago), or -1. */
  function dueSeq(ms) {
    const sec = Math.floor((ms - pollDelayMs) / 1000)
    const mod = etMinuteOfDay(sec)
    const s = mod - SESSION_START_MIN - 1          // the minute that just ENDED
    return Math.min(s, SESSION_MINUTES - 1)
  }

  /** Is an early file asked for now? (a head named one, and it is not paused: see the header) */
  const earlyOn = () => earlyMs > 0 && !(now() < early.pausedUntil)
  /** How long after a minute's end its early file is first asked for: the earliest it can be out; after a pause, the old
   *  time (the one ask of a probe: see the header). */
  const earlyLagMs = () => {
    if (early.probe) return earlyMs + PUBLISH_MARGIN_MS
    const first = earlyFromMs + EARLY_MARGIN_MS
    // ...following where the last one was found (see the header): a step before it, inside [the earliest, the old time]
    return early.outLag == null ? first : Math.max(first, Math.min(early.outLag - EARLY_ADAPT_BACK_MS, earlyMs + PUBLISH_MARGIN_MS))
  }
  /** The seq whose EARLY file is asked for by `ms` (its minute ended `earlyLagMs` ago), or -1. */
  function earlyDueSeq(ms) {
    const s = etMinuteOfDay(Math.floor((ms - earlyLagMs()) / 1000)) - SESSION_START_MIN - 1
    return s < SESSION_MINUTES ? s : -1
  }

  async function loadToday(upTo, rec = null) {
    const r0 = stamp()
    const raw = await getBytes(`${base}/${day}/today.bin`)
    const r1 = stamp()
    const info = todayInfo(raw)
    st.todayLoads++
    if (rec) { rec.today = { reqMs: Math.round(r0 - rec.t0), ms: Math.round(r1 - r0), bytes: raw.length }; rec.worked = true }
    // ⭐ (2026-11-21, the cold switch) THE REPLAY YIELDS. A day file is up to 960 minutes of the whole universe;
    // applied in one go it held the worker for the whole replay, and every device read a switch made in that
    // time waited behind it. Now it gives the thread back every `sliceMs` of work (a read answers in between,
    // from the minutes applied so far: its `through` says how far that is).
    const ap = { ms: 0, workMs: 0, waitMs: 0, yields: 0, frames: 0, symbols: null }
    if (rec) rec.apply = ap
    const a0 = stamp()
    if (lazyReplay) rollup.lazy()
    let t0 = elapsed()
    for (const f of todayFrames(raw, { refused: true, raw: !!keep, info })) {
      if (f.seq > upTo) break
      if (applyChecked(f)) ap.frames++
      if (elapsed() - t0 >= sliceMs) {
        const y0 = stamp()
        await yieldTo()
        ap.waitMs += stamp() - y0
        ap.yields++
        t0 = elapsed()
      }
    }
    ap.ms = Math.round(stamp() - a0)
    ap.waitMs = Math.round(ap.waitMs)
    ap.workMs = Math.max(0, ap.ms - ap.waitMs)
    try { ap.symbols = rollup.stats().symbols } catch { ap.symbols = null }
    _drainSoon(ap)
    return info.seq
  }

  /** THE REPLAY IS LAZY (see the header): apply the rollup's queued symbols in the background, `sliceMs` of work at a
   *  time (`drainSliceMs`, default `sliceMs`), yielding as the replay does. One drain at a time; a new day (the rollup's reset) or `stop` ends it. Timed on
   *  `ap.drain` (diagnostics): { ms (wall), workMs, symbols (queued at its start) }. */
  function _drainSoon(ap = null) {
    if (draining || halted || !rollup.queued()) return
    const dr = { ms: null, workMs: 0, symbols: rollup.queued() }
    if (ap) ap.drain = dr
    const d0 = stamp()
    draining = (async () => {
      while (!halted && rollup.queued()) {
        const w0 = elapsed()
        rollup.drain(() => elapsed() - w0 < drainSliceMs)
        dr.workMs += elapsed() - w0
        await yieldTo()
      }
    })().catch(() => {}).finally(() => {
      dr.ms = Math.round(stamp() - d0)
      dr.workMs = Math.round(dr.workMs)
      draining = null
    })
  }

  /** ⭐ (2026-12-10, dayKeep.js) The frames this device kept of today, replayed through the same checks as the day file's: a page
   *  reload then reads only the minutes since. Once a day, before anything else of it is applied. */
  function loadKept(repairedAt, rec) {
    if (kept?.day === day) return kept.p
    if (lastSeq != null) return Promise.resolve()
    kept = { day, p: _loadKept(day, repairedAt, rec).catch(() => {}) }
    return kept.p
  }
  async function _loadKept(d, repairedAt, rec) {
    const r0 = stamp()
    const body = await keep.open(d, repairedAt)
    if (!body) return
    let bytes = 0, seq = null, n = 0
    if (lazyReplay && day === d) rollup.lazy()
    let t0 = elapsed()
    for (const { f, end } of keptFrames(body, d)) {
      if (day !== d) return                       // the day turned while it was read
      if (applyChecked(f)) n++
      bytes = end
      seq = f.seq
      if (elapsed() - t0 >= sliceMs) { await yieldTo(); t0 = elapsed() }
    }
    keep.cut(d, bytes, seq)
    if (rec) { rec.kept = { ms: Math.round(stamp() - r0), bytes, frames: n }; rec.worked = true }
    _drainSoon(rec?.kept)
  }

  /** Open a timed record for the catch-up beginning now (see the header). */
  function _cuBegin() { cu = { at: now(), t0: stamp(), headMs: null, kept: null, today: null, apply: null, minutes: { n: 0, ms: 0 }, ms: null, lagS: null } }
  /** ...and keep it when it had work to do (a step that found the device current is not logged). */
  function _cuEnd(c) {
    if (cu === c) cu = null
    if (!c || c.worked !== true) return
    c.ms = Math.round(stamp() - c.t0)
    c.lagS = lastMinute == null ? null : Math.round(now() / 1000 - (lastMinute + 1) * 60)
    delete c.t0
    delete c.worked
    catchUps.push(c)
    if (catchUps.length > CATCHUP_LOG) catchUps.shift()
  }

  /** Bring this device up to `head.seq` (timed: see the header). */
  async function catchUp() {
    _cuBegin()
    const mine = cu
    try {
      const r = await _catchUp()
      // its head's patches, now that its frames (and the gaps they show) are applied (see the header)
      if (lastHead) { const h = lastHead; lastHead = null; try { await takePatches(h) } catch { /* next time */ } }
      return r
    } finally { _cuEnd(mine) }
  }

  async function _catchUp() {
    const rec = cu        // this catch-up's timed record (another one may begin while this one awaits)
    const d = etDateLabel(Math.floor(now() / 1000))
    startDay(d)
    let head
    const h0 = stamp()
    try {
      head = await getJson(`${base}/${day}/head.json`)
    } catch (e) {
      if (e.status === 404) return { idle: true }       // nothing published today (yet)
      throw e
    } finally { if (rec) rec.headMs = Math.round(stamp() - h0) }
    learnTiming(head)
    lastHead = head
    if (keep) {
      const rep = Number.isFinite(head.repaired_at_ms) ? head.repaired_at_ms : 0
      await loadKept(rep, rec)              // (before noteHead: a hole it holds is answered by this head)
      keep.repairedAt(day, rep)
    }
    noteHead(head)
    const target = head.seq
    if (target == null) return { current: true }
    if (lastSeq != null && lastSeq >= target) return newestDue()
    let from = lastSeq == null ? 0 : lastSeq + 1
    if (target - from + 1 > maxMinuteFetches && head.today_seq != null && head.today_seq >= from) {
      await loadToday(target, rec)
      from = lastSeq == null ? 0 : lastSeq + 1
    }
    // Still far behind (no today file yet): only the newest minutes are fetched one by one; the
    // older ones become a gap when the first of these is applied (applyChecked).
    if (target - from + 1 > maxMinuteFetches) from = target - maxMinuteFetches + 1
    const m0 = stamp()
    for (let s = from; s <= target; s++) {
      if (rec) rec.minutes.n++
      const f = await fetchFrame(s)
      if (f) applyChecked(f, true)  // a seq that is not there becomes a gap when the next one lands
    }
    if (rec) { rec.minutes.ms = Math.round(stamp() - m0); rec.worked = true }
    return lastSeq != null && lastSeq >= target ? newestDue() : { current: false }
  }

  /** Caught up to the head: the file due now too, when it is the next one (the head is published after it, so it can still
   *  name the minute before: see the header). Not out yet: asked again. Two behind (the minute between was skipped, and
   *  the head does not name the new one yet: the edge keeps it 2 s): the head is read again. Further behind: the publisher
   *  is, and the next minute's head says where it is. */
  async function newestDue() {
    if (lastSeq == null) return { current: true }
    const behind = dueSeq(now()) - lastSeq
    if (behind === 2) return { retry: true, wait: retryMs }
    if (behind !== 1) return { current: true }
    const f = await fetchFrame(lastSeq + 1)
    if (!f) return { retry: true }
    applyChecked(f, true)
    return { current: true }
  }

  /** One minute file, or null when it is not there; a frame refused for good comes back as
   *  `{ refused: true, error, ...header }` (applied as a gap, never asked for again). */
  async function fetchFrame(seq) {
    let raw = null
    try {
      raw = await getBytes(`${base}/${day}/${hhmmOfSeq(seq)}.bin`)
      const f = decodeFrame(raw)
      if (keep) f.raw = raw
      return f
    } catch (e) {
      if (e.status === 404) return null
      if (e instanceof FrameError && e.frame) return { refused: true, error: e.message, ...e.frame, ...(keep ? { raw } : {}) }
      throw e
    }
  }

  /** THE EARLY FILE (see the header): the minute after the newest frame held, when its early file can be out; not there,
   *  again (`earlyAgain`) until it is, the bound, or its frame's own read. Never throws: the frame is the minute's word,
   *  and it comes as before. */
  async function stepEarly() {
    if (!earlyOn() || lastSeq == null) return { current: true }
    const seq = earlyDueSeq(now())
    if (seq < 0 || seq !== lastSeq + 1) return { current: true }
    if (early.seq !== seq) Object.assign(early, { seq, tries: 0, done: false })
    if (early.done) return { current: true }
    early.tries++
    early.asks++
    let f = null
    try {
      f = decodeFrame(await getBytes(`${base}/${day}/${hhmmOfSeq(seq)}.early.bin`))
    } catch { f = null }
    if (f && applyEarly(f, seq)) {
      // (`outLag`: this ask's time after the minute's end: an early file is asked for within its minute's next one)
      Object.assign(early, { done: true, misses: 0, probe: false, outLag: now() % 60_000 })
      return { current: true }
    }
    // not there (a 404, a failed or damaged read): again, unless this is a probe's one ask, the minute's asks are spent, or
    // its frame is due within the step's own least wait (STEP_MIN_MS) of the next ask: the frame's read is not delayed
    if (!f && !early.probe && early.tries < EARLY_TRIES_MAX && dueSeq(now() + EARLY_RETRY_MS + STEP_MIN_MS) < seq) return { current: true, earlyAgain: true }
    early.done = true
    if (early.probe || ++early.misses >= EARLY_MISSES_OFF) Object.assign(early, { misses: 0, probe: true, pausedUntil: now() + EARLY_PAUSE_MS, outLag: null })
    return { current: true }
  }

  /** An early file's records, as the frame's (rollup.applyMinute, block by block), when it is the minute after the newest
   *  frame held, of this day: its own minute's ON-TIME bars, and late / replace records of EARLIER minutes. */
  function applyEarly(f, seq) {
    if (!f || f.refused || f.seq !== seq || lastSeq !== seq - 1) return false
    const fd = `${Math.floor(f.day / 10000)}-${String(Math.floor(f.day / 100) % 100).padStart(2, '0')}-${String(f.day % 100).padStart(2, '0')}`
    if (fd !== day || (lastMinute != null && f.minute !== lastMinute + 1)) return false
    let n = 0
    for (const blk of f.blocks) {
      if (blk.kind === KIND_ONTIME ? blk.minute !== f.minute : blk.minute >= f.minute) continue
      for (let r = blk.start; r < blk.end; r++) {
        const av = f.av ? f.av[r] : null
        rollup.applyMinute(f.symbols[f.sym[r]], blk.minute, f.o[r], f.h[r], f.l[r], f.c[r], f.v[r],
          av != null && !Number.isNaN(av) ? av : null, blk.kind)
        if (blk.kind === KIND_ONTIME) n++
      }
    }
    early.applied++
    early.rows += n
    early.lastAt = now()
    earlyHeld = { seq, minute: f.minute, f }        // a gap that takes this minute keeps its rows (see the header)
    sink.early?.({ day, seq, minute: f.minute, rows: n })
    return true
  }

  /** tailOnly (see the header): the minute now due, and nothing else. One behind is the steady state (the next
   *  file). Further behind, the run starts again at the due minute: never head.json, never today.bin, never a backlog. */
  async function stepTail() {
    const d = etDateLabel(Math.floor(now() / 1000))
    if (d !== day) startDay(d)
    const due = dueSeq(now())
    if (due < 0 || (lastSeq != null && lastSeq >= due)) return { current: true }
    const want = lastSeq != null && due - lastSeq === 1 ? lastSeq + 1 : due
    if (want !== tail.want) { tail.want = want; tail.tries = 0 }
    let f
    try {
      f = await fetchFrame(want)
    } catch (e) {
      // damaged bytes, a 5xx, the network: asked again like a minute that is not there, and given up the same way
      // (the tick's own retry has no bound: it is the device store's, which then reads head.json)
      if (++tail.tries > tailRetries) return { current: true }
      throw e
    }
    if (f) { applyChecked(f, true); return { current: true } }
    // not there yet: asked again a bounded number of times, then this minute is given up (the next one is a new run)
    return ++tail.tries <= tailRetries ? { retry: true } : { current: true }
  }

  /** The steady-state step: the next frame, directly (no head read) when it is due. */
  async function step() {
    if (tailOnly) return stepTail()
    const d = etDateLabel(Math.floor(now() / 1000))
    if (d !== day || lastSeq == null) return catchUp()
    const eager = pat.patching || now() - pat.gapAt < PATCH_EAGER_MS
    if (pubGaps.length && now() - repairCheckedAt >= (eager ? Math.min(repairCheckMs, PATCH_CHECK_MS) : repairCheckMs)) {
      // a publisher gap is held: has the publisher repaired it, or patched more of it? (see the header) A failed read
      // is asked next time.
      repairCheckedAt = now()
      try {
        const head = await getJson(`${base}/${day}/head.json`)
        learnTiming(head)
        if (noteHead(head)) return { current: true, repaired: true }
        await takePatches(head)
      } catch { /* the step goes on */ }
    }
    const due = dueSeq(now())
    if (due < 0 || lastSeq >= due) return stepEarly()   // current: the next minute's early file, when it is due
    if (due - lastSeq > 1) return catchUp()             // more than one behind: let head decide
    const f = await fetchFrame(lastSeq + 1)
    if (f) { applyChecked(f, true); return { current: true } }
    return { retry: true }
  }

  function schedule(ms) {
    if (!running) return
    if (timer) clearTimer(timer)
    timer = setTimer(tick, Math.max(0, ms))
  }

  function nextDelay(result) {
    const t = now()
    if (result?.earlyAgain) return EARLY_RETRY_MS              // (its own bounds: stepEarly)
    if (result?.retry && tailOnly) return retryMs              // (its own bound: `tailRetries`)
    if (result?.retry && ++misses <= LATE_TRIES) {
      // timed by the head: the first asks again close together (TIMED_RETRIES_MS), then `retryMs` doubling; else as before
      const quick = timed ? TIMED_RETRIES_MS.length : 0
      const wait = result.wait && misses === 1 ? result.wait
        : misses <= quick ? Math.min(TIMED_RETRIES_MS[misses - 1], retryMs)
          : Math.min(retryMs * 2 ** Math.max(0, misses - (timed ? quick + 1 : 3)), LATE_WAIT_MAX_MS)
      return Math.min(wait + (misses > Math.max(2, quick) ? Math.floor(random() * jitterMs) : 0), Math.max(STEP_MIN_MS, untilNextDue(t)))
    }
    misses = 0
    const sec = Math.floor(t / 1000)
    const mod = etMinuteOfDay(sec)
    if (mod < SESSION_START_MIN || mod >= SESSION_START_MIN + SESSION_MINUTES + 1) {
      // Outside the 04:00-20:00 session: sleep until the first frame of the next one is due
      // (re-checked at least hourly, so a sleeping laptop or a DST night cannot oversleep it).
      const untilOpen = ((SESSION_START_MIN + 1 - mod + 1440) % 1440) * 60_000 - (t % 60_000)
      return Math.min(untilOpen, 3_600_000) + pollDelayMs + Math.floor(random() * jitterMs)
    }
    if (result?.idle) return 5 * 60_000 + Math.floor(random() * jitterMs)   // nothing published today yet
    // The next file is due `pollDelayMs` after ITS minute ends, which is not always the end of the minute the clock
    // is in: a step taken in a minute's first seconds (the first one, a wake, one whose clock had moved back a moment: see
    // the header) applied the minute BEFORE the one that just ended, and that one's file is due in a moment, not a minute
    // from now. Without it the run skips a minute at every such step: a gap of its own making.
    return tailOnly ? untilNextDue(t) : Math.max(STEP_MIN_MS, untilNextDue(t))
  }

  /** ms from `t` until the next minute file is due (`pollDelayMs` after its minute ends), plus the jitter. */
  function untilNextDue(t) {
    let nextDue = (Math.floor((t - pollDelayMs) / 60_000) + 1) * 60_000 + pollDelayMs
    let jitter = jitterMs
    if (earlyOn()) {
      // ...or the next minute's EARLY file (see the header), when that is due first: its own, smaller jitter (it is asked
      // again when not there, so the spread is the retries'), but a probe's one ask keeps the frame's
      const ed = earlyLagMs()
      const e = (Math.floor((t - ed) / 60_000) + 1) * 60_000 + ed
      if (e < nextDue) { nextDue = e; if (!early.probe) jitter = Math.min(jitterMs, EARLY_JITTER_MS) }
    }
    return nextDue - t + Math.floor(random() * jitter)
  }

  /** How long until the next look while `isVisible` says no (see `recheckMs`). A time the caller names is taken as it
   *  is. None named: tailOnly looks again when the next file is due (a wait of "a minute from now" made the session's
   *  first file, and the first after a pause, up to a minute late: review of #2639, L2); otherwise a minute. */
  function recheck() {
    let ms = recheckMs
    if (typeof recheckMs === 'function') { try { ms = recheckMs() } catch { ms = 60_000 } }
    if (Number.isFinite(ms) && ms > 0) return ms
    return tailOnly ? untilNextDue(now()) : 60_000
  }

  async function tick() {
    timer = null
    if (!running) return
    if (!visible()) { schedule(recheck()); return }
    let result = null
    try {
      busy = step()
      result = await busy
      st.lastError = null
    } catch (e) {
      st.errors++
      st.lastError = String(e?.message || e).slice(0, 160)
      result = { retry: e?.status == null || e.status >= 500 }
    } finally {
      busy = null
    }
    schedule(nextDelay(result))
  }

  return {
    rollup,
    /** Start following (idempotent). Catches up at once. */
    start() { if (running) return; running = true; halted = false; schedule(0); _drainSoon() },
    stop() { running = false; halted = true; if (timer) clearTimer(timer); timer = null },
    /** Catch up now (e.g. the app became visible). Resolves when done. (tailOnly: the due minute, never a catch-up.) */
    async syncNow() { if (busy) await busy.catch(() => {}); return tailOnly ? stepTail() : catchUp() },
    /** Take the next step now instead of at its timer (the page is visible again). Nothing while a step is in flight
     *  or when stopped. */
    wake() { if (running && !busy) schedule(0) },
    /**
     * Read ONE minute file because the caller was TOLD it is there (data/barStore/minuteFeed.js with the device store
     * on: lib/minuteFrames/applied.js), and apply it through the same check as every other frame. No schedule, no
     * retry, no timer: a consumer used this way is never started. One read at a time, in the order asked. Resolves
     * { current: true } (applied, or already held), { missing: true } (a 404); rejects when the read failed (a cache-only
     * miss, a 5xx, damaged bytes).
     */
    askMinute(d, seq) {
      const run = asking.then(async () => {
        if (d !== day) startDay(d)
        if (lastSeq != null && seq <= lastSeq) return { current: true }
        const f = await fetchFrame(seq)
        if (!f) return { missing: true }
        applyChecked(f, true)
        return { current: true }
      })
      asking = run.catch(() => {})
      return run
    },
    /** Apply one already-decoded frame (tests, or a frame the device got another way). */
    applyFrame: (f) => applyChecked(f),
    status: () => ({ day, lastSeq, lastMinute, running, pollDelayMs, jitterMs, timed, early: { ms: earlyMs, fromMs: earlyFromMs, ...early, off: now() < early.pausedUntil }, ...st, gaps: st.gaps.map((g) => ({ ...g })),
      patches: { fetched: pat.fetched, applied: pat.applied, symbols: pat.symbols, misses: pat.misses, off: pat.off, patching: pat.patching },
      rollup: rollup.stats(), catchUps: catchUps.map((c) => JSON.parse(JSON.stringify(c))) }),
    _step: step,
  }
}
