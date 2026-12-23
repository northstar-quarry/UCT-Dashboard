// app/src/lib/presentation/quoteFormat.js
//
// ─── THE QUOTE FORMATTER: ONE WAY TO WRITE A PRICE, A CHANGE, A % CHANGE, A VOLUME, A MARKET CAP ──
//
// Top-tier audit round 2 §1 (Lane F) counted about eleven price, ten percent and four volume formatters on the phone
// and tablet screens, and they disagreed: one stock read "1,234.56" in the symbol strip, "$1234.56" in the ticker hub
// and "1,235" on Today; a $0.0045 stock read "0.00" in four places; a quote with no change figure read a green
// "+0.00%"; 999,999 shares read "1000.0K". Every phone screen now writes its numbers here, the way Robinhood and
// TradingView do:
//
//   price      "1,234.56"   two decimals from $1 up, grouped
//              "0.4512"     under $1: four significant digits, at least two decimals, never "0.00" for a real price
//              "0.000003612"
//   change     "+1.23"  "−0.45"  "0.00"   the price's own precision; the sign comes from the ROUNDED value
//   percent    "+1.23%" "−0.45%" "0.00%"  two decimals, grouped ("+1,234.50%")
//   volume     "999"  "457K"  "12.3M"  "1.0M" for 999,999 (a value that rounds up to the next unit prints in it)
//   market cap "$2.91T"  "$391.04B"  (a server string passes through as sent)
//   missing    "—"  (presentationPrimitives.ABSENT, the design system's one absent glyph), never a number
//
// ⛔ THE MINUS IS U+2212 ("−"), EVERYWHERE A QUOTE IS SHOWN. It is the width of the plus sign, so a column of signed
//   numbers lines up, and VoiceOver reads it as "minus" (a hyphen reads as "dash" or not at all). The stock page and
//   the alert sheet already used it; every other phone screen used the hyphen. Text that a member EDITS or that is
//   parsed back (an input's value) uses `priceInput`, which is plain digits.
// ⛔ ZERO IS NEUTRAL. A change that rounds to zero has no sign and the "flat" tone (grey), never green: `quoteTone`
//   reads the SAME rounding the text does, so the colour can never disagree with the digits.
// ⛔ A MISSING VALUE IS NEVER A ZERO. `null`, `undefined`, `''`, `NaN` and booleans are absent BEFORE any coercion
//   (`Number(null)` is 0: that is how a missing change read "+0.00%").
//
// Deliberately NOT here: a chart's axis and crosshair labels (StockChart owns them, tick-aware), and dates
// (`marketTime.js`). Pure, no React, no DOM; the Intl formatters are built once per shape.
//
// ⚡ KEEP IT SMALL. The ticker hub that imports this is in the entry chunk, which is in the Notebook's first open
// (docs/notebook/perf-budgets.json, promotion-gating).

import { ABSENT, LOCALE, TERMINAL_COMPACT_TIERS, formatCompact } from './presentationPrimitives'

export { ABSENT }

/** The one minus sign a displayed quote uses (U+2212). */
export const MINUS = '\u2212'

/** The finite number in `v`, or null. A number, or a numeric string; nothing is coerced from null, '' or a boolean. */
export function quoteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string' || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** The most decimals a price is ever written with (a coin under a trillionth of a dollar reads its last 12 places). */
const MAX_DECIMALS = 12

/** Decimals that show four significant digits of `a` (> 0, < 1): 0.4512 -> 4, 0.0045 -> 6, 0.000003612 -> 9. */
function sigDecimals(a) {
  return Math.min(MAX_DECIMALS, 3 - Math.floor(Math.log10(a)))
}

const numberFormats = new Map()
function grouped(a, min, max, useGrouping = true) {
  const key = `${min}:${max}:${useGrouping ? 1 : 0}`
  let f = numberFormats.get(key)
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping })
    numberFormats.set(key, f)
  }
  return f.format(a)
}

/** [min, max] fraction digits for a price of magnitude `a`. `decimals` (a caller's precision for $1 and up, e.g. a
 *  currency pair's 4) is also the floor under $1, where four significant digits may ask for more. */
function priceDigits(a, decimals) {
  if (decimals != null) return a > 0 && a < 1 ? [decimals, Math.max(decimals, sigDecimals(a))] : [decimals, decimals]
  return a > 0 && a < 1 ? [2, Math.max(2, sigDecimals(a))] : [2, 2]
}

/** `body` (unsigned digits) with the sign of `n`; no sign at all when the digits are zero. */
function withSign(n, body, { plus = false, prefix = '' } = {}) {
  const zero = !/[1-9]/.test(body)
  if (zero) return `${prefix}${body}`
  if (n < 0) return `${MINUS}${prefix}${body}`
  return `${plus ? '+' : ''}${prefix}${body}`
}

/**
 * A price: "1,234.56", "5.12", "0.4512", "0.0045"; "$1,234.56" with `dollar`.
 *
 * @param {*} v
 * @param {{dollar?: boolean, decimals?: number|null, absent?: *}} [options]
 *   `decimals`: the precision from $1 up (default 2), e.g. a currency pair's own (`cryptoPairs.pairPriceDigits`).
 */
export function quotePrice(v, { dollar = false, decimals = null, absent = ABSENT } = {}) {
  const n = quoteNumber(v)
  if (n == null) return absent
  const a = Math.abs(n)
  const [min, max] = priceDigits(a, decimals)
  return withSign(n, grouped(a, min, max), { prefix: dollar ? '$' : '' })
}

/**
 * A price as an EDITABLE value (an input's seed): plain digits, no grouping, no symbol, a hyphen for a negative, the
 * same precision as `quotePrice`. '' when there is none, so the input starts empty rather than at a made-up number.
 */
export function priceInput(v) {
  const n = quoteNumber(v)
  if (n == null) return ''
  const a = Math.abs(n)
  const [min, max] = priceDigits(a, null)
  const body = grouped(a, min, max, false)
  return n < 0 && /[1-9]/.test(body) ? `-${body}` : body
}

/**
 * A signed change in price: "+1.23", "−0.45", "0.00"; "+$1.23" with `dollar`.
 * Written to the PRICE's precision when the price is given (a $0.0045 stock's change reads "+0.0003", a $50 stock's
 * "+0.12"); without one, two decimals from 1 up and four significant digits below.
 *
 * @param {*} v
 * @param {{price?: *, dollar?: boolean, decimals?: number|null, absent?: *}} [options]
 */
export function quoteChange(v, { price = null, dollar = false, decimals = null, absent = ABSENT } = {}) {
  const n = quoteNumber(v)
  if (n == null) return absent
  const p = quoteNumber(price)
  const [min, max] = priceDigits(p != null ? Math.abs(p) : Math.abs(n), decimals)
  return withSign(n, grouped(Math.abs(n), min, max), { plus: true, prefix: dollar ? '$' : '' })
}

/** A signed percent, already in percent units (1.5 is "+1.50%"): "+1.23%", "−0.45%", "0.00%". */
export function quotePercent(v, { decimals = 2, signed = true, absent = ABSENT } = {}) {
  const n = quoteNumber(v)
  if (n == null) return absent
  return `${withSign(n, grouped(Math.abs(n), decimals, decimals), { plus: signed })}%`
}

/**
 * The colour a change reads in: 'up', 'down', 'flat' (it rounds to zero at the shown precision: grey, never green),
 * or 'none' (there is no value). Read off the same rounding `quotePercent` writes, so the two cannot disagree.
 */
export function quoteTone(v, { decimals = 2 } = {}) {
  const n = quoteNumber(v)
  if (n == null) return 'none'
  if (!/[1-9]/.test(grouped(Math.abs(n), decimals, decimals))) return 'flat'
  return n > 0 ? 'up' : 'down'
}

/** The tone of text these helpers wrote ("+1.23" up, "−0.45" down, "0.00" flat, the absent glyph none), for a cell
 *  whose precision is the price's own (`quoteChange`): the colour then cannot disagree with the digits shown. */
export function textTone(text) {
  if (typeof text !== 'string' || !/\d/.test(text)) return 'none'
  if (text.startsWith('+')) return 'up'
  if (text.startsWith(MINUS)) return 'down'
  return 'flat'
}

/** What VoiceOver / TalkBack says for a % change: "up 2.30 percent", "down 0.45 percent", "unchanged" (it rounds to
 *  0.00%, the grey case), or null when there is none. One phrasing for every quote row (Today, the watchlist). */
export function quoteSpoken(pct) {
  const tone = quoteTone(pct)
  if (tone === 'none') return null
  if (tone === 'flat') return 'unchanged'
  return `${tone} ${grouped(Math.abs(quoteNumber(pct)), 2, 2)} percent`
}

/**
 * The day's move as one line, "+1.23 (+0.45%)", and its tone. The tone follows the percent when there is one (it
 * is what the colour has always meant on these screens), else the change. `text` is `absent` when neither is known.
 */
export function quoteMove({ change = null, pct = null, price = null } = {}, { absent = ABSENT } = {}) {
  const c = quoteNumber(change)
  const p = quoteNumber(pct)
  if (c == null && p == null) return { text: absent, tone: 'none' }
  const tone = p != null ? quoteTone(p) : quoteTone(c, { decimals: priceDigits(Math.abs(quoteNumber(price) ?? c), null)[1] })
  if (c == null) return { text: quotePercent(p), tone }
  if (p == null) return { text: quoteChange(c, { price }), tone }
  return { text: `${quoteChange(c, { price })} (${quotePercent(p)})`, tone }
}

const unicodeMinus = (s) => (typeof s === 'string' && s.startsWith('-') ? `${MINUS}${s.slice(1)}` : s)

/**
 * A share count: "999", "457K", "12.3M", "1.20B" (the terminal ladder, `TERMINAL_COMPACT_TIERS`, so a phone screen and
 * a desktop panel print the same volume the same way). 999,999 is "1.0M", never "1000K".
 */
export function quoteVolume(v, { absent = ABSENT } = {}) {
  const n = quoteNumber(v)
  if (n == null) return absent
  return unicodeMinus(formatCompact(n, { tiers: TERMINAL_COMPACT_TIERS }))
}

/** A market cap: "$2.91T", "$391.04B", "$45.3M". A string (the fundamentals endpoint's own text) passes through. */
export function quoteMarketCap(v, { absent = ABSENT } = {}) {
  if (typeof v === 'string' && v.trim() && quoteNumber(v) == null) return v.trim()
  const n = quoteNumber(v)
  if (n == null) return absent
  return unicodeMinus(formatCompact(n, { tiers: TERMINAL_COMPACT_TIERS, prefix: '$' }))
}
