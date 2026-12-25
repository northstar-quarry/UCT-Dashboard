// What the typed lanes of the symbol search complete a text to: a ticker of the universe (lib/tickerUniverse), or a coin's
// pair whose USD is still being typed. The visible suggestion list never reads this (it keeps lib/tickerUniverse's rows).
//
// ⭐ (2026-12-24, his /charts board: a coin opened right after typing took 276 to 989 ms, a stock 261 to 528) A stock is named
// from its prefix (NVD: NVDA); a pair completed nothing, so it was asked for at its last key and Enter often came before the
// answer. Three letters or more and the start of USD (ATOMU, ATOMUS), which no ticker of the lists is or starts with, can
// only become the pair.
// (its own file: lib/tickerUniverse is in the part of the app every page loads, and only the search needs this)
import { hasLongerCompletion, isKnownTicker, rankedCompletions, uniqueCompletion } from '../../lib/tickerUniverse'
import { isPairShaped } from '../../lib/cryptoPairs'

// (a two-letter coin only at its S, OPUS: two letters and a U begin too many words)
const PAIR_BEGUN = /^(?:[A-Z0-9]{3,17}US?|[A-Z0-9]{2}US)$/

/** The pair `text` has begun, or null: another shape, a ticker or the start of one, or no list held to rule those out. */
function pairBegun(text) {
  const p = String(text || '').trim().toUpperCase()
  if (!PAIR_BEGUN.test(p) || isKnownTicker(p) !== false || hasLongerCompletion(p) !== false) return null
  return p.endsWith('US') ? `${p}D` : `${p}SD`
}

/** The pair `text` can only be: begun (ATOMU) or whole (ATOMUSD); null for any other text. */
export const pairNamed = (text) => {
  const p = String(text || '').trim().toUpperCase()
  return isPairShaped(p) ? p : pairBegun(p)
}

/** The ONE symbol `text` can still become, or null (lib/tickerUniverse uniqueCompletion, and a pair begun). */
export const typedCompletion = (text) => uniqueCompletion(text) ?? pairBegun(text)

/** The symbols `text` can still become, best first (lib/tickerUniverse rankedCompletions with `exactOther`), or the pair begun. */
export function typedCompletions(text, k, { score = null, exclude = null } = {}) {
  const pair = pairBegun(text)
  if (pair) return pair === String(exclude || '').toUpperCase() ? [] : [pair]
  return rankedCompletions(text, k, { score, exclude, exactOther: true })
}
