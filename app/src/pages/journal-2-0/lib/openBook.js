// The open book's rows: which positions a board's filter bar leaves, and an option strategy drawn as one of them.
import { buildStrategyLabel, classifyDebitCredit } from './optionCalcs'

const some = v => (Array.isArray(v) && v.length ? v : null)

/** The positions and option strategies a board's side, setup and symbol leave. Off a board, everything (the same
 *  arrays back). An option strategy has no long or short side of its own, so only its symbol narrows it. */
export function narrowBook(positions, strategies, scope) {
  const sides = some(scope?.sides), setups = some(scope?.setups), symbol = scope?.symbol || null
  if (!sides && !setups && !symbol) return { positions, strategies }
  return {
    positions: positions.filter(p => (!sides || sides.includes(p.side)) && (!setups || setups.includes(p.setup)) && (!symbol || p.symbol === symbol)),
    strategies: symbol ? strategies.filter(s => s.underlying === symbol) : strategies,
  }
}

// Normalize an OPEN option strategy into a position-table row so options show
// alongside shares. Single-leg types get the compact "CRWV Oct 16 $110C" +
// "Long Call" treatment; MULTI-LEG strategies (verticals, condors, ...) use
// buildStrategyLabel + a debit/credit-derived side — the old first-leg-only
// logic labeled a long call debit spread "Short Call" at the wrong strike.
export function optionToRow(s, optionMarks) {
  const leg = (s.legs && s.legs[0]) || {}
  const qty = leg.qty ?? 0
  const type = s.strategyType || ''
  const singleLeg = ['long_call', 'long_put', 'short_call', 'short_put'].includes(type)
  let sideLabel
  let symbol
  let isLong
  if (singleLeg) {
    isLong = type.startsWith('long_')
    const isCall = type.endsWith('call')
    sideLabel = `${isLong ? 'Long' : 'Short'} ${isCall ? 'Call' : 'Put'}`
    let when = ''
    if (leg.expiration) {
      const d = new Date(`${leg.expiration}T00:00:00`)
      if (!Number.isNaN(d.getTime())) {
        when = `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()}`
      }
    }
    symbol = `${s.underlying}${when ? ` ${when}` : ''} $${leg.strike}${isCall ? 'C' : 'P'}`
  } else {
    // Multi-leg: net debit = you own the structure (long-ish), credit = short-ish.
    isLong = classifyDebitCredit(s.netEntry) !== 'credit'
    sideLabel = isLong ? 'Long' : 'Short'
    symbol = buildStrategyLabel(s)
  }
  // Live mark (Massive option aggs) preferred over the sync-time broker mark.
  const liveCur = optionMarks?.[s.id]?.currentValue
  const bcv = Number.isFinite(liveCur) ? liveCur : s.brokerCurrentValue
  const pnlDollar = bcv == null ? null : bcv - s.netEntry
  return {
    id: s.id,
    isOption: true,
    symbol,
    side: sideLabel,
    sideKind: isLong ? 'long' : 'short',
    underlying: s.underlying,
    entryDate: s.entryDate,
    shares: qty,                                   // contracts
    entryPrice: leg.entryPrice ?? null,            // premium per contract
    optCurrent: (bcv != null && qty) ? Math.abs(bcv) / (qty * 100) : null,  // mark/contract
    optMarketValue: bcv == null ? null : Math.abs(bcv),
    optPnlDollar: pnlDollar,
    optPnlPercent: (bcv != null && s.netEntry) ? pnlDollar / Math.abs(s.netEntry) : null,
    source: s.source,
    strategy: s,
  }
}

/** What to say when the board's filters hide the whole book, or null. "No open positions" would be untrue. */
export function hiddenBook({ held, heldOptions, positions, optionStrategies }) {
  const n = held.length + heldOptions.length
  if (!n || positions.length + optionStrategies.length) return null
  return n === 1 ? 'Your open position does not match this board’s filters.' : `None of your ${n} open positions match this board’s filters.`
}
