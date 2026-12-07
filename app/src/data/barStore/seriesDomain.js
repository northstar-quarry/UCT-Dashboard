// app/src/data/barStore/seriesDomain.js — MAY THIS SERIES' VALUES BE ZERO OR NEGATIVE? The one owner (2026-12-07).
//
// ⛔⛔ (owner: NYAD never went below zero; TC2000's does) A price is positive, so the live-bar rules
// (`lib/liveBarMerge.js`) read zero-or-below as "no value / bad print". A breadth series (net advancers) or a market
// indicator (McClellan) is SIGNED, and the same rule dropped every bar of it with a value below zero. The answer comes
// from the series' IDENTITY in the two registries, never from its values: a stock that prints a zero is still a stock.
//
// ⚠️ Before the registries land this answers false (a security), the safe reading for a price. The STORED history does
// not wait on it: `reducer.toBar` takes any finite server row (the server drops a non-positive price for a security,
// `bars_fetch._fmt_sqlite_bars`), so only the live-merge rules read this, and a chart has its registry by the time it
// streams.
import { symbolFamily } from '../../hooks/useBreadthSymbols'
import { isMarketIndicator } from '../../hooks/marketIndicatorRegistry'

/** True when `sym` is a breadth or market-indicator series: its values may be zero or negative. */
export function seriesIsSigned(sym) {
  if (!sym) return false
  return symbolFamily(sym) === 'breadth' || isMarketIndicator(sym)
}
