/**
 * Journal 2.0 — pure calculation helpers.
 * Spec: docs/plans/journal-2.0-spec.md §14.
 *
 * Every function here is pure, exported, and unit-tested. No calc logic
 * lives in components — components consume this module only.
 *
 * Long and short math is implemented SEPARATELY (not sign-flipped) per
 * §14.3. The entry > stop assumption that holds for long is inverted
 * for short (stop > entry); mixing them up is a common footgun.
 */

import { closeTime, isTradingDay } from '../marketClock/sessionCalendar.js'
import { isPairShaped } from '../pairShape.js'
import { serverNow } from '../serverClock.js'
import { activeStop, hasNoRealStop, isStop } from './stops.js'

/**
 * @typedef {import('./types.js').Position} Position
 * @typedef {import('./types.js').Trade} Trade
 * @typedef {import('./types.js').PortfolioSettings} PortfolioSettings
 */

export const EPSILON = 1e-9

// ───────────────────────────────────────────────────────────────────────────
// §14.1 Helpers
// ───────────────────────────────────────────────────────────────────────────

/**
 * Division that returns null for (near-)zero denominators instead of
 * throwing or returning Infinity. Callers render `—` on null.
 * @param {number} a
 * @param {number} b
 * @returns {number|null}
 */
export const safeDivide = (a, b) => (Math.abs(b) < EPSILON ? null : a / b)

/** @param {number} x */
export const clampNonNegative = (x) => (x < 0 ? 0 : x)

/**
 * Share-count rounding. Fractional symbols round to 4 dp; otherwise
 * round to the nearest whole share.
 * @param {number} x
 * @param {boolean} allowFractional
 */
export const roundShares = (x, allowFractional) =>
  allowFractional ? Math.round(x * 10000) / 10000 : Math.round(x)

// ───────────────────────────────────────────────────────────────────────────
// Shared
// ───────────────────────────────────────────────────────────────────────────

export * from './stops.js'

/**
 * Did this position genuinely OPEN in the session the prices show? True only when
 * the entry date is that session's AND the entry is real. (A later date counts too:
 * put in by hand at a weekend, or filled after 20:00, when a stock trades for the next day.)
 * Broker holdings-as-truth seeds unknown entries
 * with a sync-time placeholder date + entryEstimated flag — a reconnect
 * stamped every carried-in position "opened today", so its ENTIRE unrealized
 * gain since the true entry booked as "Today" (the +$1,335.87-vs-−$881 bug).
 * @param {Position} p
 * @param {string} [todayIso] ⛔ that session (hooks/useShownSession.js), never the calendar day
 * @param {boolean} [coin] a coin's day is London's
 */
export const openedTodayFill = (p, todayIso, coin = false) => {
  const day = todayIso && p?.entryEstimated !== true ? String(p?.entryDate || '').slice(0, 10) : ''
  if (!day || day < todayIso) return false
  // ⛔ (2027-01-01) A broker's fill is a moment in London time, and in winter London is a day ahead from 19:00 New York on: shares
  // bought at 19:30 counted from their fill all through the next session. A day without a time (midnight in London) is that day.
  const at = Date.parse(p.entryDate)
  return coin || !(at % 864e5) || nyDay(at + 4 * 36e5) >= todayIso
}

// ───────────────────────────────────────────────────────────────────────────
// §14.2 Long-side formulas
// ───────────────────────────────────────────────────────────────────────────

/** @param {Position} p @param {number} current */
export const longPnlDollar = (p, current) => (current - p.entryPrice) * p.shares

/** @param {Position} p @param {number} current */
export const longPnlPercent = (p, current) =>
  safeDivide(current - p.entryPrice, p.entryPrice)

/** @param {Position} p */
export const longRiskDollar = (p) =>
  clampNonNegative((p.entryPrice - activeStop(p)) * p.shares)

/** @param {Position} p @param {number} current */
export const longHeatDollar = (p, current) =>
  clampNonNegative((current - activeStop(p)) * p.shares)

/** @param {Position} p @param {number} current */
export const longStopDistancePercent = (p, current) =>
  safeDivide(current - activeStop(p), current)

/**
 * Break-even sell count: shares to sell *now* at `current` so that if the
 * stop subsequently fires on the remainder, total P&L is zero.
 *
 * Returns null when stop ≥ current (BE sell is undefined — you'd need to
 * sell the whole position to break even, and even that doesn't guarantee
 * flat on a stop-out).
 *
 * Rounding uses round(), NOT ceil() — §7.2.
 *
 * @param {Position} p
 * @param {number} current
 * @param {boolean} allowFractional
 */
export const longBeSellShares = (p, current, allowFractional) => {
  const denom = current - activeStop(p)
  if (denom <= EPSILON) return null
  const raw = longRiskDollar(p) / denom
  return roundShares(raw, allowFractional)
}

// ───────────────────────────────────────────────────────────────────────────
// §14.3 Short-side formulas (explicit, not sign-flipped)
// Short: stop ABOVE entry. Profit when price falls.
// ───────────────────────────────────────────────────────────────────────────

/** @param {Position} p @param {number} current */
export const shortPnlDollar = (p, current) => (p.entryPrice - current) * p.shares

/** @param {Position} p @param {number} current */
export const shortPnlPercent = (p, current) =>
  safeDivide(p.entryPrice - current, p.entryPrice)

/** @param {Position} p */
export const shortRiskDollar = (p) =>
  clampNonNegative((activeStop(p) - p.entryPrice) * p.shares)

/** @param {Position} p @param {number} current */
export const shortHeatDollar = (p, current) =>
  clampNonNegative((activeStop(p) - current) * p.shares)

/** @param {Position} p @param {number} current */
export const shortStopDistancePercent = (p, current) =>
  safeDivide(activeStop(p) - current, current)

/** @param {Position} p @param {number} current @param {boolean} allowFractional */
export const shortBeSellShares = (p, current, allowFractional) => {
  const denom = activeStop(p) - current
  if (denom <= EPSILON) return null
  const raw = shortRiskDollar(p) / denom
  return roundShares(raw, allowFractional)
}

// ───────────────────────────────────────────────────────────────────────────
// Side-aware dispatch
// ───────────────────────────────────────────────────────────────────────────

/** @param {Position} p @param {number} current */
export const positionPnlDollar = (p, current) =>
  p.side === 'Long' ? longPnlDollar(p, current) : shortPnlDollar(p, current)

/** @param {Position} p @param {number} current */
export const positionPnlPercent = (p, current) =>
  p.side === 'Long' ? longPnlPercent(p, current) : shortPnlPercent(p, current)

/** @param {Position} p */
export const positionRiskDollar = (p) =>
  p.side === 'Long' ? longRiskDollar(p) : shortRiskDollar(p)

/**
 * ⭐ THE R LOCKED IN IF THE STOP IS HIT AT `candidateStopPrice` (D-34).
 *
 *   initialRisk = |entryPrice − originalStopPrice| × shares
 *   dir         = +1 for Long, −1 for Short
 *   R           = ((candidateStopPrice − entryPrice) × dir × shares) / initialRisk
 *
 * Returns `null` when `initialRisk` is 0 or any input is missing — risk is undefined there, and a
 * position that cannot say what it risks cannot be expressed in R. Callers render `—`.
 *
 * ⛔ WHY THIS LIVES HERE AND NOT IN THE HUB. Every other R in this app is computed in this module,
 * and the joystick's scrub readout needs one the module did not have: both existing R functions
 * (`tradeRMultiple` here, `trade_r_multiple` server-side) take an EXIT price and answer "what R did
 * this CLOSED trade make". Neither answers "what R is this OPEN position risking at a proposed
 * stop". Computing that inside a gesture handler would be a second authority over what R means —
 * the defect Phase 2a's `r_value` note exists to prevent — and it would be invisible, because a
 * wrong R still renders as a plausible number.
 *
 * ⭐ Sign convention is deliberately the same as `trade_pnl_dollar`'s: at the ORIGINAL stop this
 * returns exactly −1, at entry exactly 0, and a Long stop raised above entry gives positive R
 * (risk removed, profit locked). Those three are asserted as a rail, not assumed.
 *
 * @param {number} entryPrice
 * @param {number} originalStopPrice
 * @param {number} candidateStopPrice
 * @param {'Long'|'Short'} side
 * @param {number} shares
 * @returns {number|null}
 */
export function rAtStop(entryPrice, originalStopPrice, candidateStopPrice, side, shares) {
  // ⛔ `Number(null)` IS 0, AND 0 IS FINITE. A plain `Number()` + `isFinite` gate therefore reads a
  // MISSING original stop as "a stop at zero" and happily returns a number: for
  // rAtStop(100, null, 102, 'Long', 100) that is 0.02R instead of null — a plausible-looking
  // readout derived from a stop the position does not have. Caught by this function's own rail.
  const num = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean'
    ? NaN : Number(v))
  const entry = num(entryPrice)
  const orig = num(originalStopPrice)
  const cand = num(candidateStopPrice)
  const sh = num(shares)
  if (![entry, orig, cand, sh].every(Number.isFinite)) return null
  if (side !== 'Long' && side !== 'Short') return null

  const initialRisk = Math.abs(entry - orig) * sh
  if (initialRisk === 0) return null

  const dir = side === 'Long' ? 1 : -1
  const r = ((cand - entry) * dir * sh) / initialRisk
  // ⭐ `+ 0` normalises NEGATIVE ZERO. A short whose candidate stop sits exactly at entry computes
  // `-0`, which formats as "-0.00" — a readout telling the member they are locking in a small loss
  // at breakeven. Costs nothing; the alternative is a wrong sign on the one value this whole
  // gesture exists to communicate.
  return r + 0
}

/** @param {Position} p @param {number} current */
export const positionHeatDollar = (p, current) =>
  p.side === 'Long' ? longHeatDollar(p, current) : shortHeatDollar(p, current)

/** @param {Position} p @param {number} current */
export const positionStopDistancePercent = (p, current) =>
  p.side === 'Long'
    ? longStopDistancePercent(p, current)
    : shortStopDistancePercent(p, current)

/** @param {Position} p @param {number} current @param {boolean} allowFractional */
export const positionBeSellShares = (p, current, allowFractional) =>
  p.side === 'Long'
    ? longBeSellShares(p, current, allowFractional)
    : shortBeSellShares(p, current, allowFractional)

/**
 * Row-level "Invested" (% of account). Uses current price, not entry.
 * @param {Position} p @param {number} current @param {number} accountSize
 */
export const positionInvestedPercent = (p, current, accountSize) =>
  safeDivide(current * p.shares, accountSize)

/** @param {Position} p @param {number} accountSize */
export const positionRiskAccountPercent = (p, accountSize) =>
  safeDivide(positionRiskDollar(p), accountSize)

/** @param {Position} p @param {number} current @param {number} accountSize */
export const positionHeatAccountPercent = (p, current, accountSize) =>
  safeDivide(positionHeatDollar(p, current), accountSize)

// ───────────────────────────────────────────────────────────────────────────
// §14.4 Portfolio aggregates
// ───────────────────────────────────────────────────────────────────────────

/**
 * Sum component functions across all open positions.
 * `prices` is a map of symbol → current price, or a function that gives a position
 * its own (one stock can stand at two prices in two accounts). A position without a
 * price adds nothing to value, unrealized or heat, and is counted in `unpriced` so the
 * page can say so. Risk is entry to stop: it needs no price, so it always counts.
 *
 * @param {Position[]} openPositions
 * @param {Record<string, number>|((p: Position) => number|null)} prices
 * @param {number} accountSize
 */
export const portfolioAggregates = (openPositions, prices, accountSize) => {
  let value = 0
  let unrealized = 0
  let risk = 0
  let heat = 0
  let unpriced = 0

  for (const p of openPositions) {
    const current = typeof prices === 'function' ? prices(p) : prices[p.symbol]
    const priced = current != null
    if (priced) {
      value += current * p.shares
      unrealized += positionPnlDollar(p, current)
    } else {
      unpriced += 1
    }
    // ⛔ STOP-DERIVED FIGURES NEED A REAL STOP. Broker imports carry
    // entry_price as a NOT-NULL placeholder ("no stop set", not a stop at
    // breakeven) — counting it made HEAT equal the whole unrealized P&L for
    // every broker position. A MANUAL row created without a stop carries 0.0
    // for the same NOT-NULL reason, and counting THAT booked the entire
    // notional as risk. `realStop` covers both; asking
    // `isBrokerPlaceholderStop` here only covered the first.
    if (!hasNoRealStop(p)) {
      risk += positionRiskDollar(p)
      if (priced) heat += positionHeatDollar(p, current)
    }
  }

  return {
    count: openPositions.length,
    unpriced,
    value,
    invested: safeDivide(value, accountSize),
    risk,
    riskPercent: safeDivide(risk, accountSize),
    heat,
    heatPercent: safeDivide(heat, accountSize),
    unrealized,
  }
}

/**
 * Live mark-to-market for a BROKER account headline.
 *
 * Starts from the broker's authoritative net-liq (`account.brokerTotalEquity`)
 * and adds ONLY the price drift since the last sync. At sync time
 * (livePrice === brokerPrice) liveDelta is 0, so liveValue reconciles EXACTLY
 * to the broker's reported number; intraday it drifts with the market.
 *
 *   liveDelta = Σ over equity positions of (livePrice − brokerPrice) × signedShares
 *   signedShares: Short ⇒ −shares, else +shares
 *
 * A position contributes 0 when it is an option, or when its live price, broker
 * mark, or share count is missing/non-finite.
 *
 * @param {{brokerTotalEquity?: number|null}} account
 * @param {Array<{symbol:string, shares:number, side?:string, brokerPrice?:number, isOption?:boolean}>} positions
 * @param {Record<string, number>} prices  symbol → live price (number)
 * @returns {{liveValue: number|null, liveDelta: number}}
 */
export const brokerLiveEquity = (account, positions, prices) => {
  const base = account?.brokerTotalEquity
  if (base == null || !Number.isFinite(base)) return { liveValue: null, liveDelta: 0 }
  let liveDelta = 0
  for (const p of positions || []) {
    if (p?.isOption) continue
    const live = prices?.[p.symbol]
    const mark = p?.brokerPrice
    if (!Number.isFinite(live) || !Number.isFinite(mark) || !Number.isFinite(p?.shares)) continue
    const signed = p.side === 'Short' ? -p.shares : p.shares
    liveDelta += (live - mark) * signed
  }
  return { liveValue: base + liveDelta, liveDelta }
}

/**
 * What a stock costs now: outside market hours its last trade there. The row's own `price` stays the close until the OPEN PAGE has seen a trade.
 * ⛔ (2027-01-02) So at 18:00 a stock that trades rarely stood at its 4:00 price in the list and in the account's figure, while the account's
 * line had its evening. A row of the last session (`market_closed`) has no evening: what it may still carry is the night before's. Nor has one of the
 * regular session: a stock that trades at exactly yesterday's close from 9:30 on still carries last evening's (hooks/livePriceStore.js).
 */
export const priceNow = (snap) => (snap?.ext_session && snap.market_closed !== true && snap.market_session !== 'regular' && snap.ext_price > 0 ? snap.ext_price : snap?.price)

/**
 * Resolve the CURRENT price for a position: the live tick when present, else the
 * broker's last-synced mark (`brokerPrice`) so broker-imported equity rows show
 * a real price + P&L after hours / when the live feed is quiet (matching the
 * Dashboard snapshot tile). Manual positions (no `brokerPrice`) return
 * `undefined` so callers render "—".
 *
 * @param {{symbol: string, brokerPrice?: number}} position
 * @param {Record<string, {price?: number}>} prices  live snapshot map (sym → {price})
 * @returns {number|undefined}
 */
export const currentPriceFor = (position, prices, preferBroker = false) => {
  const live = priceNow(prices?.[position?.symbol])
  const broker = position?.brokerPrice
  // `preferBroker` (see preferBrokerMarks) inverts the order once the session
  // is closed — the broker's own mark is what the member's broker app shows.
  // Either way this is a PREFERENCE, not a restriction: whichever side is
  // missing, the other still prices the row.
  if (preferBroker && Number.isFinite(broker)) return broker
  if (Number.isFinite(live)) return live
  return Number.isFinite(broker) ? broker : undefined
}

/**
 * True when equity rows should be valued at the BROKER's own marks instead of
 * our live feed. Mirror of `prefer_broker_marks` in the Python authority
 * (api/services/journal_two/broker/composition.py) — parity-fixtured.
 *
 * Intraday the live feed wins: the balance sync runs once, pre-dawn, so the
 * broker's marks are the PREVIOUS session's close and would hide today's move.
 * Once the session is fully closed that inverts — the book is static and
 * re-marking with a second vendor's closes only manufactures a difference
 * (measured 2026-08-29: a 1.5c gap on SNAP's close was $30 of a $19.96 hero
 * discrepancy on 2,000 shares).
 *
 * BOTH conditions are required. `sessionClosed` alone would, on a weekday
 * evening, mirror marks that predate that day's close and show a DAY-STALE
 * account — much worse than the gap this closes.
 *
 * @param {{brokerBalanceSyncedAt?: string}} account
 * @param {boolean} sessionClosed  market fully closed (not open/pre/extended)
 * @param {string} lastClosedSessionET  'YYYY-MM-DD' of the last CLOSED session
 */
export const preferBrokerMarks = (account, sessionClosed, lastClosedSessionET) => {
  if (!sessionClosed || !lastClosedSessionET) return false
  const raw = account?.brokerBalanceSyncedAt
  if (!raw) return false
  // A naive stamp means UTC (the Python spine's rule) — never local time.
  const s = String(raw)
  const iso = /(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return false
  const et = new Date(new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York' }))
  if (Number.isNaN(et.getTime())) return false
  const p = (n) => String(n).padStart(2, '0')
  const day = `${et.getFullYear()}-${p(et.getMonth() + 1)}-${p(et.getDate())}`
  if (day > lastClosedSessionET) return true
  // Same ET date ⇒ the sync must land at or after the 16:00 close.
  return day === lastClosedSessionET && et.getHours() >= 16
}

/**
 * Are the broker's prices on these holdings the ones of that session, or still those of the reading before?
 * ⛔ (2027-01-02) Accounts and holdings are two answers. When the broker was read at night while the page was open, the account said "read after the
 * close" up to a minute before its holdings came, and stood at the prices of the session before.
 */
export const marksAreOf = (positions, sessionIso) => !(positions || []).some((p) =>
  p?.source === 'broker' && Number.isFinite(p.brokerPrice) && p.brokerPriceSession && sessionOf(p.brokerPriceSession) < sessionIso)

/**
 * The broker cash to pair with LIVE position values. `brokerCash` is only as
 * fresh as the last balance sync (daily pre-market for most accounts), while
 * the fills rail moves the served book within minutes — the backend derives
 * `brokerCashLive` (stored cash carried forward over post-sync fills) so
 * net-liq never mixes a stale cash with live positions. Falls back to the
 * stored figure when the derivation is absent.
 */
export const effectiveBrokerCash = (account) => {
  const live = account?.brokerCashLive
  return Number.isFinite(live) ? live : account?.brokerCash
}

const NEW_YORK = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' })
/** The calendar day in New York of a moment, 'YYYY-MM-DD'. */
const nyDay = (ms = Date.now()) => NEW_YORK.format(ms)
const dayBefore = (day) => new Date(Date.parse(`${day}T12:00:00Z`) - 864e5).toISOString().slice(0, 10)

/** A day without trading counts as the last one before it: Saturday and Sunday as Friday, New Year's Day as December 31. */
export const sessionOf = (day) => {
  while (/^\d{4}-\d{2}-\d{2}$/.test(day) && !isTradingDay(day)) day = dayBefore(day)
  return day
}

/** The day a row's move is about. A coin trades at weekends too: its day is the calendar day, not the last session. */
const rowDay = (snap, sessionIso) => (sessionIso && snap?.asset_class === 'crypto' ? nyDay() : sessionIso)

/**
 * Has this stock not traded yet in the session shown? From 4:00 New York until its first trade the server still sends the row of
 * the session before, marked `market_closed` and with the moment of that close. (At a weekend that session IS the one shown.)
 */
const notTradedYet = (snap, sessionIso) => Boolean(
  sessionIso && snap?.market_closed === true && snap.session_close_at > 0 && nyDay(snap.session_close_at * 1000) < sessionIso,
)

/**
 * A stock's own change of the day in percent. Nothing until its first trade: the row's figure is then the day before's. The first
 * trade comes over the stream, seconds before the row says so, and counts from the last close at once, as the dollars do.
 */
export const dayPctFor = (snap, sessionIso) => (notTradedYet(snap, sessionIso) && snap.day_close > 0
  ? ((snap.price - snap.day_close) / snap.day_close) * 100
  : snap?.change_pct)

/**
 * Is the broker's prior mark the one of the session right before the session shown?
 * ⛔ (2027-01-01) Not always. A broker read on a holiday was filed under the holiday, and the last session itself became the prior
 * one: "Today" said $0.00 all weekend. After a night without a reading it is a session older, and its move is two days'.
 * Without a session on it, it is taken as before.
 */
const isPriorMark = (position, sessionIso) => !sessionIso || !position?.brokerPrevSession
  || sessionOf(position.brokerPrevSession) === sessionOf(dayBefore(sessionIso))

/**
 * The reference price "Today" is measured FROM, for one equity row.
 *
 * Precedence: the fill price when the position genuinely opened today
 * (Robinhood measures a same-day entry from your fill, starting ~$0), else
 * where the stock's own day starts (`closeBeforeFor`): its last close while it
 * has not traded yet, else the BROKER's prior-session mark when we are valuing
 * at broker marks, else the feed's previous close (`prev_close` when > 0 — the
 * feed emits 0.0 for "missing"), else derived from `change_pct`.
 *
 * The broker rung is why this exists. On a closed session the row is valued at
 * the broker's mark; pairing that with our vendor's prev_close measures the
 * move PLUS the two vendors' disagreement at both ends. Measured 2026-08-29:
 * −$43.40 against Robinhood's −$23.29, where mark-to-mark reproduced −$26.49.
 * `brokerPricePrev` is null until a second session has synced, and the row then
 * falls back to the feed — honest, and exactly today's behaviour.
 *
 * ⛔ ONE grammar for every consumer (brokerLiveSummary, buildEquityRows,
 * yourPositionModel, the Portfolio widget, the Dashboard's tile). They held
 * hand-written copies of this rule; another would drift.
 */
export const todayReferenceFor = (position, snap, todayIso, preferBroker = false) => {
  const from = (part) => (part.price === null ? closeBeforeFor(position, snap, todayIso, preferBroker) : part.price)
  const parts = partsOfToday(position, snap, todayIso)
  if (parts.length === 1) return from(parts[0])
  const each = parts.reduce((sum, part) => sum + part.shares * from(part), 0) / position.shares
  return Number.isFinite(each) ? each : undefined
}

const utcDay = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10)

/**
 * A holding in the parts its day is made of: what was bought in the session its row is about, at its own `price` (`at`: epoch seconds, null when
 * only the day is known), and the rest, whose `price` is null: it counts from the close before.
 * ⛔ (2027-01-02) A holding is one row with one average, and its entry is the first purchase. So 50 shares bought at $60.80 beside 100 older ones
 * counted from the close before too, at $60.00: +$150 on a day that had made $110. What was bought in the session stands in `openedInSession`,
 * from the broker's records (broker/session_fills.py). A row without it is kept by hand, or had no fill: then its own entry tells.
 */
export const partsOfToday = (position, snap, todayIso) => {
  const day = rowDay(snap, todayIso), coin = snap?.asset_class === 'crypto'
  if (!Array.isArray(position?.openedInSession)) {
    if (!countsFromFill(position, snap, todayIso)) return [{ shares: position?.shares, price: null, at: null }]
    const at = Date.parse(position.entryDate)      // a day without a time is midnight in London, and no moment
    return [{ shares: position.shares, price: Number.isFinite(position.entryPrice) ? position.entryPrice : undefined, at: at % 864e5 ? at / 1000 : null }]
  }
  const bought = day ? position.openedInSession.filter((b) => (coin && b.at ? utcDay(b.at) : b.day) >= day) : []
  const rest = position.shares - bought.reduce((sum, b) => sum + b.shares, 0)
  return bought.length && rest < 1e-6 ? bought : [{ shares: rest, price: null, at: null }, ...bought]
}

/**
 * Where the day of something sold in this session began: at its own purchase when that was in it too, else at the close before. null: it was sold
 * earlier, or nobody knows that close. `piece`: one of an account's `closedInSession` (broker/session_fills.py): { symbol, side, shares, from,
 * fromAt, fromDay, to, at, day }. A coin's day begins at midnight in London: one sold on Friday is no part of Sunday.
 */
export const soldFrom = (piece, snap, todayIso) => {
  const coin = snap?.asset_class === 'crypto' && piece.at
  if (coin ? utcDay(piece.at) < utcDay(serverNow() / 1000) : piece.day < todayIso) return null
  const own = piece.from != null && (coin && piece.fromAt ? utcDay(piece.fromAt) >= utcDay(piece.at) : piece.fromDay >= todayIso)
  const from = own ? piece.from : knownCloseBefore(snap, todayIso)
  return from > 0 ? from : null
}

/** What an option that ended in this session did to it (broker/option_marks.py), null when nobody knows. Exercised or assigned it brought or took
 *  `shares` at its `strike`. They come and go at the stock's close before, as if held for long, and the way between the two is the option's. */
const madeByEnded = (mark, prices, todayIso) => {
  if (!mark?.ended || mark.day < todayIso) return null
  if (!mark.shares) return mark.made
  const was = knownCloseBefore(prices?.[mark.symbol], todayIso)
  return was > 0 ? mark.made + mark.shares * (was - mark.strike) : null
}

/**
 * What was sold (an account's `closedInSession`), without what its holdings do not know of yet. Accounts and holdings are two answers, and a holding
 * that a sale has changed carries `openedInSession` (broker/session_fills.py). Until it does, its row still says the whole day.
 * ⛔ (2027-01-02) For some seconds after a sale both counted: "+$2,200 today" where it was +$1,200.
 */
export const soldAndGone = (sold, positions) => (sold || []).filter((c) =>
  !(positions || []).some((p) => p?.source === 'broker' && p.symbol === c.symbol && !Array.isArray(p.openedInSession)))

/** The stocks whose prices "Today" needs: what is held, and the close before of what was sold or came and went through an option. And of every coin sold:
 *  only its row says that its day is London's. One bought and sold on a Saturday stood in "Today" until Monday night without it. */
export const symbolsOfToday = (positions, accounts, optionMarks) => [...new Set([
  ...(positions || []).map((p) => p?.symbol),
  ...(accounts || []).flatMap((a) => (a?.closedInSession || []).filter((c) => c.from == null || c.at * 1000 >= closeTime(c.fromDay) || isPairShaped(c.symbol)).map((c) => c.symbol)),
  ...Object.values(optionMarks || {}).map((m) => m?.ended && m.symbol),
].filter(Boolean))].sort()

/** Was this position bought in the session its row is about? Then its day starts at the fill. */
export const countsFromFill = (position, snap, todayIso) =>
  openedTodayFill(position, rowDay(snap, todayIso), snap?.asset_class === 'crypto')

/** The price the stock's own day starts at, whoever holds it and since when. */
export const closeBeforeFor = (position, snap, todayIso, preferBroker = false) => {
  // ⛔ (2027-01-01) The row of a stock without a trade yet is the session before, its `prev_close` the one before that. Every
  // morning from 4:00 to the first trade "Today" said yesterday's whole move once more, and called it "overnight".
  if (notTradedYet(snap, todayIso) && snap.day_close > 0) return snap.day_close
  if (preferBroker && Number.isFinite(position?.brokerPricePrev) && isPriorMark(position, todayIso)) {
    return position.brokerPricePrev
  }
  if (Number.isFinite(snap?.prev_close) && snap.prev_close > 0) return snap.prev_close
  if (Number.isFinite(snap?.price) && Number.isFinite(snap?.change_pct)) {
    const pc = snap.price / (1 + snap.change_pct / 100)
    return Number.isFinite(pc) ? pc : undefined
  }
  return undefined
}

/**
 * The percent that stands beside a holding's price: outside market hours, and under the broker's marks, from the same two prices as the dollars of its
 * day. ⛔ (2027-01-02) The feed's percent stays the session's, and a row could say "+1.00%" beside "-$30". Never from the fill: it is the stock's day.
 */
export const dayPctAt = (price, position, snap, sessionIso, preferBroker = false) => {
  const before = preferBroker || snap?.ext_session ? closeBeforeFor(position, snap, sessionIso, preferBroker) : null
  return Number.isFinite(price) && before > 0 ? ((price - before) / before) * 100 : dayPctFor(snap, sessionIso)
}

/** The same close, or null where nobody knows it: the feed then says 0 and no move (BRK-B at night), and a close worked out from "no move"
 *  would be the price itself. For shares still held that is a day of $0; what was sold would count from a price after its sale. */
export const knownCloseBefore = (snap, todayIso) =>
  (notTradedYet(snap, todayIso) && snap.day_close > 0) || snap?.prev_close > 0 || snap?.change_pct ? closeBeforeFor(null, snap, todayIso) : null

/**
 * Resolve collected per-component vintages into one verdict. Mirror of
 * `_finish_vintage` in the Python authority (broker/composition.py) — the two
 * lanes are held together by parity-fixtures.json.
 */
const finishVintage = (v, brokerSessions) => {
  const c = v.components
  const present = ['live', 'broker', 'cost'].filter((k) => c[k] > 0)
  v.basis = present.length === 1 ? present[0] : (present.length ? 'mixed' : null)
  if (!brokerSessions.length) return v
  const known = brokerSessions.filter(([, sess]) => sess != null)
  const distinct = new Set(known.map(([, sess]) => sess))
  if (known.length === brokerSessions.length && distinct.size === 1) {
    v.session = known[0][1]
    return v
  }
  // Reference = the NEWEST session anyone reports, ties broken by date so the
  // verdict is deterministic. A mark with NO session can never be certified as
  // sharing one, so when nothing is dated every component is named.
  let ref = null
  if (known.length) {
    const counts = new Map()
    for (const [, sess] of known) counts.set(sess, (counts.get(sess) || 0) + 1)
    for (const [sess, n] of counts) {
      if (ref == null || n > counts.get(ref) || (n === counts.get(ref) && sess > ref)) ref = sess
    }
  }
  v.session = null
  v.conflicts = brokerSessions
    .filter(([, sess]) => ref == null || sess !== ref)
    .map(([symbol, session]) => ({ symbol, session: session ?? null }))
  return v
}

/**
 * Live broker net-liquidation summary, computed the way Robinhood does — cash
 * plus the live market value of holdings — so it matches the broker's actual
 * number and reflects today's intraday move. This SUPERSEDES anchoring on the
 * broker-reported `brokerTotalEquity` (which SnapTrade serves stale / near
 * previous close for some brokers, hiding today's move).
 *
 *   marketValue = Σ_equity (currentPrice × signedShares) + Σ_option (brokerCurrentValue)
 *   netLiq      = brokerCash + marketValue
 *
 * "Today" per equity position is measured vs its reference price: the entry
 * (fill) price when the position was OPENED TODAY (Robinhood measures same-day
 * entries from your fill, starting ~$0 — not the overnight gap), otherwise the
 * previous close (`prev_close` from the live snapshot). Options contribute ~0 to
 * Today (no live option quote — broker mark only). Today % uses the
 * previous-close equity as the denominator (`today / (netLiq − today)`).
 *
 * What was sold in the session, and the options that ended in it, stand in no row any more. They are of the day all the same: the account brings
 * its sold shares (`closedInSession`), and `optionMarks` the ended options. ⛔ Until 2027-01-02 their gain or loss of that day was missing here
 * until the next morning, while the Portfolio widget had it.
 *
 * Prices missing for a position fall back to its `brokerPrice` for market value
 * (stable off-session), but only a real live tick contributes to Today.
 *
 * `preferBroker` (from preferBrokerMarks) inverts the equity mark preference
 * once the session is CLOSED and the broker's sync covers that close: the
 * broker's own marks then win, because they are what the member's broker app
 * is showing and our vendor's closes can only disagree with them. Options are
 * deliberately untouched — the live option mark already beats the sync-time
 * `brokerCurrentValue` (that is what option_marks.py exists for), and this
 * change does not revisit that ruling.
 *
 * @param {{brokerCash?: number, brokerBalanceSyncedAt?: string}} account
 * @param {Array<{symbol,shares,side?,brokerPrice?,entryPrice?,entryDate?}>} positions
 * @param {Array<{brokerCurrentValue?: number}>} optionStrategies
 * @param {Record<string,{price?:number, prev_close?:number}>} prices
 * @param {string} [todayIso]  the session the prices show, 'YYYY-MM-DD' (hooks/useShownSession.js): a position opened in it is measured from its fill
 * @param {Record<string,{currentValue?:number, prevCloseValue?:number}>} [optionMarks]
 * @param {boolean} [preferBroker]  value equities at the broker's own marks
 * @returns {{netLiq: number|null, marketValue: number, today: number, todayPct: number|null, optionsToday: number, optionsFrom: number}}
 *   `optionsToday`: the options' part of `today`. `optionsFrom`: when all of them were bought in this session, the first one's fill in epoch
 *   seconds (only its day known: that day's beginning), else 0; without options Infinity
 */
export const brokerLiveSummary = (account, positions, optionStrategies, prices, todayIso, optionMarks, preferBroker = false) => {
  let marketValue = 0
  let today = 0
  let optionsToday = 0, optionsFrom = Infinity
  // WHICH MOMENT each part came from — reported, never enforced. Mixing is
  // often correct; being unable to SEE the mix is what cost us this month.
  const vintage = { basis: null, session: null, conflicts: [],
                    components: { live: 0, broker: 0, cost: 0 } }
  const brokerSessions = []
  // MIRROR PURITY: a broker-linked account's hero mirrors THE BROKER — only
  // broker-sourced rows participate. A manual row added into a broker account
  // must not move a number labeled as the broker's (its cash knows nothing of
  // it — the exact vintage-mix class of 2026-08-26). The Python authority for
  // this composition is api/services/journal_two/broker/composition.py;
  // parity-fixtures.json holds the two lanes together.
  const brokerOnly = account?.balanceSource === 'broker'
  for (const p of positions || []) {
    if (brokerOnly && p?.source !== 'broker') continue
    if (!Number.isFinite(p?.shares)) continue
    const live = prices?.[p.symbol]?.price
    const px = currentPriceFor(p, prices, preferBroker)
    if (!Number.isFinite(px)) continue
    const signed = p.side === 'Short' ? -p.shares : p.shares
    marketValue += px * signed
    const usedBroker = preferBroker
      ? Number.isFinite(p?.brokerPrice)
      : !Number.isFinite(live)
    if (usedBroker) {
      vintage.components.broker += 1
      brokerSessions.push([p.symbol, p?.brokerPriceSession ?? null])
    } else {
      vintage.components.live += 1
    }
    // Today is measured on the SAME price the row was valued at — pairing a
    // broker-marked value with a live-marked move would make (netLiq − today)
    // a previous-close equity from neither vintage. Without a live tick and
    // without the broker preference there is no honest current side, so the
    // row contributes 0 to Today (a stale fallback must not book a move).
    if (Number.isFinite(live) || preferBroker) {
      // Reference price for Today: the entry (fill) if genuinely opened today
      // (placeholder-dated broker imports excluded — openedTodayFill), else the
      // previous close — the `prev_close` field when present AND > 0 (the feed
      // emits 0.0 for "missing", never a real close), otherwise derived from
      // `change_pct` (price / (1 + pct/100)). Mirrors positionTodayDollar.
      const ref = todayReferenceFor(p, prices?.[p.symbol], todayIso, preferBroker)
      if (Number.isFinite(ref)) today += signed * (px - ref)
    }
  }
  for (const s of optionStrategies || []) {
    if (brokerOnly && s?.source !== 'broker') continue
    // Live mark (Massive option aggs, useJ2OptionMarks) preferred; the
    // sync-time brokerCurrentValue is the fallback; a BROKER strategy with
    // neither (just filled — no mark stamped yet) values at its netEntry
    // (cost): its cash already left, so vanishing from net-liq would
    // understate the account by the whole premium. Values are SIGNED totals.
    const live = optionMarks?.[s?.id]
    const liveCur = live?.currentValue
    const bcv = s?.brokerCurrentValue
    let cur = Number.isFinite(liveCur) ? liveCur : bcv
    let kind = Number.isFinite(liveCur) ? 'live' : 'broker'
    if (!Number.isFinite(cur) && s?.source === 'broker') {
      cur = s?.netEntry
      kind = 'cost'   // neither a live nor a broker mark; never let it pose as one
    }
    if (Number.isFinite(cur)) { marketValue += cur; vintage.components[kind] += 1 }
    if (Number.isFinite(liveCur) && Number.isFinite(live?.prevCloseValue)) {
      // Today for options mirrors the equity rule: measured from the prior
      // session close, or from the entry (netEntry) for a strategy genuinely
      // opened today. entryEstimated (carried-in placeholder dates) comes
      // from the marks payload, which derives it from the external id.
      const opened = openedTodayFill(
        { entryDate: s?.entryDate, entryEstimated: live.entryEstimated === true },
        todayIso,
      )
      const base = opened && Number.isFinite(s?.netEntry) ? s.netEntry : live.prevCloseValue
      optionsToday += liveCur - base
      optionsFrom = Math.min(optionsFrom, (opened && Date.parse(s.entryDate) / 1000) || 0)
    }
    // Without a live mark, options contribute 0 to Today (sync mark only).
  }
  if (brokerOnly) {
    for (const c of soldAndGone(account.closedInSession, positions)) {
      const from = soldFrom(c, prices?.[c.symbol], todayIso)
      if (from != null) today += (c.side === 'Short' ? -c.shares : c.shares) * (c.to - from)
    }
    for (const mark of Object.values(optionMarks || {})) {
      const made = mark?.accountId === account.id ? madeByEnded(mark, prices, todayIso) : null
      if (made == null) continue
      optionsToday += made
      optionsFrom = Math.min(optionsFrom, mark.openedAt || 0)
    }
  }
  today += optionsToday
  const cash = effectiveBrokerCash(account)
  const netLiq = Number.isFinite(cash) ? cash + marketValue : null
  const prevCloseEquity = netLiq != null ? netLiq - today : null
  const todayPct =
    prevCloseEquity != null && prevCloseEquity !== 0 ? today / prevCloseEquity : null
  return { netLiq, marketValue, today, todayPct, optionsToday, optionsFrom,
           vintage: finishVintage(vintage, brokerSessions) }
}

/**
 * Robinhood-style extended-hours split for the account hero.
 *
 * Regular session / market closed (no `ext_session` in the feed) → null.
 * Pre-market → `{ session: 'pre_market' }` only: the whole move since the
 *   previous close IS the overnight move, so the caller just relabels its
 *   single change line "Overnight".
 * Post-market → the full split:
 *   regularDollar = Σ signed × (day_close − ref)   [Today, FROZEN at the 4pm close;
 *                    ref = fill if opened today, else prev_close / derived]
 *                    plus what the options made (`optionsToday`): they stop trading at the close
 *   extDollar     = Σ signed × (extPrice − day_close)   [After-Hours]
 *                    (bought after the bell: from its fill; sold after it: until its sale)
 *   Percents are vs net-liq at the close (cash + Σ signed×day_close + option marks).
 * Positions whose snapshot lacks day_close contribute to neither leg (they
 * still show in the blended live total elsewhere — this split only reports
 * what it can attribute honestly).
 *
 * @param {Array<{symbol,shares,side?,entryPrice?,entryDate?}>} positions
 * @param {Record<string,{price?,prev_close?,change_pct?,day_close?,ext_price?,ext_session?}>} prices
 * @param {{cash?: number, optionMarketValue?: number, optionsToday?: number, todayIso?: string, sold?: object[]}} [opts]  `sold`: the account's
 *   `closedInSession`
 * @returns {{session:string, regularDollar?:number, regularPct?:number|null,
 *            extDollar?:number, extPct?:number|null}|null}
 */
export const extendedSessionSplit = (positions, prices, opts = {}) => {
  const { cash = 0, optionMarketValue = 0, optionsToday = 0, todayIso, sold } = opts
  const gone = soldAndGone(sold, positions).map((c) => ({ ...c, snap: prices?.[c.symbol], start: soldFrom(c, prices?.[c.symbol], todayIso) })).filter((c) => c.start != null)
  // What has traded says which session it is. ⛔ (2027-01-01) Never simply the first row: on a page left open overnight a stock without
  // a trade yet still carries last evening's price (hooks/livePriceStore.js), and at 8:00 the account said "today $0, after hours +$16".
  const traded = [...(positions || []).map((p) => prices?.[p?.symbol]), ...gone.map((c) => c.snap)].filter((r) => r && r.asset_class !== 'crypto' && !notTradedYet(r, todayIso))
  const says = (s) => traded.some((r) => r.market_closed !== true && (r.market_session ?? r.ext_session) === s)
  if (says('pre_market')) return { session: 'pre_market' }
  // (A row of the last session has no evening either, as in `priceNow`. On a page left open from Friday it carries Friday's, and at the weekend "after
  // hours +$150" stood beside a value without it.)
  if (says('regular') || !traded.some((r) => r.ext_session === 'post_market' && r.market_closed !== true)) return null
  const bell = (closeTime(todayIso)?.getTime() ?? Infinity) / 1000
  if (!positions?.length && !gone.some((c) => c.at >= bell)) return null      // all sold by day: it has no evening
  const session = 'post_market'

  // ⛔ (2027-01-01) Without the options, an account that had made $370 by 15:59 said $70 from 16:01 on.
  let regularDollar = optionsToday
  let extDollar = 0
  let closeValue = 0
  for (const p of positions || []) {
    if (!Number.isFinite(p?.shares)) continue
    const snap = prices?.[p.symbol]
    if (!Number.isFinite(snap?.day_close)) continue
    const ext = priceNow(snap)
    // Same grammar as everywhere else. `preferBroker` is FALSE by construction
    // here: BrokerAccountHero refuses this split entirely when it is composing
    // from broker marks (the legs come from day_close/ext_price, our vendor's),
    // so this path only ever runs in the live-vendor regime.
    for (const part of partsOfToday(p, snap, todayIso)) {
      // ⛔ (2027-01-01) Bought after the bell it has only the evening, from its fill on: 100 shares bought at $110 after a close at $100 said "today
      // -$1,000, after hours +$1,200".
      const dayClose = part.price !== null && part.at >= bell ? part.price : snap.day_close
      const signed = p.side === 'Short' ? -part.shares : part.shares
      closeValue += signed * dayClose
      const ref = part.price === null ? closeBeforeFor(p, snap, todayIso) : part.price
      if (Number.isFinite(ref)) regularDollar += signed * (dayClose - ref)
      if (Number.isFinite(ext)) extDollar += signed * (ext - dayClose)
    }
  }
  for (const c of gone) {
    const signed = c.side === 'Short' ? -c.shares : c.shares
    // Sold after the bell it was there at the close: its day ends at that close, and the evening is from there to its sale.
    // ⛔ (2027-01-02) Not so a coin. It has no close at the bell, its row's `day_close` is its price of now, and "today" went on with it after its sale.
    const late = c.at >= bell && c.snap?.asset_class !== 'crypto', here = c.from === c.start && c.fromAt >= bell ? c.start : late ? c.snap?.day_close : c.to
    const atBell = Number.isFinite(here) ? here : c.to
    closeValue += signed * (atBell - c.to)      // what it brought is in the cash by now
    regularDollar += signed * (atBell - c.start)
    extDollar += signed * (c.to - atBell)
  }
  const netLiqAtClose = cash + closeValue + optionMarketValue
  const prevCloseEquity = netLiqAtClose - regularDollar
  return {
    session,
    regularDollar,
    regularPct: prevCloseEquity ? regularDollar / prevCloseEquity : null,
    extDollar,
    extPct: netLiqAtClose ? extDollar / netLiqAtClose : null,
  }
}

// ───────────────────────────────────────────────────────────────────────────
// §14.5 Trade-level
// ───────────────────────────────────────────────────────────────────────────

/** @param {Trade} t */
export const tradePnlDollar = (t) =>
  t.side === 'Long'
    ? (t.exitPrice - t.entryPrice) * t.shares
    : (t.entryPrice - t.exitPrice) * t.shares

/** @param {Trade} t */
export const tradePnlPercent = (t) =>
  t.side === 'Long'
    ? safeDivide(t.exitPrice - t.entryPrice, t.entryPrice)
    : safeDivide(t.entryPrice - t.exitPrice, t.entryPrice)

/**
 * R-multiple = reward / risk, using the ORIGINAL stop.
 * Returns null when there was no stop (`isStop`): nothing was risked by it, so there is nothing to compare with.
 * @param {Trade} t
 */
export const tradeRMultiple = (t) => {
  if (!isStop(t.originalStop, t.entryPrice)) return null
  return t.side === 'Long'
    ? safeDivide(t.exitPrice - t.entryPrice, t.entryPrice - t.originalStop)
    : safeDivide(t.entryPrice - t.exitPrice, t.originalStop - t.entryPrice)
}

/**
 * Calendar days between entry and exit, floored, clamped to ≥ 0.
 * Uses UTC ISO dates — no timezone drift per §14.5 edge case #10.
 * Python (api/services/journal_two/calculations.py:hold_days) is the
 * authority and clamps a negative span (exit before entry) to 0; the
 * clamp here keeps the JS mirror in exact parity (see parity.test.js).
 * @param {string} entryDate
 * @param {string} exitDate
 */
export const holdDays = (entryDate, exitDate) => {
  const ms = new Date(exitDate).getTime() - new Date(entryDate).getTime()
  return Math.max(0, Math.floor(ms / 86400000))
}

/**
 * Classify a trade as Win / Loss / BE using the live BE range.
 * BE at P&L exactly 0 counts as BE (inclusive of zero) — §14.5 edge #12.
 *
 * @param {Trade} t
 * @param {PortfolioSettings} settings
 */
export const tradeResult = (t, settings) => {
  const pnl = tradePnlDollar(t)
  if (!settings.breakevenRange.enabled) {
    if (pnl > 0) return 'Win'
    if (pnl < 0) return 'Loss'
    return 'BE'
  }
  const threshold =
    settings.breakevenRange.unit === '$'
      ? settings.breakevenRange.value
      : Math.abs((t.entryPrice * t.shares * settings.breakevenRange.value) / 100)
  if (Math.abs(pnl) <= threshold) return 'BE'
  return pnl > 0 ? 'Win' : 'Loss'
}

// ───────────────────────────────────────────────────────────────────────────
// §14.6 Journal summary stats
// ───────────────────────────────────────────────────────────────────────────

/**
 * Walk trades in chronological order and return the summary stat block.
 * `trades` MUST be pre-sorted by entryDate (or exitDate — pick one, be
 * consistent). BE excluded from winRate, avgWin, avgLoss. Max consecutive
 * Win/Loss streaks skip BE trades (they don't reset the run).
 *
 * @param {Trade[]} trades
 */
export const summaryStats = (trades) => {
  const wins = trades.filter((t) => t.result === 'Win')
  const losses = trades.filter((t) => t.result === 'Loss')
  const bes = trades.filter((t) => t.result === 'BE')

  const totalPnl = trades.reduce((s, t) => s + t.pnlDollar, 0)
  const mean = (arr, sel) =>
    arr.length === 0 ? null : arr.reduce((s, x) => s + sel(x), 0) / arr.length
  // Of an option that a broker only listed nobody knows since when it was held: it was averaged in as 0 days (until 2026-12-30).
  const held = trades.filter((t) => Number.isFinite(t.holdDays))

  const winSum = wins.reduce((s, t) => s + t.pnlDollar, 0)
  const lossSum = losses.reduce((s, t) => s + t.pnlDollar, 0)

  // Profit factor: 0 losses with wins > 0 → ∞; no wins → 0
  let profitFactor
  if (Math.abs(lossSum) < EPSILON) {
    profitFactor = wins.length > 0 ? Infinity : 0
  } else {
    profitFactor = Math.abs(winSum) / Math.abs(lossSum)
  }

  // Max consecutive win/loss — BE trades are skipped (do not break a run).
  // §14.6: "BE trades DO NOT break a Win/Loss streak — they're skipped
  // when scanning for consecutive runs."
  let maxConsecWins = 0
  let maxConsecLosses = 0
  let runWins = 0
  let runLosses = 0
  for (const t of trades) {
    if (t.result === 'Win') {
      runWins += 1
      runLosses = 0
      if (runWins > maxConsecWins) maxConsecWins = runWins
    } else if (t.result === 'Loss') {
      runLosses += 1
      runWins = 0
      if (runLosses > maxConsecLosses) maxConsecLosses = runLosses
    }
    // BE: leave both runs untouched — neither extends nor resets.
  }

  return {
    totalTrades: trades.length,
    wins: wins.length,
    losses: losses.length,
    bes: bes.length,
    winRate: safeDivide(wins.length * 100, wins.length + losses.length),
    avgWinPercent: mean(wins, (t) => t.pnlPercent),
    avgLossPercent: mean(losses, (t) => t.pnlPercent),
    avgPnlPerTrade: mean(trades, (t) => t.pnlDollar),
    profitFactor,
    totalPnl,
    largestWin: trades.length === 0 ? 0 : Math.max(...trades.map((t) => t.pnlDollar)),
    largestLoss: trades.length === 0 ? 0 : Math.min(...trades.map((t) => t.pnlDollar)),
    avgHold: mean(held, (t) => t.holdDays),
    holdCount: held.length,
    maxConsecWins,
    maxConsecLosses,
  }
}

/**
 * One honest line saying WHICH MOMENT the hero's number is from.
 *
 * The owner's words on 2026-08-29 were "no matter what it is unreliable" — about
 * a $19.96 gap they could not account for. The gap was real and is now 2c, but
 * the lesson outlives it: a difference you cannot explain reads as broken, and
 * the same difference, labelled, reads as precise. The data to label it always
 * existed; nothing surfaced it.
 *
 * Returns null when there is nothing worth saying (an all-live book already
 * says LIVE) — a label on every screen is noise, and noise is what gets
 * ignored on the day it matters.
 */
export const vintageLabel = (vintage) => {
  if (!vintage || !vintage.basis) return null
  const { basis, session, components } = vintage
  const total = components.live + components.broker + components.cost
  if (basis === 'live') return null
  if (basis === 'cost') return 'At cost — no marks yet'
  if (basis === 'broker') {
    return session ? `As of ${sessionLabel(sessionOf(session))} close` : "At your broker's last marks"
  }
  const bits = []
  if (components.broker) {
    bits.push(`${components.broker} of ${total} at your broker's ${
      session ? `${sessionLabel(sessionOf(session))} close` : 'last marks'}`)
  }
  if (components.cost) bits.push(`${components.cost} at cost`)
  return bits.length ? bits.join(' · ') : null
}

/**
 * 'YYYY-MM-DD' → 'Fri Aug 28'.
 *
 * ⛔ Built from the date PARTS at local noon, never `new Date(iso)`. Parsing a
 * bare date as UTC midnight and rendering it locally slips it a day for anyone
 * west of Greenwich — this repo has paid for that exact bug four separate times
 * (the calendar, the replay marker, the option excursion window, the trading-day
 * spine). Noon cannot cross a day boundary under any offset.
 */
export const sessionLabel = (session) => {
  const parts = String(session || '').split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return String(session || '')
  const [y, m, d] = parts
  const dt = new Date(y, m - 1, d, 12)
  // Built from fixed names rather than toLocaleDateString: the label is product
  // copy, and a rail whose expected string depends on the test runner's locale
  // fails for the wrong reason.
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
              'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${WD[dt.getDay()]} ${MO[dt.getMonth()]} ${dt.getDate()}`
}
