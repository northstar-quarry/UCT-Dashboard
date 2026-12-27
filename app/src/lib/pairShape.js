// Is this symbol a coin, by its shape alone ("ETHUSD")? No imports: the indicator engine's worker reads it too. `cryptoPairs`
// re-exports both. (The server's twin: `api/services/crypto_rows.pair_shaped`.)
export const PAIR_SHAPE = /^[A-Z0-9]{1,20}USD$/

/** Reads as a currency pair by its shape alone: at least two characters before USD. */
export const isPairShaped = (s) => typeof s === 'string' && s.length > 4 && PAIR_SHAPE.test(s)

/** What traded, in dollars, from a live quote row. ⭐ (2026-12-26) A coin's volume arrives in DOLLARS already (FMP: Bitcoin
 *  26 billion a day), so price x volume read 1,300 trillion. */
export function quoteDollarVolume(q, sym) {
  const p = q?.price, v = q?.volume
  if (!Number.isFinite(v)) return null
  if (q.asset_class === 'crypto' || isPairShaped(sym)) return v
  return Number.isFinite(p) ? p * v : null
}
