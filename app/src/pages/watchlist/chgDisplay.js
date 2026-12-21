import { pairPriceDigits as pxDigits } from '../../lib/cryptoPairs'

/** The % Chg column's three faces on touch (a tap cycles them, Lane Y5 / X9): the day's %, its $ change, the price. */
export const CHG_MODES = ['pct', 'abs', 'price']

export function chgDisplay(mode, { sym, price, changePct, dchg }) {
  if (mode === 'abs') return dchg != null ? `${dchg >= 0 ? '+' : ''}${dchg.toFixed(pxDigits(sym, price))}` : '—'
  if (mode === 'price') return price != null ? price.toFixed(pxDigits(sym, price)) : '—'
  return changePct != null ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : '—'
}
