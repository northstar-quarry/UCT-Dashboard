// app/src/components/chart/barReport.js
//
// The chart menu's bar report row (Release 4 spec B3, C1, C2): which bar a press means, what is sent about it, and the
// ready-made row every chart menu draws. In the chart's chunk; the words are lib/barWords.js.
//
// StockChart builds the row ONCE as a menu opens and hands the same object to whichever menu that chart uses (its
// host's own, or the app-root one through the `uct:chart-contextmenu` event). A menu draws `label` and calls
// `onSelect`; none of them imports this file, the words, or anything of the report panel.
//
// ⛔ NOTHING HERE MAY STOP A MENU FROM OPENING. Every read of the series is guarded and every function answers null
// for what it cannot read; StockChart calls them inside try/catch as well.
import { feedbackMenuMounted, openReport } from '../feedbackDoor'
import { fromChartTime } from './barTime'
import { BAR_COPY, barEnd, barWhen, reportSymbol } from '../../lib/barWords'

/** How long the bar a member last held on is remembered for the "..." door. */
export const HELD_MEMORY_MS = 30000

const STYLES = Object.keys(BAR_COPY.style)
const PICKS = ['pointed', ...Object.keys(BAR_COPY.pick)]
const finite = (n) => typeof n === 'number' && Number.isFinite(n)
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/**
 * One item of the drawn series -> { t, o, h, l, c }, or null. `t` is UTC seconds, from the three time forms the chart
 * feeds (the same three StockChart's hovered-bar subscriber reads): a number is intraday chart time (New York wall
 * clock), a 'YYYY-MM-DD' string is UTC midnight of that date, an object is a BusinessDay. A line or area item has
 * `value`: that is the close, and o, h, l stay undefined. An empty slot (no close) is null.
 */
export function seriesItemToBar(item) {
  if (!item || typeof item !== 'object') return null
  const time = item.time
  let t
  if (typeof time === 'number') t = fromChartTime(time)
  else if (typeof time === 'string') t = Math.floor(Date.parse(`${time}T00:00:00Z`) / 1000)
  else if (time && typeof time === 'object') t = Math.floor(Date.UTC(time.year, time.month - 1, time.day) / 1000)
  else return null
  if (!finite(t)) return null
  const c = finite(item.close) ? item.close : item.value
  if (!finite(c)) return null
  return finite(item.open) && finite(item.high) && finite(item.low)
    ? { t, o: item.open, h: item.high, l: item.low, c }
    : { t, o: undefined, h: undefined, l: undefined, c }
}

/** A bar's `t` as it is kept in the chart's own rows: unix seconds, or an ISO string (a date for D, W, M). */
function secondsOf(t) {
  if (typeof t === 'number') return t
  if (typeof t !== 'string' || !t) return NaN
  return Math.floor(Date.parse(DATE_ONLY.test(t) ? `${t}T00:00:00Z` : t) / 1000)
}

/** The menu's own raw bar ({ t, o, h, l, c }, `t` a number or an ISO string) in the picked bar's shape, or null. */
function rawToBar(raw) {
  if (!raw || typeof raw !== 'object') return null
  const t = secondsOf(raw.t)
  if (!finite(t) || !finite(raw.c)) return null
  return { t, o: raw.o, h: raw.h, l: raw.l, c: raw.c }
}

const usable = (bar) => !!bar && finite(bar.t) && finite(bar.c)

/**
 * Which bar a press on the row means (spec B3), or null when the chart has none:
 *   1. the bar under the crosshair as the menu opens                                   pick "pointed"
 *   2. from the "..." door only: the bar last held on, 30 seconds ago or less          pick "held"
 *   3. not from the door, no crosshair yet: the drawn bar at the pointer               pick "pointed"
 *      else the nearest drawn bar to its left                                          pick "nearest"
 *   4. from the door, nothing held recently: the newest drawn bar                      pick "newest"
 * When the series gives nothing, the menu's own bar (`fallback`) is used with pick "nearest".
 * A line or area chart's crosshair gives a time and no price (rules 1 and 2): that bar is read off the series by its time.
 * `newest`: the picked bar is the newest drawn bar. `ageMs`: how long before the press its values were captured: 0
 * for a bar read as the menu opens, and the time since it was last pointed at for a held bar whose values are the
 * ones the crosshair showed then (a held bar read off the series by its time is read now: 0). `series` is the price
 * series (dataByIndex), `logical` the pointer's logical index, `heldAt` and `now` are milliseconds.
 */
export function pickReportBar({ hovered = null, held = null, heldAt = 0, door = false, series = null, logical = null, fallback = null, now = Date.now() } = {}) {
  const read = (index, direction) => {
    try { return seriesItemToBar(series?.dataByIndex?.(index, direction)) } catch { return null }
  }
  const newestBar = read(1e9, -1)
  const picked = (bar, pick, ageMs = 0) => ({ bar, pick, newest: !!newestBar && newestBar.t === bar.t, ageMs })
  // the drawn bar that starts at `t` (rows ascend; walked from the newest), or null
  const byTime = (t) => {
    try {
      const rows = series?.data?.()
      for (let i = (rows?.length || 0) - 1; i >= 0; i -= 1) {
        const bar = seriesItemToBar(rows[i])
        if (!bar) continue
        if (bar.t === t) return bar
        if (bar.t < t) return null
      }
    } catch { /* the series is gone */ }
    return null
  }
  const whole = (bar) => (usable(bar) ? bar : (bar && finite(bar.t) ? byTime(bar.t) : null))

  const under = whole(hovered)
  if (under) return picked(under, 'pointed')
  if (door) {
    const age = now - heldAt
    const last = finite(age) && age >= 0 && age <= HELD_MEMORY_MS ? whole(held) : null
    if (last) return picked(last, 'held', last === held ? age : 0)
    if (newestBar) return picked(newestBar, 'newest')
  } else if (finite(logical)) {
    const index = Math.round(logical)
    const at = read(index, 0)
    if (at) return picked(at, 'pointed')
    const left = read(index, -1)
    if (left) return picked(left, 'nearest')
  }
  const own = rawToBar(fallback)
  if (own) return picked(own, 'nearest')
  // the pointer was left of every bar and the menu had no bar of its own: the chart still has a newest one
  return newestBar ? picked(newestBar, 'newest') : null
}

/** The bar's start as it is sent: UTC to the second with Z for a code of digits only, else the drawn date. */
function startOf(seconds, intraday) {
  const iso = new Date(seconds * 1000).toISOString()
  return intraday ? `${iso.slice(0, 19)}Z` : iso.slice(0, 10)
}

/** The volume of the chart's own row that starts where the picked bar does (rows ascend; walked from the newest). */
function volumeAt(volBars, start, intraday, seconds) {
  if (!Array.isArray(volBars)) return undefined
  for (let i = volBars.length - 1; i >= 0; i -= 1) {
    const row = volBars[i]
    const at = secondsOf(row?.t)
    if (!finite(at)) continue
    let rowStart = ''
    try { rowStart = startOf(at, intraday) } catch { continue }
    if (rowStart === start) return finite(row.v) ? row.v : undefined
    // older than the bar (a dated row may be stamped any hour of its day): nothing further back can match
    if (at < seconds - (intraday ? 0 : 86400)) return undefined
  }
  return undefined
}

/**
 * What is sent about the bar (spec C2, the contract with the server), or null without a symbol or a finite close:
 *   { v: 1, sym, tf, start, o?, h?, l?, c, vol?, forming, ha, ext, style?, pick }
 * `tf` is the chart's timeframe CODE. o, h, l come together or not at all (a line chart draws the close only). The
 * prices are the values AS DRAWN (Heikin-Ashi's when it is on); `vol` is the raw bar's, from the chart's own rows.
 * `forming`: the bar is the newest drawn one AND its period had not ended when its values were captured
 * (`capturedSec`; the press itself, `nowSec`, when none is given). The period's end comes from the bar's own start and
 * timeframe in New York time (lib/barWords.js barEnd), never by "the newest drawn bar" alone: on a Saturday the
 * newest weekly bar is a finished bar.
 */
export function buildBarReport({ sym, tf, bar, pick, volBars = null, ha = false, ext = false, style, nowSec, capturedSec, newest = false } = {}) {
  const symbol = typeof sym === 'string' ? sym.trim() : ''
  if (!symbol || !usable(bar)) return null
  const code = String(tf ?? '')
  const intraday = /^\d+$/.test(code)
  let start = ''
  try { start = startOf(bar.t, intraday) } catch { return null }

  const out = { v: 1, sym: symbol, tf: code, start }
  if (finite(bar.o) && finite(bar.h) && finite(bar.l)) { out.o = bar.o; out.h = bar.h; out.l = bar.l }
  out.c = bar.c
  const vol = volumeAt(volBars, start, intraday, bar.t)
  if (vol !== undefined) out.vol = vol

  const at = finite(capturedSec) ? capturedSec : nowSec
  const end = barEnd(out)
  out.forming = newest === true && finite(at) && finite(end) && at < end
  out.ha = !!ha
  out.ext = !!ext
  if (STYLES.includes(style)) out.style = style
  out.pick = PICKS.includes(pick) ? pick : 'pointed'
  return out
}

/**
 * The row a chart menu draws: { id: 'report-bar', label, onSelect }, or null when there is no bar to report, when no
 * report panel is mounted on the page (a route outside the app shell: a press would do nothing), or when a report
 * cannot carry the chart's symbol (lib/barWords.js reportSymbol: the report would arrive without its bar).
 * `picked` is pickReportBar's answer. onSelect opens the report panel (kind problem) carrying the bar; `returnTo` is
 * the chart's element, which gets focus back when the panel closes.
 */
export function chartReportItem({ sym, tf, picked, volBars = null, ha = false, ext = false, style, nowSec, returnTo = null } = {}) {
  if (!picked) return null
  if (!feedbackMenuMounted() || !reportSymbol(sym)) return null
  // a held bar's values are as old as its hold: "still forming" is judged at that moment, not at the press
  const ageSec = finite(picked.ageMs) && picked.ageMs > 0 ? picked.ageMs / 1000 : 0
  const payload = buildBarReport({
    sym, tf, bar: picked.bar, pick: picked.pick, volBars, ha, ext, style, nowSec, capturedSec: finite(nowSec) ? nowSec - ageSec : undefined, newest: picked.newest,
  })
  if (!payload) return null
  return {
    id: 'report-bar',
    label: BAR_COPY.menuLabel(barWhen(payload, nowSec * 1000)),
    onSelect: () => openReport({ kind: 'problem', context: { symbol: sym, timeframe: tf, bar: payload }, returnTo }),
  }
}

/** A trade marker that carries a share count: "BUY 100", "SHORT 250" (the Journal's trade pages hand these to the chart). */
const AMOUNT_MARKER = /^\s*(BUY|SELL|SHORT|COVER)\s+[$]?\d/i
/** The answer for each markers array, kept while the array lives: the chart asks on every render, and a host page hands
 *  it the same array until the trades change. An array that has grown or shrunk is read again. */
const AMOUNTS_SEEN = new WeakMap()

/**
 * Do the markers a host page handed the chart carry the member's amounts? They are drawn on the canvas, where a
 * picture of the page cannot cover them one by one, so the chart says so (data-report-amounts) and the picture hides
 * the plot. A teaching marker ("BOUGHT", "CLOSED UNDER") and a trade marker with no count ("SELL Win") are not amounts.
 */
export function markersCarryAmounts(markers) {
  if (!Array.isArray(markers)) return false
  const seen = AMOUNTS_SEEN.get(markers)
  if (seen && seen.length === markers.length) return seen.carries
  const carries = markers.some((m) => !!m && typeof m.text === 'string' && AMOUNT_MARKER.test(m.text))
  AMOUNTS_SEEN.set(markers, { length: markers.length, carries })
  return carries
}

/**
 * The sections a chart sends to the app-root menu, with the bar report row as the LAST row of the common view group.
 * That menu draws the sections it is sent and puts the view group last, so the row is the menu's last row and the menu
 * itself is not edited for this feature (it lives under the Notebook's paths). No row: the sections come back as they
 * were. No view group to carry it: one is added, holding only the row.
 */
export function withReportRow(sections, reportItem) {
  if (!reportItem || !Array.isArray(sections)) return sections
  let at = -1
  sections.forEach((s, i) => { if (s && s.id === 'view') at = i })
  if (at < 0) return [...sections, { id: 'view', items: [reportItem] }]
  return sections.map((s, i) => (i === at ? { ...s, items: [...(Array.isArray(s.items) ? s.items : []), reportItem] } : s))
}
