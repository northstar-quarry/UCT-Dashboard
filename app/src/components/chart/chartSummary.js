// app/src/components/chart/chartSummary.js
//
// ─── WHAT A CHART SAYS TO VOICEOVER / TALKBACK ────────────────────────────────────────────────────────────────────
//
// Top-tier audit round 2 §3 (Lane A): a chart is a canvas, so a blind member heard nothing for it. Apple Stocks speaks
// its chart through Audio Graphs (`AXChartDescriptor`, native only); a web view's equivalent is a spoken summary of
// what is on screen:
//
//   "NVDA daily chart, Sep 22 to Dec 22. Last 181.25, up 41.05 or 29.28 percent since Sep 22.
//    High 183.40 on Dec 3, low 138.10 on Oct 7. Trend: rising, near the high."
//
// Every number is written by the one quote formatter (lib/presentation/quoteFormat.js) and every date in New York time
// (lib/presentation/marketTime.js), so the spoken figures are the ones printed on screen. The change is measured from
// the OPEN of the first bar on screen, the same base the hold-to-scrub readout uses (chart/useTouchScrub.js
// `firstVisibleBase`), so the summary and the scrub never disagree about "since".
//
// Pure, no React, no DOM. The bars are the chart's own rows ({t, o, h, l, c}: `t` unix seconds intraday, a
// 'YYYY-MM-DD' string on D/W/M); the visible range is what StockChart reports through `onTimeRangeChange`
// (Lightweight Charts time values: ET-shifted chart seconds intraday, a date string or a business-day object on D/W/M).

import { quotePrice, quoteSpoken } from '../../lib/presentation/quoteFormat'
import { calendarDate, etDate, etDateTime, etDayKey } from '../../lib/presentation/marketTime'
import { toChartTime } from './barTime'
import { tfSpokenLabel } from './timeframes'

const DAY_TFS = new Set(['D', 'W', 'M'])

/** Is `tf` an intraday timeframe (its bars carry unix seconds)? */
export function isIntradayTf(tf) {
  const t = String(tf ?? '').trim().toUpperCase()
  if (!t) return false
  return !DAY_TFS.has(t) && !/^\d+[DWM]$/.test(t)
}

/** A Lightweight Charts time value as comparable seconds: intraday chart seconds as they are, a date at its UTC
 *  midnight (the chart's own convention for a day). NaN for anything else. */
export function chartSeconds(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN
  if (v && typeof v === 'object' && Number.isFinite(v.year)) return Date.UTC(v.year, (v.month || 1) - 1, v.day || 1) / 1000
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === 'string' ? v : '')
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 : NaN
}

/** A bar's position on the chart's time axis, in the same seconds as `chartSeconds`. */
function barSeconds(bar) {
  const t = bar?.t ?? bar?.time
  return typeof t === 'number' ? toChartTime(t < 1e12 ? t : Math.floor(t / 1000)) : chartSeconds(t)
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const close = (b) => num(b?.c ?? b?.close)
const open = (b) => num(b?.o ?? b?.open)
const high = (b) => num(b?.h ?? b?.high) ?? close(b)
const low = (b) => num(b?.l ?? b?.low) ?? close(b)

/** The bars inside the visible range {from, to}, in order. No range: null (the caller cannot know what is shown). */
export function visibleBars(bars, range) {
  if (!Array.isArray(bars) || !bars.length || !range) return null
  const from = chartSeconds(range.from)
  const to = chartSeconds(range.to)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  const out = []
  for (const b of bars) {
    const s = barSeconds(b)
    if (s >= from && s <= to && close(b) != null) out.push(b)
  }
  return out
}

/** A bar's date as spoken: "Dec 3" on D/W/M (a day, never shifted by a zone), "Dec 3, 2:30 PM ET" intraday. */
function barWhen(bar, intraday, now) {
  const t = bar?.t ?? bar?.time
  if (intraday && typeof t === 'number') return etDateTime(t, { now })
  if (typeof t === 'string') return calendarDate(t, { now })
  if (t && typeof t === 'object' && Number.isFinite(t.year)) {
    return calendarDate(`${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`, { now })
  }
  return ''
}

/** A bar's day as spoken: "Dec 3" (intraday: the ET day it traded). */
function barDay(bar, intraday, now) {
  const t = bar?.t ?? bar?.time
  if (intraday && typeof t === 'number') return etDate(t, { now })
  return barWhen(bar, false, now)
}

/** The trend, in words, from the change and where the last price sits in the range. */
export function trendWords(pct, last, hi, lo) {
  let words
  if (!Number.isFinite(pct) || Math.abs(pct) < 0.5) words = 'roughly flat'
  else if (pct >= 10) words = 'rising strongly'
  else if (pct > 0) words = 'rising'
  else if (pct <= -10) words = 'falling steeply'
  else words = 'falling'
  const span = hi - lo
  if (Number.isFinite(span) && span > 0 && Number.isFinite(last)) {
    if (last >= hi - span * 0.05) words += ', near the high'
    else if (last <= lo + span * 0.05) words += ', near the low'
  }
  return words
}

/**
 * The spoken summary of a chart, or null when there is nothing true to say yet (no bars).
 *
 * @param {{sym: string, tf: string, bars: Array, range?: {from:*, to:*}|null, now?: Date}} o
 * @returns {{text: string, key: string}|null} `key` changes only when what is described changes (the symbol, the
 *   timeframe, the first or last DAY on screen), never on a tick, so a caller announces on a key change only.
 */
export function chartSummary({ sym, tf, bars, range = null, now = new Date() }) {
  const name = String(sym || '').trim()
  if (!name || !Array.isArray(bars) || !bars.length) return null
  const intraday = isIntradayTf(tf)
  const kind = [name, tfSpokenLabel(tf), 'chart'].filter(Boolean).join(' ')
  const newest = bars[bars.length - 1]
  const shown = visibleBars(bars, range)

  if (!shown || !shown.length) {
    // The range is not known (or holds no bar): say only what is certain, the newest price.
    const last = close(newest)
    if (last == null) return null
    const when = barWhen(newest, intraday, now)
    return {
      text: `${kind}. Last ${quotePrice(last)}${when ? `, ${when}` : ''}.`,
      key: `${name}|${tf}|newest|${barDay(newest, intraday, now)}`,
    }
  }

  const first = shown[0]
  const lastBar = shown[shown.length - 1]
  const base = open(first) ?? close(first)
  const last = close(lastBar)
  let hiBar = shown[0]
  let loBar = shown[0]
  for (const b of shown) {
    if (high(b) > high(hiBar)) hiBar = b
    if (low(b) < low(loBar)) loBar = b
  }
  const hi = high(hiBar)
  const lo = low(loBar)
  const change = base != null && last != null ? last - base : null
  const pct = change != null && base !== 0 ? (change / base) * 100 : null

  const fromDay = barDay(first, intraday, now)
  const toDay = barDay(lastBar, intraday, now)
  const span = fromDay && toDay && fromDay !== toDay ? `${fromDay} to ${toDay}` : (toDay || fromDay)
  const atNewest = lastBar === newest || barSeconds(lastBar) >= barSeconds(newest)

  const spokenPct = pct != null ? quoteSpoken(pct) : null
  let move = ''
  if (spokenPct === 'unchanged') move = `, unchanged since ${fromDay}`
  else if (spokenPct && change != null) {
    // "up 41.05 or 29.28 percent": quoteSpoken says "up 29.28 percent"; the absolute change slots in before it.
    const [dir, ...rest] = spokenPct.split(' ')
    move = `, ${dir} ${quotePrice(Math.abs(change))} or ${rest.join(' ')} since ${fromDay}`
  }
  const lastWords = atNewest
    ? `Last ${quotePrice(last)}${move}.`
    : `Closed at ${quotePrice(last)} on ${barWhen(lastBar, intraday, now)}${move}.`
  const extremes = `High ${quotePrice(hi)} on ${barWhen(hiBar, intraday, now)}, low ${quotePrice(lo)} on ${barWhen(loBar, intraday, now)}.`
  const trend = `Trend: ${trendWords(pct, last, hi, lo)}.`

  return {
    text: `${kind}${span ? `, ${span}` : ''}. ${lastWords} ${extremes} ${trend}`,
    key: `${name}|${tf}|${etDayKey(barSeconds(first) * 1000) || fromDay}|${etDayKey(barSeconds(lastBar) * 1000) || toDay}`,
  }
}

/** What the hold-to-scrub readout says for the bar under the finger: "Dec 3, 183.40, up 4.20 percent".
 *  `q` is scrubReadout.scrubQuote's answer ({price, changePct, label}); null when there is none. */
export function scrubSpoken(q) {
  if (!q || !Number.isFinite(q.price)) return null
  const pct = q.changePct != null ? quoteSpoken(q.changePct) : null
  return [q.label, quotePrice(q.price), pct].filter(Boolean).join(', ')
}
