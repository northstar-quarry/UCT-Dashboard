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

import { holdDays } from '../../../lib/journal-2-0/calculations'
import { symbolKey } from '../../../lib/journal-2-0/scope'
import { todayET } from './tradingDay'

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
 * Days until the next leg expires, counted in New York days: 0 on its last day, when it still
 * trades, and negative once the last leg is over too. null if any leg's expiration is malformed.
 * (It was counted in hours from midnight UTC, so from 7 AM New York an option was "expired" on the
 * day it could still be sold. And a calendar was "expired" with its near leg: the Journal offered to
 * close it at zero while the far one was worth something. Until 2026-12-30.)
 */
export function computeDaysToExpiration(legs, asOf = new Date()) {
  if (!Array.isArray(legs) || legs.length === 0) return null
  const today = Date.parse(todayET(asOf))
  const all = []
  for (const leg of legs) {
    if (!leg.expiration || typeof leg.expiration !== 'string') return null
    const exp = new Date(`${leg.expiration}T00:00:00Z`)
    if (Number.isNaN(exp.getTime())) return null
    all.push(Math.round((exp.getTime() - today) / 86_400_000))
  }
  const ahead = all.filter((days) => days >= 0)
  return ahead.length ? Math.min(...ahead) : Math.max(...all)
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

/** An option's name with its day in one piece, for a row or a column where it may need a second line: "Feb" stood at the end of one, and
 *  "26" alone on the next (2026-12-30). To be drawn, not to be compared or searched. */
export const dayInOnePiece = (name) => name?.replace(/ (?=\d{1,2}($| \$))/, '\u00a0')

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

const SINGLE_LEG = new Set(['long_call', 'long_put', 'short_call', 'short_put'])

/**
 * An option strategy as one row beside share trades: what it is called, its side, how many of it and the price of one. The
 * open book and the closed trades both ask here, so a strategy reads the same while it is open and after.
 *   one leg      "CRWV Oct 16 $110C", "Long call", the contracts and the premium of that leg;
 *   several legs the whole strategy's name, Long when it was paid for and Short when it brought money in, and the net price of
 *                one of it (a butterfly's two middle contracts belong to one).
 * ⚰️ Read from the first leg alone, a closed call debit spread was a "Short call" at one leg's price.
 */
export function strategyFace(s) {
  const legs = s.legs || []
  const leg = legs[0] || {}
  const type = s.strategyType || ''
  if (SINGLE_LEG.has(type)) {
    const long = type.startsWith('long_')
    const call = type.endsWith('call')
    const when = leg.expiration ? formatExpShort(leg.expiration) : ''
    return {
      symbol: `${s.underlying}${when ? ` ${when}` : ''} $${leg.strike}${call ? 'C' : 'P'}`,
      side: `${long ? 'Long' : 'Short'} ${call ? 'call' : 'put'}`, long, contracts: leg.qty ?? null, entryPrice: leg.entryPrice ?? null, exitPrice: leg.exitPrice ?? null,
    }
  }
  const long = classifyDebitCredit(s.netEntry) !== 'credit'
  const contracts = legs.length ? Math.min(...legs.map((l) => Number(l.qty) || 0)) : 0
  const each = (net) => (Number.isFinite(net) && contracts ? (long ? net : -net) / (contracts * 100) : null)
  return { symbol: buildStrategyLabel(s), side: long ? 'Long' : 'Short', long, contracts: contracts || null, entryPrice: each(s.netEntry), exitPrice: each(s.netExit) }
}

/**
 * Does an option trade pass a filter? By its symbol (the stock's), its side and its setup, as a share trade does. It carries no mistake
 * and no feeling, so a filter that asks for one leaves it out. The server's own rule for what it adds up: filters.py `strategies_where`.
 * `symbol` is what a page's filter starts with; a board's is `exact`.
 */
export function optionFits(strategy, { symbol, exact = false, sides, setups, tags } = {}) {
  const want = symbolKey(symbol), own = symbolKey(strategy.underlying)
  if (want && !(exact ? own === want : own.startsWith(want))) return false
  if (sides?.length && !sides.includes(strategyFace(strategy).long ? 'Long' : 'Short')) return false
  if (setups?.length && !setups.includes(strategy.setup)) return false
  return !tags?.length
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
  const face = strategyFace(s)
  // As a share trade is counted. ⚰️ Rounded here, a trade logged with only its days (opened at midnight, closed at noon) was held one
  // day too many, and one opened and closed on the same day "1d".
  const opened = s.entryEstimated ? null : s.entryDate      // only seen in the broker's list of holdings: nobody knows since when it was held
  const held = opened && s.closedAt ? holdDays(opened, s.closedAt) : null
  const fees = (s.fees || 0) + (s.exitFees || 0)
  return {
    id: s.id,
    accountId: s.accountId,
    isOption: true,
    symbol: face.symbol,
    // The REAL chartable ticker — `symbol` above is a synthesized display
    // label ("SPY Oct 16 $110C"), never a valid chart/bars-API symbol.
    underlying: s.underlying,
    side: face.side,
    result: s.result,
    shares: face.contracts,
    entryPrice: face.entryPrice,              // premium per contract
    entryDate: opened,
    entryEstimated: s.entryEstimated === true, // (hooks/useCanDelete.js)
    firstSeen: s.entryDate,                   // its place among trades closed at the same moment (lib/tradeLog.js), known or not
    exitPrice: face.exitPrice,                // exit premium per contract
    exitDate: s.closedAt,
    pnlDollar: s.pnlDollar,
    pnlDollarNet: s.pnlDollar,                // options P&L is already net of fees
    pnlDollarGross: Number.isFinite(s.pnlDollar) ? s.pnlDollar + fees : null,   // the log's "Before fees", as in its file (trade_log.py)
    fees,
    pnlPercent: s.pnlPercent,                 // fraction (same as share trades)
    rMultiple: s.rMultiple,
    holdDays: Number.isFinite(held) ? held : null,
    setup: s.setup,
    originalStop: null,
    source: s.source,
    // Carried straight through from list_strategies — never recomputed
    // client-side (the id:/ext: scheme is a backend-owned identity).
    tradeRef: s.tradeRef,
    strategy: s,                              // its legs and notes, for the window it opens in
  }
}
