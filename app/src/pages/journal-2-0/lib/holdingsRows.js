/**
 * Robinhood-style holdings list row models (Phase 2).
 * Pure functions — no React, no fetch. Semantics per the RH spec:
 *   today$ = signedShares × (price − ref). The ref rule lives in ONE place —
 *   calculations.js :: todayReferenceFor (same-day fill → the broker's
 *   prior-session mark under broker marks → the feed's previous close).
 */
import { closeBeforeFor, currentPriceFor, dayPctFor, todayReferenceFor, positionPnlDollar } from '../../../lib/journal-2-0'

const fin = (v) => (Number.isFinite(v) ? v : null)

// `preferBroker` must be the SAME flag the hero composed with (brokerLiveSummary):
// if the rows priced off our live feed while the hero priced off the broker's
// marks, the visible rows would stop summing to the number above them.
export function buildEquityRows(positions, prices, todayIso, preferBroker = false) {
  return (positions || []).map((p) => {
    const snap = prices?.[p.symbol]
    const price = fin(currentPriceFor(p, prices, preferBroker))
    const signed = (p.side === 'Short' ? -1 : 1) * (p.shares || 0)
    // ONE grammar with brokerLiveSummary + yourPositionModel: same-day fill →
    // the broker's prior-session mark (under broker marks) → the feed's close.
    const ref = fin(todayReferenceFor(p, snap, todayIso, preferBroker))
    const before = fin(closeBeforeFor(p, snap, todayIso, preferBroker))
    const livePrice = fin(snap?.price)
    const priced = livePrice != null || preferBroker
    const todayDollar = priced && price != null && ref != null ? signed * (price - ref) : null
    const totalReturnDollar = price == null ? null : positionPnlDollar(p, price)
    const basis = (p.entryPrice || 0) * (p.shares || 0)
    return {
      kind: 'equity',
      key: `e-${p.id}`,
      symbol: p.symbol,
      side: p.side,
      shares: p.shares,
      price,
      // Under broker marks the feed's own change_pct describes a DIFFERENT
      // price than the one shown — derive it from the pair actually rendered.
      // ⛔ From the close before, never from the fill: it stands beside the
      // stock's price and is the stock's day, not what the member made.
      changePct: preferBroker && price != null && before
        ? ((price - before) / before) * 100
        : fin(dayPctFor(snap, todayIso)),
      todayDollar,
      marketValue: price == null ? null : Math.abs(p.shares || 0) * price,
      totalReturnDollar,
      totalReturnPct: totalReturnDollar != null && basis ? totalReturnDollar / basis : null,
      sparkKey: p.symbol,
    }
  })
}

export const SORT_OPTIONS = [
  { key: 'symbol', label: 'Symbol' },
  { key: 'price', label: 'Price' },
  { key: 'changePct', label: 'Today %' },
  { key: 'marketValue', label: 'Value' },
  { key: 'todayDollar', label: 'Today $' },
  { key: 'totalReturnDollar', label: 'P&L' },
]

export function sortRows(rows, key, dir) {
  const mult = dir === 'desc' ? -1 : 1
  return [...(rows || [])].sort((a, b) => {
    const av = a?.[key]
    const bv = b?.[key]
    const aNull = av == null
    const bNull = bv == null
    if (aNull && bNull) return 0
    if (aNull) return 1                       // nulls sink last, both directions
    if (bNull) return -1
    if (typeof av === 'string') return mult * av.localeCompare(bv)
    return mult * (av - bv)
  })
}
