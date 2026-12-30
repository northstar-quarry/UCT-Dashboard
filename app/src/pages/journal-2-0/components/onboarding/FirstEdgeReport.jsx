/**
 * The first edge report (P0 First-Insight onboarding): what a member's first ten or more closed trades already say, in one
 * card. It leads Today once (hooks/useFirstReport.js) and is made of the `/api/j2/analytics` answer alone:
 *
 *   1. Best setup, the one main figure: the setup that makes the most a trade (`attribution.bySetup`, total P&L ÷ trades).
 *      A setup with ten trades or more goes before one with fewer, whatever that one made; where all have fewer, the best
 *      of them is shown as too few to judge. No setups named: the win rate leads.
 *   2. Biggest leak: the mistake that cost the most (`psychology.costOfMistakes`), else the largest drawdown (`risk`).
 *   3. Win rate, result a trade in R, edge score. A figure that is not there is left out, never made up; what a missing
 *      edge score needs is said in one line.
 *
 * One read (`useJ2Analytics`, no timer) for the account it is handed. Behind the `firstInsight` switch
 * (`window.__uctJ2Feature('firstInsight', false)` turns it off in a browser).
 */
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { money, moneySigned } from '../../../../lib/journal-2-0'
import Waiting from '../../board/Waiting'
import { useFeatureFlag } from '../../featureFlags'
import useJ2Analytics from '../../hooks/useJ2Analytics'
import { WORDING } from '../../lib/sampleSize'
import tagWords from '../../lib/tagWords'
import LoadFailed from '../LoadFailed'
import { plural, rateText, rText, sentence, tooFew, toneOf } from '../analytics/partWords'
import { Figure, Figures } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import styles from './FirstEdgeReport.module.css'

const ALL_ACCOUNTS = '_all_'
const TOO_FEW = sentence(WORDING.too_few)

/** The setup that makes the most a trade, among those with enough trades to judge where there is one. */
function bestSetupOf(data) {
  const rows = (data?.attribution?.bySetup || []).filter((r) => r?.tradeCount > 0)
    .map((r) => ({ setup: r.setup, each: r.totalPnl / r.tradeCount, n: r.tradeCount }))
  const judged = rows.filter((r) => !tooFew(r.n))
  return (judged.length ? judged : rows).reduce((best, r) => (best && best.each >= r.each ? best : r), null)
}

/** What cost the most: a mistake, else the largest drawdown, else nothing. */
function leakOf(data) {
  const worst = data?.psychology?.costOfMistakes?.byMistake?.[0]   // the server puts the most expensive first
  if (worst && worst.total < 0) return { label: 'Biggest leak', amount: worst.total, note: `${tagWords(worst.mistake)}, ${plural(worst.count, 'trade')}` }
  const down = data?.risk?.coverageReady ? data.risk.drawdown?.maxDrawdownDollar : 0
  return down > 0 ? { label: 'Max drawdown', amount: -down, note: 'From peak to low' } : null
}

/** The win rate over wins and losses, with its count: the server gives the share and how many trades it stands on. */
function winRateOf(data) {
  const share = data?.edgeScore?.components?.winRate
  const n = data?.risk?.decisiveCount ?? 0
  if (share == null || !n) return null
  return { label: 'Win rate', value: rateText(share, n, Math.round(share * n)), few: tooFew(n), note: tooFew(n) ? TOO_FEW : null }
}

export default function FirstEdgeReport({ accountId, onDismiss }) {
  const flagOn = useFeatureFlag('firstInsight')
  const navigate = useNavigate()
  const apiParams = useMemo(() => (accountId && accountId !== ALL_ACCOUNTS ? { account_id: accountId } : undefined), [accountId])
  const { data, error, refresh } = useJ2Analytics(apiParams)
  if (!flagOn) return null

  const best = bestSetupOf(data)
  const leak = leakOf(data)
  const winRate = winRateOf(data)
  const expectancy = data?.risk?.coverageReady ? data.risk.expectancyR : null
  const score = data?.edgeScore?.score
  return (
    <section className={styles.report} data-testid="first-edge-report" aria-label="Your first edge report">
      <header className={styles.head}>
        <h2>Your first edge report</h2>
        {data && <span>From your {plural(data.tradeCount ?? 0, 'closed trade')}</span>}
      </header>
      {!data && (error ? <LoadFailed what="your first edge report" error={error} onRetry={refresh} /> : <Waiting kind="part" />)}
      {data && (
        <>
          <div className={styles.body}>
            {best && (
              <div className={styles.best} data-testid="stat-best-setup">
                <span>Your best setup</span>
                <strong>{best.setup}</strong>
                <span>
                  <b data-private data-tone={tooFew(best.n) ? undefined : toneOf(best.each)}>{moneySigned(best.each)}</b> a trade on average, over {plural(best.n, 'trade')}
                  {tooFew(best.n) && `. ${TOO_FEW}`}
                </span>
              </div>
            )}
            <Figures>
              {winRate && <Figure {...winRate} lead={!best} data-testid="stat-winrate" />}
              {expectancy != null && <Figure label="Average R" value={rText(expectancy)} sign={expectancy} data-testid="stat-expectancy" />}
              {score != null && <Figure label="Edge score" value={score.toFixed(3)} data-testid="stat-edge-score" />}
              {leak && <Figure label={leak.label} value={money(leak.amount)} sign={leak.amount} note={leak.note} money data-testid="stat-leak" />}
            </Figures>
          </div>
          {score == null && <p className={p.foot}>Your edge score needs your results in R, and for that a share trade needs a stop.</p>}
        </>
      )}
      <div className={styles.actions}>
        <button type="button" className={p.btn} data-main="" onClick={() => { onDismiss?.(); navigate('/journal/insights') }}>Explore your Insights</button>
        <button type="button" className={p.btn} onClick={() => onDismiss?.()}>Continue to Today</button>
      </div>
    </section>
  )
}
