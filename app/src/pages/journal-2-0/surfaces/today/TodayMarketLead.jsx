/**
 * Today — market-hours lead (live positions + day P&L).
 *
 * For a BROKER-synced account this is the flagship: the Robinhood-style
 * BrokerAccountHero (live net-liq + equity curve + day P&L), assembled from the
 * same recipe OpenPositionsTab uses (useRealtimePrices over the position
 * symbols → portfolioAggregates + brokerLiveSummary + optionMarketValue). For a
 * MANUAL account the hero can't render (it self-returns null), so we fall back
 * to TodayNoSync (day P&L + positions list + quick-entry).
 *
 * Props:
 *   account    the selected account object (concrete, non-null here)
 *   settings   from the Outlet context (accountSize feeds the aggregates)
 *   overview   coach overview payload (manual fallback day P&L)
 *   onLogTrade / onLogPosition  add-flow openers (manual fallback)
 */
import { useMemo } from 'react'
import useJ2Positions from '../../hooks/useJ2Positions'
import useJ2OptionStrategies from '../../hooks/useJ2OptionStrategies'
import useJ2OptionMarks from '../../hooks/useJ2OptionMarks'
import useRealtimePrices from '../../../../hooks/useRealtimePrices'
import useBrokerMarkPreference from '../../../../hooks/useBrokerMarkPreference'
import useShownSession from '../../../../hooks/useShownSession'
import BrokerAccountHero from '../../components/BrokerAccountHero'
import SyncFreshnessChip from '../../components/SyncFreshnessChip'
import {
  portfolioAggregates,
  brokerLiveSummary,
  currentPriceFor,
  symbolsOfToday,
} from '../../../../lib/journal-2-0'
import TodayNoSync from './TodayNoSync'
import { resolvedAccountSize } from '../../../../lib/accountSize'
import DefaultSizeMarker from '../../../../components/account/DefaultSizeMarker'

export default function TodayMarketLead({
  account, settings, overview, onLogTrade, onLogPosition,
}) {
  const { positions, isLoading: sharesLoading } = useJ2Positions()
  const { strategies: optionStrategies, isLoading: optionsLoading } = useJ2OptionStrategies({ status: 'open' })
  const { marks: optionMarks } = useJ2OptionMarks({ enabled: optionStrategies.length > 0 || account?.optionsClosedInSession > 0 })

  const symbols = useMemo(() => symbolsOfToday(positions, [account], optionMarks), [positions, account, optionMarks])
  const { prices, isStreaming } = useRealtimePrices(symbols)

  const accountSize = resolvedAccountSize(settings)   // the server's answer, never a re-derived one
  const isBroker = account?.balanceSource === 'broker'
  // Closed session + a sync covering that close ⇒ the broker's marks win.
  const preferBrokerMarks = useBrokerMarkPreference(account, { positions })

  // Current price per position: live tick if present, else the broker's last
  // synced mark — mirrors OpenPositionsTab so after-hours numbers stay real.
  const priceMap = useMemo(() => {
    const m = {}
    for (const p of positions) m[p.symbol] = currentPriceFor(p, prices, preferBrokerMarks)
    return m
  }, [positions, prices, preferBrokerMarks])

  const aggregates = useMemo(
    () => portfolioAggregates(positions, priceMap, accountSize),
    [positions, priceMap, accountSize],
  )

  const etToday = useShownSession()
  // Until the holdings are there, the cash alone is not what the account is worth (hooks/useAccountHeadline.js).
  const waiting = sharesLoading || optionsLoading
  const liveSummary = useMemo(
    () => (waiting ? null : brokerLiveSummary(account, positions, optionStrategies, prices, etToday,
                                              optionMarks, preferBrokerMarks)),
    [waiting, account, positions, optionStrategies, prices, etToday,
     optionMarks, preferBrokerMarks],
  )
  const optionMarketValue = useMemo(
    () => (optionStrategies || []).reduce(
      (s, o) => {
        if (o?.source !== 'broker') return s
        const live = optionMarks?.[o?.id]?.currentValue
        const v = Number.isFinite(live) ? live : o?.brokerCurrentValue
        return s + (Number.isFinite(v) ? v : 0)
      }, 0,
    ),
    [optionStrategies, optionMarks],
  )

  if (isBroker) {
    // Broker lead: same freshness chip the Trades surface uses (Today had no
    // freshness readout before — this unifies it, no duplicate line).
    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <DefaultSizeMarker settings={settings} />
          <SyncFreshnessChip />
        </div>
        <BrokerAccountHero
          full
          preferBrokerMarks={preferBrokerMarks}
          account={account}
          aggregates={aggregates}
          liveSummary={liveSummary}
          isLive={isStreaming && liveSummary?.netLiq != null}
          positions={positions}
          options={optionStrategies}
          prices={prices}
          optionMarketValue={optionMarketValue}
          loading={waiting}
        />
      </>
    )
  }

  // Manual account — no broker net-liq to draw. Honest day-P&L fallback.
  return (
    <TodayNoSync
      overview={overview}
      positions={positions}
      prices={prices}
      onLogTrade={onLogTrade}
      onLogPosition={onLogPosition}
    />
  )
}
