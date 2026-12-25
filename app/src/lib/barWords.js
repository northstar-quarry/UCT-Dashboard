// app/src/lib/barWords.js
//
// The words of a reported bar (Release 4 spec B2, B4, B5, C1): the menu row, the line the report panel shows above
// its text box, the notes under that line, and the row in "What we send". Pure, and it imports nothing: the chart's
// chunk builds the row from it and the lazy report panel reads the same strings, so the entry chunk never holds it.
//
// Every function takes the bar AS SENT (components/chart/barReport.js buildBarReport):
//   { v: 1, sym, tf, start, o?, h?, l?, c, vol?, forming, ha, ext, style?, pick }
// `tf` is the chart's timeframe CODE ('5', '240', 'D', '2D', 'W', 'M'). `start` is UTC to the second with Z for a
// code of digits only, and the drawn date YYYY-MM-DD for every other code.
//
// ⛔ ONE RULE, TWO IMPLEMENTATIONS. The server writes the same sentence for the owner (api/services/bar_words.py).
// docs/test-data/bar-report-words.json pins both: every row of it is read by lib/barWords.test.js and by the
// server's test. A change to a word, a rounding or a date form here is a change to that file and to the twin.
// ⛔ NEVER A HAND-BUILT OFFSET. New York time comes from the platform's zone data (Intl, timeZone
// America/New_York), read as numbers through formatToParts. The month names are this file's own table, so the
// words do not depend on the browser's locale data.

const ROW = 'Report this bar'

/** Every member string of the bar report. The row's words live here and nowhere else. */
export const BAR_COPY = Object.freeze({
  /** The menu row: "Report this bar (Dec 22 10:30 ET)". The bracket is the bar that will be reported. */
  menuLabel: (when) => (when ? `${ROW} (${when})` : ROW),
  /** The text box's placeholder when a bar is carried (it replaces the problem placeholder). */
  placeholder: 'What looks wrong with this bar?',
  /** Which bar was picked, when it was not the one under the pointer. */
  pick: Object.freeze({
    held: 'This is the bar you last held on.',
    nearest: 'This is the bar nearest to where you opened the menu.',
    newest: 'This is the newest bar on the chart. To report a different bar, hold on it first, then open the menu.',
  }),
  forming: 'This bar was still forming, so its values were changing.',
  ha: 'Heikin-Ashi is on, so these are Heikin-Ashi values.',
  /** The row's label in "What we send". */
  foldLabel: 'Bar',
  /** The chart style, as the fold names it. */
  style: Object.freeze({
    candles: 'Candles', hollow: 'Hollow candles', hlc: 'HLC bars', bars: 'Bars', line: 'Line', area: 'Area',
  }),
  haOn: 'Heikin-Ashi on',
  haOff: 'Heikin-Ashi off',
  extOn: 'extended hours on',
  extOff: 'extended hours off',
  finished: 'bar finished',
  stillForming: 'still forming',
})

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A code's unit and count: digits are minutes (hours from 60 up when they divide by 60); D, W, M with an optional
 *  count in front. null for anything else. The same reading as components/chart/timeframes.js parseTf (the test
 *  holds the two together); retyped here because this file imports nothing. */
function unitOf(tf) {
  const s = String(tf ?? '')
  if (/^\d+$/.test(s)) {
    const m = parseInt(s, 10)
    return m >= 60 && m % 60 === 0 ? { unit: 'hours', count: m / 60 } : { unit: 'minutes', count: m }
  }
  const mm = /^(\d*)([DWM])$/.exec(s)
  if (!mm) return null
  return { unit: mm[2] === 'D' ? 'days' : mm[2] === 'W' ? 'weeks' : 'months', count: mm[1] ? parseInt(mm[1], 10) : 1 }
}

/** '5' -> "5 minute", '240' -> "4 hour", 'D' -> "Daily", '2D' -> "2 day", '3W' -> "3 week", '6M' -> "6 month". */
export function tfWords(tf) {
  const u = unitOf(tf)
  if (!u) return String(tf ?? '')
  if (u.unit === 'minutes') return `${u.count} minute`
  if (u.unit === 'hours') return `${u.count} hour`
  if (u.unit === 'days') return u.count === 1 ? 'Daily' : `${u.count} day`
  if (u.unit === 'weeks') return u.count === 1 ? 'Weekly' : `${u.count} week`
  return u.count === 1 ? 'Monthly' : `${u.count} month`
}

let nyFormat
/** The New York wall clock at `ms`, as numbers: { year, month, day, hour, minute }. null when it cannot be read. */
function newYorkParts(ms) {
  if (!Number.isFinite(ms)) return null
  try {
    if (nyFormat === undefined) {
      nyFormat = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
      })
    }
    const out = {}
    for (const p of nyFormat.formatToParts(new Date(ms))) {
      if (p.type === 'year' || p.type === 'month' || p.type === 'day' || p.type === 'hour' || p.type === 'minute') {
        out[p.type] = parseInt(p.value, 10)
      }
    }
    if (![out.year, out.month, out.day, out.hour, out.minute].every(Number.isFinite)) return null
    out.hour %= 24   // an engine that writes midnight as 24
    return out
  } catch { return null }
}

const two = (n) => String(n).padStart(2, '0')

/**
 * When the bar started, as the member reads it. Intraday: "Dec 22 10:30 ET", New York time on a 24-hour clock, with
 * the year only when it is not this year in New York ("Dec 22, 2025 10:30 ET"). Days and weeks: "Dec 22, 2026".
 * Months: "Dec 2026". A start it cannot read is returned as it came.
 */
export function barWhen(bar, nowMs) {
  const start = String(bar?.start ?? '')
  const u = unitOf(bar?.tf)
  if (u && (u.unit === 'minutes' || u.unit === 'hours')) {
    const at = newYorkParts(Date.parse(start))
    if (!at || !MONTHS[at.month - 1]) return start
    const now = newYorkParts(Number.isFinite(nowMs) ? nowMs : Date.now())
    const year = now && now.year === at.year ? '' : `, ${at.year}`
    return `${MONTHS[at.month - 1]} ${at.day}${year} ${two(at.hour)}:${two(at.minute)} ET`
  }
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(start)
  const month = d ? MONTHS[Number(d[2]) - 1] : ''
  if (!month) return start
  return u && u.unit === 'months' ? `${month} ${d[1]}` : `${month} ${Number(d[3])}, ${d[1]}`
}

/**
 * A price: 1 or more (either sign) has 2 decimals and thousands commas ("1,234.50"); 0.01 or more has 4; smaller has
 * 6. Rounded half away from zero on the stored double (toFixed), which is what the server's twin does too.
 */
export function fmtPrice(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return ''
  const a = Math.abs(n)
  if (a < 1) return n.toFixed(a >= 0.01 ? 4 : 6)
  const [whole, cents] = n.toFixed(2).split('.')
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}.${cents}`
}

/**
 * A volume: under 1,000 a whole number; then one decimal with K, M or B ("1.2K", "1.0M", "2.5B"). The unit steps up
 * at 999,950 and at 999,950,000, where one decimal of the smaller unit would read 1000.0. The division is done on
 * doubles and the stored double is rounded (toFixed), as for a price.
 */
export function fmtVolume(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return ''
  if (n < 1000) return n.toFixed(0)
  if (n < 999950) return `${(n / 1e3).toFixed(1)}K`
  if (n < 999950000) return `${(n / 1e6).toFixed(1)}M`
  return `${(n / 1e9).toFixed(1)}B`
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n)

/** "NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M." */
function barLine(bar, nowMs) {
  const b = bar && typeof bar === 'object' ? bar : null
  if (!b || !finite(b.c)) return ''
  const values = finite(b.o) && finite(b.h) && finite(b.l)
    ? [`Open ${fmtPrice(b.o)}`, `High ${fmtPrice(b.h)}`, `Low ${fmtPrice(b.l)}`, `Close ${fmtPrice(b.c)}`]
    : [`Close ${fmtPrice(b.c)}`]   // a line or area chart draws the close only
  if (finite(b.vol) && b.vol >= 0) values.push(`Volume ${fmtVolume(b.vol)}`)
  return `${String(b.sym ?? '')}, ${tfWords(b.tf)}, ${barWhen(b, nowMs)}. ${values.join(', ')}.`
}

/** The line above the text box: "Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, ... Volume 1.2M." */
export function barSentence(bar, nowMs) {
  const line = barLine(bar, nowMs)
  return line ? `Bar: ${line}` : ''
}

/** The notes under that line, each a sentence of its own, only those that apply: which bar it is when it was not
 *  the one under the pointer, that it was still forming, that the values are Heikin-Ashi's. */
export function barNotes(bar) {
  const b = bar && typeof bar === 'object' ? bar : {}
  const notes = []
  const picked = typeof b.pick === 'string' && Object.prototype.hasOwnProperty.call(BAR_COPY.pick, b.pick) ? BAR_COPY.pick[b.pick] : ''
  if (picked) notes.push(picked)
  if (b.forming === true) notes.push(BAR_COPY.forming)
  if (b.ha === true) notes.push(BAR_COPY.ha)
  return notes
}

/** The "Bar" row of "What we send": the line without its lead, then how the chart was set:
 *  "... Volume 1.2M. Candles, Heikin-Ashi off, extended hours on, bar finished." */
export function barFoldValue(bar, nowMs) {
  const line = barLine(bar, nowMs)
  if (!line) return ''
  const style = typeof bar.style === 'string' && Object.prototype.hasOwnProperty.call(BAR_COPY.style, bar.style) ? BAR_COPY.style[bar.style] : ''
  const set = [
    ...(style ? [style] : []),
    bar.ha === true ? BAR_COPY.haOn : BAR_COPY.haOff,
    bar.ext === true ? BAR_COPY.extOn : BAR_COPY.extOff,
    bar.forming === true ? BAR_COPY.stillForming : BAR_COPY.finished,
  ]
  return `${line} ${set.join(', ')}.`
}
