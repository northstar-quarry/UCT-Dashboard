/**
 * ⭐ Charts · the price pane under the stack is the READER'S choice (owner 2026-12-01:
 * "maybe not necessarily the S&P 500. They could put the Nasdaq.").
 *
 * Only closes the breadth row actually holds are offered: `sp500_close` and `qqq_close`
 * (the collector), `iwm_close` and `rsp_close` (the server's EOD extras, bars.db closes —
 * `api/services/breadth_eod_extras.py`). There is no Dow column anywhere in the row, so
 * the Dow is not offered rather than drawn from a stand-in.
 */
import { shortOf } from '../chartMetrics'

export const PRICE_NONE = 'none'
export const DEFAULT_PRICE_KEY = 'sp500_close'

export const PRICE_CHOICES = Object.freeze([
  { key: 'sp500_close', label: 'S&P 500', menu: 'S&P 500' },
  { key: 'qqq_close', label: 'Nasdaq 100', menu: 'Nasdaq 100 (QQQ)' },
  { key: 'iwm_close', label: 'Russell 2000', menu: 'Russell 2000 (IWM)' },
  { key: 'rsp_close', label: 'Equal-weight S&P', menu: 'Equal-weight S&P 500 (RSP)' },
])
const BY_KEY = Object.fromEntries(PRICE_CHOICES.map(c => [c.key, c]))

export const isPriceKey = key => key in BY_KEY

/** The pane's name on the chart ("Nasdaq 100"); the registry's short name for anything else. */
export const priceLabelOf = key => BY_KEY[key]?.label ?? shortOf(key)

/**
 * The saved price pane. `priceKey` wins when it is a known choice or 'none'; an older
 * document only had `price: false` (the S&P pane turned off), which still reads as off.
 */
export function resolvePriceKey(saved) {
  if (!saved || typeof saved !== 'object') return DEFAULT_PRICE_KEY
  if (saved.priceKey === PRICE_NONE) return PRICE_NONE
  if (typeof saved.priceKey === 'string' && isPriceKey(saved.priceKey)) return saved.priceKey
  return saved.price === false ? PRICE_NONE : DEFAULT_PRICE_KEY
}

/**
 * A preset (or an older saved selection) that names an index close among breadth metrics
 * — "Breadth vs Price", "Breadth vs Nasdaq" — means "this index under the breadth". The
 * index moves to the price pane, so the picker below can swap it and the stack never
 * draws it twice. A selection that is ONLY index closes is left alone (it is the chart).
 */
export function liftPriceKey(metrics) {
  const keys = (metrics ?? []).filter(Boolean)
  const prices = keys.filter(isPriceKey)
  const rest = keys.filter(k => !isPriceKey(k))
  if (!prices.length || !rest.length) return { selected: keys, priceKey: null }
  return { selected: rest, priceKey: prices[0] }
}
