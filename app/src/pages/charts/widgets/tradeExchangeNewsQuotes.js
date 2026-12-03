// News (Trade Exchange) — one widget's quotes, held OUTSIDE its render (2026-12-02, at-rest cost of the owner's board).
//
// ⚡ Speed rig 46922771273 (4x CPU, the owner's /charts board at rest, market hours): the tape cost about 76 ms of every
// second with nothing pressed, and the price stream was what drove it. The widget read useRealtimePrices itself, so
// every quote publish (the pooled stream about once a second, the REST poll every 2 s) re-rendered the WHOLE widget,
// and every row naming a ticking symbol re-rendered too (its quote key moved: price, % and the "as of" time). Most of
// those renders changed nothing on screen: a row SHOWS only the up / down / flat / none tone of each ticker; the price
// and time live in a hover title.
//
// Now the widget's <QuoteFeed> (a component that renders nothing) reads the stream and writes this store; each headline
// subscribes to the TONES of its own tickers. A tick that moves no tone renders nothing; a tick that flips one renders
// that headline alone. The hover title is computed when the pointer or focus arrives (titleOnHover), so it still names
// the newest price.
import { tickerTone } from './tradeExchangeNewsModel'

const NO_PRICES = Object.freeze({})
const NO_STALE = Object.freeze(new Set())

export function createQuoteStore() {
  let prices = NO_PRICES
  let stale = NO_STALE
  let version = 0
  let told = 0
  const subs = new Set()
  return {
    /** Hold the newest quotes WITHOUT telling anyone (the feed's render: the rows rendering after it read them). */
    prime(p, s) {
      const np = p || NO_PRICES
      const ns = s || NO_STALE
      if (np === prices && ns === stale) return
      prices = np
      stale = ns
      version++
    },
    /** Tell the subscribers when something changed since they were last told (the feed's layout effect). */
    publish() {
      if (told === version) return
      told = version
      for (const fn of [...subs]) fn()
    },
    subscribe(fn) {
      subs.add(fn)
      return () => { subs.delete(fn) }
    },
    quote: (sym) => prices[sym],
    isStale: (sym) => !!stale.has?.(sym),
    /** What a row SHOWS from the quotes of these symbols: their tones, one string (stable while no tone moves). */
    tones(syms) {
      let out = ''
      for (const s of syms) out += `${tickerTone(prices[s], !!stale.has?.(s))},`
      return out
    },
    /** For tests and the rails: how many times the subscribers were told. */
    get published() { return told },
    get size() { return subs.size },
  }
}

const NO_SUB = () => () => {}
export const noQuotes = Object.freeze({ prime() {}, publish() {}, subscribe: NO_SUB, quote: () => undefined,
  isStale: () => false, tones: () => '', published: 0, size: 0 })
