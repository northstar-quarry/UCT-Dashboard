import { pairPriceDigits as pxDigits } from '../../lib/cryptoPairs'
import { quoteChange, quotePercent, quotePrice } from '../../lib/presentation/quoteFormat'

/** The % Chg column's three faces on touch (a tap cycles them, Lane Y5 / X9): the day's %, its $ change, the price. */
export const CHG_MODES = ['pct', 'abs', 'price']

export function chgDisplay(mode, { sym, price, changePct, dchg }) {
  // lib/presentation/quoteFormat: grouped, the true minus, "0.00" unsigned, a penny price never "0.00".
  if (mode === 'abs') return quoteChange(dchg, { price, decimals: pxDigits(sym, price) })
  if (mode === 'price') return quotePrice(price, { decimals: pxDigits(sym, price) })
  return quotePercent(changePct)
}
