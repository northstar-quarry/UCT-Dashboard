// app/src/lib/bootChartBars.js
//
// ─── ⭐⭐ (2026-11-29, the cold first open of /charts) THE BOARD'S FIRST CHART BARS, ASKED WHEN THE BOARD IS KNOWN ────────
//
// ⚰️ Measured (speed rig boot traces 46272451580 / 46272458850, ACT-open-m1, a returning member's browser): the board is
// known when the preferences answer lands (477 ms), but the chart asked for its bars only at 1177 ms. Between the two the
// page waited for the WHOLE /charts module graph (255 chunks, the last at 792 ms), evaluated it (835-887) and rendered the
// board (887-1162); the chart's own effect then asked. The bars answer (~110-210 ms) was the last step before the paint.
//
// So the page's FIRST preferences read, on /charts, names the board's first chart(s) (`firstBoardAsks`) and asks the bars
// URL each one's tail will ask, built by the BarStore's own builder (`barsUrl` / `barsCountFor`, network.js, loaded on its
// own: a subset of the workspace graph). The chart's request adopts the answer by EXACT URL (`takeBootChartBars`, in
// prefetchBars `_chartLaneFetch`, the one leaf every BarStore request goes through), so it lands through the same lane, the
// same reducer, the same store entry: no second request, no other rows.
//
// Rules, each one load-bearing:
//  * BYTE-IDENTICAL OR UNUSED. Adoption is by the exact URL the chart's own request carries. A board that mounts something
//    else (another layout, another symbol, a deeper first read, a `since=` delta from a local copy, a dated view) asks
//    another URL, and the early answer is simply never handed out (it ages out unread). Nothing is painted from here: the
//    answer is only ever handed to the chart's own request, after the chart has mounted and asked.
//  * One use. A taken answer is gone; a later ask of the same URL fetches as it always did.
//  * One window. An answer not adopted within BOOT_CHART_BARS_ADOPT_WINDOW_MS is never handed out.
//  * A failed or non-ok early request is "no answer" (TERM-033's idiom): the chart's request then fetches itself and reports
//    its own error (a 429 / 503 keeps its own Retry-After rules).
//  * Once per document, on the first preferences read only, and only on /charts: then no chart can have mounted yet (the
//    board needs that answer), so the early ask can never duplicate a request the chart already sent. A URL the chart
//    asked first is never started (`noteChartAsked`).
//  * Intraday native timeframes only (1/5/15/30/60): a D/W/M tail is split, cut and covered by state only the mounted
//    chart has (network.js `_tailJob`). At most BOOT_CHART_BARS_MAX charts.
//  * ⛔ NOT GATED ON THE DEVICE STORE'S MARKER (`uct.deviceStore.files`). The store is on by default on a desktop and writes
//    the marker on its first run, on ANY page (the rig's front page, a member's login page): the gate turned the early
//    ask off for every desktop browser, a fresh one included (A/B 46274072527: B asked its bars at the same ~900 ms as A).
//    A chart that holds a local copy asks a `since=` delta instead of this URL, and the early answer then goes unused:
//    at most BOOT_CHART_BARS_MAX small requests per cold /charts document (`window.__uctBootChartBars` counts them).
//  * Market data only: a bars window is the same for every member, and the request carries the session cookie exactly as
//    the chart's own would (the same `fetch(url)` init as `_chartLaneFetch`).

import { monoNow } from './serverClock'
import { prefsUser, onPrefsUserChange } from './prefsSession'
import { barsCountOf, barsUrlOf, readOf } from '../data/barStore/barsUrl'
import { COVER_ROWS } from '../data/barStore/coverRows'
import { startBootLakeIndex } from '../data/historyLake/lakeIndex'

export const BOOT_CHART_BARS_MAX = 2
export const BOOT_CHART_BARS_ADOPT_WINDOW_MS = 10_000
const NATIVE_INTRADAY = new Set(['1', '5', '15', '30', '60'])
const GROUP_RE = /^[A-H]$/

const entries = new Map()   // readOf(url) -> { url, at, sentAt, p: Promise<Response|null> }
const chartAsked = new Set()  // reads (readOf) the chart's own requests asked before any early ask of them
let started = false
let asksOut = false   // the early asks have left (or never will): the chart's asks need no recording
// diagnostics (the rig reads window.__uctBootChartBars): what was asked, adopted, and why nothing was
const diag = { asked: [], adopted: [], skipped: null, lakeIndex: [] }

const parse = (v) => {
  if (v == null) return null
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return null } }
  return typeof v === 'object' ? v : null
}

/** The board's first charts as their tails will be asked: [{ sym, tf, ext }] from a preferences answer. Pure. Only what
 *  the mounted chart derives the same way (ChartWidget: the main tab's `opts.tf`, the colour group's symbol or 'SPY',
 *  and StockChart's `resolveShowExtended` on the canvas settings = the widget blob over the account's chart_settings). */
export function firstBoardAsks(prefs, max = BOOT_CHART_BARS_MAX) {
  const out = []
  const layout = parse(prefs?.charts_workspace_layout)
  const widgets = Array.isArray(layout?.widgets) ? layout.widgets : []
  const groups = parse(prefs?.charts_workspace_groups) || {}
  const account = parse(prefs?.chart_settings) || {}
  const seen = new Set()
  for (const w of widgets) {
    if (out.length >= max) break
    if (!w || w.type !== 'chart' || !GROUP_RE.test(String(w.color || ''))) continue
    const opts = w.opts && typeof w.opts === 'object' ? w.opts : {}
    // the main tab only (chartTabs.sanitizeChartTabs: activeChartTab 0, or a pointer it clamps to 0)
    const tabs = Array.isArray(opts.chartTabs) ? opts.chartTabs.filter((t) => t && typeof t === 'object' && t.id) : []
    const active = Number.isInteger(opts.activeChartTab) && opts.activeChartTab >= 0 && opts.activeChartTab <= tabs.length ? opts.activeChartTab : 0
    if (active !== 0) continue
    const tf = String(opts.tf || 'D')
    if (!NATIVE_INTRADAY.has(tf)) continue
    const g = groups[w.color]
    const sym = String((typeof g === 'string' && g) || 'SPY').trim().toUpperCase()
    if (!sym) continue
    const stored = parse(opts.settings)
    const raw = stored && stored.extendedHoursShading !== undefined ? stored.extendedHoursShading : account.extendedHoursShading
    const ext = !!(raw ?? true)
    const id = `${sym}|${tf}|${ext ? 1 : 0}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ sym, tf, ext })
  }
  return out
}

function pathNow() {
  try { return typeof location !== 'undefined' ? location.pathname : '' } catch { return '' }
}
/** The /api/bars URL the chart's first tail asks for this chart: network.js `barsUrl(key, { bars: barsCountFor(key,
 *  { session }), session })` for the plain intraday key (no delta, no window), through the SAME leaf builder network.js
 *  uses (data/barStore/barsUrl.js, imported statically: a dynamic import of anything in the /charts graph resolved only
 *  with that whole graph, after the chart had asked, rig 46280179137 / 46281405299). */
// ⭐ (review of #4460, b) THE CHART'S OWN NEED: a board chart is asked for to paint its view, and no view has been measured
// in a new document, so its need is the default view's (paintLog viewNeedOfSpan with no width: COVER_ROWS), the need its
// first prepare names: the boot asks the URL that prepare asks (a regular-hours read: `rth_rows`, barsUrl.js rthRowsOf).
export function firstChartBarsUrl({ sym, tf, ext }) {
  return barsUrlOf({ sym, tf, intraday: true, eth: !!ext, bars: barsCountOf({ tf, intraday: true, eth: !!ext }), need: COVER_ROWS })
}

// the page's ONE BarStore (the chart's): its history lake primed for the key (network.primeLake -> historyFeed.prime). Its
// own import, never awaited by the bars: it resolves with the store's graph, still ahead of the chart's subscribe
const defaultPrime = (a) => Promise.all([import('../data/barStore/index'), import('../data/barStore/types')])
  .then(([m, t]) => m.getBarStore().primeLake(t.keyOf({ sym: a.sym, tf: a.tf, session: a.ext ? 'eth' : 'rth' }))).catch(() => {})

/** usePreferences, on EVERY successful read: only the document's first one does anything (see the header). Returns a
 *  promise of the URLs asked (tests, diagnostics). */
export function startBootChartBars(prefs, {
  path = pathNow(), prime = defaultPrime, lakeIndex = startBootLakeIndex,
  fetchImpl = (typeof fetch === 'function' ? fetch : null),
  // ⛔ THE MEMBER THESE PREFERENCES ARE (the boot /me's user id, or the hook's op member). An answer is handed only to a
  // take made while that same member is the page's (`prefsUser`): a bars answer is never assumed to be the same for every
  // member. No member named, nothing is asked.
  user = prefsUser(),
  schedule = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  if (started) return Promise.resolve([])
  started = true
  const skip = (why) => { diag.skipped = why; asksOut = true; return Promise.resolve([]) }
  if (user == null) return skip('no member')
  if (!fetchImpl) return skip('no fetch')
  if (!/^\/charts\/?$/i.test(path || '')) return skip('not /charts')
  const asks = firstBoardAsks(prefs)
  if (!asks.length) return skip('no intraday chart')
  diag.calledAt = Math.round(monoNow())
  const urls = []
  for (const a of asks) {
    let url = null
    try { url = firstChartBarsUrl(a) } catch { url = null }
    if (!url) continue
    // ⭐ (2026-11-29) ...AND ITS HISTORY LAKE, beside the tail: the chart's first paint waits on its one-paint depth
    // hold (the lake's newest pieces joined), whose pieces it asked only after its mount and tail answer (rig A
    // runs: ~1,245 ms, the bars at ~900). Primed through the STORE's own door (network.primeLake, the typed warm's):
    // the index is kept by the page's one history source and each piece is one request (readPiece shares one in
    // flight; a settled one is answered `immutable` from the browser's cache), so the chart's lakeSeed reads the same
    // index and pieces with no second request. Only bytes are fetched: nothing joins any store entry until the
    // chart's own subscribe seeds it, and its hold still never paints shallow.
    // ⭐ (2026-11-29) THE LAKE INDEX LEAVES NOW TOO, without the store's graph (data/historyLake/lakeIndex.js, the leaf the
    // store's history source takes its index URL from and adopts this answer through): the prime below starts only when
    // the store has loaded (rig 46284075759: index asked at ~820-960 ms, the bars at ~600)
    try { const iu = lakeIndex?.(a.sym, { user }); if (iu) diag.lakeIndex.push(iu) } catch { /* a warm only */ }
    try { prime?.(a) } catch { /* a warm only */ }
    const read = readOf(url)
    if (entries.has(read) || chartAsked.has(read)) continue
    const sentAt = monoNow()
    const entry = {
      url,
      at: sentAt,
      sentAt,
      user,
      p: Promise.resolve().then(() => fetchImpl(url)).then((r) => (r && r.ok ? r : null), () => null),
    }
    entries.set(read, entry)
    // ⛔ AN UNTAKEN ANSWER IS NOT KEPT: when the adopt window closes it is dropped, and its body released (never read)
    schedule(() => { if (entries.get(read) === entry) drop(read, entry) }, BOOT_CHART_BARS_ADOPT_WINDOW_MS)
    urls.push(url)
    diag.asked.push(url)
  }
  asksOut = true
  chartAsked.clear()
  return Promise.resolve(urls)
}

function drop(read, e) {
  if (entries.get(read) === e) entries.delete(read)
  e.p.then((r) => { try { r?.body?.cancel?.() } catch { /* nothing to release */ } }, () => {})
}

// a member change (sign-out, another member) drops every early answer: none is ever handed across members
onPrefsUserChange((next, prev) => {
  if (prev === undefined) return   // the first /me answer is not a change of member
  for (const [read, e] of [...entries]) drop(read, e)
})

/** prefetchBars `_chartLaneFetch`: the early answer for `url` ({ p: Promise<Response|null>, sentAt }), or null when there
 *  is none or it is too old. One use. A url asked here first is never started early. ⭐ (review of #4460, b) Matched by
 *  the READ (barsUrl.js readOf: the URL without `rth_rows`): a chart whose view asks another rung adopts the in-flight
 *  answer (one request, never two full reads beside each other); the store asks again only if it is short of the view. */
export function takeBootChartBars(url) {
  const read = readOf(url)
  const e = entries.get(read)
  // (until the early asks are out: a chart that asked first keeps its own request, never a duplicate beside it)
  if (!e) { if (!asksOut && chartAsked.size < 64) chartAsked.add(read); return null }
  entries.delete(read)
  if (!(monoNow() - e.at <= BOOT_CHART_BARS_ADOPT_WINDOW_MS)) { drop(read, e); return null }
  // ⛔ ONLY THE MEMBER IT WAS ASKED FOR: another member's take gets nothing (and its own request goes out)
  if (e.user == null || prefsUser() !== e.user) { drop(read, e); diag.refused = (diag.refused || 0) + 1; return null }
  diag.adopted.push(url)
  return { p: e.p, sentAt: e.sentAt }
}

if (typeof window !== 'undefined') {
  try { window.__uctBootChartBars = diag } catch { /* diagnostics only */ }
}

/** Tests only. */
export function __resetBootChartBarsForTests() {
  entries.clear(); chartAsked.clear(); started = false; asksOut = false
  diag.asked.length = 0; diag.adopted.length = 0; diag.skipped = null; diag.lakeIndex.length = 0
}
