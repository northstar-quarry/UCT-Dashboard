// ─── ⭐⭐⭐ (2026-12-27) THE COINS A SCRIPT ON A STOCK'S CHART MAY READ ───────────────────────────────────────────────
//
// `request.security("COINBASE:BTCUSD", …)`, `"BINANCE:ETHUSDT"`, a bare `"SOLUSD"`: UCT holds one US-dollar series for each coin
// (`api/crypto_bars.py`, the coin's own chart), and it stands in for the coin's pair on the exchanges below. MEASURED beside
// TradingView on every daily bar of NYSE:RDDT from its listing (694 bars, 2024-03-21 to 2026-12-24; hist-check-908 to -913):
//   * the DAY: a coin's day is a UTC day, and a stock's daily bar reads the one before its own date (Monday reads Sunday), on all 694;
//   * the CLOSE: against Coinbase the middle difference is 0.000% and 99 bars in 100 are within 0.07%; against the dollar-coin pairs
//     (USDT) of Binance, Bybit, OKX, KuCoin, MEXC and Gate the middle is 0.04% for the large coins and up to 0.23% for the smallest named here.
// ⛔ NOT READ, each measured in the same captures: `HTX:` / `HUOBI:` (its day opens at another hour: 1.3% apart in the middle),
// `FTX:`, `BITTREX:`, `BITMEX:XBTUSD` (stopped trading: one price for ever), a bare `XBTUSD` (another instrument), `PHEMEX:` (no bars).

/** The coins whose series was measured beside TradingView's. */
export const COINS = Object.freeze(new Set(('BTC ETH SOL XRP LTC BNB ADA DOGE LINK TRX AVAX DOT BCH ATOM XLM UNI NEAR VET SHIB FIL ETC CHZ XTZ ICP APT '
  + 'SAND NEO MANA AAVE OP IOTA GRT DASH ARB ALGO ZEC QTUM PEPE HBAR AXS ZIL SUI LDO INJ GALA CRO THETA TAO RUNE QNT ENJ ENA BAT APE FET STX DYDX '
  + 'CRV COMP SNX SUSHI KSM IMX WLD ONDO TIA SEI JUP HYPE').split(' ')))
/** The exchanges whose pairs were measured beside ours. */
export const COIN_EXCHANGES = Object.freeze(new Set(('COINBASE BITSTAMP KRAKEN BITFINEX BINANCE BYBIT OKX KUCOIN POLONIEX GATEIO MEXC CRYPTO '
  + 'INDEX').split(' ')))
// a pair quoted in dollars or a dollar coin; with its exchange written, that exchange's perpetual contract too (`.P`, Binance's `USDTPERP`)
// (`60000`: the deepest window the bars door answers, `otherSymbols.js::BARS_ASK_MAX`)
const PAIR = /^([A-Z0-9]{2,6}?)(USDT|USDC|USD)(\.P|PERP)?$/

/** The coin a `venue` + `ticker` spelling names (`BTC`), or null. `venue` is '' for a bare spelling. */
export function coinNamed(venue, ticker) {
  const v = String(venue == null ? '' : venue).trim().toUpperCase()
  if (v !== '' && !COIN_EXCHANGES.has(v)) return null
  const m = PAIR.exec(String(ticker || '').trim().toUpperCase())
  if (!m || !COINS.has(m[1]) || (m[3] && v === '')) return null
  return m[1]
}

const _rows = new Map()
/** The row that serves a coin, in the shape of a `requestWitnesses.json` row (one object for each coin, so two spellings read one series), or null. */
export function coinRowOf(venue, ticker) {
  const coin = coinNamed(venue, ticker)
  if (!coin) return null
  let row = _rows.get(coin)
  if (!row) {
    row = Object.freeze({ kind: 'crypto', coin, store: `${coin}USD`, spelling: `${coin}USD`, timeframes: Object.freeze(['D']), alignment: 'previous-session',
      queue_row: 'Q-COIN-1', probe: 'hist-check-910', witness: 'hist-check-908 to -913 (NYSE:RDDT 1D, 694 bars each)', captured: '2026-12-27', periods: Object.freeze({}) })
    _rows.set(coin, row)
  }
  return row
}
/** How many of a coin's bars cover `bars` of a stock's chart (any other symbol: `bars`): it trades every day, and every hour of it. */
export function coinBarsAsk(symbol, tf, bars) {
  if (coinNamed('', symbol) === null || !(bars > 0)) return bars
  return Math.min(60000, Math.ceil(bars * (['D', 'W', 'M'].includes(String(tf)) ? 1.5 : 6)) + 10)
}
/** The bars a chart of `tf` holds for a coin: its days on a daily, weekly or monthly chart, its own timeframe's and its days on an intraday one. */
const COIN_CHART_TFS = Object.freeze(new Set(['1', '5', '15', '30', '60']))
export function coinHeldOf(store, tf) {
  const s = String(store || '').trim().toUpperCase()
  if (coinNamed('', s) === null || !s.endsWith('USD')) return []
  const at = String(tf == null ? '' : tf)
  if (at === 'W' || at === 'M') return [{ symbol: s, tf: 'D', key: `${s}@D` }]
  return COIN_CHART_TFS.has(at) ? [{ symbol: s, tf: at, key: s }, { symbol: s, tf: 'D', key: `${s}@D` }] : []
}
/** Is this chart symbol a coin's own chart? */
export const isCoinChart = (symbol) => {
  const t = symbol && typeof symbol === 'object' ? symbol.ticker : symbol
  return coinNamed('', t) !== null
}

/** What a member is told of a coin their script reads. */
export function coinSourceNote(ticker, venue = '') {
  const coin = coinNamed(venue, ticker)
  const said = venue ? `${venue}:${ticker}` : ticker
  return `This script reads \`${said}\`. It uses UCT's own ${coin} price in US dollars, not that exchange's feed: the daily closes of the two are `
    + 'usually within a tenth of a percent. Its volume counts every exchange\'s trades, so it is larger than one exchange\'s.'
}
