/**
 * Options — client-side mirror of `api/services/journal_two/options.py`
 * calc helpers. Used by the Add Strategy modal's live-calc footer and
 * for any read-side derivations (unrealized P&L, DTE display).
 *
 * Keep in sync with the Python module. Formulas:
 *   net_entry = Σ (sideSign × qty × entry_price × 100)
 *   net_exit  = Σ (sideSign × qty × exit_price  × 100)
 *   pnl       = net_exit - net_entry - fees - exit_fees
 *
 * sideSign = +1 if side === 'buy', -1 if side === 'sell'.
 * Positive net_entry = net debit (paid). Negative = net credit (received).
 */

export function sideSign(side) {
  return side === 'buy' ? 1 : -1
}

export function computeNetEntry(legs) {
  if (!Array.isArray(legs) || legs.length === 0) return 0
  let total = 0
  for (const leg of legs) {
    const qty = Number(leg.qty) || 0
    const price = Number(leg.entryPrice ?? leg.entry_price) || 0
    total += sideSign(leg.side) * qty * price * 100
  }
  return Math.round(total * 100) / 100
}

export function computeNetExit(legs) {
  if (!Array.isArray(legs) || legs.length === 0) return null
  let total = 0
  for (const leg of legs) {
    const ep = leg.exitPrice ?? leg.exit_price
    if (ep === null || ep === undefined) return null
    const qty = Number(leg.qty) || 0
    total += sideSign(leg.side) * qty * Number(ep) * 100
  }
  return Math.round(total * 100) / 100
}

export function computePnl(netEntry, netExit, fees = 0, exitFees = 0) {
  if (netExit === null || netExit === undefined) return null
  return Math.round((netExit - netEntry - (fees || 0) - (exitFees || 0)) * 100) / 100
}

/** Classification for the Credit-vs-Debit analytics chart. */
export function classifyDebitCredit(netEntry) {
  if (netEntry > 0) return 'debit'
  if (netEntry < 0) return 'credit'
  return 'even'
}

/**
 * Per-strategy max-loss. Mirrors the Python version — returns null when
 * undefined (naked shorts) so the caller renders "—" instead of a number.
 */
export function computeMaxRisk(strategyType, legs, netEntry) {
  if (strategyType === 'long_call' || strategyType === 'long_put') {
    return Math.max(netEntry, 0)
  }
  if (strategyType === 'short_call' || strategyType === 'short_put') {
    return null
  }
  if (strategyType === 'vertical_debit_call' || strategyType === 'vertical_debit_put') {
    return Math.max(netEntry, 0)
  }
  if (strategyType === 'vertical_credit_call' || strategyType === 'vertical_credit_put') {
    if (!legs || legs.length < 2) return null
    const width = Math.abs(Number(legs[0].strike) - Number(legs[1].strike))
    const qty = Number(legs[0].qty) || 0
    return Math.round((width * 100 * qty + netEntry) * 100) / 100
  }
  if (strategyType === 'iron_condor' || strategyType === 'iron_butterfly') {
    if (!legs || legs.length < 4) return null
    const strikes = legs.map(l => Number(l.strike)).sort((a, b) => a - b)
    const maxWing = Math.max(strikes[1] - strikes[0], strikes[3] - strikes[2])
    const qty = Math.min(...legs.map(l => Number(l.qty) || 0))
    return Math.round((maxWing * 100 * qty + netEntry) * 100) / 100
  }
  if (strategyType === 'call_butterfly' || strategyType === 'put_butterfly') {
    return Math.max(netEntry, 0)
  }
  if (strategyType === 'straddle' || strategyType === 'strangle') {
    return Math.max(netEntry, 0)
  }
  if (strategyType === 'calendar' || strategyType === 'diagonal') {
    return netEntry > 0 ? netEntry : null
  }
  return null
}

/**
 * Minimum days-to-expiration across all legs. null if any leg's
 * expiration is malformed.
 */
export function computeDaysToExpiration(legs, asOf = new Date()) {
  if (!Array.isArray(legs) || legs.length === 0) return null
  let min = Infinity
  for (const leg of legs) {
    if (!leg.expiration || typeof leg.expiration !== 'string') return null
    const exp = new Date(`${leg.expiration}T00:00:00Z`)
    if (Number.isNaN(exp.getTime())) return null
    const days = Math.round((exp - asOf) / 86_400_000)
    if (days < min) min = days
  }
  return min === Infinity ? null : min
}

/**
 * Build a compact human label for a strategy. Examples:
 *   "NVDA 550/560 call credit spread Jun 20"
 *   "SPY 420/415/440/445 iron condor May 16"
 *   "AMD 140C Jun 20"
 */
export function buildStrategyLabel(strategy) {
  const legs = strategy.legs || []
  const underlying = strategy.underlying || ''
  const type = strategy.strategyType || ''

  const expCode = legs.length
    ? formatExpShort(
        legs.reduce((min, l) => (min && min < l.expiration ? min : l.expiration), null),
      )
    : ''

  // Single-leg: "AMD 140C long Jun 20"
  if (legs.length === 1) {
    const l = legs[0]
    const cp = l.contractType === 'call' ? 'C' : 'P'
    const sideWord = l.side === 'buy' ? 'long' : 'short'
    return `${underlying} ${l.strike}${cp} ${sideWord} ${expCode}`.trim()
  }

  // Verticals: "NVDA 550/560 call credit spread Jun 20"
  if (type.startsWith('vertical_')) {
    const cp = type.endsWith('_call') ? 'call' : 'put'
    const kind = type.includes('debit') ? 'debit spread' : 'credit spread'
    const strikes = legs
      .map(l => Number(l.strike))
      .sort((a, b) => a - b)
      .join('/')
    return `${underlying} ${strikes} ${cp} ${kind} ${expCode}`.trim()
  }

  // Iron Condor/Butterfly: list all strikes
  if (type === 'iron_condor' || type === 'iron_butterfly') {
    const strikes = legs
      .map(l => Number(l.strike))
      .sort((a, b) => a - b)
      .join('/')
    const kind = type === 'iron_condor' ? 'iron condor' : 'iron butterfly'
    return `${underlying} ${strikes} ${kind} ${expCode}`.trim()
  }

  // Generic fallback
  const pretty = type.replaceAll('_', ' ')
  return `${underlying} ${pretty} ${expCode}`.trim()
}

function formatExpShort(exp) {
  if (!exp) return ''
  // "2026-06-20" → "Jun 20"
  const d = new Date(`${exp}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return exp
  return d.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  })
}

/**
 * Pretty strategy-type name for display: "vertical_credit_call" →
 * "Call credit spread"; "iron_condor" → "Iron condor"; etc.
 */
export function prettyStrategyType(type) {
  const map = {
    long_call: 'Long call',
    long_put: 'Long put',
    short_call: 'Short call',
    short_put: 'Short put',
    vertical_debit_call: 'Call debit spread',
    vertical_credit_call: 'Call credit spread',
    vertical_debit_put: 'Put debit spread',
    vertical_credit_put: 'Put credit spread',
    calendar: 'Calendar',
    diagonal: 'Diagonal',
    straddle: 'Straddle',
    strangle: 'Strangle',
    iron_condor: 'Iron condor',
    iron_butterfly: 'Iron butterfly',
    call_butterfly: 'Call butterfly',
    put_butterfly: 'Put butterfly',
    custom: 'Custom',
  }
  return map[type] || type
}

/**
 * Normalize a CLOSED option strategy (the `_row_to_strategy` shape returned
 * by both `GET /api/j2/option-strategies` and the calendar day-detail
 * endpoint's `strategies.closed`/`strategies.expiring`) into a trade-table
 * row so options can sit beside shares wherever TradesTable/TradeDrawer
 * expect a trade row (Symbol "CRWV Oct 16 $110C", Side "Long call"). Field
 * shape matches TradesTable/summaryStats exactly (pnlPercent is a fraction,
 * like share trades) -- shared by TradeJournalTab.jsx and DayDetailPage.jsx
 * so the two surfaces can never diverge on how an option strategy becomes a
 * trade-drawer-openable row (Journal / Trade Lifecycle Convergence V1).
 */
export function optionClosedToRow(s) {
  const leg = (s.legs && s.legs[0]) || {}
  const isLong = s.strategyType === 'long_call' || s.strategyType === 'long_put'
  const isCall = (s.strategyType || '').endsWith('call')
  let when = ''
  if (leg.expiration) {
    const d = new Date(`${leg.expiration}T00:00:00`)
    if (!Number.isNaN(d.getTime())) {
      when = `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()}`
    }
  }
  let holdDays = null
  if (s.entryDate && s.closedAt) {
    const dd = (new Date(s.closedAt) - new Date(s.entryDate)) / 86_400_000
    if (Number.isFinite(dd)) holdDays = Math.max(0, Math.round(dd))
  }
  return {
    id: s.id,
    isOption: true,
    symbol: `${s.underlying}${when ? ` ${when}` : ''} $${leg.strike}${isCall ? 'C' : 'P'}`,
    // The REAL chartable ticker — `symbol` above is a synthesized display
    // label ("SPY Oct 16 $110C"), never a valid chart/bars-API symbol.
    underlying: s.underlying,
    side: `${isLong ? 'Long' : 'Short'} ${isCall ? 'call' : 'put'}`,
    result: s.result,
    shares: leg.qty,                          // contracts
    entryPrice: leg.entryPrice,               // premium per contract
    entryDate: s.entryDate,
    exitPrice: leg.exitPrice,                 // exit premium per contract
    exitDate: s.closedAt,
    pnlDollar: s.pnlDollar,
    pnlDollarNet: s.pnlDollar,                // options P&L is already net of fees
    fees: (s.fees || 0) + (s.exitFees || 0),
    pnlPercent: s.pnlPercent,                 // fraction (same as share trades)
    rMultiple: s.rMultiple,
    holdDays,
    setup: s.setup,
    originalStop: null,
    source: s.source,
    // Carried straight through from list_strategies — never recomputed
    // client-side (the id:/ext: scheme is a backend-owned identity).
    tradeRef: s.tradeRef,
  }
}
