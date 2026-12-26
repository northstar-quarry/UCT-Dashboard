// What is open right now and what it adds up to: the Open positions page, the board's open book and its summary
// strip all read this one hook, so the same number cannot differ between two of them.
import { useMemo } from 'react'
import useJ2Positions from './useJ2Positions'
import useJ2OptionStrategies from './useJ2OptionStrategies'
import useJ2OptionMarks from './useJ2OptionMarks'
import useJ2SelectedAccount from './useJ2SelectedAccount'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import useBrokerMarkPreference from '../../../hooks/useBrokerMarkPreference'
import { resolvedAccountSize } from '../../../lib/accountSize'
import { currentPriceFor, portfolioAggregates } from '../../../lib/journal-2-0'
import { useBoardScope } from '../lib/boardScope'
import { narrowBook, optionToRow } from '../lib/openBook'

export default function useOpenBook(settings) {
  const { positions: held, isLoading, error, failed, refresh: refreshPositions } = useJ2Positions()
  const { strategies: written, isLoading: optionsLoading, error: optionsError, failed: optionsFailed, refresh: refreshOptions } = useJ2OptionStrategies({ status: 'open' })
  const { account } = useJ2SelectedAccount()
  // On a board: its side, setup and symbol. Positions carry no mistake or feeling, and "now" has no date range.
  const scope = useBoardScope()?.scope || null
  const { positions, strategies: optionStrategies } = useMemo(() => narrowBook(held, written, scope), [held, written, scope])

  const symbols = useMemo(() => held.map((p) => p.symbol), [held])
  const { prices, isStreaming } = useRealtimePrices(symbols)
  // Live-ish option marks (between-syncs freshness for net-liq/Today/rows).
  const { marks: optionMarks } = useJ2OptionMarks({ enabled: optionStrategies.length > 0 })
  const accountSize = resolvedAccountSize(settings)   // the server's answer, never a re-derived one
  const showOptions = (settings?.tradingMode ?? 'both') !== 'shares'

  // Option strategies as position-table rows.
  const optionRows = useMemo(
    () => (showOptions ? optionStrategies.map((s) => optionToRow(s, optionMarks)) : []),
    [showOptions, optionStrategies, optionMarks],
  )
  // Current price per position: live tick when present, else the broker's
  // last-synced mark — so broker rows keep a real price + P&L (and the Value/
  // Unrealized stats + reconciled hero stay correct) after hours when the live
  // feed is quiet. Built over positions (not the live feed) so a position with
  // no live entry at all still resolves its broker mark.
  // Once the session is CLOSED and the balance sync covers that close, the
  // broker's own marks win over our live feed — they are what the member's
  // broker app is showing, and a second vendor's closes can only disagree.
  // The hero and every row below it must share this one flag.
  const preferBrokerMarks = useBrokerMarkPreference(account)
  const priceMap = useMemo(() => {
    const m = {}
    for (const p of positions) m[p.symbol] = currentPriceFor(p, prices, preferBrokerMarks)
    return m
  }, [positions, prices, preferBrokerMarks])

  const noPrices = positions.length > 0 && optionRows.length === 0 && positions.every((p) => priceMap[p.symbol] == null)
  const aggregates = useMemo(() => {
    const base = portfolioAggregates(positions, priceMap, accountSize)
    if (optionRows.length === 0) return base
    // Fold options into Value / Unrealized / count (Risk/Heat: options add none).
    const optValue = optionRows.reduce((s, r) => s + (r.optMarketValue || 0), 0)
    const optPnl = optionRows.reduce((s, r) => s + (r.optPnlDollar || 0), 0)
    const value = (base.value || 0) + optValue
    const unrealized = (base.unrealized || 0) + optPnl
    return {
      ...base,
      count: (base.count || 0) + optionRows.length,
      value,
      unrealized,
      invested: accountSize ? value / accountSize : base.invested,
    }
  }, [positions, optionRows, priceMap, accountSize])

  // `held` / `heldOptions`: the whole book whatever the bar says. The account's value is cash plus ALL of it.
  return {
    held, heldOptions: written, positions, optionStrategies, optionRows, optionMarks, prices, isStreaming, preferBrokerMarks, priceMap, noPrices, aggregates, accountSize,
    isLoading, optionsLoading, error, failed, optionsError, optionsFailed, refreshPositions, refreshOptions,
  }
}
