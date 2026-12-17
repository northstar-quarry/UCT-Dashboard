// app/src/components/chart/ratioSearch.js — typing a ratio in the symbol search (`QQQ/SPY`). Pure; no React.
//
// While the text holds an operator the search looks up THE SYMBOL BEING TYPED (the part after the last operator) and every
// row it lists is the whole formula with that symbol in place, so picking a row or pressing Enter opens the ratio.
import { isRatioSymbol, parseRatio, typedLeg } from '../../lib/ratioSymbol'
import { isKnownTicker } from '../../lib/tickerUniverse'

/** The operator buttons under the search box: `put` is inserted at the caret; `wrap`: the whole text goes inside. */
export const RATIO_OPERATORS = Object.freeze([
  { key: 'div', label: '÷', title: 'Divide: QQQ/SPY', put: '/' },
  { key: 'sub', label: '−', title: 'Subtract: QQQ-SPY', put: '-' },
  { key: 'add', label: '+', title: 'Add: XLK+XLC', put: '+' },
  { key: 'mul', label: '×', title: 'Multiply: SPY*2', put: '*' },
  { key: 'pow', label: '^', title: 'Power: SPY^2', put: '^' },
  { key: 'inv', label: '1/x', title: 'Invert: 1/SPY', wrap: true },
  { key: 'open', label: '(', title: 'Open parenthesis', put: '(' },
  { key: 'close', label: ')', title: 'Close parenthesis', put: ')' },
])

/** Ready-made ratios (the Ratios chip). */
export const RATIO_PRESETS = Object.freeze([
  ['QQQ/SPY', 'Nasdaq 100 vs S&P 500'],
  ['RSP/SPY', 'Equal weight vs cap weight S&P 500'],
  ['IWM/SPY', 'Small caps vs S&P 500'],
  ['XLY/XLP', 'Discretionary vs staples'],
  ['SMH/SPY', 'Semiconductors vs S&P 500'],
  ['IWF/IWD', 'Growth vs value'],
  ['QQQE/QQQ', 'Equal weight vs cap weight Nasdaq 100'],
  ['MAGS/SPY', 'Magnificent Seven vs S&P 500'],
  ['IWO/IWM', 'Small cap growth vs small caps'],
  ['XBI/SPY', 'Biotech vs S&P 500'],
  ['XLF/SPY', 'Financials vs S&P 500'],
  ['KRE/XLF', 'Regional banks vs financials'],
  ['XLE/SPY', 'Energy vs S&P 500'],
  ['XLU/SPY', 'Utilities vs S&P 500'],
  ['SPHB/SPLV', 'High beta vs low volatility'],
  ['HYG/IEF', 'High yield bonds vs Treasuries'],
  ['SPY/TLT', 'Stocks vs long Treasuries'],
  ['GLD/SPY', 'Gold vs S&P 500'],
  ['GLD/SLV', 'Gold vs silver'],
  ['CPER/GLD', 'Copper vs gold'],
  ['EEM/SPY', 'Emerging markets vs S&P 500'],
].map(([ticker, name]) => Object.freeze({ ticker, name, type: 'ratio' })))

/** What a second symbol usually is, listed right after the operator. */
export const COMMON_LEGS = Object.freeze([
  ['SPY', 'SPDR S&P 500 ETF Trust'], ['QQQ', 'Invesco QQQ Trust'], ['IWM', 'iShares Russell 2000 ETF'],
  ['RSP', 'Invesco S&P 500 Equal Weight ETF'], ['DIA', 'SPDR Dow Jones Industrial Average ETF'], ['SMH', 'VanEck Semiconductor ETF'],
  ['TLT', 'iShares 20+ Year Treasury Bond ETF'], ['GLD', 'SPDR Gold Shares'],
].map(([ticker, name]) => Object.freeze({ ticker, name, type: 'etf' })))

/**
 * `{ head, leg }` while `text` is a formula being typed, else null. A lone `-` is also a company name's hyphen
 * (COCA-COLA) and a share class (BRK-B): it counts once what stands before it is a ticker.
 */
export function buildingRatio(text) {
  const t = String(text ?? '')
  const { head, leg } = typedLeg(t)
  if (!head || head === '^') return null
  // one hyphenated ticker, whole (BAC-PL, T-WS): nothing is being built
  if (!/[/*+()÷×−–^]/.test(head) && !/-\s*$/.test(t) && !parseRatio(t)) return null
  if (/^\s*\^?[A-Z][A-Z0-9.]*-(?:\d+|OLD)\s*$/i.test(t)) return null      // a delisted name being typed (ANS-2008)
  if (!/[/*+()÷×−–^]|\s-\s/.test(head) && isKnownTicker(head.slice(0, -1).split('-').pop().trim().toUpperCase()) === false) return null
  return { head, leg: leg.trim() }
}

/** The rows of a leg search as rows of the whole formula. */
export function ratioRows(rows, { head }) {
  return rows.map((r) => ({ ...r, ticker: head + r.ticker, display_ticker: r.display_ticker ? head + r.display_ticker : null, leg: r.ticker,
    ...(r._typed && !r.ticker ? { _typed: false } : {}) }))
}

/** The symbols of a half-typed formula that are tickers already: what to warm before Enter. */
export function typedLegs(text) {
  const b = buildingRatio(text)
  if (!b) return []
  const whole = parseRatio(text)
  const legs = whole ? [...whole.legs] : (b.head.toUpperCase().match(/\^?[A-Z][A-Z0-9.:]*/g) ?? [])
  return legs.filter((s) => s !== b.leg.toUpperCase() || isKnownTicker(s) === true)
}

/** The ratio the text spells now (its last symbol a known ticker), or null: what Enter would open. */
export function typedRatio(text) {
  const r = buildingRatio(text) ? parseRatio(text) : null
  return r && typedLegs(text).length === r.legs.length ? r.symbol : null
}

/** Text with an operator that is not a whole formula yet (`QQQ/`, `(XLK+XLC`): the search stays open on it. */
export const unfinishedRatio = (text) => !!buildingRatio(text) && !isRatioSymbol(text)
