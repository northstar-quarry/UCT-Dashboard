// app/src/lib/interactionSpeed.js — REAL-USER INTERACTION MONITORING (zero-network design C1, 2026-12-01).
//
// lib/switchSpeed.js times one thing: a chart switch, press to every chart of the group drawn. This file times what a
// member FEELS on every interaction, in every member's own page, as HISTOGRAMS OF COUNTS, and says where long frames
// spend their time. It is sent by lib/perfBeacon.js as a third kind of report (`kind: 'interactions'`).
//
// WHAT ONE SAMPLE IS (RUM_MEASURES)
//   input    the browser's own Event Timing for ONE interaction (an `interactionId`): the longest of its entries, from
//            the input's timestamp to the next paint after its handlers ran (8 ms granularity, the browser's). The
//            browser reports only entries of 16 ms and more: the interactions its own count says happened unseen
//            (performance.interactionCount, where it has it) are counted in the first bucket as `other`
//            (`fast-inferred`). A mark no entry met is NEVER a sample (`unmatched-mark`: it may not have been an
//            interaction at all). A browser without Event Timing per interaction (`interactionId`) gets no input
//            samples and no marks; content, scroll and long frames still count.
//   content  a switchSpeed sample (press to every chart of the group drawn WITH bars), forwarded from its frame
//            callback: the same number the `switches` report counts, here with board shape and device class.
//   For `scroll` the sample is a gesture's WORST FRAME GAP: the longest gap between two consecutive scroll events of
//   one gesture (a scroll event is dispatched once per frame while a scroller moves), or the longest long animation
//   frame inside the gesture, whichever is longer. A gesture ends after SCROLL_GESTURE_END_MS without a scroll event.
//
// THE TYPES (RUM_TYPES), decided where the app knows, never guessed from the DOM:
//   flip-key / flip-click / typed   the switch-speed press (handoffGroups.beginGroupSwitch -> switchSpeed's press, whose
//                                   trigger includes ChartPane's hintSwitchTrigger for a picked search result) marks
//                                   its event; a list key or a hotkey is flip-key, any pointer event flip-click
//   tf / menu                       a timeframe button or menu choice (ChartTfBar), a menu opened (the symbol menu, the
//                                   board's widget menu), marked through this file's global
//   scroll                          see above
//   other                           any other interaction; a key pressed in a text field with no mark is `typed`
// A mark is the event in flight (`window.event`) when the app's handler ran; the Event Timing entry of that event has
// the same start time, which is how the two meet. The most specific mark of an interaction wins (RUM_TYPES order).
//
// WHAT IS COUNTED, AND ONLY THIS (RUM_* below are the whole vocabulary; api/services/perf_beacon.py holds the same
// lists, pinned equal by tests/test_perf_beacon.py)
//   a cell   [measure, type, charts, widget-type bitmask, linked groups, most charts in one group, finest tf class]
//            -> 11 counts, one per bucket of RUM_BUCKET_EDGES_MS, and the longest sample (p100). ⚠️ A sample of exactly
//            an edge belongs to the bucket AT that edge here (`<=`), so "share <= 40 ms" is exact for Event Timing's
//            8 ms steps (switchSpeed's own `switches` report puts an edge in the bucket above).
//   env      [memory class, cores class, pixel-ratio class, viewport class, cohort bitmask] and the build id (the entry
//            chunk's 8-character content hash): one per report
//   loaf     long-animation-frame script attribution: per (chunk, function, char position), how many, total ms, longest
//            ms, forced style+layout ms. The TOP RUM_MAX_SCRIPTS by total. A chunk is a /assets/ file's name WITHOUT its
//            hash; another origin is '(3p)', an extension '(ext)', a same-origin non-asset '(page)' (its path is never
//            sent: it can hold a ticker), frame time no script accounts for '(unattributed)'. Sent with `s` (a 0-99
//            draw made once per page) and `opt` (localStorage 'uct.rum.detail' is '1'): the SERVER keeps it for
//            sessions whose draw is under its flag (PERF_RUM_DETAIL_PCT, 25 by default) and for every opted-in one.
//   buf      (2026-12-02) what the chart's DOUBLE BUFFER decided for each press, per chart: [type, outcome, count] rows,
//            `type` a RUM_TYPES index (the press's own: flip-key for a list walk's arrow), `outcome` a RUM_BUFFER index
//            ('flip': the prepared layer was shown; anything else is the reason it was refused and the chart took the
//            full switch). Present only when a decision was made. The hit rate of a list walk is flip / all, per type.
//   NEVER a symbol, text, a URL beyond a chunk name, a member id, or anything typed.
//
// COST. Observers only, and their callbacks copy a few numbers into a queue. Everything else (matching, the board's
// shape, the counts) runs in an idle callback. No layout read anywhere (the viewport width is read once, when a report
// is built, on a page being hidden or left). One passive scroll listener that compares two timestamps. A mark: one
// read of the event in flight and one push.
//
// ⛔ ZERO IMPORTS. perfBeacon (the after-load chunk) starts it; everything else reaches it through `window`.

export const RUM_VERSION = 1
/** Where the page finds `{ mark, flip, content, buffer, peek, take }`. ChartTfBar, SymbolActionsMenu, ChartsWorkspace,
 *  chart/doubleBuffer and switchSpeed hold the same literal; interactionSpeed.test pins them equal. */
export const INTERACTION_GLOBAL = '__uctInteractionSpeed'
/** What the /charts board publishes for this file: `{ widgets: [[type, color, tf], ...], cohort: { name: bool } }`
 *  (no symbol in it). null or absent: no board on screen. */
export const BOARD_GLOBAL = '__uctRumBoard'
/** localStorage: '1' and this page's long-frame detail is always kept (the owner's own browser). */
export const RUM_DETAIL_KEY = 'uct.rum.detail'
/** = switchSpeed.SWITCH_BUCKET_EDGES_MS (pinned by the test); here a sample AT an edge is in the bucket below it. */
export const RUM_BUCKET_EDGES_MS = [16, 25, 33, 40, 50, 60, 100, 150, 250, 500]
export const RUM_UNDER_MS = 40
export const RUM_MEASURES = ['input', 'content']
export const RUM_TYPES = ['flip-key', 'flip-click', 'typed', 'tf', 'scroll', 'menu', 'other']
/** The board's widget types, one bit each (APPEND ONLY: a bit's meaning is stored). Unknown types are 'other'. */
export const RUM_WIDGETS = ['chart', 'watchlist', 'themes', 'scanner', 'fundamentals', 'breadth', 'indexes', 'marketcontext', 'aisearch', 'news', 'notebook', 'profile', 'alerts', 'calendar', 'optionsflow', 'periodsort', 'nhnl', 'nhnlPulse', 'volumescan', 'scatter', 'tradeExchangeNews', 'researchLibrary', 'screener', 'cot', 'modelbook', 'tradeExchangeHeadline', 'indicators', 'portfolio', 'other']
export const RUM_TF = ['intraday-1m', 'intraday-other', 'daily-plus', 'none']
export const RUM_MEM = ['unknown', '<=1', '2', '4', '>=8']
export const RUM_CORES = ['unknown', '<=2', '<=4', '<=8', '<=16', '>16']
export const RUM_DPR = ['unknown', '1x', '1.5x', '2x', '3x+']
export const RUM_VW = ['unknown', '<=640', '<=1024', '<=1440', '<=1920', '<=2560', '>2560']
/** One bit each (APPEND ONLY). device-store: switchSpeed's env; board-*: the board's own decisions; rum-detail: opted in;
 *  rig (2026-12-02): an AUTOMATED browser, so the members' numbers can be read without it: `navigator.webdriver === true`
 *  (a driver that starts Chrome with --enable-automation or headless), or localStorage RUM_RIG_KEY = '1' (the speed rig
 *  drives a plain Chrome over its debugging port, where webdriver stays false: it sets the key itself). */
export const RUM_COHORT = ['device-store', 'board-keepalive', 'board-premount', 'rum-detail', 'rig']
/** APPEND ONLY. `unmatched-mark`: a mark no Event Timing entry met before it expired (never a sample: the interaction,
 *  if it was one, is in the browser's own count and lands under `fast-inferred` as `other`). */
export const RUM_COUNTERS = ['overflow', 'fast-inferred', 'loaf-overflow', 'unclocked', 'unmatched-mark']
/** APPEND ONLY. The double buffer's decision for one chart on one press (chart/doubleBuffer.js `why`): 'flip', or why it
 *  was refused. A reason this list does not hold is counted as 'other'. */
export const RUM_BUFFER = ['flip', 'stale', 'no-front', 'no-slot', 'no-shadow', 'shadow-other-row', 'shadow-other-tf', 'shadow-other-session', 'shadow-unreported', 'shadow-short', 'sym', 'tf', 'session', 'settings', 'cutoff', 'anchor', 'tf-replay', 'ext-dated', 'sym-and-tf', 'view-short', 'view-frame', 'view-lock', 'view-zoom', 'view-anchor', 'view-price', 'view-reserve', 'view-dwm', 'view-offset', 'view-locked-past', 'view-unknown', 'other', 'shadow-abandoned', 'device-hold', 'date-replay', 'saved-hold', 'view-choice', 'open-panel']
/** A symbol press's decision takes the type of the switch-speed press made at most this long before it. */
export const BUFFER_PRESS_MS = 5000
/** localStorage: '1' marks this browser as the rig's (cohort `rig`). Read when a report is built. */
export const RUM_RIG_KEY = 'uct.rum.rig'
export const RUM_MAX_CELLS = 64
export const RUM_MAX_SCRIPTS = 20
export const RUM_MAX_COUNT = 100000
/** ...and no more than this many samples in all between two sends (the rest are `overflow`). */
export const RUM_MAX_TOTAL = 6000
export const RUM_MAX_MS = 60000
export const RUM_MAX_CHARTS = 16
export const RUM_MAX_GROUPS = 8
export const RUM_MAX_POS = 100000000
export const RUM_MAX_SCRIPT_MS = 10000000
export const SCROLL_GESTURE_END_MS = 300
/** An interaction is counted once its first entry is this old (its later entries, a key's release, are folded in). */
export const SETTLE_MS = 1000
/** A mark no entry met in this long was an interaction under 16 ms. */
export const MARK_EXPIRE_MS = 5000

const T_FLIP_KEY = 0, T_FLIP_CLICK = 1, T_TYPED = 2, T_TF = 3, T_SCROLL = 4, T_MENU = 5, T_OTHER = 6
const M_INPUT = 0, M_CONTENT = 1
const C_OVERFLOW = 0, C_FAST = 1, C_LOAF_OVERFLOW = 2, C_UNCLOCKED = 3, C_UNMATCHED = 4
const NB = RUM_BUCKET_EDGES_MS.length + 1
const MAX_SCRIPT_KEYS = 400
const MAX_DONE = 256
const MAX_MARKS = 32

/** The bucket (0..10) of a time in ms: the first edge it does not exceed. */
export function rumBucketOf(ms) {
  let b = 0
  while (b < RUM_BUCKET_EDGES_MS.length && ms > RUM_BUCKET_EDGES_MS[b]) b += 1
  return b
}

const _MINUTES = /^\d+$/
function tfClass(code) {
  const s = String(code ?? 'D')
  if (s === '1') return 0
  return _MINUTES.test(s) ? 1 : 2
}

/** The board's shape from what it published: [charts, widget bitmask, linked groups, most charts in a group, tf class]. */
export function boardShape(widgets) {
  if (!Array.isArray(widgets) || !widgets.length) return [0, 0, 0, 0, 3]
  let charts = 0, mask = 0, tf = 3
  const perColor = new Map()      // color -> [widgets, charts]
  for (const w of widgets) {
    if (!Array.isArray(w)) continue
    const [type, color, wtf] = w
    let bit = RUM_WIDGETS.indexOf(type)
    if (bit < 0) bit = RUM_WIDGETS.length - 1
    mask |= 2 ** bit
    const isChart = type === 'chart'
    if (isChart) { charts += 1; const c = tfClass(wtf); if (c < tf) tf = c }
    if (typeof color === 'string' && color) {
      const e = perColor.get(color) || [0, 0]
      e[0] += 1
      if (isChart) e[1] += 1
      perColor.set(color, e)
    }
  }
  let groups = 0, maxg = charts ? 1 : 0
  for (const [n, c] of perColor.values()) {
    if (n >= 2) groups += 1
    if (c > maxg) maxg = c
  }
  return [Math.min(charts, RUM_MAX_CHARTS), mask >>> 0, Math.min(groups, RUM_MAX_GROUPS), Math.min(maxg, RUM_MAX_CHARTS), tf]
}

const _HASHED = /^(.+)-[A-Za-z0-9_-]{8}\.m?js$/
const _NAME = /^[A-Za-z0-9_.-]{1,40}$/
const _FN = /^[A-Za-z_$][\w$.]{0,59}$/
/** A script's source as it may leave the page: an /assets/ chunk's name without its hash, or a bucket. */
export function chunkName(sourceURL, origin) {
  const s = typeof sourceURL === 'string' ? sourceURL : ''
  if (!s) return '(none)'
  if (/^(chrome|moz|safari-web)-extension:/.test(s)) return '(ext)'
  if (s.startsWith('blob:')) return '(blob)'
  let u
  try { u = new URL(s, origin) } catch { return '(none)' }
  if (u.origin !== origin) return '(3p)'
  const parts = u.pathname.split('/')
  if (parts.length !== 3 || parts[1] !== 'assets') return '(page)'
  const m = _HASHED.exec(parts[2])
  const name = m ? m[1] : parts[2].replace(/\.m?js$/, '')
  return _NAME.test(name) ? name : '(asset)'
}
const _OWN = (chunk) => chunk[0] !== '('

/** The build: the entry chunk's 8-character content hash, or '' (a dev server, an unknown page). */
export function buildIdOf(doc) {
  try {
    const el = doc?.querySelector?.('script[type="module"][src*="/assets/index-"]')
    const m = /\/assets\/index-([A-Za-z0-9_-]{8})\.js(?:$|\?)/.exec(el?.getAttribute?.('src') || el?.src || '')
    return m ? m[1] : ''
  } catch { return '' }
}

const _clsMem = (m) => (!(m > 0) ? 0 : m <= 1 ? 1 : m <= 2 ? 2 : m <= 4 ? 3 : 4)
const _clsCores = (c) => (!(c > 0) ? 0 : c <= 2 ? 1 : c <= 4 ? 2 : c <= 8 ? 3 : c <= 16 ? 4 : 5)
const _clsDpr = (d) => (!(d > 0) ? 0 : d < 1.25 ? 1 : d < 1.75 ? 2 : d < 2.5 ? 3 : 4)
const _clsVw = (w) => (!(w > 0) ? 0 : w <= 640 ? 1 : w <= 1024 ? 2 : w <= 1440 ? 3 : w <= 1920 ? 4 : w <= 2560 ? 5 : 6)

/** switchSpeed's trigger (and the event's kind, 1 a key) as a RUM_TYPES index. */
function typeOfTrigger(trig, kind) {
  // (2026-12-09) 4: switchSpeed's TRIGGER_TF, a chart's own timeframe press
  return trig === 0 ? T_FLIP_KEY : trig === 1 ? T_FLIP_CLICK : trig === 2 ? T_TYPED : trig === 4 ? T_TF : kind === 1 ? T_FLIP_KEY : T_OTHER
}

const _KEYISH = (ev) => typeof ev?.key === 'string' && typeof ev?.repeat === 'boolean'
// the input events Event Timing reports as part of an interaction: a mark on anything else could never meet an entry
const _POINTERISH = new Set(['click', 'auxclick', 'dblclick', 'contextmenu', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend'])

/**
 * One page's instrument. Everything it reads is handed in (tests hand fakes). `start()` installs the observers and
 * the scroll listener; `stop()` removes them.
 */
export function createInteractionSpeed({ win = globalThis.window, doc = globalThis.document, perf = globalThis.performance, random = Math.random } = {}) {
  const now = () => { try { return perf.now() } catch { return 0 } }
  const cells = new Map()          // key string -> { key: [7 ints], n: Uint32Array(NB), max }
  const counters = new Uint32Array(RUM_COUNTERS.length)
  let total = 0
  const scripts = new Map()        // 'chunk|fn|pos' -> [chunk, fn, pos, count, totalMs, maxMs, forcedMs]
  const marks = []                 // { t, type, used }
  const open = new Map()           // interactionId -> { t, dur, type, key, typing }
  const done = new Map()           // interactionId -> { cell, b, dur }  (a late entry of a counted interaction)
  const loafs = []                 // recent long frames [start, end] for the scroll gaps
  let q = []                       // raw items from observers, folded in at idle
  let idleAsked = false
  let shapeSrc, shape = [0, 0, 0, 0, 3]
  let cohortSeen = 0
  let gesture = null               // { start, last, worst, n }
  const ended = []                 // gestures over, counted at idle (after the long frames queued with them)
  const buf = new Map()            // type * RUM_BUFFER.length + outcome -> count (the double buffer's decisions)
  let pressType = -1, pressAt = 0  // the last switch-speed press: its type, and when this file heard of it
  let gestureTimer = 0
  let icBase = null, icAccounted = 0
  let etOn = false                 // this browser reports Event Timing per interaction (start() decides)
  const observers = []
  const origin = (() => { try { return win.location.origin } catch { return '' } })()
  const draw = Math.floor(random() * 100) % 100
  const optedIn = (() => { try { return win.localStorage?.getItem(RUM_DETAIL_KEY) === '1' } catch { return false } })()
  const build = buildIdOf(doc)

  const bump = (i, n = 1) => { counters[i] = Math.min(RUM_MAX_COUNT, counters[i] + n) }

  function currentShape() {
    let b = null
    try { b = win[BOARD_GLOBAL] || null } catch { b = null }
    if (b !== shapeSrc) {
      shapeSrc = b
      shape = boardShape(b?.widgets)
      const c = b?.cohort
      if (c && typeof c === 'object') RUM_COHORT.forEach((name, i) => { if (c[name] === true) cohortSeen |= 1 << i })
    }
    return shape
  }

  // ⛔ THE SHAPE IS THE ONE ON SCREEN WHEN THE INTERACTION HAPPENED: read where it is queued (a reference compare
  // unless the board just changed), never when it is folded in at idle (the member may have changed board since).
  function cellFor(measure, type, shp) {
    const k = [measure, type, ...shp]
    const id = k.join(',')
    let c = cells.get(id)
    if (!c) {
      if (cells.size >= RUM_MAX_CELLS) return null
      c = { key: k, n: new Uint32Array(NB), max: 0 }
      cells.set(id, c)
    }
    return c
  }

  /** Count one sample; `fast`: it was under 16 ms and its exact time is not known (first bucket, max untouched). */
  function sample(measure, type, ms, fast, shp) {
    if (!fast && !(ms >= 0 && ms <= RUM_MAX_MS)) { bump(C_UNCLOCKED); return null }
    if (total >= RUM_MAX_TOTAL) { bump(C_OVERFLOW); return null }
    const c = cellFor(measure, type, shp || currentShape())
    if (!c) { bump(C_OVERFLOW); return null }
    // ⛔ THE BUCKET IS THE ROUNDED VALUE'S: the report carries the longest sample as a whole number, and the server
    // checks that it sits in the highest bucket counted. Bucketing 40.4 ms above the 40 edge while sending max 40 would
    // make every report holding it invalid, whole.
    const r = fast ? 0 : Math.round(ms)
    const b = rumBucketOf(r)
    if (c.n[b] >= RUM_MAX_COUNT) { bump(C_OVERFLOW); return null }
    c.n[b] += 1
    total += 1
    if (!fast && r > c.max) c.max = r
    if (fast) bump(C_FAST)
    return { cell: c, b }
  }

  function askIdle() {
    if (idleAsked) return
    idleAsked = true
    const run = () => { idleAsked = false; try { flush(false) } catch { /* a measurement only */ } }
    try {
      if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(run, { timeout: 2000 })
      else win.setTimeout(run, 200)
    } catch { idleAsked = false }
  }

  // ── the doors the app marks through (window[INTERACTION_GLOBAL]) ──────────────────────────────────────────────
  function markAt(type, t) {
    if (!etOn || !(t > 0)) return                    // no Event Timing in this browser: no entry could ever meet a mark
    if (marks.length >= MAX_MARKS) marks.shift()
    marks.push({ t, type, used: false, shp: currentShape() })
  }
  /** A timeframe or menu control's handler (a RUM_TYPES index): the event in flight is that interaction's. */
  function mark(type) {
    if (!Number.isInteger(type) || type < 0 || type >= RUM_TYPES.length) return
    let ev = null
    try { ev = win.event || null } catch { ev = null }
    if (!ev || !(_KEYISH(ev) || _POINTERISH.has(ev.type))) return
    markAt(type, ev.timeStamp)
  }
  /** switchSpeed's press: its trigger code (list-key 0, click 1, typed 2, other 3), the press's timeStamp and the
   *  event's kind (1 a key, 2 a pointer, 3 a form event: no Event Timing entry ever meets a form event, so no mark). */
  function flip(trig, t0, kind) {
    pressType = typeOfTrigger(trig, kind)
    pressAt = now()
    if (kind !== 1 && kind !== 2) return
    markAt(typeOfTrigger(trig, kind), t0)
  }
  /** The double buffer's decision for one chart on one press (doubleBuffer.noteDecision): `press` 'sym' | 'tf' | 'ext',
   *  `why` its reason ('flip' when the prepared layer was shown). Two integer reads and one map write: no queue. */
  function buffer(press, why) {
    const type = press === 'tf' ? T_TF
      : press === 'sym' && pressType >= 0 && now() - pressAt <= BUFFER_PRESS_MS ? pressType : T_OTHER
    let o = RUM_BUFFER.indexOf(why)
    if (o < 0) o = RUM_BUFFER.indexOf('other')   // (APPEND ONLY: 'other' is no longer the last)
    const k = type * RUM_BUFFER.length + o
    const n = buf.get(k) || 0
    if (n < RUM_MAX_COUNT) buf.set(k, n + 1)
  }
  /** switchSpeed's frame callback: a content-correct sample (the same codes). */
  function content(trig, ms, kind) {
    q.push([2, typeOfTrigger(trig, kind), ms, currentShape()])
    askIdle()
  }

  // ── the observers: copy, queue, fold in at idle ────────────────────────────────────────────────────────────────
  function onEvents(list) {
    let shp = null
    for (const e of list.getEntries()) {
      if (!(e.interactionId > 0)) continue
      if (!shp) shp = currentShape()
      q.push([0, e.interactionId, e.startTime, e.duration, typeof e.name === 'string' && e.name.startsWith('key'), e.target || null, shp])
    }
    if (q.length) askIdle()
  }
  function onLoaf(list) {
    for (const e of list.getEntries()) {
      const ss = []
      for (const s of e.scripts || []) {
        ss.push([s.sourceURL || '', s.sourceFunctionName || '', s.sourceCharPosition, s.duration, s.forcedStyleAndLayoutDuration])
      }
      q.push([1, e.startTime, e.duration, ss])
    }
    askIdle()
  }
  function onScroll(e) {
    const t = e.timeStamp
    const g = gesture
    if (g && t - g.last < SCROLL_GESTURE_END_MS) {
      const gap = t - g.last
      if (gap > g.worst) g.worst = gap
      g.last = t
      g.n += 1
      return
    }
    if (g && ended.length < 64) { ended.push(g); askIdle() }
    gesture = { start: t, last: t, worst: 0, n: 1, shp: currentShape() }
    armGestureTimer()
  }
  function armGestureTimer() {
    if (gestureTimer) return
    try {
      gestureTimer = win.setTimeout(() => { gestureTimer = 0; askIdle() }, SCROLL_GESTURE_END_MS + 100)
    } catch { gestureTimer = 0 }
  }
  function countGesture(g) {
    if (!g || g.n < 3) return            // one or two events: a jump, not a scroll
    let worst = g.worst
    for (const [s, e] of loafs) if (e > g.start && s < g.last && e - s > worst) worst = e - s
    sample(M_INPUT, T_SCROLL, worst, false, g.shp)
  }

  function typingTarget(t) {
    try {
      if (!t) return false
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return true
      return !!t.closest?.('[contenteditable="true"],[contenteditable=""]')
    } catch { return false }
  }

  function foldScript(chunk, fn, pos, ms, forced) {
    const k = `${chunk}|${fn}|${pos}`
    let s = scripts.get(k)
    if (!s) {
      if (scripts.size >= MAX_SCRIPT_KEYS) { bump(C_LOAF_OVERFLOW); return }
      s = [chunk, fn, pos, 0, 0, 0, 0]
      scripts.set(k, s)
    }
    s[3] += 1
    s[4] += ms
    if (ms > s[5]) s[5] = ms
    s[6] += forced
  }

  /** Fold the queue in, count the interactions that have settled. `force`: the page is being reported, count all. */
  function flush(force) {
    const items = q
    q = []
    for (const it of items) {
      if (it[0] === 0) {
        const [, id, t, dur, key, target, shp] = it
        const d = done.get(id)
        if (d) {                                         // a late entry of a counted interaction (a key's release)
          if (dur > d.dur) {
            const r = Math.round(dur)
            const b = rumBucketOf(r)                     // the rounded value's bucket, as in sample()
            if (b !== d.b && d.cell.n[d.b] > 0) { d.cell.n[d.b] -= 1; d.cell.n[b] += 1; d.b = b }
            if (r > d.cell.max) d.cell.max = r
            d.dur = dur
          }
          continue
        }
        let o = open.get(id)
        if (!o) { o = { t, dur: 0, type: -1, key: false, typing: false, shp }; open.set(id, o) }
        if (t < o.t) o.t = t
        if (dur > o.dur) o.dur = dur
        if (key) { o.key = true; if (!o.typing && typingTarget(target)) o.typing = true }
        // a mark at an entry's own start time is that interaction's (the event the handler ran in)
        for (const m of marks) {
          if (Math.abs(m.t - t) < 1) { m.used = true; if (o.type < 0 || m.type < o.type) o.type = m.type }
        }
      } else if (it[0] === 1) {
        const [, start, dur, ss] = it
        loafs.push([start, start + dur])
        if (loafs.length > 32) loafs.shift()
        let attributed = 0
        for (const [url, fnRaw, posRaw, sdur, sforced] of ss) {
          const chunk = chunkName(url, origin)
          const own = _OWN(chunk)
          const fn = own && typeof fnRaw === 'string' && _FN.test(fnRaw) ? fnRaw : ''
          const pos = own && Number.isFinite(posRaw) && posRaw > 0 ? Math.min(Math.round(posRaw), RUM_MAX_POS) : 0
          const ms = Number.isFinite(sdur) && sdur > 0 ? sdur : 0
          attributed += ms
          foldScript(chunk, fn, pos, ms, Number.isFinite(sforced) && sforced > 0 ? sforced : 0)
        }
        const rest = (Number.isFinite(dur) ? dur : 0) - attributed
        if (rest > 0) foldScript('(unattributed)', '', 0, rest, 0)
      } else if (it[0] === 2) {
        sample(M_CONTENT, it[1], it[2], false, it[3])
      }
    }
    const t = now()
    for (const [id, o] of open) {
      if (!force && o.t > t - SETTLE_MS) continue
      open.delete(id)
      // ...and a mark no entry STARTED at is the interaction's whose span holds it (start <= mark <= start + duration):
      // a handler that marked from a later event of the same interaction. Asked only now, once the interaction has
      // settled, so a mark whose own entry was still on its way (a key pressed while a click waited for its paint)
      // has been met by it first, and is not taken by the earlier interaction it happened to fall inside.
      for (const m of marks) {
        if (!m.used && m.t >= o.t - 1 && m.t <= o.t + o.dur + 1) { m.used = true; if (o.type < 0 || m.type < o.type) o.type = m.type }
      }
      const type = o.type >= 0 ? o.type : o.key && o.typing ? T_TYPED : T_OTHER
      const s = sample(M_INPUT, type, o.dur, false, o.shp)
      icAccounted += 1
      if (s) {
        done.set(id, { cell: s.cell, b: s.b, dur: o.dur })
        if (done.size > MAX_DONE) done.delete(done.keys().next().value)
      }
    }
    for (let i = marks.length - 1; i >= 0; i--) {
      const m = marks[i]
      if (m.used) { if (m.t < t - MARK_EXPIRE_MS) marks.splice(i, 1); continue }
      if (!force && m.t > t - MARK_EXPIRE_MS) continue
      marks.splice(i, 1)
      bump(C_UNMATCHED)                                // never a sample: see RUM_COUNTERS
    }
    for (const g of ended.splice(0)) countGesture(g)
    if (gesture && (force || t - gesture.last >= SCROLL_GESTURE_END_MS)) { countGesture(gesture); gesture = null }
    else if (gesture) armGestureTimer()
    if (force && icBase !== null) {
      // the browser's own count of interactions: the ones it never reported (all under 16 ms) and nothing marked
      let ic = icBase
      try { ic = perf.interactionCount } catch { ic = icBase }
      if (Number.isInteger(ic) && ic >= icBase) {
        const fast = ic - icBase - icAccounted
        for (let i = 0; i < Math.min(fast, RUM_MAX_TOTAL); i++) sample(M_INPUT, T_OTHER, 0, true, null)
        icBase = ic
        icAccounted = 0
      }
    }
  }

  function env() {
    let nav = null
    try { nav = win.navigator } catch { nav = null }
    let vw = 0
    try { vw = win.visualViewport?.width || win.innerWidth || 0 } catch { vw = 0 }
    let dpr = 0
    try { dpr = win.devicePixelRatio || 0 } catch { dpr = 0 }
    let cohort = cohortSeen
    try { if (win.__uctSwitchSpeed?.env?.()?.store === true) cohort |= 1 }   // RUM_COHORT[0] device-store
    catch { /* none */ }
    if (optedIn) cohort |= 1 << 3                                           // RUM_COHORT[3] rum-detail
    let rig = nav?.webdriver === true
    if (!rig) { try { rig = win.localStorage?.getItem(RUM_RIG_KEY) === '1' } catch { rig = false } }
    if (rig) cohort |= 1 << 4                                               // RUM_COHORT[4] rig (an automated browser)
    return [_clsMem(nav?.deviceMemory), _clsCores(nav?.hardwareConcurrency), _clsDpr(dpr), _clsVw(vw), cohort]
  }

  function snapshot(reset) {
    try { flush(true) } catch { /* what was folded in stands */ }
    const outCells = []
    for (const c of cells.values()) {
      if (!c.n.some((x) => x > 0)) continue
      outCells.push([...c.key, ...c.n, c.max])
    }
    const outCounters = Array.from(counters)
    const top = [...scripts.values()].sort((a, b) => b[4] - a[4]).slice(0, RUM_MAX_SCRIPTS)
      .map(([chunk, fn, pos, n, tot, mx, forced]) => [chunk, fn, pos, Math.min(n, RUM_MAX_COUNT),
        Math.min(Math.round(tot), RUM_MAX_SCRIPT_MS), Math.min(Math.round(mx), RUM_MAX_MS), Math.min(Math.round(forced), Math.min(Math.round(tot), RUM_MAX_SCRIPT_MS))])
      .filter((s) => s[3] > 0)
    const outBuf = [...buf].sort((a, b) => a[0] - b[0]).map(([k, n]) => [Math.floor(k / RUM_BUFFER.length), k % RUM_BUFFER.length, n])
    if (!outCells.length && !outCounters.some((n, i) => n > 0 && i !== C_FAST) && !top.length && !outBuf.length) return null
    const out = {
      v: RUM_VERSION, env: env(), build, cells: outCells, counters: outCounters,
      loaf: top.length ? { s: draw, opt: optedIn ? 1 : 0, scripts: top } : null,
    }
    // (only when a decision was made: a page with no buffered chart sends the field it always sent)
    if (outBuf.length) out.buf = outBuf
    if (reset) {
      buf.clear()
      cells.clear(); counters.fill(0); total = 0; scripts.clear(); done.clear()
      cohortSeen = 0; shapeSrc = undefined
    }
    return out
  }

  function start() {
    const PO = win.PerformanceObserver
    if (typeof PO !== 'function') return
    const observe = (opts, fn) => {
      try { const o = new PO(fn); o.observe(opts); observers.push(o) } catch { /* this browser lacks it: that part is simply absent */ }
    }
    // Event Timing per interaction, or nothing of it: without `interactionId` there is no interaction to meet a mark,
    // and no count to infer the fast ones from
    try {
      const types = PO.supportedEntryTypes
      const ET = win.PerformanceEventTiming
      etOn = Array.isArray(types) && types.includes('event') && typeof ET === 'function' && 'interactionId' in ET.prototype
    } catch { etOn = false }
    if (etOn) {
      try { const ic = perf.interactionCount; icBase = Number.isInteger(ic) ? ic : null } catch { icBase = null }
      observe({ type: 'event', durationThreshold: 16 }, onEvents)
    }
    observe({ type: 'long-animation-frame' }, onLoaf)
    try { doc.addEventListener('scroll', onScroll, { capture: true, passive: true }) } catch { /* no document */ }
  }
  function stop() {
    observers.forEach((o) => { try { o.disconnect() } catch { /* gone */ } })
    observers.length = 0
    try { doc.removeEventListener('scroll', onScroll, { capture: true }) } catch { /* no document */ }
    try { if (gestureTimer) win.clearTimeout(gestureTimer) } catch { /* none */ }
    gestureTimer = 0
  }

  return {
    start, stop, mark, flip, content, buffer,
    peek: () => snapshot(false), take: () => snapshot(true),
    // tests
    _flush: (force) => flush(!!force), _onEvents: onEvents, _onLoaf: onLoaf, _onScroll: onScroll,
  }
}

/** Start this page's one instrument and put it on `window[INTERACTION_GLOBAL]` (a page that has one keeps it). */
export function startInteractionSpeed({ win = globalThis.window, doc = globalThis.document, perf = globalThis.performance } = {}) {
  try {
    if (!win || win[INTERACTION_GLOBAL]) return win?.[INTERACTION_GLOBAL] || null
    const inst = createInteractionSpeed({ win, doc, perf })
    inst.start()
    win[INTERACTION_GLOBAL] = { mark: inst.mark, flip: inst.flip, content: inst.content, buffer: inst.buffer, peek: inst.peek, take: inst.take, stop: inst.stop }
    return win[INTERACTION_GLOBAL]
  } catch { return null }
}
