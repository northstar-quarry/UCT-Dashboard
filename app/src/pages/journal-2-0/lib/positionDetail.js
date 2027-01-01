/**
 * Per-stock detail page models (Phase 3 of the RH Journal initiative).
 * Pure functions — no React, no fetch. RH semantics per the design spec:
 *   Your position = Shares · Market value · Average cost · Portfolio
 *   diversity · Today's return · Total return; the Stats list is CLOSED;
 *   analyst buckets: Buy = strongBuy+buy, Sell = sell+strongSell.
 */
import { formatCompact } from '../../../lib/presentation/presentationPrimitives'
import { currentPriceFor, todayReferenceFor, positionPnlDollar, money } from '../../../lib/journal-2-0'

const fin = (v) => (Number.isFinite(v) ? v : null)
const DASH = '—'

// TERM-066: the ladder this grammar already had, passed to the one formatter.
const VOLUME_TIERS = Object.freeze([
  Object.freeze({ at: 1e9, suffix: 'B', decimals: 2 }),
  Object.freeze({ at: 1e6, suffix: 'M', decimals: 2 }),
  Object.freeze({ at: 1e3, suffix: 'K', decimals: 2 }),
])
/** Volume display: 950 · 12.50K · 2.00M · 3.10B. Null → —. */
export function fmtVolume(v) {
  if (!Number.isFinite(v)) return DASH
  const abs = Math.abs(v)
  if (abs >= 1e3) return formatCompact(v, { tiers: VOLUME_TIERS })
  return String(Math.round(v))
}

/**
 * The six RH "Your position" figures for an open J2 equity position.
 * Today's return uses the Phase-2 reference rule: fill price for same-day
 * entries, else prev close (derived from change_pct when the feed lacks it).
 * Of a position bought in several goes (`lots`) each lot by itself: with the
 * earliest date for all, ten shares bought today counted from yesterday's
 * close, and this page said +$140 where the list said +$70 and +$20.
 */
export function yourPositionModel(position, snap, netLiq, todayIso, preferBroker = false) {
  if (!position) return null
  const prices = snap ? { [position.symbol]: snap } : {}
  const price = fin(currentPriceFor(position, prices, preferBroker))
  const signed = (position.side === 'Short' ? -1 : 1) * (position.shares || 0)
  // ONE grammar with brokerLiveSummary + buildEquityRows. Note this now uses
  // openedTodayFill, so a broker import's PLACEHOLDER entry date no longer
  // reads as a same-day fill here (it never should have).
  const lots = (position.lots || [position]).map((lot) => ({ shares: lot.shares || 0, ref: fin(todayReferenceFor(lot, snap, todayIso, preferBroker)) }))
  const livePrice = fin(snap?.price)
  // Today rides the SAME price the row was valued at (see brokerLiveSummary).
  const priced = livePrice != null || preferBroker
  const known = priced && price != null && lots.every((lot) => lot.ref != null)
  const todayDollar = known ? lots.reduce((sum, lot) => sum + Math.sign(signed) * lot.shares * (price - lot.ref), 0) : null
  const before = known ? lots.reduce((sum, lot) => sum + lot.shares * lot.ref, 0) : null      // what they were worth when their day began
  const marketValue = price == null ? null : Math.abs(position.shares || 0) * price
  const totalReturnDollar = price == null ? null : positionPnlDollar(position, price)
  const basis = (position.entryPrice || 0) * (position.shares || 0)
  return {
    shares: position.shares,
    side: position.side,
    marketValue,
    avgCost: fin(position.entryPrice),
    diversityPct: marketValue != null && Number.isFinite(netLiq) && netLiq
      ? marketValue / netLiq
      : null,
    todayDollar,
    todayPct: before ? todayDollar / before : null,
    totalReturnDollar,
    totalReturnPct: totalReturnDollar != null && basis ? totalReturnDollar / basis : null,
  }
}

/** The day of a daily bar: a date, or a moment in epoch seconds. */
const dayOfBar = (t) => (typeof t === 'number' ? new Date(t * 1000).toISOString() : String(t ?? '')).slice(0, 10)

/**
 * The CLOSED RH stats list, in RH order. `metrics` = research-snapshot
 * metrics; `dailyBars` = /api/bars tf=D (today = the bar of `session`, the
 * session the prices show; avg volume = mean over the window). Missing
 * values render as em-dashes: before the first bar of a day its high and
 * low are not yesterday's.
 */
export function statsModel(metrics = {}, dailyBars = [], session = null) {
  const bars = (dailyBars || []).filter((b) => b && Number.isFinite(b.v))
  const last = bars.length ? bars[bars.length - 1] : null
  const today = last && (!session || dayOfBar(last.t) >= session) ? last : null
  const avgVol = bars.length
    ? bars.reduce((s, b) => s + b.v, 0) / bars.length
    : null
  const m = metrics || {}
  const $ = (v) => (Number.isFinite(v) ? money(v) : DASH)
  const num = (v, suffix = '') => (Number.isFinite(v) ? `${v}${suffix}` : DASH)
  return [
    { label: 'Market cap', value: m.market_cap || DASH },
    { label: 'P/E ratio', value: num(m.pe_forward ?? m.pe_trailing) },
    { label: 'Div yield', value: num(m.div_yield_pct, '%') },
    { label: 'Average volume', value: fmtVolume(avgVol) },
    { label: 'High today', value: $(today?.h) },
    { label: 'Low today', value: $(today?.l) },
    { label: 'Open', value: $(today?.o) },
    { label: 'Volume', value: fmtVolume(today?.v) },
    { label: '52wk high', value: $(m.week52_high) },
    { label: '52wk low', value: $(m.week52_low) },
  ]
}

/** RH analyst distribution from /api/earnings/analyst-grades consensus. */
export function analystModel(grades) {
  const c = grades?.consensus
  const total = c?.total
  if (!c || !Number.isFinite(total) || total <= 0) return null
  const buy = (c.strongBuy || 0) + (c.buy || 0)
  const sell = (c.sell || 0) + (c.strongSell || 0)
  return {
    total,
    buyPct: buy / total,
    holdPct: (c.hold || 0) / total,
    sellPct: sell / total,
    label: c.label || null,
  }
}
