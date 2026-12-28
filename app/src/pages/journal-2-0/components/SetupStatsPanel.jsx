/**
 * The member's own record on the setup that is picked in a trade form, so that the decision is made with it in view.
 *
 * Props:
 *   stats: the answer of useJ2SetupStats: undefined while it loads, null with no setup picked; both show nothing
 *   isAPlus: the setup is on the member's own A+ list
 *
 * Break-even trades are in the count and in the average, not in the win rate.
 */
import { fmtSignedDollar } from '../lib/calendar'
import { plural, rateText, rText, tooFew, toneOf } from './analytics/partWords'
import { Few } from './analytics/parts'
import styles from './CoachNote.module.css'

const LETTERS = { W: 'win', L: 'loss', B: 'break-even' }

function Fact({ name, tone, isPrivate, children }) {
  return <div><dt>{name}</dt><dd data-tone={tone} data-private={isPrivate || undefined}>{children}</dd></div>
}

export default function SetupStatsPanel({ stats, isAPlus = false }) {
  if (!stats) return null
  const { setup, tradeCount, winCount = 0, lossCount = 0, winRate, avgR, totalR, totalPnlDollar, lastFive = [] } = stats
  const decided = winCount + lossCount
  return (
    <div className={styles.record} role="group" aria-label={`Your record on ${setup}`}>
      <p>
        {tradeCount ? <>Your record on <b>{setup}</b>: {plural(tradeCount, 'trade')}</> : <>You have no closed trades on <b>{setup}</b> yet.</>}
        {isAPlus && <span className={styles.aPlus}>A+ setup</span>}
        {tradeCount > 0 && <Few n={tradeCount} />}
      </p>
      {tradeCount > 0 && (
        <dl>
          <Fact name="Win rate">{rateText(winRate, decided || tradeCount, decided ? winCount : null)}</Fact>
          <Fact name="Average" tone={tooFew(tradeCount) ? undefined : toneOf(avgR)}>{rText(avgR)}</Fact>
          <Fact name="In all" tone={toneOf(totalPnlDollar)} isPrivate>{totalPnlDollar == null ? '—' : fmtSignedDollar(totalPnlDollar)}</Fact>
          {totalR != null && <Fact name="In R" tone={toneOf(totalR)}>{rText(totalR)}</Fact>}
          {lastFive.length > 0 && (
            <div>
              <dt>Last {lastFive.length === 1 ? 'one' : lastFive.length}</dt>
              <dd aria-label={`Last ${plural(lastFive.length, 'trade')}: ${lastFive.map((c) => LETTERS[c] || c).join(', ')}`} className={styles.letters}>
                {lastFive.map((c, i) => <span key={i} data-tone={c === 'W' ? 'up' : c === 'L' ? 'down' : undefined}>{c}</span>)}
              </dd>
            </div>
          )}
        </dl>
      )}
    </div>
  )
}
