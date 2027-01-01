// Currency pairs (BTCUSD, ETHUSD, SOLUSD ... every USD pair FMP lists): how a page learns that a
// symbol is a pair, and reads its price.
//
// Dark behind the server switch CRYPTO_BARS_ENABLED (api/crypto_bars.py). The browser holds no
// flag of its own: it ASKS. `GET /api/crypto/pairs?symbol=<SYM>` answers the one pair this member
// may read (`pairs: []` for a symbol that is not one), and answers 404 while the switch is off (or
// for a member the switch does not admit). A 404, an empty answer, a failed read and a read still
// in flight all mean the same thing here: NOT a pair, so every page treats the symbol exactly as
// it does today.
//
// ⛔ THE ASK IS MADE ONLY FOR A SYMBOL SHAPED LIKE A PAIR (`pairCandidate`: letters and digits
//    ending in USD). Every chart and every terminal panel calls `useCryptoPair`, and a stock must
//    cost no request: for any other symbol the SWR key is null and nothing is sent. The server
//    decides what IS a pair (an exact FMP-listed symbol that is not also a stock's ticker).
// ⛔ `BTC` IS NOT A CANDIDATE. It is a fund's ticker and stays one.
// ⛔ NOTHING HERE SAYS "LIVE". The price is a quote the server read and holds for a few seconds;
//    it is shown with the vendor's own time for it, or without a time when it sent none.
import { useEffect } from 'react'
import useSWR from 'swr'
import jsonFetcher from '../utils/jsonFetcher'
import { livePollOf, onBeat } from '../utils/intradayTailPoll'
import { onCoinPush, readForPush, pushedPollMs } from './coinPush'
import { priceDecimalsFor } from './priceDecimals'
import { isRatioSymbol } from './ratioSymbol'
import { PAIR_SHAPE, isPairShaped } from './pairShape'

/** The pairs named in the server's own table (`crypto_bars.PAIRS`); every other FMP pair is asked about by shape. */
export const PAIR_CANDIDATES = Object.freeze(['BTCUSD'])
/** A symbol that may be a pair: letters and digits, then USD (the shape of FMP's list). */
export { PAIR_SHAPE, isPairShaped }
/** Reads as a currency pair by its shape alone (BTCUSD): no lookup. Two letters of coin or more (2026-12-24: OPUSD, ZKUSD and
 *  IDUSD were judged stocks); no listed ticker is five letters ending in USD. One letter (WUSD) is a ticker's shape. */
/** Every leg trades around the clock (BTCUSD/ETHUSD): the ratio has no session either. */
export const ratioRoundTheClock = (ratio) => ratio.legs.every(isPairShaped)
export const PAIRS_URL = '/api/crypto/pairs'
/** The timeframes the server charts a pair on (api/crypto_bars.SERVED_TFS): 1, 5, 15, 30 and 60-minute bars around
 *  the clock, one bar per UTC day, and the week and month built from them. The chart resamples the rest (2m, 4h ...). */
export const PAIR_TFS = Object.freeze(['1', '5', '15', '30', '60', 'D', 'W', 'M'])
/** How often a visible pair price is read again. (2026-12-04) 10 s, from 30: while a pair is viewed the server lays
 *  CoinGecko's price (about every 10 s) over FMP's quote from memory, so a read costs no vendor call; without it the
 *  server still holds FMP's quote 15 s, whoever asks. (2026-12-06) 3 s, the pair's candle cadence (`live_poll_ms`):
 *  on production the header's price trailed the candle under it by up to 10 s (46,060 over a 46,073 candle).
 *  (2026-12-07) 2 s: the server now reads FMP's own quote every 2 s for a viewed pair (`crypto_fmp_live`, measured
 *  1 to 2 s behind the market), so a faster ask shows a newer price; it is still a read from the server's memory.
 *  (2026-12-23) While the price is live the server names the pace (`live_poll_ms`: 1 s, 2 s when it is busy), the same
 *  number the pair's charts follow. This is the pace of a price that is not live. */
export const PAIR_QUOTE_POLL_MS = 2 * 1000
/** The credit CoinGecko's paid plan requires wherever its price is shown (`coingecko.ATTRIBUTION` on the server). */
export const COINGECKO_CREDIT = 'Data provided by CoinGecko'
/** Where that credit links to (`coingecko.ATTRIBUTION_URL`). */
export const COINGECKO_URL = 'https://www.coingecko.com'
/** The words a surface shows for a quote's source: CoinGecko's own credit for a CoinGecko price, else the name. */
export const pairSourceName = (source) => (source === 'CoinGecko' ? COINGECKO_CREDIT : source)

/** The candidate symbol `sym` names (upper-cased), or null. */
export function pairCandidate(sym) {
  if (typeof sym !== 'string') return null
  const s = sym.trim().toUpperCase()
  return PAIR_CANDIDATES.includes(s) || PAIR_SHAPE.test(s) ? s : null
}

/** Pure: the pair row the server admits this member to for `sym`, or null. */
export function admittedPair(body, sym) {
  const s = pairCandidate(sym)
  if (!s || !body || typeof body !== 'object' || !Array.isArray(body.pairs)) return null
  const row = body.pairs.find((p) => p && typeof p === 'object' && String(p.symbol || '').toUpperCase() === s)
  if (!row) return null
  const text = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim() : fallback)
  return {
    symbol: s,
    name: text(row.name, s),
    base: text(row.base, ''),
    quote: text(row.quote, ''),
    source: text(body.source, ''),
  }
}

/** The one-pair ask for `sym` (`/api/crypto/pairs?symbol=SOLUSD`). */
export const pairsUrlFor = (sym) => `${PAIRS_URL}?symbol=${encodeURIComponent(sym)}`
export const pairsKey = (sym) => (pairCandidate(sym) ? [pairsUrlFor(pairCandidate(sym)), 'crypto-pairs'] : null)
export const pairQuoteUrl = (sym) => `/api/crypto/quote/${encodeURIComponent(sym)}`
export const pairQuoteKey = (sym) => (pairCandidate(sym) ? [pairQuoteUrl(pairCandidate(sym)), 'crypto-quote'] : null)
const firstOf = ([url]) => jsonFetcher(url)

/** The admitted pair `sym` names, or null (not a candidate, switched off, not admitted, loading). */
export function useCryptoPair(sym) {
  const { data } = useSWR(pairsKey(sym), firstOf, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,      // a 404 is the switch being off: asking again cannot help
    dedupingInterval: 5 * 60 * 1000,
  })
  return admittedPair(data, sym)
}

/** One pair's quote: `{ quote, error, loading, retry }`. `on` false sends nothing. */
export function useCryptoQuote(sym, on = true) {
  const r = useSWR(on ? pairQuoteKey(sym) : null, firstOf, {
    // SWR skips ticks while the app is hidden. (2026-12-06) On the shared beat (`onBeat`): the header reads the price in
    // the same instant as the pair's charts, so they never show two prices.
    // (2026-12-28) ...and slower still while the server says when to read (`coinPush`: the effect below)
    refreshInterval: (latest) => pushedPollMs(sym, latest, onBeat(livePollOf(latest?.live_poll_ms) ?? PAIR_QUOTE_POLL_MS)),
    dedupingInterval: 500,          // SWR drops a tick inside its default 2 s: a price asked every second needs less
    keepPreviousData: true,
    revalidateOnFocus: false,
  })
  const read = r.mutate
  const pushed = on ? pairCandidate(sym) : null
  useEffect(() => (pushed ? onCoinPush(pushed, () => readForPush(`quote ${pushed}`, read)) : undefined), [pushed, read])
  // ⛔ (2026-12-24, found on the /charts header) NEVER ANOTHER COIN'S QUOTE. `keepPreviousData` keeps the last price on screen
  // between two reads of one coin, and across a switch it handed the coin just left: PEPEUSD read BTCUSD's "+1546.49".
  const own = r.data && typeof r.data === 'object' && (!r.data.symbol || r.data.symbol === pairCandidate(sym)) ? r.data : null
  return {
    quote: own,
    error: r.error || null,
    loading: !own && !r.error,
    retry: () => r.mutate(),
  }
}

const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** `67,123.45`, or null when there is no price (never 0). */
export function pairPrice(v) {
  const n = fin(v)
  if (n == null || n <= 0) return null
  const digits = priceDecimalsFor(n)      // cents for 10 and up, four significant digits under a dollar
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** The decimals a LIST ROW writes `sym`'s price with (a watchlist row has no quote, only the symbol and a number):
 *  cents for everything, except a symbol shaped like a pair, which reads by `priceDecimalsFor` so a coin worth a
 *  fraction of a cent is not "0.00". (A pair-shaped stock priced over ten dollars still reads in cents.) */
export const pairPriceDigits = (sym, price) => (PAIR_SHAPE.test(String(sym || '')) || isRatioSymbol(sym) ? priceDecimalsFor(price) : 2)

/** `+1.20%` / `−0.45%`, or null. */
export function pairPct(v) {
  const n = fin(v)
  if (n == null) return null
  const sign = n > 0 ? '+' : n < 0 ? '−' : ''
  return `${sign}${Math.abs(n).toFixed(2)}%`
}

export const pairDirection = (v) => (fin(v) == null || fin(v) === 0 ? 'flat' : fin(v) > 0 ? 'up' : 'down')

/** FMP's own time for the price as `Nov 14, 7:00 AM ET`; null when it sent none. */
export function pairAsOfText(asOf) {
  const n = fin(asOf)
  if (n == null || n <= 0) return null
  const d = new Date(n < 1e12 ? n * 1000 : n)
  if (Number.isNaN(d.getTime())) return null
  return `${d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET`
}

/** `38-day-old price`: the same for a narrow header, which cut the other to "Last traded 3…". */
export function agedPriceText(at, now = Date.now()) {
  const m = /^Last traded (\d+) (\w+?)s? ago$/.exec(lastTradedText(at, now) || '')
  return m ? `${m[1]}-${m[2]}-old price` : null
}

/** `Last traded 38 days ago`, from the coin's last trade (seconds or milliseconds); null when that time is not known. */
export function lastTradedText(at, now = Date.now()) {
  const n = fin(at)
  if (n == null || n <= 0) return null
  const hours = Math.max(1, Math.floor((now - (n < 1e12 ? n * 1000 : n)) / 3600000))
  const days = Math.floor(hours / 24)
  const [count, unit] = days < 1 ? [hours, 'hour'] : days < 60 ? [days, 'day'] : days < 730 ? [Math.floor(days / 30.4), 'month'] : [Math.floor(days / 365), 'year']
  return `Last traded ${count} ${unit}${count === 1 ? '' : 's'} ago`
}

/** Pure: what a surface says about a quote. `kind` is `price` (there is one to show), `waiting`
 *  (the server is reading it) or `none` (the last read got no price). `stale` is true when the
 *  price on screen is older than the server's own hold or the last read failed. */
export function pairQuoteView(quote) {
  const price = pairPrice(quote?.price)
  const state = String(quote?.state || '')
  const source = typeof quote?.source === 'string' && quote.source ? quote.source : 'FMP'
  if (!price) return { kind: state === 'warming' ? 'waiting' : 'none', price: null, source, asOf: null, stale: false }
  const asOf = pairAsOfText(quote.as_of)
  return {
    kind: 'price',
    price,
    pct: pairPct(quote.change_pct),
    dir: pairDirection(quote.change_pct),
    source,
    asOf,
    // (2026-12-27) a coin FMP does not carry: its candles are CoinGecko's too (`api/services/crypto_gecko.py`)
    ...(source === 'CoinGecko' && quote.bars_source !== 'FMP' ? { own: true } : {}),
    stale: state === 'stale' || state === 'failed',
    failed: state === 'failed',
    // (2026-12-27) the server says the coin itself has not traded for an hour or more (`crypto_bars.OLD_PRICE_S`): its last
    // price stands, and nothing is said of today
    ...(quote.old === true ? { old: true, lastTraded: lastTradedText(quote.as_of), aged: agedPriceText(quote.as_of) } : {}),
  }
}

/** Pure: the note after a chart header's change: only what must be said, the age of an old price or the credit CoinGecko's plan
 *  requires; null when there is neither (owner 12-30: no price, source and time beside the day change; the change's hover
 *  text has them). `tight` (a narrow row) says an old price's age in fewer words. */
export function pairNoteText(view, tight = false) {
  if (!view || view.kind !== 'price') return null
  const credit = view.source === 'CoinGecko' ? COINGECKO_CREDIT : null
  if (view.lastTraded) return [...(tight ? [view.aged] : [view.price, view.lastTraded]), credit].filter(Boolean).join(' · ')
  return credit
}

/** Pure: a chart header's source note, `{ text, title, href }`; the credit links to CoinGecko, as its plan asks. Null: no text. */
export function pairNote(view, text) {
  return text ? { text, title: pairSourceTitle(view), href: view?.source === 'CoinGecko' ? COINGECKO_URL : null } : null
}

/** Pure: a pair's day change for a chart header, `{ abs, pct, up, digits }` in the price's own decimals, or null when
 *  the quote lacks a price or a change. The dollars are measured from the close the percent is (`prev_close`). */
export function pairDayGain(quote) {
  const price = fin(quote?.price), pct = fin(quote?.change_pct)
  if (price == null || price <= 0 || pct == null || pct <= -100) return null
  const prev = fin(quote.prev_close)
  return { abs: prev != null && prev > 0 ? price - prev : price - price / (1 + pct / 100), pct, up: pct >= 0, digits: priceDecimalsFor(price) }
}

/** The provenance words every pair surface carries: the source and FMP's time for the price. */
export function pairSourceLine(view) {
  const lead = view?.source === 'CoinGecko' ? COINGECKO_CREDIT : `Source: ${view?.source || 'FMP'}`
  if (!view || view.kind !== 'price') return lead
  if (view.lastTraded) return `${lead}. ${view.lastTraded} (${view.asOf})`
  if (!view.asOf) return `${lead}, which sent no time for this price`
  return `${lead}, price as of ${view.asOf}${view.failed ? ' (the last read failed)' : ''}`
}

/** The hover text of a pair chart's source note: whose price it is and when, that a pair trades around the clock,
 *  and how the newest candle is kept. (2026-12-07) It no longer names CoinGecko for every pair: the price is FMP's own
 *  quote first, and CoinGecko's credit (`pairSourceLine` leads with it) shows only when CoinGecko priced it. */
export function pairSourceTitle(view) {
  if (view?.lastTraded) return `${pairSourceLine(view)}. This is the coin's last price, not today's: it has not traded since.`
  if (view?.own) {
    return `${pairSourceLine(view)}. Trades around the clock. The price is read again about every ten seconds while you watch. `
      + 'Charts under 30 minutes are made of those readings, so a quick spike between two of them can be missing. CoinGecko has no volume per candle.'
  }
  return `${pairSourceLine(view)}. Trades around the clock: every hour of every day is charted, weekends included. `
    + 'The price is read again every second or two, and the newest candle follows it.'
}
