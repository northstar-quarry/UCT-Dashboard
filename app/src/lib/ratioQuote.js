// app/src/lib/ratioQuote.js — a ratio's live quote (`QQQ/SPY`), from its legs' quotes. The one owner.
//
// The price feeds carry symbols, never a ratio: the stores subscribe the legs (`expandRatioTickers` in livePriceStore and
// priceStreamManager) and every reader that hands out a quote (lib/liveQuote, useRealtimePrices, useLivePrices,
// useBulkQuotes) asks here for a ratio's. So a ratio moves on every tick of any leg, on every surface.
//
// price        the expression over the legs' prices now
// prev_close   ...over their previous closes; the day change is measured from it
// change_pct   ...of the REGULAR session, as a symbol's: in extended hours each leg stands at its regular close
// ext_price    ...over the legs' extended prints (a leg without one stands at its price)
// No volume and no day high / low: a ratio trades nothing, and its extremes are not its legs' extremes.

import { parseRatio } from './ratioSymbol'

const num = (v) => (v == null || v === '' ? NaN : Number(v))

export function composeQuote(ratio, legs) {
  const over = (f) => {
    const v = legs.map(f)
    if (v.some((x) => !Number.isFinite(x))) return null
    const r = ratio.evaluate(v)
    return Number.isFinite(r) ? r : null
  }
  if (legs.some((q) => !q)) return null
  const price = over((q) => num(q.price))
  if (price == null) return null
  const prev = over((q) => num(q.prev_close))
  const regular = over((q) => {
    if (q.ext_session == null) return num(q.price)
    const c = num(q.change)
    return num(q.prev_close) + (Number.isFinite(c) ? c : num(q.prev_close) * num(q.change_pct) / 100)
  })
  // the close before the previous one: pre-market's day change is the last session's
  const prev2 = over((q) => num(q.prev_close) - num(q.prev_change))
  const change = prev != null && regular != null ? regular - prev : null
  const ext = legs.find((q) => q.ext_session != null) ?? null
  return {
    price, prev_close: prev, change,
    change_pct: change != null && prev !== 0 ? (change / Math.abs(prev)) * 100 : null,
    prev_change: prev2 == null || prev == null ? null : prev - prev2,
    prev_change_pct: prev2 == null || prev == null || prev2 === 0 ? null : ((prev - prev2) / Math.abs(prev2)) * 100,
    day_close: over((q) => num(q.day_close)),
    day_open: over((q) => num(q.day_open)),
    ext_session: ext?.ext_session ?? null,
    ext_price: ext ? over((q) => num(q.ext_price ?? q.price)) : null,
    ...(ext && legs.some((q) => q.ext_fresh) ? { ext_fresh: true } : {}),
    ...(ext?.overnight ? { overnight: true } : {}),
    market_session: (ext ?? legs[0]).market_session ?? null,
    updated_at: legs.reduce((m, q) => Math.max(m, num(q.updated_at) || 0), 0) || null,
    ratio: true,
  }
}

const _memo = new Map()   // symbol -> { legs, quote }: the same leg entries give the same quote object
const MEMO_CAP = 300

/** `sym`'s quote, its legs' read by `get(leg)`; undefined when `sym` is not a ratio, null while a leg has none. */
export function ratioQuote(sym, get) {
  const ratio = parseRatio(sym)
  if (!ratio) return undefined
  const legs = ratio.legs.map((l) => get(l) ?? null)
  const m = _memo.get(ratio.symbol)
  if (m && m.legs.every((q, i) => q === legs[i])) return m.quote
  const quote = composeQuote(ratio, legs)
  if (!m && _memo.size >= MEMO_CAP) _memo.delete(_memo.keys().next().value)
  _memo.set(ratio.symbol, { legs, quote })
  return quote
}
