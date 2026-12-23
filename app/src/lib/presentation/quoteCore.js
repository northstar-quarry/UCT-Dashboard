// app/src/lib/presentation/quoteCore.js
//
// The core of the quote formatter (`quoteFormat.js`): a price, a % change and their tone. ONE implementation; quoteFormat
// re-exports these and builds the rest (change, move, volume, market cap, spoken) on the same helpers.
//
// ⚡ WHY IT IS ITS OWN FILE: the Ticker Hub (`components/mobile/TickerHubSheet.jsx`) is in the ENTRY chunk, which is in the
// Notebook's first open (docs/notebook/perf-budgets.json, promotion-gating). Rollup puts a module and every export any
// chunk uses into one chunk, so the hub importing quoteFormat put all of it on first open (+2.7 KB, a budget breach,
// 2026-12-23). The hub imports THIS file only; quoteFormat's other half rides the lazy screens that use it.
// ⛔ Keep this file to what the hub paints (price, $ change, % change, tone). Anything else goes in quoteFormat.js.

import { ABSENT, LOCALE } from './presentationPrimitives'

/** The one minus sign a displayed quote uses (U+2212). */
export const MINUS = '\u2212'

/** The finite number in `v`, or null. A number, or a numeric string; nothing is coerced from null, '' or a boolean. */
export function quoteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string' || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// ⚡ Written for size (each byte here is on the Notebook's first open): one Intl formatter per shape, keyed by a number.
const numberFormats = new Map()
export function grouped(a, min, max, useGrouping = true) {
  const key = min * 100 + max * 2 + (useGrouping ? 1 : 0)
  let f = numberFormats.get(key)
  if (!f) numberFormats.set(key, (f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping })))
  return f.format(a)
}

/** [min, max] fraction digits for a price of magnitude `a`. `decimals` (a caller's precision for $1 and up, default 2,
 *  e.g. a currency pair's 4) is also the floor under $1, where FOUR SIGNIFICANT DIGITS may ask for more:
 *  0.4512 -> 4, 0.0045 -> 6, 0.000003612 -> 9, never more than 12 (a coin under a trillionth of a dollar). */
export function priceDigits(a, decimals) {
  const d = decimals ?? 2
  return [d, a > 0 && a < 1 ? Math.max(d, Math.min(12, 3 - Math.floor(Math.log10(a)))) : d]
}

const nonZero = (body) => /[1-9]/.test(body)

/** `body` (unsigned digits) with the sign of `n` (U+2212 when negative, '+' when `plus`); none when the digits are 0. */
export function withSign(n, body, plus = false, prefix = '') {
  return (nonZero(body) ? (n < 0 ? MINUS : plus ? '+' : '') : '') + prefix + body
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
  return withSign(n, grouped(a, ...priceDigits(a, decimals)), false, dollar ? '$' : '')
}

/** A signed percent, already in percent units (1.5 is "+1.50%"): "+1.23%", "−0.45%", "0.00%". */
export function quotePercent(v, { decimals = 2, signed = true, absent = ABSENT } = {}) {
  const n = quoteNumber(v)
  return n == null ? absent : `${withSign(n, grouped(Math.abs(n), decimals, decimals), signed)}%`
}

/**
 * The colour a change reads in: 'up', 'down', 'flat' (it rounds to zero at the shown precision: grey, never green),
 * or 'none' (there is no value). Read off the same rounding `quotePercent` writes, so the two cannot disagree.
 */
export function quoteTone(v, { decimals = 2 } = {}) {
  const n = quoteNumber(v)
  return n == null ? 'none' : !nonZero(grouped(Math.abs(n), decimals, decimals)) ? 'flat' : n > 0 ? 'up' : 'down'
}

/**
 * A signed change in price: "+1.23", "−0.45", "0.00"; "+$1.23" with `dollar`. Re-exported by quoteFormat; it lives
 * here because the ticker hub writes the day's "+$1.23" beside its "+0.45%".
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
  return withSign(n, grouped(Math.abs(n), min, max), true, dollar ? '$' : '')
}
