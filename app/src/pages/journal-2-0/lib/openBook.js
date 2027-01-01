// The open book's rows: which positions a board's filter bar leaves, and an option strategy drawn as one of them.
import { hasNoRealStop } from '../../../lib/journal-2-0'
import { symbolKey } from '../../../lib/journal-2-0/scope'
import { optionFits, strategyFace } from './optionCalcs'

const some = v => (Array.isArray(v) && v.length ? v : null)

/** The positions and option strategies a board's side, setup and symbol leave. Off a board, everything (the same arrays back).
 *  A mistake or a feeling is asked of finished trades: it takes nothing off what is open. */
export function narrowBook(positions, strategies, scope) {
  const sides = some(scope?.sides), setups = some(scope?.setups), symbol = symbolKey(scope?.symbol)
  if (!sides && !setups && !symbol) return { positions, strategies }
  return {
    positions: positions.filter(p => (!sides || sides.includes(p.side)) && (!setups || setups.includes(p.setup)) && (!symbol || symbolKey(p.symbol) === symbol)),
    strategies: strategies.filter(s => optionFits(s, { symbol, exact: true, sides, setups })),
  }
}

// An OPEN option strategy as a row of the positions table, so options show beside shares (its name, side and
// price: strategyFace, lib/optionCalcs.js, the same for a closed one).
export function optionToRow(s, optionMarks) {
  const face = strategyFace(s)
  const qty = face.contracts ?? 0
  // Live mark (Massive option aggs) preferred over the sync-time broker mark.
  const liveCur = optionMarks?.[s.id]?.currentValue
  const bcv = Number.isFinite(liveCur) ? liveCur : s.brokerCurrentValue
  const pnlDollar = bcv == null ? null : bcv - s.netEntry
  return {
    id: s.id,
    accountId: s.accountId,
    isOption: true,
    symbol: face.symbol,
    side: face.side,
    sideKind: face.long ? 'long' : 'short',
    underlying: s.underlying,
    entryDate: s.entryEstimated ? null : s.entryDate,
    shares: qty,                                   // contracts
    entryPrice: face.entryPrice,                   // premium per contract
    optCurrent: (bcv != null && qty) ? Math.abs(bcv) / (qty * 100) : null,  // mark/contract
    optMarketValue: bcv == null ? null : Math.abs(bcv),
    optPnlDollar: pnlDollar,
    optPnlPercent: (bcv != null && s.netEntry) ? pnlDollar / Math.abs(s.netEntry) : null,
    source: s.source,
    strategy: s,
  }
}

/** How many of these positions have a stop, and how many have none: what the risk of the book is, and is not, added up from. */
export function countStops(positions) {
  const without = positions.filter(hasNoRealStop).length
  return { with: positions.length - without, without }
}

/** What to say when the board's filters hide the whole book, or null. "No open positions" would be untrue. `inBook`: how many are open,
 *  of what the member trades (shares, options or both). */
export function hiddenBook({ inBook: n, positions, optionStrategies }) {
  if (!n || positions.length + optionStrategies.length) return null
  return n === 1 ? 'Your open position does not match this board’s filters.' : `None of your ${n} open positions match this board’s filters.`
}
