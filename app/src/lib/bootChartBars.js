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
//  * Not where device-store copies may exist (`uct.deviceStore.files` '1'): such a chart asks a `since=` delta, never this
//    URL, so the early ask would only be waste.
//  * Market data only: a bars window is the same for every member, and the request carries the session cookie exactly as
//    the chart's own would (the same `fetch(url)` init as `_chartLaneFetch`).

import { monoNow } from './serverClock'

export const BOOT_CHART_BARS_MAX = 2
export const BOOT_CHART_BARS_ADOPT_WINDOW_MS = 10_000
// (the device store's own marker, data/deviceStore/residue.js DEVICE_FILES_KEY; restated: residue.js may import nothing)
export const DEVICE_FILES_KEY = 'uct.deviceStore.files'
const NATIVE_INTRADAY = new Set(['1', '5', '15', '30', '60'])
const GROUP_RE = /^[A-H]$/

const entries = new Map()   // url -> { at, sentAt, p: Promise<Response|null> }
const chartAsked = new Set()  // urls the chart's own requests asked before any early ask of them
let started = false
let asksOut = false   // the early asks have left (or never will): the chart's asks need no recording
// diagnostics (the rig reads window.__uctBootChartBars): what was asked, adopted, and why nothing was
const diag = { asked: [], adopted: [], skipped: null }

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

function safeStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}
function pathNow() {
  try { return typeof location !== 'undefined' ? location.pathname : '' } catch { return '' }
}
const defaultLoad = () => Promise.all([import('../data/barStore/network'), import('../data/barStore/types')])
  .then(([n, t]) => ({ barsUrl: n.barsUrl, barsCountFor: n.barsCountFor, keyOf: t.keyOf }))

/** usePreferences, on EVERY successful read: only the document's first one does anything (see the header). Returns a
 *  promise of the URLs asked (tests, diagnostics). */
export function startBootChartBars(prefs, {
  path = pathNow(), storage = safeStorage(), load = defaultLoad,
  fetchImpl = (typeof fetch === 'function' ? fetch : null),
} = {}) {
  if (started) return Promise.resolve([])
  started = true
  const skip = (why) => { diag.skipped = why; asksOut = true; return Promise.resolve([]) }
  if (!fetchImpl) return skip('no fetch')
  if (!/^\/charts\/?$/i.test(path || '')) return skip('not /charts')
  try { if (storage?.getItem(DEVICE_FILES_KEY) === '1') return skip('device copies') } catch { /* storage blocked: ask */ }
  const asks = firstBoardAsks(prefs)
  if (!asks.length) return skip('no intraday chart')
  return load().then(({ barsUrl, barsCountFor, keyOf }) => {
    const urls = []
    for (const a of asks) {
      let url = null
      try {
        const session = a.ext ? 'eth' : 'rth'
        const key = keyOf({ sym: a.sym, tf: a.tf, session })
        url = barsUrl(key, { bars: barsCountFor(key, { session }), session })
      } catch { url = null }
      if (!url || entries.has(url) || chartAsked.has(url)) continue
      const sentAt = monoNow()
      entries.set(url, {
        at: sentAt,
        sentAt,
        p: Promise.resolve().then(() => fetchImpl(url)).then((r) => (r && r.ok ? r : null), () => null),
      })
      urls.push(url)
      diag.asked.push(url)
    }
    asksOut = true
    chartAsked.clear()
    return urls
  }, () => skip('builder failed'))
}

/** prefetchBars `_chartLaneFetch`: the early answer for `url` ({ p: Promise<Response|null>, sentAt }), or null when there
 *  is none or it is too old. One use. A url asked here first is never started early. */
export function takeBootChartBars(url) {
  const e = entries.get(url)
  // (until the early asks are out: a chart that asked first keeps its own request, never a duplicate beside it)
  if (!e) { if (!asksOut && chartAsked.size < 64) chartAsked.add(url); return null }
  entries.delete(url)
  if (!(monoNow() - e.at <= BOOT_CHART_BARS_ADOPT_WINDOW_MS)) return null
  diag.adopted.push(url)
  return { p: e.p, sentAt: e.sentAt }
}

if (typeof window !== 'undefined') {
  try { window.__uctBootChartBars = diag } catch { /* diagnostics only */ }
}

/** Tests only. */
export function __resetBootChartBarsForTests() {
  entries.clear(); chartAsked.clear(); started = false; asksOut = false
  diag.asked.length = 0; diag.adopted.length = 0; diag.skipped = null
}
