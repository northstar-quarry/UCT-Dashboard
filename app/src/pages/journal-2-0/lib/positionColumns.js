// The open book as a table: every figure of a position, what its columns are called, which of them a member sees first and how
// each one sorts. The table draws a row's figures and sorts by the same ones, so a column cannot sort by a number it does not show.
import {
  activeStop, hasNoRealStop, positionBeSellShares, positionHeatDollar, positionInvestedPercent, positionPnlDollar, positionPnlPercent,
  positionRiskAccountPercent, positionRiskDollar, positionStopDistancePercent,
} from '../../../lib/journal-2-0'

export const POSITIONS_COLUMNS = [
  { key: 'symbol', label: 'Symbol', nonHideable: true, align: 'left' },
  { key: 'side', label: 'Side', align: 'left', tooltip: 'Long or short' },
  { key: 'account', label: 'Account', align: 'left', tooltip: 'The account it is in' },
  { key: 'date', label: 'Entry date', align: 'left', tooltip: 'The day it was opened' },
  { key: 'sharesCol', label: 'Shares', align: 'right', tooltip: 'What you hold now. For an option, contracts' },
  { key: 'entry', label: 'Entry', align: 'right', tooltip: 'Your average entry price' },
  { key: 'current', label: 'Price', align: 'right', tooltip: 'The price now, or your broker’s last price when the market is closed' },
  { key: 'stop', label: 'Stop', align: 'right', tooltip: 'The stop that protects it now' },
  { key: 'pnlDollar', label: 'P&L', align: 'right', tooltip: 'What it has made so far, not closed yet' },
  { key: 'pnlPercent', label: 'P&L %', align: 'right', tooltip: 'The same as a percent of what you paid' },
  { key: 'accountPct', label: '% of account', align: 'right', tooltip: 'Its value as a share of your account' },
  { key: 'riskDollar', label: 'Risk', align: 'right', tooltip: 'What you lose from your entry if the stop is hit' },
  { key: 'stopDist', label: 'To stop', align: 'right', tooltip: 'How far the price is from the stop', hiddenByDefault: true },
  { key: 'riskAcct', label: 'Risk %', align: 'right', tooltip: 'Risk as a percent of your account', hiddenByDefault: true },
  { key: 'heat', label: 'Heat', align: 'right', tooltip: 'What you give back from here if the stop is hit', hiddenByDefault: true },
  { key: 'beSell', label: 'Break-even sell', align: 'right', tooltip: 'How many shares to sell now so that the rest can hit the stop and you still break even', hiddenByDefault: true },
]

/** The sets this table wrote to storage by itself before 2026-12-28, when it saved on every visit (useGridColumns.js). */
export const FORMER_POSITIONS_DEFAULTS = [
  { order: ['symbol', 'side', 'date', 'sharesCol', 'entry', 'current', 'stop', 'pnlDollar', 'pnlPercent', 'accountPct', 'stopDist', 'riskDollar', 'riskAcct', 'beSell', 'heat', 'actions'], hidden: [] },
]

/** What a card leaves out when it has no room for every column, the least needed first (lib/fitColumns.js). */
export const SPARE_POSITIONS_COLUMNS = ['beSell', 'heat', 'riskAcct', 'stopDist', 'date', 'accountPct', 'riskDollar', 'sharesCol', 'account', 'side', 'stop', 'entry', 'pnlPercent', 'current']

/** Privacy mode masks the member's own size and money. Prices and percents stay. */
export const PRIVATE_POSITIONS_COLUMNS = new Set(['sharesCol', 'pnlDollar', 'riskDollar', 'beSell', 'heat'])

/** Whole shares are counted and sold whole; a holding with a fraction of a share keeps its four places. */
export const isFractional = p => Number.isFinite(p.shares) && !Number.isInteger(p.shares)

/** Every figure of one row. null: there is none (no price, no stop, nothing an option has). `accountNames` (hooks/useAccountNames.js):
 *  by id, while several accounts stand in one table.
 *  ⛔ `hasNoRealStop`: a position logged without a stop is stored with a stop of 0, and a broker's import with its entry price. */
export function positionFigures(p, price, accountSize, accountNames = null) {
  const account = accountNames?.get(p.accountId) ?? null
  if (p.isOption) {
    return {
      symbol: p.symbol, side: p.side, account, date: p.entryDate ?? null, sharesCol: p.shares, entry: p.entryPrice, current: p.optCurrent ?? null,
      pnlDollar: p.optPnlDollar ?? null, pnlPercent: p.optPnlPercent ?? null,
      accountPct: p.optMarketValue != null && accountSize ? p.optMarketValue / accountSize : null,
      stop: null, stopDist: null, riskDollar: null, riskAcct: null, beSell: null, heat: null,
    }
  }
  const at = typeof price === 'number' && Number.isFinite(price) ? price : null
  const stop = hasNoRealStop(p) ? null : activeStop(p)
  const both = at != null && stop != null
  const sell = both ? positionBeSellShares(p, at, isFractional(p)) : null
  return {
    symbol: p.symbol, side: p.side, account, date: p.entryEstimated ? null : p.entryDate ?? null, sharesCol: p.shares, entry: p.entryPrice, current: at,
    pnlDollar: at == null ? null : positionPnlDollar(p, at),
    pnlPercent: at == null ? null : positionPnlPercent(p, at),
    accountPct: at == null ? null : positionInvestedPercent(p, at, accountSize),
    stop,
    stopDist: both ? positionStopDistancePercent(p, at) : null,
    riskDollar: stop == null ? null : positionRiskDollar(p),
    riskAcct: stop == null ? null : positionRiskAccountPercent(p, accountSize),
    beSell: sell != null && sell <= p.shares ? sell : null,      // behind its entry the sum asks for more shares than there are
    heat: both ? positionHeatDollar(p, at) : null,
  }
}

const WORDS = new Set(['symbol', 'side', 'account', 'date'])      // a date is an ISO day: in the order of its letters
/** The table's sort, for the grid's one rule (useGridSort.js). Each row carries its figures as `is`. */
export const POSITIONS_SORT = Object.freeze({
  initialKey: 'symbol',
  initialDir: 'asc',
  // the first press on a name goes A to Z, on a figure or a date the biggest or newest first
  defaultDirFor: key => (key !== 'date' && WORDS.has(key) ? 'asc' : 'desc'),
  valueOf: (key, row) => row.is[key],
  isNumeric: key => !WORDS.has(key),
  tiebreak: (a, b) => a.is.symbol.localeCompare(b.is.symbol) || (String(a.id) < String(b.id) ? -1 : 1),
})
