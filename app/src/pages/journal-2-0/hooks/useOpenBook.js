// What is open right now and what it adds up to: the Open positions page, the board's open book and its summary
// strip all read this one hook, so the same number cannot differ between two of them.
import { useCallback, useMemo } from 'react'
import useJ2Positions from './useJ2Positions'
import useJ2OptionStrategies from './useJ2OptionStrategies'
import useJ2OptionMarks from './useJ2OptionMarks'
import useJ2SelectedAccount from './useJ2SelectedAccount'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import useBrokerMarkPreference from '../../../hooks/useBrokerMarkPreference'
import useAccountSize from './useAccountSize'
import useTradingMode from './useTradingMode'
import { currentPriceFor, portfolioAggregates, symbolsOfToday } from '../../../lib/journal-2-0'
import { useBoardScope } from '../lib/boardScope'
import { narrowBook, optionToRow } from '../lib/openBook'
import { keepShown, leftOutWords } from '../lib/tradingMode'

export default function useOpenBook(settings) {
  const { positions: held, isLoading, error, failed, refresh: refreshPositions } = useJ2Positions()
  const { strategies: written, isLoading: optionsLoading, error: optionsError, failed: optionsFailed, refresh: refreshOptions } = useJ2OptionStrategies({ status: 'open' })
  const { account, accounts } = useJ2SelectedAccount()
  // On a board: its side, setup and symbol. Positions carry no mistake or feeling, and "now" has no date range.
  const scope = useBoardScope()?.scope || null
  // And of what the member trades (Account settings): with options alone chosen, the figures counted shares that no row showed.
  const { mode, showsShare, showsOption } = useTradingMode(settings)
  const ofShares = useMemo(() => keepShown(held, showsShare), [held, showsShare])
  const ofOptions = useMemo(() => keepShown(written, showsOption), [written, showsOption])
  const { positions, strategies: optionStrategies } = useMemo(() => narrowBook(ofShares, ofOptions, scope), [ofShares, ofOptions, scope])

  // Live-ish option marks (between-syncs freshness for net-liq/Today/rows).
  // Asked for while any is held: the account's value rests on all of them, whatever the filter shows. And on the day one ended.
  const { marks: optionMarks } = useJ2OptionMarks({ enabled: written.length > 0 || account?.optionsClosedInSession > 0 })
  // What was sold today needs its close before.
  const symbols = useMemo(() => symbolsOfToday(held, [account], optionMarks), [held, account, optionMarks])
  const { prices, isStreaming } = useRealtimePrices(symbols)
  const { size: accountSize, isDefault: defaultSize } = useAccountSize(settings)

  // Option strategies as position-table rows.
  const optionRows = useMemo(() => optionStrategies.map((s) => optionToRow(s, optionMarks)), [optionStrategies, optionMarks])
  // Current price per position: live tick when present, else the broker's
  // last-synced mark — so broker rows keep a real price + P&L (and the Value/
  // Unrealized stats + reconciled hero stay correct) after hours when the live
  // feed is quiet. Built over positions (not the live feed) so a position with
  // no live entry at all still resolves its broker mark.
  // Once the session is CLOSED and the balance sync covers that close, the
  // broker's own marks win over our live feed — they are what the member's
  // broker app is showing, and a second vendor's closes can only disagree.
  // The hero and every row below it must share this one flag.
  const preferBrokerMarks = useBrokerMarkPreference(account, { accounts, positions: held })
  // ⛔ (2027-01-02) The price of a row, never of its stock: with all accounts together the same stock can stand at its broker's price in one and at
  // our feed's in another. By its name, both had the price of the last one, and the figures over the list were not the sum of its rows.
  const priceOf = useCallback((p) => currentPriceFor(p, prices, preferBrokerMarks), [prices, preferBrokerMarks])

  // Without a price for any of them, what the book is worth and has made is not known. An account of options alone whose contracts have no
  // mark yet read "Invested $0 0%, Unrealized $0" over rows of dashes (2026-12-28).
  const unpricedOptions = optionRows.filter((r) => r.optMarketValue == null).length
  const noPrices = positions.length + optionRows.length > 0 && unpricedOptions === optionRows.length && positions.every((p) => priceOf(p) == null)
  const aggregates = useMemo(() => {
    const base = portfolioAggregates(positions, priceOf, accountSize)
    if (optionRows.length === 0) return base
    // Fold options into Value / Unrealized / count (Risk/Heat: options add none).
    const optValue = optionRows.reduce((s, r) => s + (r.optMarketValue || 0), 0)
    const optPnl = optionRows.reduce((s, r) => s + (r.optPnlDollar || 0), 0)
    const value = (base.value || 0) + optValue
    const unrealized = (base.unrealized || 0) + optPnl
    return {
      ...base,
      count: (base.count || 0) + optionRows.length,
      unpriced: base.unpriced + unpricedOptions,
      value,
      unrealized,
      invested: accountSize ? value / accountSize : base.invested,
    }
  }, [positions, optionRows, unpricedOptions, priceOf, accountSize])

  // `held` / `heldOptions`: the whole book whatever the bar says. The account's value is cash plus ALL of it.
  // `leftOut`: what to say of a book that is empty only because its account shows one kind, or null.
  // `waiting`: shares and options are two answers, and a count of the first one alone ("2 positions", then "4") is wrong.
  return {
    held, heldOptions: written, inBook: ofShares.length + ofOptions.length, leftOut: ofShares.length + ofOptions.length ? null : leftOutWords({ shares: held.length, options: written.length }, 'position', mode),
    positions, optionStrategies, optionRows, optionMarks, prices, isStreaming, preferBrokerMarks, noPrices, aggregates, accountSize, defaultSize,
    waiting: isLoading || optionsLoading, error, failed, optionsError, optionsFailed, refreshPositions, refreshOptions,
  }
}
