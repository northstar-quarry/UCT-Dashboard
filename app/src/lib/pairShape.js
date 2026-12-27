// Is this symbol a coin, by its shape alone ("ETHUSD")? `cryptoPairs` re-exports both. The rule itself is the engine's
// (`components/chart/engine/coinSymbol.js`), a file with no imports.
import { PAIR_SHAPE, isPairShaped } from '../components/chart/engine/coinSymbol.js'

export { PAIR_SHAPE, isPairShaped }

/** What traded, in dollars, from a live quote row. ⭐ (2026-12-26) A coin's volume arrives in DOLLARS already (FMP: Bitcoin
 *  26 billion a day), so price x volume read 1,300 trillion. */
export function quoteDollarVolume(q, sym) {
  const p = q?.price, v = q?.volume
  if (!Number.isFinite(v)) return null
  if (q.asset_class === 'crypto' || isPairShaped(sym)) return v
  return Number.isFinite(p) ? p * v : null
}
