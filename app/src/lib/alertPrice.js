// app/src/lib/alertPrice.js
//
// A PRICE ALERT'S LEVEL, WRITTEN FOR ITS SYMBOL (2026-12-26, the day coins could carry alerts). The chart menu, the alert
// card, the Alerts widget, the ticker menu, /alerts and the Terminal each wrote cents: an alert on a coin worth $0.0000036
// read "$0.00". A stock still reads in cents from $1 up; a coin in its own decimals (`lib/priceDecimals.js`, the server's
// words use the same rule: `api/services/crypto_rows.price_text`); a ratio has no currency.
import { quotePrice } from './presentation/quoteCore'
import { pairPriceDigits } from './cryptoPairs'
import { isRatioSymbol } from './ratioSymbol'

export const alertPriceText = (sym, v, { dollar = true } = {}) =>
  quotePrice(v, { dollar: dollar && !isRatioSymbol(sym), decimals: pairPriceDigits(sym, v) })
