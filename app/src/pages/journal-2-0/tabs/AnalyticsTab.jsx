/**
 * Insights: what the member's own trades say. One line with the page's name, how many trades it read and which ones (the
 * filters), and under it the sections (components/insights/InsightsHub.jsx).
 *
 * The filters are the Journal's one scope (`useScope`): account, dates, side, symbol, setups and tags go to
 * `GET /api/j2/analytics` as they are. On a board the board's own filter answers instead, and neither this page's name
 * nor its filter row is drawn a second time inside the card.
 */
import { useContext } from 'react'
import { scopeFilterCount } from '../../../lib/journal-2-0/scope'
import Waiting from '../board/Waiting'
import { OptionsFold } from '../components/analytics/AnalyticsSection'
import EquityChart from '../components/analytics/EquityChart'
import { plural } from '../components/analytics/partWords'
import { Nothing } from '../components/analytics/parts'
import p from '../components/analytics/parts.module.css'
import InsightsHub from '../components/insights/InsightsHub'
import LoadFailed from '../components/LoadFailed'
import ScopeBar from '../components/scope/ScopeBar'
import useJ2Analytics from '../hooks/useJ2Analytics'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useScope from '../hooks/useScope'
import { BoardPartContext } from '../lib/tabHotkey'
import styles from './AnalyticsTab.module.css'

export default function AnalyticsTab() {
  const { scope, apiParams, clearScope } = useScope()
  const { data, isLoading, error, refresh } = useJ2Analytics(apiParams)
  const onBoard = useContext(BoardPartContext)
  const trades = data?.tradeCount ?? 0
  const strategies = data?.strategyCount ?? 0
  const filtered = scopeFilterCount(scope) > 0
  const { account, accounts, isAllAccounts } = useJ2SelectedAccount()
  const connected = (isAllAccounts ? accounts || [] : [account]).some((a) => a?.balanceSource === 'broker')

  return (
    <div className={styles.wrap} data-menus="theme">
      <ScopeBar surface="analytics" lead={(
        <>
          <h2 className={styles.title}>Insights</h2>
          {data && <span className={styles.count}>{!strategies ? plural(trades, 'trade') : trades ? plural(trades, 'share trade') : plural(strategies, 'option trade')}</span>}
        </>
      )} />

      <LoadFailed what="your insights" error={error} onRetry={refresh} stale={!!data} />
      {isLoading && !data && <div className={onBoard ? undefined : styles.card}><Waiting kind="table" /></div>}

      {data && trades > 0 && <InsightsHub analytics={data} />}
      {/* What a connected account did can be read before its first closed trade. */}
      {data && !trades && connected && <div className={onBoard ? undefined : styles.card}><EquityChart equity={data.equity} performance={data.performance} tradeCount={0} /></div>}
      {/* A member who trades only options: the parts above read closed stock trades. */}
      {data && !trades && strategies > 0 && <div className={onBoard ? undefined : styles.card}><OptionsFold analytics={data} defaultOpen /></div>}
      {data && !trades && !strategies && (
        <Nothing action={filtered ? <button type="button" className={p.quiet} onClick={clearScope}>Clear the filters</button> : null}>
          {filtered ? 'No closed trades match these filters.' : `Your setups${connected ? '' : ', equity line'} and habits show here once you have closed trades.`}
        </Nothing>
      )}
    </div>
  )
}
