// Real-user speed measurement (desktop speed plan Step 10.1). One report per page load, from the
// member's own browser or desktop app, to POST /api/perf/beacon (api/services/perf_beacon.py).
//
// What it measures: time to first byte, first and largest paint, DOM ready, load, main-thread long
// tasks, and each /api/* call made in the first REPORT_AFTER_MS. What it sends: numbers, the page's
// FIRST path segment, the client (`browser|desktop|ios|android`), the device's form (`phone|tablet|desktop`), and each API call reduced to /api/<word>[/<word>] with no
// digits in the second word. Never a ticker, an id, a query string or anything typed. The server
// refuses (does not clean) any report that does not fit that shape.
//
// Cost: this file is loaded with import() only after the page's own load event, so it is not part of
// first-open bytes; observing performance entries is free; one sendBeacon per page load.
//
// ⭐ CHART-SWITCH SPEED (2026-11-23). The page-load report above is sent once, ~20 s in; a member switches
// charts for hours after it. lib/switchSpeed.js counts key-press-to-frame times into fixed buckets, and this
// file sends those COUNTS when the page is hidden or left: a second kind of report (`kind: 'switches'`) to
// the same door, at most one per SWITCH_SEND_GAP_MS while the page lives (plus the one as it is left), and
// none at all when no chart was switched. It is integers only: `switchesField` REBUILDS the field from
// whole numbers it has checked one by one, so nothing the page holds (a ticker, a list's name) can be in it,
// whatever handed it over. The instrument is found on `window`, never imported: this chunk stays as it was.
// The counts are READ to build the report (`peek`) and FORGOTTEN (`take`) only once the browser has queued it:
// a report the browser refuses (its beacon queue is full) costs nothing, the counts ride with the next one.
//
// ⭐ INTERACTIONS (2026-12-01, zero-network design C1). lib/interactionSpeed.js (zero imports, started HERE so it is part
// of this after-load chunk and of nothing else) counts every interaction's Event Timing, the switch samples with board
// shape and device class, and long-animation-frame script attribution. This file sends those counts as a third kind
// (`kind: 'interactions'`), on the same schedule and rules as the switch counts, and REBUILDS the field from checked
// integers, enum indexes and short anchored names (`interactionsField`) exactly like `switchesField`.
import { nativePlatform } from './nativeBridge'
import {
  INTERACTION_GLOBAL, RUM_BUCKET_EDGES_MS, RUM_BUFFER, RUM_COHORT, RUM_CORES, RUM_COUNTERS, RUM_DPR, RUM_MAX_CELLS, RUM_MAX_CHARTS, RUM_MAX_COUNT, RUM_MAX_GROUPS,
  RUM_MAX_MS, RUM_MAX_POS, RUM_MAX_SCRIPTS, RUM_MAX_SCRIPT_MS, RUM_MEASURES, RUM_MEM, RUM_RIG_KEY, RUM_TF, RUM_TYPES, RUM_VW, RUM_WIDGETS, startInteractionSpeed,
} from './interactionSpeed'

export const REPORT_AFTER_MS = 20000
export const MAX_API = 40
const ENDPOINT = '/api/perf/beacon'
// The mark barsPackClient.markFirstChartPaint sets. A literal, not an import: importing barsPackClient
// would pull it into this small after-load chunk. perfBeacon.test.js pins the two equal.
export const FIRST_CANDLES_MARK = 'uct:first-chart-paint'
// Where lib/switchSpeed.js leaves `{ peek, take }`. A literal, not an import (as above); the test pins the two equal.
export const SWITCH_SPEED_GLOBAL = '__uctSwitchSpeed'
/** A hidden page sends its switch counts at most this often (they keep adding up in between). */
export const SWITCH_SEND_GAP_MS = 5 * 60_000
/** ...and a page sends at most this many switch reports in its life. */
export const MAX_SWITCH_SENDS = 40
// The transport's own bounds on the field (the server's are the exact ones: api/services/perf_beacon.py).
const SWITCH_MAX_CELLS = 64
const SWITCH_MAX_CELL_LEN = 32
const SWITCH_MAX_COUNTERS = 16
/** (2026-12-09) the daily hold's rules (lib/switchSpeed SWITCH_HOLD_WHY: 4 triggers x 4 rules x 2) */
const SWITCH_MAX_HOLDS = 64
/** (2026-12-29) the optional splits of the same samples: `ds` rows [tf, ds, n0 .. n10] (lib/switchSpeed SWITCH_DS:
 *  3 timeframe classes x 21 states), `scr` rows [screen, n0 .. n10] (SWITCH_SCREEN: 11 screens) and `rest` rows
 *  [state, n0 .. n10] (SWITCH_REST: 4 states). */
const SWITCH_MAX_DS_ROWS = 64
const SWITCH_MAX_SCR_ROWS = 16
const SWITCH_MAX_REST_ROWS = 8
/** (2026-12-29) `ethp` rows [from, regular session, n0 .. n10] (lib/switchSpeed SWITCH_ETHP: 3 x 2) */
const SWITCH_MAX_ETHP_ROWS = 6
/** (2026-12-30) `live` rows [trigger, regular session, what, n0 .. n10] (lib/switchSpeed SWITCH_LIVE: 6 x 2 x 4) */
const SWITCH_MAX_LIVE_ROWS = 48
/** ⛔ (review of #6721) THE STATES A SERVER FROM BEFORE 2026-12-29 KNOWS: the first SWITCH_DS_BASE names of
 *  lib/switchSpeed SWITCH_DS (api/services/perf_beacon.py SWITCH_DS_BASE holds the same number, pinned equal). A `ds` row
 *  of a state outside a server's list refuses the WHOLE report, and by then this page has forgotten those counts: in the
 *  minutes of a deploy, and after a rollback of web, every report holding a new state was lost. A server ignores a key it
 *  does not know, so the rows of every later state ride under their own key, `dsx`. A literal, not an import. */
const SWITCH_DS_BASE = 20
/** In this order they give way when a switches report would pass MAX_BODY_BYTES: the cells are the report. */
const SWITCH_OPTIONAL_PARTS = ['ds', 'dsx', 'scr', 'rest', 'ethp', 'live']
const SWITCH_MAX_INT = 100000

/** The body cap the server holds (api/services/perf_beacon.py MAX_BODY_BYTES): an interactions report is fitted under it. */
export const MAX_BODY_BYTES = 8 * 1024
export { INTERACTION_GLOBAL }

/** `/charts/NVDA?x=1` -> `/charts`. */
export function pageTemplate(pathname) {
  const seg = String(pathname || '/').split('/')[1] || ''
  return /^[a-z0-9-]{1,40}$/.test(seg) ? `/${seg}` : '/'
}

/** `https://host/api/bars/NVDA?tf=D` -> `/api/bars`; `/api/breadth-monitor/session/2026-11-11` ->
 * `/api/breadth-monitor/session`. null for anything that is not an /api call on this site. */
export function apiTemplate(url, origin) {
  let u
  try { u = new URL(url, origin) } catch { return null }
  if (u.origin !== origin) return null
  const parts = u.pathname.split('/')
  if (parts[1] !== 'api' || !/^[a-z][a-z0-9_-]{0,40}$/.test(parts[2] || '')) return null
  const second = parts[3] || ''
  return /^[a-z][a-z-]{0,40}$/.test(second) ? `/api/${parts[2]}/${second}` : `/api/${parts[2]}`
}

const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 120000) : undefined)

// With Early Hints, Chrome's responseStart is the 103's first byte (tens of ms) and the real page's
// first byte is finalResponseHeadersStart. Reporting responseStart would make the server look instant.
const pageFirstByte = (nav) => (nav.finalResponseHeadersStart > 0 ? nav.finalResponseHeadersStart : nav.responseStart)

// A failed call is the server or the network failing: 5xx, a timeout, rate limiting. A 401/403/404 is an
// answer (signed out, not allowed, nothing there), not a reliability failure. 0/undefined = not reported.
const failedStatus = (status) => status >= 500 || status === 408 || status === 429

/** 'browser', or the app shell this page runs in: 'desktop' | 'ios' | 'android'. */
export function perfClient() {
  try { return nativePlatform() || 'browser' } catch { return 'browser' }
}

/**
 * 'phone' | 'tablet' | 'desktop', best effort, so mobile Safari and a narrow desktop window are told apart
 * (the viewport alone cannot). Touch + a short screen side under 600 px = phone; touch without a fine
 * hovering primary pointer, or touch on a "Macintosh" user agent (iPadOS asks for desktop pages) = tablet.
 * A real Mac reports no touch points. undefined if the page cannot be read: the field is then absent.
 */
export function formFactor(win) {
  try {
    const nav = win.navigator || {}
    const touch = (nav.maxTouchPoints || 0) > 0
    if (!touch) return 'desktop'
    const s = win.screen
    const short = s ? Math.min(s.width, s.height) : NaN
    if (Number.isFinite(short) && short > 0 && short < 600) return 'phone'
    const fine = typeof win.matchMedia === 'function' && win.matchMedia('(hover: hover) and (pointer: fine)').matches
    return !fine || /\bMacintosh\b/.test(nav.userAgent || '') ? 'tablet' : 'desktop'
  } catch {
    return undefined
  }
}

/** Build the report from performance entries. Pure: the caller supplies everything it reads. */
export function buildReport({ pathname, origin, desktop, client, form, nav, fcp, lcp, candles, longTasks, resources }) {
  const api = []
  for (const r of resources || []) {
    if (api.length >= MAX_API) break
    if (r.initiatorType !== 'fetch' && r.initiatorType !== 'xmlhttprequest') continue
    const route = apiTemplate(r.name, origin)
    if (!route) continue
    api.push({ route, ms: ms(r.duration) ?? 0, ok: !failedStatus(r.responseStatus) })
  }
  const lt = longTasks || []
  return {
    page: pageTemplate(pathname),
    client: client || (desktop ? 'desktop' : 'browser'),
    form,
    ttfb: nav ? ms(pageFirstByte(nav)) : undefined,
    fcp: ms(fcp),
    lcp: ms(lcp),
    // When the page's first chart had its bars. Absent on pages without a chart.
    candles: ms(candles),
    dom_ready: nav ? ms(nav.domContentLoadedEventEnd) : undefined,
    load: nav ? ms(nav.loadEventEnd) : undefined,
    long_task_ms: ms(lt.reduce((t, e) => t + e.duration, 0)),
    long_tasks: lt.length,
    api,
  }
}

const wholeNumber = (v, max) => Number.isInteger(v) && v >= 0 && v <= max

/** Rows of whole numbers, rebuilt (never passed through): at most `maxRows` lists of at most SWITCH_MAX_CELL_LEN whole
 *  numbers in range, or undefined if anything is not. */
function wholeRows(rows, maxRows) {
  if (!Array.isArray(rows) || rows.length > maxRows) return undefined
  const out = []
  for (const r of rows) {
    if (!Array.isArray(r) || r.length > SWITCH_MAX_CELL_LEN) return undefined
    const row = []
    for (const v of r) {
      if (!wholeNumber(v, SWITCH_MAX_INT)) return undefined
      row.push(v)
    }
    out.push(row)
  }
  return out
}

/**
 * The `switches` field, REBUILT from what the instrument handed over: `{ v, cells: [[int...]...], counters: [int...] }`
 * with every number a whole one in range, or undefined (nothing is sent) if anything at all is not. Never a
 * pass-through: a string, a float, an extra key or an oversized list cannot reach the report.
 * ⭐ (2026-12-29) `ds` AND `scr` RIDE TOO, rebuilt the same way, when the instrument hands them over (`ds` as two keys,
 * `ds` and `dsx`: SWITCH_DS_BASE). Until now this
 * rebuild named neither, so the `ds` rows the instrument has counted since 2026-12-09 never left a page: the server's
 * device-store states and its held:no-room count were empty for every member, and read like "none".
 */
export function switchesField(raw) {
  if (!raw || typeof raw !== 'object' || !wholeNumber(raw.v, 99)) return undefined
  if (!Array.isArray(raw.cells) || raw.cells.length > SWITCH_MAX_CELLS) return undefined
  if (!Array.isArray(raw.counters) || raw.counters.length > SWITCH_MAX_COUNTERS) return undefined
  const cells = []
  for (const c of raw.cells) {
    if (!Array.isArray(c) || c.length > SWITCH_MAX_CELL_LEN) return undefined
    const row = []
    for (const v of c) {
      if (!wholeNumber(v, SWITCH_MAX_INT)) return undefined
      row.push(v)
    }
    cells.push(row)
  }
  const counters = []
  for (const v of raw.counters) {
    if (!wholeNumber(v, SWITCH_MAX_INT)) return undefined
    counters.push(v)
  }
  const out = { v: raw.v, cells, counters }
  // (2026-12-29, optional) the same samples split by device-store state, by screen and by how the chart had been waiting,
  // and the extended charts' by what they were drawn from, and (2026-12-30) the moving charts' picture and current candle: whole
  // numbers only, or the report is not sent; absent when the instrument hands none over
  for (const [part, maxRows] of [['ds', SWITCH_MAX_DS_ROWS], ['scr', SWITCH_MAX_SCR_ROWS], ['rest', SWITCH_MAX_REST_ROWS], ['ethp', SWITCH_MAX_ETHP_ROWS], ['live', SWITCH_MAX_LIVE_ROWS]]) {
    if (raw[part] === undefined) continue
    const rows = wholeRows(raw[part], maxRows)
    if (!rows) return undefined
    if (part !== 'ds') { out[part] = rows; continue }
    // a state added after SWITCH_DS_BASE (the row's second number) goes under `dsx`: see there
    const known = rows.filter((r) => r[1] < SWITCH_DS_BASE)
    const later = rows.filter((r) => !(r[1] < SWITCH_DS_BASE))
    if (known.length) out.ds = known
    if (later.length) out.dsx = later
  }
  // (2026-12-29, optional) `eth`: 1 or 0 for the whole report (the extended-hours copies switched on for this device)
  if (raw.eth !== undefined) {
    if (raw.eth !== 0 && raw.eth !== 1) return undefined
    out.eth = raw.eth
  }
  // (2026-12-09, optional) `holds`: whole numbers only, or the report is not sent; absent when the instrument has none
  if (raw.holds === undefined) return out
  if (!Array.isArray(raw.holds) || raw.holds.length > SWITCH_MAX_HOLDS) return undefined
  const holds = []
  for (const v of raw.holds) {
    if (!wholeNumber(v, SWITCH_MAX_INT)) return undefined
    holds.push(v)
  }
  out.holds = holds
  return out
}

/**
 * (2026-12-08) Is this page an AUTOMATED browser (the speed rig, the A/B testers)? The same test as interactionSpeed's
 * cohort bit `rig`: `navigator.webdriver === true`, or localStorage RUM_RIG_KEY ('uct.rum.rig') is '1'. A switches
 * report from such a page carries `rig: 1` and the server keeps its counts apart from the members'.
 */
export function isAutomatedBrowser(win) {
  try { if (win?.navigator?.webdriver === true) return true } catch { /* not readable: not marked */ }
  try { return win?.localStorage?.getItem(RUM_RIG_KEY) === '1' } catch { return false }
}

// the interactions field's shape (the instrument's own lists): 7 dims, one count per bucket, the longest sample
const RUM_DIMS = [RUM_MEASURES.length, RUM_TYPES.length, RUM_MAX_CHARTS + 1, 2 ** RUM_WIDGETS.length, RUM_MAX_GROUPS + 1, RUM_MAX_CHARTS + 1, RUM_TF.length]
const RUM_NB = RUM_BUCKET_EDGES_MS.length + 1
const RUM_ENV = [RUM_MEM.length, RUM_CORES.length, RUM_DPR.length, RUM_VW.length, 2 ** RUM_COHORT.length]
const _BUILD = /^(?:[A-Za-z0-9_-]{8})?$/
const _CHUNK = /^(?:[A-Za-z0-9_.-]{1,40}|\((?:none|ext|blob|3p|page|asset|unattributed)\))$/
const _FN = /^(?:[A-Za-z_$][\w$.]{0,59})?$/
const below = (v, n) => Number.isInteger(v) && v >= 0 && v < n

/**
 * The `interactions` field, REBUILT: `{ v, env: [5 ints], build, cells: [[7 dims, 11 counts, max]...], counters,
 * loaf: null | { s, opt, scripts: [[chunk, fn, pos, n, total, max, forced]...] }, buf?: [[type, outcome, n]...] }`, or undefined (nothing is sent) if
 * any part is not exactly that. A chunk and a function are short anchored names; everything else a whole number.
 */
export function interactionsField(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return undefined
  if (!Array.isArray(raw.env) || raw.env.length !== RUM_ENV.length || !raw.env.every((v, i) => below(v, RUM_ENV[i]))) return undefined
  if (typeof raw.build !== 'string' || !_BUILD.test(raw.build)) return undefined
  if (!Array.isArray(raw.cells) || raw.cells.length > RUM_MAX_CELLS) return undefined
  if (!Array.isArray(raw.counters) || raw.counters.length !== RUM_COUNTERS.length || !raw.counters.every((v) => wholeNumber(v, RUM_MAX_COUNT))) return undefined
  const cells = []
  for (const c of raw.cells) {
    if (!Array.isArray(c) || c.length !== RUM_DIMS.length + RUM_NB + 1) return undefined
    const row = []
    for (let i = 0; i < c.length; i++) {
      const v = c[i]
      const ok = i < RUM_DIMS.length ? below(v, RUM_DIMS[i]) : i < RUM_DIMS.length + RUM_NB ? wholeNumber(v, RUM_MAX_COUNT) : wholeNumber(v, RUM_MAX_MS)
      if (!ok) return undefined
      row.push(v)
    }
    cells.push(row)
  }
  let loaf = null
  if (raw.loaf !== null) {
    const l = raw.loaf
    if (!l || typeof l !== 'object' || !below(l.s, 100) || !below(l.opt, 2) || !Array.isArray(l.scripts) || l.scripts.length > RUM_MAX_SCRIPTS) return undefined
    const scripts = []
    for (const x of l.scripts) {
      if (!Array.isArray(x) || x.length !== 7) return undefined
      const [chunk, fn, pos, n, total, max, forced] = x
      if (typeof chunk !== 'string' || !_CHUNK.test(chunk) || typeof fn !== 'string' || !_FN.test(fn)) return undefined
      if (chunk[0] === '(' && (fn !== '' || pos !== 0)) return undefined      // a bucket is never named
      if (!wholeNumber(pos, RUM_MAX_POS) || !wholeNumber(n, RUM_MAX_COUNT) || !wholeNumber(total, RUM_MAX_SCRIPT_MS)
        || !wholeNumber(max, RUM_MAX_MS) || !wholeNumber(forced, RUM_MAX_SCRIPT_MS)) return undefined
      scripts.push([chunk, fn, pos, n, total, max, forced])
    }
    loaf = { s: l.s, opt: l.opt, scripts }
  }
  const out = { v: 1, env: raw.env.slice(), build: raw.build, cells, counters: raw.counters.slice(), loaf }
  // (2026-12-02) the double buffer's decisions, when the page made any: [type, outcome, count] rows, each pair once
  if (raw.buf !== undefined) {
    if (!Array.isArray(raw.buf) || !raw.buf.length || raw.buf.length > RUM_TYPES.length * RUM_BUFFER.length) return undefined
    const seen = new Set()
    const buf = []
    for (const r of raw.buf) {
      if (!Array.isArray(r) || r.length !== 3 || !below(r[0], RUM_TYPES.length) || !below(r[1], RUM_BUFFER.length)) return undefined
      if (!wholeNumber(r[2], RUM_MAX_COUNT) || r[2] < 1) return undefined
      const k = r[0] * RUM_BUFFER.length + r[1]
      if (seen.has(k)) return undefined
      seen.add(k)
      buf.push([r[0], r[1], r[2]])
    }
    out.buf = buf
  }
  return out
}

/** The interactions report's body, fitted under MAX_BODY_BYTES by dropping the smallest long-frame scripts first
 *  (then the whole long-frame part); null when even that does not fit. */
export function interactionsBody(page, client, field) {
  const body = { page, client, kind: 'interactions', interactions: field }
  let json = JSON.stringify(body)
  while (json.length > MAX_BODY_BYTES && field.loaf) {
    if (field.loaf.scripts.length > 1) field.loaf.scripts.pop()
    else field.loaf = null
    json = JSON.stringify(body)
  }
  return json.length > MAX_BODY_BYTES ? null : json
}

/** Observe, then send the page-load report once: after REPORT_AFTER_MS, or earlier if the page is hidden or left.
 *  After it, each time the page is hidden or left: the chart-switch counts, if there are any (see the top). */
export function startPerfBeacon({ win = window, doc = document, perf = window.performance, desktop, client } = {}) {
  // `desktop` (true/false) is the tests' older spelling; the page passes nothing and the shell decides
  const who = client || (desktop === undefined ? perfClient() : desktop ? 'desktop' : 'browser')
  const form = formFactor(win)
  if (!perf || typeof perf.getEntriesByType !== 'function' || typeof win.navigator?.sendBeacon !== 'function') return () => {}
  let lcp
  const longTasks = []
  const observers = []
  const observe = (type, fn) => {
    try {
      const o = new win.PerformanceObserver((list) => list.getEntries().forEach(fn))
      o.observe({ type, buffered: true })
      observers.push(o)
    } catch { /* this browser lacks the entry type: that field is simply absent */ }
  }
  observe('largest-contentful-paint', (e) => { lcp = e.startTime })
  observe('longtask', (e) => { if (e.startTime < REPORT_AFTER_MS) longTasks.push(e) })
  // the interaction instrument: observers only (see lib/interactionSpeed.js); a page that has one keeps it
  try { startInteractionSpeed({ win, doc, perf }) } catch { /* measurement never breaks the page */ }

  let sent = false
  const send = () => {
    if (sent) return
    sent = true
    observers.forEach((o) => { try { o.disconnect() } catch { /* gone */ } })
    const nav = perf.getEntriesByType('navigation')[0]
    const fcpEntry = perf.getEntriesByType('paint').find((p) => p.name === 'first-contentful-paint')
    const candlesEntry = (typeof perf.getEntriesByName === 'function' ? perf.getEntriesByName(FIRST_CANDLES_MARK, 'mark') : [])[0]
    const resources = perf.getEntriesByType('resource').filter((r) => r.startTime < REPORT_AFTER_MS)
    const report = buildReport({
      pathname: win.location.pathname, origin: win.location.origin, client: who, form, nav,
      fcp: fcpEntry?.startTime, lcp, candles: candlesEntry?.startTime, longTasks, resources,
    })
    try {
      win.navigator.sendBeacon(ENDPOINT, new Blob([JSON.stringify(report)], { type: 'application/json' }))
    } catch { /* measurement never breaks the page */ }
    win.clearTimeout(timer)
  }

  // The chart-switch counts. `leaving`: the page is going away, so the gap does not hold this one back.
  let switchSends = 0
  let lastSwitchSendAt = -Infinity
  const sendSwitches = (leaving) => {
    if (switchSends >= MAX_SWITCH_SENDS) return
    const now = perf.now()
    if (!leaving && now - lastSwitchSendAt < SWITCH_SEND_GAP_MS) return
    const instrument = win[SWITCH_SPEED_GLOBAL]
    let switches
    try { switches = switchesField(instrument?.peek?.()) } catch { return }
    if (!switches) return
    if (isAutomatedBrowser(win)) switches.rig = 1
    const body = { page: pageTemplate(win.location.pathname), client: who, kind: 'switches', switches }
    // the server refuses a body over MAX_BODY_BYTES whole: an optional split gives way before the cells are lost to it
    let json = JSON.stringify(body)
    for (const part of SWITCH_OPTIONAL_PARTS) {
      if (json.length <= MAX_BODY_BYTES) break
      delete switches[part]
      json = JSON.stringify(body)
    }
    let queued = false
    try {
      queued = win.navigator.sendBeacon(ENDPOINT, new Blob([json], { type: 'application/json' })) === true
    } catch { /* measurement never breaks the page */ }
    if (!queued) return                                  // refused: nothing was sent, so nothing is forgotten
    switchSends += 1
    lastSwitchSendAt = now
    try { instrument.take() } catch { /* the counts ride again: a repeat, never a loss */ }
  }

  // The interaction counts: the same rules as the switch counts (a gap, a lifetime cap, forgotten only once queued).
  let rumSends = 0
  let lastRumSendAt = -Infinity
  const sendInteractions = (leaving) => {
    if (rumSends >= MAX_SWITCH_SENDS) return
    const now = perf.now()
    if (!leaving && now - lastRumSendAt < SWITCH_SEND_GAP_MS) return
    const instrument = win[INTERACTION_GLOBAL]
    let field
    try { field = interactionsField(instrument?.peek?.()) } catch { return }
    if (!field) return
    const json = interactionsBody(pageTemplate(win.location.pathname), who, field)
    if (!json) return
    let queued = false
    try {
      queued = win.navigator.sendBeacon(ENDPOINT, new Blob([json], { type: 'application/json' })) === true
    } catch { /* measurement never breaks the page */ }
    if (!queued) return
    rumSends += 1
    lastRumSendAt = now
    try { instrument.take() } catch { /* the counts ride again: a repeat, never a loss */ }
  }

  const onHide = () => { if (doc.visibilityState === 'hidden') { send(); sendSwitches(false); sendInteractions(false) } }
  const onLeave = () => { send(); sendSwitches(true); sendInteractions(true) }
  const timer = win.setTimeout(send, Math.max(0, REPORT_AFTER_MS - perf.now()))
  doc.addEventListener('visibilitychange', onHide)
  win.addEventListener('pagehide', onLeave)
  return function stop() {
    win.clearTimeout(timer)
    doc.removeEventListener('visibilitychange', onHide)
    win.removeEventListener('pagehide', onLeave)
  }
}
