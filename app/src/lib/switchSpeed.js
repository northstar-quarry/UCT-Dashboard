// app/src/lib/switchSpeed.js — THE FIELD INSTRUMENT FOR CHART-SWITCH SPEED (2026-11-23).
//
// The goal is "key press to the charts drawn in under 40 ms for every member". Until this file that was
// measured only on a test rig. This counts it in each member's own page as HISTOGRAMS OF COUNTS: one small
// integer per (combination, time bucket). Nothing is kept per switch, and never a symbol.
//
// WHAT ONE SAMPLE IS
//   press   the `timeStamp` of the input event in flight when the board's setGroupSym ran
//           (hooks/handoffGroups.beginGroupSwitch): the key event of an arrow / Space / Enter, the click of a
//           row. It is the browser's own time for the input, so the wait for a busy main thread before the
//           handler ran is inside the sample.
//   frame   the clock, read inside the first animation-frame callback after EVERY chart of the linked group
//           has made its paint record for the new symbol (components/chart/paintLog.recordPaint: a FULL
//           pass WITH bars, the pass in which StockChart hands the new rows to its series). The callback is
//           asked for from a microtask after the last chart's pass, so it is queued behind the draw
//           callbacks the chart library asked for in that pass: the candles' draw calls of that frame have
//           run when the clock is read.
//   NOT IN IT: the rest of that frame (style, layout and paint of the page around the canvases), the
//           compositor and the GPU, the wait for vsync, the display. A member sees the frame about one
//           refresh interval after this stamp. A chart that shows the symbol with NO bars has not drawn it.
//
// WHAT IS COUNTED, AND ONLY THIS (SWITCH_* below are the whole vocabulary; the server holds the same lists,
// api/services/perf_beacon.py, pinned equal by tests/test_perf_beacon.py)
//   a cell   [timeframe class, device store on, trigger, route, inside the regular session] -> 11 counts,
//            one per bucket of SWITCH_BUCKET_EDGES_MS (0-16, 16-25, 25-33, 33-40, 40-50 ... 500+)
//   counters switches that produced no sample, by why (SWITCH_COUNTERS)
//   ds / scr / rest   the same samples once more, split by the device store's state (SWITCH_DS), by the screen the press
//            was made on (SWITCH_SCREEN) and by how the chart it showed had been waiting (SWITCH_REST): never a name
//   ethp     (2026-12-29) of the same samples, those of a chart that shows extended hours, split by whether the
//            device's extended-hours copy held the rows it drew (SWITCH_ETHP) and by session
//   live     (2026-12-30) of the same samples, those of a chart whose price is moving, by trigger and session: the picture AND its
//            current candle (SWITCH_LIVE)
// The timeframe class of a group is its FINEST chart's (a D + 1m pair is `intraday-1m`): the finest
// timeframe is the one whose rows are hardest to hold current. The route is the slowest any chart of the
// group took (SWITCH_ROUTE is in that order).
//
// COST. The press: one read of the event in flight, a few comparisons, one small record, and (2026-12-29) the
// screen: one walk up from the pressed element for a host that names itself, else one read of the path. A chart's paint
// pass: one call that returns at once unless a switch is waiting for it, and then one look at the entry the chart
// drew (`ethp`, the device store on). The clock is read and the count
// made in the frame callback, never in the handler. No timer, no listener on the key path. (`live`: one look per chart in that
// callback; only while a chart's candle is still missing there, one more look per frame up to the last bucket's edge, then one every
// LIVE_REST_MS by a timer, LIVE_WAIT_MS at most.)
//
// SENT by lib/perfBeacon.js (the existing real-user report, same door, same server switch), which finds this
// module through `window.__uctSwitchSpeed` and never imports it: the beacon's chunk stays what it was.
//
// ⛔ ZERO IMPORTS. The handoff wires this in (hooks/useSymbolHandoff.js); it must cost that chunk only itself.

export const SWITCH_VERSION = 1
/** Upper edges of the first ten buckets, in ms; the eleventh is "this and above". A sample of exactly an
 *  edge belongs to the bucket ABOVE it, so "under 40 ms" is exactly the buckets below the 40 edge. */
export const SWITCH_BUCKET_EDGES_MS = [16, 25, 33, 40, 50, 60, 100, 150, 250, 500]
export const SWITCH_UNDER_MS = 40
export const SWITCH_TF = ['intraday-1m', 'intraday-other', 'daily-plus']
export const SWITCH_TRIGGER = ['list-key', 'click', 'typed', 'other', 'tf', 'range']
export const SWITCH_ROUTE = ['other', 'decision', 'now', 'deferred', 'daily-hold', 'prepare']
/**
 * ⭐ (2026-12-08) THE DEVICE STORE'S STATE FOR THE SWITCH (`ds`), per sample, for the group's finest chart (data/deviceStore
 * source.deviceStoreDs names it; the server holds the same list, pinned equal). 'unknown' is also any name not in this list.
 *   off:killed        a server kill or purge              off:stored-0      the member's Off ('0')
 *   off:stored-other  a stored value that is no choice    off:rollout       the code-level default is off
 *   off:metered       Data Saver / cellular / 2g-3g       off:no-media      no matchMedia
 *   off:media-pointer the primary pointer is not fine     off:media-hover   the primary input cannot hover
 *   off:media-width   a mouse, but a window under 1025px  off:media         the desktop query failed otherwise
 *   no-worker         the client or its worker failed     no-opfs           no OPFS sync access (no engine)
 *   no-quota          the pack is not held for want of room
 *   starting          on, no facts yet                    seeding           on, this timeframe's pack not held yet
 *   gap               held, the minute feed has a regular-session hole today (no intraday copy is served)
 *   ready             held, no hole                       unserved          the device never serves this timeframe
 *   held:no-room      (2026-12-12, APPENDED: the list is sent by index) held, but a "no room" stands for it: its next
 *                     build cannot land (an older build may paint)
 *   held:expired      (2026-12-29, APPENDED) held, but it no longer serves: every read of it answers null until the
 *                     night's build lands, so the switch reads the server (a returning browser's first minutes of a day)
 */
export const SWITCH_DS = ['unknown', 'off:killed', 'off:stored-0', 'off:stored-other', 'off:rollout', 'off:metered', 'off:no-media', 'off:media-pointer', 'off:media-hover', 'off:media-width', 'off:media', 'no-worker', 'no-opfs', 'no-quota', 'starting', 'seeding', 'gap', 'ready', 'unserved', 'held:no-room', 'held:expired']
export const SWITCH_COUNTERS = ['superseded', 'abandoned', 'unpressed', 'untracked', 'unclocked', 'overflow', 'released']
/**
 * ⭐ (2026-12-29) THE SCREEN A SWITCH WAS MADE ON (`scr`), per sample: the members' share fell 21 points in two sessions
 * and nothing stored said on which screen (the report's `page` is where the page was when it SENT, and is not kept).
 * A fixed list, sent by index and APPEND ONLY (the server holds the same one, pinned equal by
 * tests/test_perf_beacon_screen.py). Never a path, a ticker or anything typed: a press is one of these eleven or 'other'.
 *   unknown    never sent: what the server names the samples of a page from before this list
 *   charts     the /charts board                  screener   the /screener boards
 *   themes     a row of the Themes widget         terminal   /terminal
 *   popup      the ticker popup, on any page      dark-pool  /dark-pool
 *   review     the screener's Review charts       research   /research/SYM
 *   breadth    the breadth drill (/breadth)       other      any other page
 */
export const SWITCH_SCREEN = ['unknown', 'charts', 'screener', 'themes', 'terminal', 'popup', 'dark-pool', 'review', 'research', 'breadth', 'other']
/** A chart host that is NOT its route's own screen (the popup, the Themes widget, Review charts) wears this on its root
 *  element, its value one SWITCH_SCREEN name; a value outside the list is not a name, and the route decides. */
export const SWITCH_SCREEN_ATTR = 'data-switch-screen'
/**
 * ⭐ (2026-12-29) HOW THE CHART A PRESS SHOWED HAD BEEN WAITING (`rest`), per sample. A chart drawn ahead on the hidden layer
 * can be at REST when a press shows it (components/chart/boardLayer.js useLayerRest, `visibility: hidden`), and showing it
 * then restyles its whole subtree in the press's own frame: traced on two charts, 5 to 45 elements a press before the rest
 * and ~800 after it, 10-13 ms at normal speed and 13-53 at 3x CPU. The rigs press every few seconds and hardly ever meet
 * it; a member who reads the chart does. Sent by index, APPEND ONLY (pinned equal by tests/test_perf_beacon_rest.py):
 *   unknown   never sent: what the server names the samples of a page from before this list
 *   none      the press showed no waiting chart: every chart was drawn for it
 *   awake     it showed one (or more), none of them at rest
 *   resting   at least one chart it showed was at rest
 */
export const SWITCH_REST = ['unknown', 'none', 'awake', 'resting']
/**
 * ⭐ (2026-12-29) WHAT AN EXTENDED CHART WAS DRAWN FROM (`ethp`), per sample, by session: whether the device's
 * extended-hours copies answer members' presses at all, and how fast where they do. Asked at each chart's FIRST drawn
 * pass of the switch (setSwitchEnv `ethp`), so an answer that lands between that pass and the frame changes nothing.
 * Only charts such a copy could answer are asked (extended hours, intraday, no date, not the 24-hour view); a switch
 * with none of them has no `ethp`. A group counts as its WEAKEST such chart, so the names stand weakest first:
 *   none     no extended copy's rows           copy     the copy alone, no server answer
 *   joined   the copy's rows with a server answer on them: asked ahead of the press, or waited for
 * Sent by index, the server holds the same list (tests/test_perf_beacon_ethp.py). ⛔ A CLOSED LIST: a server refuses a
 * report naming an index it does not hold, so a fourth kind needs a key of its own (as `dsx`).
 */
export const SWITCH_ETHP = ['none', 'joined', 'copy']
/**
 * ⭐⭐ (2026-12-30, a member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current
 * price and corect current cnadle") THE PICTURE AND ITS CURRENT CANDLE (`live`). Every sample above ends at the picture. On an
 * intraday chart in a running session the current candle came 0.3 to 1.2 s after it, and nothing this page sends said so. Of the
 * samples whose group has such a chart (setSwitchEnv `live`), by [trigger, regular session], each one once:
 *   candle    press -> the frame in which every such chart of the group has the stream's running candle, its picture included
 *   picture   ...and the same presses' pictures alone (as many as `candle`)
 *   quiet     (the picture's time) there was no candle to wait for: nothing traded (LIVE_OPEN_MS, LIVE_WAIT_MS)
 *   left      (the picture's time) another press, a closed chart, a hidden page or the report came first
 * Sent by index, the server holds the same list (tests/test_perf_beacon_live.py). ⛔ A CLOSED LIST, as SWITCH_ETHP.
 */
export const SWITCH_LIVE = ['picture', 'candle', 'quiet', 'left']
/** The page's word on one chart (setSwitchEnv `live`; prefetch `liveCandle` answers with these): nobody has it on the stream, asked
 *  for, its connection open with no candle yet, the running candle is there, ...and its last trade came after the press. */
export const LIVE_STATE = { NOBODY: 0, ASKED: 1, OPEN: 2, THERE: 3, AFTER: 4 }
/** The server sends a new connection the candles it has at once. One that comes this long after the opening, by a trade made after the
 *  press, is that trade: until then there was none to show... */
export const LIVE_OPEN_MS = 1500
/** ...and this long after the picture nothing is waited for any more: `quiet` where the connection stood open all along, else the
 *  candle IS late, and counts in the last bucket. */
export const LIVE_WAIT_MS = 5000
/** From the last bucket's edge on (500 ms after the press) a candle has one bucket left to be in: no look a frame any more, which would
 *  keep the page drawing frames for a ticker nobody trades, but one this often. */
export const LIVE_REST_MS = 250
/** (2026-12-09) WHICH RULE HELD A `daily-hold` switch (hooks/useSymbolHandoff dailyHoldWhy). The members' field data
 *  said only `daily-hold`, 2 of 24 within 60 ms; the report now counts each held switch under its rule(s), per trigger:
 *  `holds`, one pair [switches, of them under SWITCH_GOAL_MS] per (trigger, rule), trigger-major, sent only when one is
 *  not zero (api/services/perf_beacon.py holds the same list; a report from before has no `holds`). */
export const SWITCH_HOLD_WHY = ['promote', 'deep-uncounted', 'deep-device', 'deep-short']
/** (owner ruling 2026-12-04) the goal, press -> pixels; an edge of SWITCH_BUCKET_EDGES_MS (the `holds` pairs' second) */
export const SWITCH_GOAL_MS = 60
/** At most this many cells are ever opened between two sends; a sample for one more is counted `overflow`. */
export const MAX_SWITCH_CELLS = 64
/** No count grows past this (the server refuses a larger one). */
export const MAX_SWITCH_COUNT = 100000
/** ...and no more than this many samples in all are counted between two sends (one every 1.2 s for two hours,
 *  without a pause): the rest are `overflow`. The server refuses a report that holds more, and takes no more
 *  than this from one sender in an hour, so one sender cannot outweigh every member in a pooled share. */
export const MAX_SWITCH_TOTAL = 6000
/** A sample outside 0..this is not a switch time (a clock mismatch, a page that slept): counted `unclocked`. */
export const MAX_SWITCH_MS = 60000
/** Where lib/perfBeacon.js finds `{take, peek}`, and ChartPane `hint`. Both hold the same literal; their tests pin
 *  them equal (perfBeacon.test, chart/pane/ChartPane.switchSpeedDoor.test). */
export const SWITCH_SPEED_GLOBAL = '__uctSwitchSpeed'

// trigger codes (indexes of SWITCH_TRIGGER)
//   list-key    ArrowUp / ArrowDown / Space outside a text field: walking a list
//   click       ANY pointer event that changed the symbol: a list row, an alert row, a menu, a badge on the chart
//               (not only lists, so the name does not say "list"), a search result excepted
//   typed       a key pressed in a text field (the Enter of a typed ticker), a form submit, or the chart
//               header's search told us so (hintSwitchTrigger: a picked result is a click, and is typed)
//   other       any other input event (a hotkey outside a text field)
export const TRIGGER_LIST_KEY = 0
export const TRIGGER_CLICK = 1
export const TRIGGER_TYPED = 2
export const TRIGGER_OTHER = 3
// ⭐ (2026-12-09) ONE CHART'S OWN PRESS, the owner's "every switch" beyond the symbol (APPENDED: the four above keep their
// codes). The same sample: the input event's timeStamp to the first frame after the chart drew the answer.
//   tf      a timeframe button or menu choice on a pane (ChartPane handleTf): drawn = the chart's first paint record WITH
//           bars of the timeframe pressed (a full pass or a double-buffer flip)
//   range   a range button (StockChart applyRange: 3M ... Origin): drawn = the chart's view moved (its visible-range
//           change, which the library paints in its next frame); an Origin that must load history first counts its wait
export const TRIGGER_TF = 4
export const TRIGGER_RANGE = 5
// route codes (indexes of SWITCH_ROUTE), slowest last; a group's route is the highest any chart reported
//   other       nothing reported how it was shown (a member that paints itself)
//   decision    decided in the press (handoffGroups.decideGroupShow): one synchronous render
//   now         not decided in the press, but every chart held its rows: shown from the handoff's effect
//               (at most the wait for its panes' columns)
//   deferred    the burst rule held the request first (useSymbolSettle BURST_SETTLE_MS), then as `now`
//   daily-hold  a D/W/M chart had to promote or join its set first (the bounded daily prepare)
//   prepare     an intraday chart had to wait for rows (the intraday prepare: the server, the lake or the device)
export const ROUTE_OTHER = 0
export const ROUTE_DECISION = 1
export const ROUTE_NOW = 2
export const ROUTE_DEFERRED = 3
export const ROUTE_DAILY_HOLD = 4
export const ROUTE_PREPARE = 5

const C_SUPERSEDED = 0   // a newer press on the same group came before this one's frame
const C_ABANDONED = 1    // the page was hidden while it waited (no frame is drawn for a hidden page)
const C_UNPRESSED = 2    // the symbol changed with no input event in flight (a link, a restore): not a press
const C_UNTRACKED = 3    // a chart of the group carries no paint identity, so its draw cannot be seen
const C_UNCLOCKED = 4    // the press or the sample had no usable time (see MAX_SWITCH_MS)
const C_OVERFLOW = 5     // more than MAX_SWITCH_CELLS combinations, or MAX_SWITCH_TOTAL samples, between two sends
const C_RELEASED = 6     // the event in flight was a key's RELEASE: never timed (the sample would start a key-hold late)

const NB = SWITCH_BUCKET_EDGES_MS.length + 1
const N_TF = SWITCH_TF.length
const N_TRIG = SWITCH_TRIGGER.length
const N_ROUTE = SWITCH_ROUTE.length
const N_CELLS = N_TF * 2 * N_TRIG * N_ROUTE * 2
const _counts = new Uint32Array(N_CELLS * NB)
const _used = new Uint8Array(N_CELLS)
const _counters = new Uint32Array(SWITCH_COUNTERS.length)
// `ds` (2026-12-08): the same samples once more, per [timeframe class, ds] (SWITCH_DS); never more than the cells hold
const N_DS = SWITCH_DS.length
const _DS_INDEX = new Map(SWITCH_DS.map((n, i) => [n, i]))
const _dsCounts = new Uint32Array(N_TF * N_DS * NB)
const _dsUsed = new Uint8Array(N_TF * N_DS)
const N_HOLD = SWITCH_HOLD_WHY.length
const _holds = new Uint32Array(N_TRIG * N_HOLD * 2)
// `scr` (2026-12-29): the same samples once more, per screen (SWITCH_SCREEN); never more than the cells hold
const N_SCREEN = SWITCH_SCREEN.length
const _SCREEN_INDEX = new Map(SWITCH_SCREEN.map((n, i) => [n, i]))
const SCREEN_OTHER = _SCREEN_INDEX.get('other')
// a route that is one screen, by its first path segment (App.jsx); every other page is 'other'
const _ROUTE_SCREEN = new Map(['charts', 'screener', 'terminal', 'dark-pool', 'research', 'breadth'].map((n) => [n, _SCREEN_INDEX.get(n)]))
const _scrCounts = new Uint32Array(N_SCREEN * NB)
const _scrUsed = new Uint8Array(N_SCREEN)
// `rest` (2026-12-29): ...and once more by how the chart shown had been waiting (SWITCH_REST), a record's own `rest`
const N_REST = SWITCH_REST.length
const [REST_NONE, REST_AWAKE, REST_RESTING] = ['none', 'awake', 'resting'].map((n) => SWITCH_REST.indexOf(n))
const _restCounts = new Uint32Array(N_REST * NB)
const _restUsed = new Uint8Array(N_REST)
// `ethp` (2026-12-29): of the same samples, per [SWITCH_ETHP, regular session]; never more than the cells of that session hold
const _ETHP_INDEX = new Map(SWITCH_ETHP.map((n, i) => [n, i]))
const N_ETHP = SWITCH_ETHP.length * 2
const _ethpCounts = new Uint32Array(N_ETHP * NB)
const _ethpUsed = new Uint8Array(N_ETHP)
// `live` (2026-12-30): of the same samples, per [trigger, regular session, SWITCH_LIVE]
const N_LIVE = SWITCH_LIVE.length
const [LIVE_PICTURE, LIVE_CANDLE, LIVE_QUIET, LIVE_LEFT] = SWITCH_LIVE.map((_, i) => i)
const _liveCounts = new Uint32Array(N_TRIG * 2 * N_LIVE * NB)
const _liveUsed = new Uint8Array(N_TRIG * 2 * N_LIVE)
/** group -> a counted press whose charts' running candles are not all there yet (`_follow`) */
const _late = new Map()
let _restAsked = false
let _cellsUsed = 0
let _total = 0

/** group -> the switch waiting for its frame: { sym, t0, trig, route, members, drawn, all, ready } */
const _pending = new Map()
let _hint = -1
let _store = false
let _eth = null        // (2026-12-29) asks "are the extended-hours copies switched on for this device"; called ONLY as a report is built
let _ds = null
let _ethp = null
let _live = null
let _rth = null
let _rthAt = -Infinity
let _rthVal = 0
let _frameAsked = false
let _armed = false
let _listening = false
let _clock = () => performance.now()

const _bump = (i) => { if (_counters[i] < MAX_SWITCH_COUNT) _counters[i] += 1 }

/** The bucket (0..10) of a time in ms. */
export function switchBucketOf(ms) {
  let b = 0
  while (b < SWITCH_BUCKET_EDGES_MS.length && ms >= SWITCH_BUCKET_EDGES_MS[b]) b += 1
  return b
}

const _MINUTES = /^\d+$/
/** The class (an index of SWITCH_TF) of a timeframe code: '1'; any other count of minutes; D/W/M and anything else. */
export function switchTfClass(code) {
  const s = String(code)
  if (s === '1') return 0
  return _MINUTES.test(s) ? 1 : 2
}

// input events: 1 a key, 2 a pointer, 3 a form event. Anything else in flight (a timer's task, a message,
// a load) is not a press.
// ⛔ A KEY EVENT IS KNOWN BY ITS SHAPE (`key`, `repeat`), NEVER BY ITS NAME. This file listens for no key and spells
// no key event's name: pages/command/keyListenerCensus.test.js counts every such string outside a listener call as
// a suspected listener, and it is right to (that is how a registration through a variable shows up).
const _KIND = new Map([
  ['click', 2], ['auxclick', 2], ['dblclick', 2], ['mousedown', 2], ['mouseup', 2], ['pointerdown', 2],
  ['pointerup', 2], ['touchstart', 2], ['touchend', 2],
  ['submit', 3], ['change', 3], ['input', 3],
])
function _kindOf(ev) { return typeof ev.key === 'string' && typeof ev.repeat === 'boolean' ? 1 : (_KIND.get(ev.type) || 0) }
function _classify(ev) {
  const kind = _kindOf(ev)
  if (!kind) return -1
  const t = ev.target
  const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable === true)
  if (kind === 1) {
    if (typing) return TRIGGER_TYPED
    const k = ev.key
    return k === 'ArrowDown' || k === 'ArrowUp' || k === ' ' || k === 'Spacebar' ? TRIGGER_LIST_KEY : TRIGGER_OTHER
  }
  if (kind === 2) return TRIGGER_CLICK
  return typing || ev.type === 'submit' ? TRIGGER_TYPED : TRIGGER_OTHER
}

/** The event being dispatched right now, as the browser reports it (undefined outside a dispatch). */
// ⭐ (2026-12-01, zero-network C1) the real-user interaction instrument (lib/interactionSpeed.js, started by the
// after-load beacon chunk) hears of each timed press and each sample, through its global, never an import: one lookup.
const INTERACTION_GLOBAL = '__uctInteractionSpeed'
function _rum() { try { return (typeof window !== 'undefined' && window[INTERACTION_GLOBAL]) || null } catch { return null } }

function _eventInFlight() {
  try { return (typeof window !== 'undefined' && window.event) || null } catch { return null }
}

function _onVisibility() {
  try { if (document.visibilityState !== 'hidden') return } catch { return }
  for (const g of [..._pending.keys()]) { _pending.delete(g); _bump(C_ABANDONED) }
  _allLeft()
}

/**
 * ⭐ (2026-12-29) THE SCREEN OF THE PRESS `ev` (an index of SWITCH_SCREEN, never 0): the nearest element above the
 * pressed one that names itself (SWITCH_SCREEN_ATTR), else the route's own screen, else 'other'. Read in the press's own
 * task: by the frame the popup may be closed and the route another. One ancestor walk and one read of the path; no
 * layout, no clock. A key pressed with nothing focused has the body as its target: the route decides.
 */
export function switchScreenOf(ev) {
  try {
    const t = ev && ev.target
    const host = t && typeof t.closest === 'function' ? t.closest(`[${SWITCH_SCREEN_ATTR}]`) : null
    const named = host ? _SCREEN_INDEX.get(host.getAttribute(SWITCH_SCREEN_ATTR)) : 0
    if (named > 0) return named
    return _ROUTE_SCREEN.get(String(window.location.pathname).split('/')[1] || '') || SCREEN_OTHER
  } catch { return SCREEN_OTHER }
}

/**
 * ⭐ (2026-12-09) ONE CHART'S PRESS: `kind` 'tf' (TRIGGER_TF, `tf` the code pressed) or 'range' (TRIGGER_RANGE, `tf` the
 * chart's own timeframe), on the chart painting under `member` (chart/paintLog PaintMemberContext). Called in the
 * handler's own task; the event in flight is the press. Waits under the member itself as its group: a newer press on the
 * same chart supersedes it, a symbol switch's group never meets it. A chart with no identity cannot be seen drawing.
 */
function chartPress(kind, member, tf) {
  const trig = kind === 'tf' ? TRIGGER_TF : kind === 'range' ? TRIGGER_RANGE : -1
  if (trig < 0) return
  if (_late.size && trig === TRIGGER_TF) _left(member, null)
  if (!member || tf == null) { _bump(C_UNTRACKED); return }
  if (_pending.size && _pending.delete(member)) _bump(C_SUPERSEDED)
  const ev = _eventInFlight()
  if (ev && typeof ev.key === 'string' && typeof ev.repeat === 'boolean' && String(ev.type).endsWith('up')) { _bump(C_RELEASED); return }
  const evKind = ev ? _kindOf(ev) : 0
  if (!evKind) { _bump(C_UNPRESSED); return }
  const t0 = ev.timeStamp
  if (typeof t0 !== 'number' || !(t0 > 0)) { _bump(C_UNCLOCKED); return }
  const code = String(tf)
  _pending.set(member, { sym: null, chart: trig, want: code, t0, trig, kind: evKind, scr: switchScreenOf(ev), route: ROUTE_OTHER, members: [{ key: member, tf: () => code }], drawn: 0, all: 1, ready: false })
  if (!_listening) {
    _listening = true
    try { document.addEventListener('visibilitychange', _onVisibility) } catch { /* no document */ }
  }
}

/** A range press's chart moved its view (StockChart's visible-range change): the library draws it in its next frame. */
function viewMoved(member) {
  if (!_pending.size || !member) return
  const p = _pending.get(member)
  if (p && p.chart === TRIGGER_RANGE && !p.ready) { p.ready = true; _armFrame() }
}

/**
 * THE PRESS (handoffGroups.beginGroupSwitch calls this before it decides, in the handler's own task).
 * `members`: the group's registered members (a Map of { key, tf() }): `key` is the identity its chart paints
 * under (chart/paintLog PaintMemberContext). Reads no clock and asks for no frame.
 */
function switchPress(scope, group, sym, members) {
  if (_pending.size && _pending.delete(group)) _bump(C_SUPERSEDED)
  if (_late.size) _left(group, members)
  const ev = _eventInFlight()
  // A key's RELEASE is not a press. Nothing switches a symbol on one today (lib/switchSpeed.keyupRail.test.js reads the
  // source for it); if something ever does, the field data says so here instead of reporting the switch faster than it
  // was. Known by shape and by how its name ends: this file spells no key event's name (see _classify).
  if (ev && typeof ev.key === 'string' && typeof ev.repeat === 'boolean' && String(ev.type).endsWith('up')) { _bump(C_RELEASED); return }
  let trig = ev ? _classify(ev) : -1
  if (trig < 0) { _bump(C_UNPRESSED); return }
  if (_hint >= 0) trig = _hint
  const t0 = ev.timeStamp
  if (typeof t0 !== 'number' || !(t0 > 0)) { _bump(C_UNCLOCKED); return }
  const n = members ? members.size : 0
  if (!n || n > 30) { _bump(C_UNTRACKED); return }
  const list = []
  for (const m of members.values()) {
    if (!m || !m.key || typeof m.tf !== 'function') { _bump(C_UNTRACKED); return }
    list.push(m)
  }
  const kind = _kindOf(ev)
  _pending.set(group, { sym, t0, trig, kind, scr: switchScreenOf(ev), route: ROUTE_OTHER, members: list, drawn: 0, all: (1 << n) - 1, ready: false })
  const rum = _rum()
  if (rum) { try { rum.flip(trig, t0, kind) } catch { /* a measurement only */ } }
  if (!_listening) {
    _listening = true
    try { document.addEventListener('visibilitychange', _onVisibility) } catch { /* no document */ }
  }
}

/** The group's charts were all shown in the press (the decision). */
function switchDecided(group, sym) {
  const p = _pending.get(group)
  if (p && p.sym === sym && p.route < ROUTE_DECISION) p.route = ROUTE_DECISION
}

/** (tests, and the page through SWITCH_SPEED_GLOBAL `chart` / `moved`) */
export { chartPress, viewMoved }

/** What the handoff hands to handoffGroups.observeGroupSwitches. */
export const switchObserver = { press: switchPress, decided: switchDecided }

/** A chart of `group` took this route to `sym` (a ROUTE_* code); the slowest one reported is the group's.
 *  `why` (ROUTE_DAILY_HOLD only): the index in SWITCH_HOLD_WHY of the rule that held that chart; every chart's is kept. */
export function noteSwitchRoute(group, sym, code, why = -1) {
  if (!_pending.size) return
  const p = _pending.get(group)
  if (!p || p.sym !== sym) return
  if (code > p.route) p.route = code
  if (code === ROUTE_DAILY_HOLD && Number.isInteger(why) && why >= 0 && why < N_HOLD) p.holds = (p.holds || 0) | (1 << why)
}

/**
 * The trigger of the switch the caller is about to make, when the caller knows better than the event does
 * (a TRIGGER_* code), or -1 to forget it. Set it, call setGroupSym, clear it: the same task.
 */
export function hintSwitchTrigger(code) {
  _hint = Number.isInteger(code) && code >= 0 && code < N_TRIG ? code : -1
}

/** This page's facts: is the device store on (one answer per page load), a function saying whether the
 *  regular session is open now (asked in the frame callback, at most every 30 s), `ds`: a function naming the device
 *  store's state for a chart of a timeframe code (a SWITCH_DS name; asked in the frame callback, once per sample: it must
 *  be a cached read), and `eth` (2026-12-29): a FUNCTION answering true / false, are the extended-hours copies switched
 *  on for this device. It is not called here, nor at a press or a frame: only when a report is built (_snapshot), since
 *  the page's first ask fixes the answer for the page load. Anything but a function, or any other answer: not said.
 *  `ethp` (2026-12-29): a function (paint identity, symbol, timeframe) naming what that chart just drew from (a
 *  SWITCH_ETHP name), or null where no extended copy could answer it; asked in the chart's own paint pass: a cached read.
 *  `live` (2026-12-30): a function (paint identity, symbol, timeframe, ms since the press) naming where that chart stands with its
 *  running candle (a LIVE_STATE), or null where it has none to wait for; asked in the frame callback: a cached read. */
export function setSwitchEnv({ store = false, rth = null, ds = null, eth = null, ethp = null, live = null } = {}) {
  _store = !!store
  _live = typeof live === 'function' ? live : null
  _ethp = typeof ethp === 'function' ? ethp : null
  _eth = typeof eth === 'function' ? eth : null
  _ds = typeof ds === 'function' ? ds : null
  _rth = typeof rth === 'function' ? rth : null
  _rthAt = -Infinity
}

function _rthNow(now) {
  if (now - _rthAt > 30000 || now < _rthAt) {
    _rthAt = now
    try { _rthVal = _rth && _rth() ? 1 : 0 } catch { _rthVal = 0 }
  }
  return _rthVal
}

/** `m`, a chart of the switch `p`, made its first drawn pass of `sym`: keep what it drew from (SWITCH_ETHP), the group's
 *  weakest. No name (null, another word, a throw): this chart says nothing. */
function _noteDrawnFrom(p, m, sym, tf) {
  if (!_ethp) return
  let v
  try { v = _ETHP_INDEX.get(_ethp(m.key, sym, tf ?? m.tf())) } catch { return }
  if (v !== undefined && !(p.from <= v)) p.from = v
}

/**
 * A CHART'S PAINT RECORD (chart/paintLog.recordPaint hands every pass of a chart that has an identity).
 * Returns at once unless a switch is waiting; a pass with no bars, or one that re-set nothing, drew nothing.
 * ⭐ (2026-11-27) 'flip': the double buffer showed a pane already painted with the symbol (chart/useDoubleBuffer.js),
 * recorded in the flip's commit, so the stamp is the flip's own frame. `rested` (a flip's, 2026-12-29): that pane's layer
 * was at rest until now; the press is filed under the worst of the panes it showed (SWITCH_REST).
 */
export function chartPainted(key, sym, bars, mode, tf = null, rested = false) {
  if (!_pending.size || (mode !== 'full' && mode !== 'flip') || !(bars > 0)) return
  const rest = mode === 'flip' ? (rested === true ? REST_RESTING : REST_AWAKE) : REST_NONE
  // a timeframe press waits for its own chart's paint OF THE TIMEFRAME PRESSED (a pass of the old one is not the answer)
  const own = key ? _pending.get(key) : null
  if (own && own.chart === TRIGGER_TF && !own.ready && tf != null && String(tf) === own.want) { own.rest = rest; own.shown = sym; _noteDrawnFrom(own, own.members[0], sym, tf); own.ready = true; _armFrame() }
  for (const p of _pending.values()) {
    if (p.ready || p.chart || p.sym !== sym) continue
    const ms = p.members
    for (let i = 0; i < ms.length; i++) {
      if (ms[i].key === key) {
        if (!(p.drawn & (1 << i))) _noteDrawnFrom(p, ms[i], sym, tf)
        p.drawn |= 1 << i
        if (!(p.rest >= rest)) p.rest = rest
        break
      }
    }
    if (p.drawn === p.all) { p.ready = true; _armFrame() }
  }
}

function _armFrame() {
  if (_armed || _frameAsked) return
  _armed = true
  try { queueMicrotask(_askFrame) } catch { Promise.resolve().then(_askFrame) }
}
function _askFrame() {
  _armed = false
  if (_frameAsked || typeof requestAnimationFrame !== 'function') return
  _frameAsked = true
  requestAnimationFrame(_onFrame)
}
/** THE STAMP: the only place the clock is read and a count made. */
function _onFrame() {
  _frameAsked = false
  let now = -1
  if (_late.size) _lookAll(now = _clock())
  for (const [g, p] of _pending) {
    if (!p.ready) continue
    if (now < 0) now = _clock()
    _pending.delete(g)
    _count(g, p, now)
  }
  if (_late.size) _lookAgain(now)
}

function _lookAll(now) { for (const [g, f] of _late) _look(g, f, now) }
/** Some charts still wait for their candle: the next look, at the next frame while one of them can still make a bucket of its own. */
function _lookAgain(now) {
  for (const f of _late.values()) if (now - f.p.t0 < SWITCH_BUCKET_EDGES_MS[NB - 2]) { _askFrame(); return }
  if (_restAsked) return
  _restAsked = true
  setTimeout(_onRest, LIVE_REST_MS)
}
function _onRest() {
  _restAsked = false
  if (!_late.size) return
  const now = _clock()
  _lookAll(now)
  if (_late.size) _lookAgain(now)
}

/** Where chart `i` of the press `p` stands with its running candle (a LIVE_STATE), or -1: it has none to wait for. */
function _liveState(p, i, now) {
  const m = p.members[i]
  try {
    const v = _live(m.key, p.sym ?? p.shown, m.tf(), now - p.t0)
    return typeof v === 'number' && v >= 0 && v <= LIVE_STATE.AFTER ? v : -1
  } catch { return -1 }
}
/** Chart `i` still waits, in state `v`: was its candle ever asked for, and since when has its connection been open? */
function _stillWaits(f, i, v, now) {
  f.need |= 1 << i
  if (v !== LIVE_STATE.NOBODY) f.asked |= 1 << i
  if (v !== LIVE_STATE.OPEN) f.open[i] = -1
  else if (!(f.open[i] >= 0)) f.open[i] = now
}
/** The press `p` was counted just now, its picture in bucket `b`: with the running candle of every chart that has one? Else it waits
 *  for them (`_late`, `_lookAgain`). */
function _follow(g, p, now, b, rth) {
  if (!_live || p.chart === TRIGGER_RANGE) return
  const f = { p, b, rth, at: now, need: 0, asked: 0, open: [], seen: false, slow: false }
  let any = false
  for (let i = 0; i < p.members.length; i++) {
    const v = _liveState(p, i, now)
    if (v < 0) continue
    any = true
    if (v >= LIVE_STATE.THERE) f.seen = true
    else _stillWaits(f, i, v, now)
  }
  if (!any) return
  if (f.need) _late.set(g, f)
  else _settle(f, LIVE_CANDLE, b)
}
function _look(g, f, now) {
  const p = f.p
  for (let i = 0; i < p.members.length; i++) {
    if (!(f.need & (1 << i))) continue
    const v = _liveState(p, i, now)
    // the chart was closed, went to a date, or its session ended
    if (v < 0 || (v === LIVE_STATE.NOBODY && f.asked & (1 << i))) { _late.delete(g); _settle(f, LIVE_LEFT, f.b); return }
    if (v < LIVE_STATE.THERE) { _stillWaits(f, i, v, now); continue }
    if (v === LIVE_STATE.THERE) f.seen = true
    else if (f.open[i] >= 0 && now - f.open[i] >= LIVE_OPEN_MS) f.slow = true
    f.need &= ~(1 << i)
  }
  if (f.need) {
    if (now - f.at < LIVE_WAIT_MS) return
    f.slow = p.members.every((_, i) => !(f.need & (1 << i)) || (f.open[i] >= 0 && now - f.open[i] >= LIVE_OPEN_MS))
  }
  _late.delete(g)
  // (`seen`: one of its charts had the candle, so there was one)
  _settle(f, f.slow && !f.seen ? LIVE_QUIET : LIVE_CANDLE, switchBucketOf(now - p.t0))
}
/** The one count of a followed press: under `what`, `b` the bucket of its candle (LIVE_CANDLE) or of its picture. */
function _settle(f, what, b) {
  const at = (w) => (f.p.trig * 2 + f.rth) * N_LIVE + w
  const add = (w, k) => { _liveUsed[at(w)] = 1; if (_liveCounts[at(w) * NB + k] < MAX_SWITCH_COUNT) _liveCounts[at(w) * NB + k] += 1 }
  if (what === LIVE_CANDLE) add(LIVE_PICTURE, f.b)
  add(what, what === LIVE_CANDLE ? b : f.b)
}
/** A newer press on `group`, or on one of its charts (`members`; a timeframe press is its own chart's group): whatever still waited for
 *  its candle there was left before it came. */
function _left(group, members) {
  const keys = new Set([group])
  if (members) for (const m of members.values()) if (m) keys.add(m.key)
  for (const [g, f] of _late) {
    if (!keys.has(g) && !f.p.members.some((m) => keys.has(m.key))) continue
    _late.delete(g)
    _settle(f, LIVE_LEFT, f.b)
  }
}
function _allLeft() { for (const f of _late.values()) _settle(f, LIVE_LEFT, f.b); _late.clear() }

function _count(g, p, now) {
  const dt = now - p.t0
  if (!(dt >= 0) || dt > MAX_SWITCH_MS) { _bump(C_UNCLOCKED); return }
  // (the interaction instrument's own caps decide what it keeps: this report's are not its)
  const rum = _rum()
  // (a range press is no content type of the interaction report's: its own `switches` cell only)
  if (rum && p.chart !== TRIGGER_RANGE) { try { rum.content(p.trig, dt, p.kind) } catch { /* a measurement only */ } }
  let tf = N_TF - 1
  let code = null   // the finest chart's own timeframe code (the `ds` is its)
  const ms = p.members
  for (let i = 0; i < ms.length; i++) {
    let c = N_TF - 1
    let k = null
    try { k = ms[i].tf(); c = switchTfClass(k) } catch { c = N_TF - 1 }
    if (code === null || c < tf) code = k
    if (c < tf) tf = c
  }
  if (_total >= MAX_SWITCH_TOTAL) { _bump(C_OVERFLOW); return }
  const rth = _rthNow(now)
  const cell = (((tf * 2 + (_store ? 1 : 0)) * N_TRIG + p.trig) * N_ROUTE + p.route) * 2 + rth
  if (!_used[cell]) {
    if (_cellsUsed >= MAX_SWITCH_CELLS) { _bump(C_OVERFLOW); return }
    _used[cell] = 1
    _cellsUsed += 1
  }
  const b = switchBucketOf(dt)
  const i = cell * NB + b
  // (a sample the cell cannot count is counted nowhere: the server caps the holds and the `ds` rows by the cells)
  if (_counts[i] < MAX_SWITCH_COUNT) { _counts[i] += 1; _total += 1 } else return
  _follow(g, p, now, b, rth)
  // the screen of the same sample (the press's own; a record without one, or outside the list: 'other')
  const sc = p.scr > 0 && p.scr < N_SCREEN ? p.scr : SCREEN_OTHER
  _scrUsed[sc] = 1
  if (_scrCounts[sc * NB + b] < MAX_SWITCH_COUNT) _scrCounts[sc * NB + b] += 1
  // ...and how the chart it showed had been waiting (a range press shows none)
  const rs = p.rest > 0 && p.rest < N_REST ? p.rest : REST_NONE
  _restUsed[rs] = 1
  if (_restCounts[rs * NB + b] < MAX_SWITCH_COUNT) _restCounts[rs * NB + b] += 1
  // what its extended charts drew from (none asked, or none named: the sample is in no `ethp` row)
  if (p.from >= 0) {
    const e = p.from * 2 + rth
    _ethpUsed[e] = 1
    if (_ethpCounts[e * NB + b] < MAX_SWITCH_COUNT) _ethpCounts[e * NB + b] += 1
  }
  // a daily hold's rules (only for the group's route being that hold: a slower chart's route is the group's sample)
  if (p.route === ROUTE_DAILY_HOLD && p.holds) {
    for (let w = 0; w < N_HOLD; w++) {
      if (!(p.holds & (1 << w))) continue
      const h = (p.trig * N_HOLD + w) * 2
      if (_holds[h] < MAX_SWITCH_COUNT) _holds[h] += 1
      if (dt < SWITCH_GOAL_MS && _holds[h + 1] < MAX_SWITCH_COUNT) _holds[h + 1] += 1
    }
  }
  // the `ds` of the same sample, when the page names one (a name the list does not hold, or a throw: 'unknown')
  if (!_ds) return
  let d = 0
  try { d = _DS_INDEX.get(_ds(code)) ?? 0 } catch { d = 0 }
  const dc = tf * N_DS + d
  _dsUsed[dc] = 1
  if (_dsCounts[dc * NB + b] < MAX_SWITCH_COUNT) _dsCounts[dc * NB + b] += 1
}

/** One split's rows `[index, n0 .. n10]`, for the indexes that hold a sample. */
function _splitRows(used, counts) {
  const rows = []
  for (let s = 0; s < used.length; s++) if (used[s]) rows.push([s, ...counts.subarray(s * NB, (s + 1) * NB)])
  return rows
}

function _snapshot(reset) {
  const cells = []
  for (let c = 0; c < N_CELLS; c++) {
    if (!_used[c]) continue
    const rth = c % 2
    let r = (c - rth) / 2
    const route = r % N_ROUTE
    r = (r - route) / N_ROUTE
    const trig = r % N_TRIG
    r = (r - trig) / N_TRIG
    const store = r % 2
    const row = [(r - store) / 2, store, trig, route, rth]
    for (let b = 0; b < NB; b++) row.push(_counts[c * NB + b])
    cells.push(row)
  }
  const counters = Array.from(_counters)
  // a symbol that changed with no press is not worth a report of its own: it rides with the next one
  const worth = cells.length > 0 || counters.some((n, i) => n > 0 && i !== C_UNPRESSED)
  if (!worth) return null
  const ds = []
  for (let c = 0; c < N_TF * N_DS; c++) {
    if (!_dsUsed[c]) continue
    const row = [Math.floor(c / N_DS), c % N_DS]
    for (let b = 0; b < NB; b++) row.push(_dsCounts[c * NB + b])
    ds.push(row)
  }
  const scr = _splitRows(_scrUsed, _scrCounts)
  const rest = _splitRows(_restUsed, _restCounts)
  const ethp = []
  for (let e = 0; e < N_ETHP; e++) if (_ethpUsed[e]) ethp.push([e >> 1, e & 1, ..._ethpCounts.subarray(e * NB, (e + 1) * NB)])
  // (a press still waiting for its candle goes with ITS report, as `left`: the server holds these rows to the same report's cells)
  if (reset) _allLeft()
  const live = []
  for (let e = 0; e < _liveUsed.length; e++) {
    if (_liveUsed[e]) live.push([Math.floor(e / (2 * N_LIVE)), Math.floor(e / N_LIVE) % 2, e % N_LIVE, ..._liveCounts.subarray(e * NB, (e + 1) * NB)])
  }
  const holds = _holds.some((n) => n > 0) ? Array.from(_holds) : null
  // (2026-12-29) ONE answer for the report: are the extended-hours copies switched on for this device (setSwitchEnv `eth`)?
  // ⛔ ASKED HERE AND NOWHERE EARLIER: the first call of the page's ethSwitchOn() fixes its answer for the whole page load,
  // so a call at module load would decide it before the app's own sign-in answer has. A report is built only once a press
  // was counted (`worth` above), long after that. Not said, or a throw: the report goes without it (the server: 'unknown')
  let eth = null
  if (_eth) { try { eth = _eth() } catch { eth = null } }
  if (reset) { _counts.fill(0); _used.fill(0); _counters.fill(0); _holds.fill(0); _cellsUsed = 0; _total = 0; _dsCounts.fill(0); _dsUsed.fill(0); _scrCounts.fill(0); _scrUsed.fill(0); _restCounts.fill(0); _restUsed.fill(0); _ethpCounts.fill(0); _ethpUsed.fill(0); _liveCounts.fill(0); _liveUsed.fill(0) }
  const out = { v: SWITCH_VERSION, cells, counters }
  if (ds.length) out.ds = ds
  if (scr.length) out.scr = scr
  if (rest.length) out.rest = rest
  if (ethp.length) out.ethp = ethp
  if (live.length) out.live = live
  if (eth === true) out.eth = 1
  else if (eth === false) out.eth = 0
  if (holds) out.holds = holds
  return out
}

/**
 * Everything counted since the last take, as INTEGERS ONLY, and forget it; null when there is nothing worth
 * sending. `{ v, cells: [[tf, store, trigger, route, rth, n0 .. n10], ...], counters: [one per SWITCH_COUNTERS],
 * ds?: [[tf, ds, n0 .. n10], ...], scr?: [[screen, n0 .. n10], ...], rest?: [[state, n0 .. n10], ...],
 * ethp?: [[from, regular session, n0 .. n10], ...], live?: [[trigger, regular session, what, n0 .. n10], ...], eth?: 0 | 1 }`: the
 * first five numbers of a cell are indexes into the lists above, the others its counts per bucket; `ds` (only when it holds
 * a row) splits the same samples by SWITCH_DS instead, `scr` and `rest` (whenever a sample was counted) by SWITCH_SCREEN and
 * SWITCH_REST; `ethp` (only when it holds a row) the samples of extended charts by SWITCH_ETHP and session, `live` those of charts
 * whose price moves by SWITCH_LIVE; `eth` (only when the page answered): the extended-hours copies are switched on for this
 * device, asked as this is built.
 */
export function takeSwitchCounts() { return _snapshot(true) }
/** The same, without forgetting (a tester's read in the console: `__uctSwitchSpeed.peek()`). */
export function peekSwitchCounts() { return _snapshot(false) }

try {
  // `chart` / `moved` (2026-12-09): a chart's own timeframe / range press, and its view moving (ChartPane, StockChart)
  if (typeof window !== 'undefined') window[SWITCH_SPEED_GLOBAL] = { take: takeSwitchCounts, peek: peekSwitchCounts, hint: hintSwitchTrigger, env: () => ({ store: _store }), chart: chartPress, moved: viewMoved }
} catch { /* a locked-down host: nothing is sent */ }

/** Tests: forget everything counted and waiting. The page's facts (setSwitchEnv) are kept: the handoff sets them
 *  once per page load, and a rail that goes through the handoff must see what it set. */
export function __resetSwitchSpeedForTests() {
  _counts.fill(0); _used.fill(0); _counters.fill(0); _holds.fill(0); _cellsUsed = 0; _total = 0; _dsCounts.fill(0); _dsUsed.fill(0)
  _scrCounts.fill(0); _scrUsed.fill(0); _restCounts.fill(0); _restUsed.fill(0); _ethpCounts.fill(0); _ethpUsed.fill(0)
  _liveCounts.fill(0); _liveUsed.fill(0); _late.clear(); _restAsked = false
  _pending.clear()
  _hint = -1; _rthAt = -Infinity; _rthVal = 0
  _frameAsked = false; _armed = false
  _clock = () => performance.now()
}
/** Tests: the clock the frame callback reads. */
export function __setSwitchClockForTests(fn) { _clock = fn }
