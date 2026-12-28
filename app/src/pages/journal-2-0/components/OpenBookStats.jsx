// The open book added up: how many positions, their value, what the stops risk and the open P&L. One strip, drawn
// above the holdings on the Open positions page and on its own as a board widget (OpenBookSummary).
import { useContext } from 'react'
import { money, moneySigned, percent } from '../../../lib/journal-2-0'
import { BoardPartContext } from '../lib/tabHotkey'
import useOpenBook from '../hooks/useOpenBook'
import { hiddenBook } from '../lib/openBook'
import LoadFailed from './LoadFailed'
import styles from '../tabs/OpenPositionsTab.module.css'

// On a card the money is in whole dollars, as in the Results strip: a glance does not need the cents, and with them the
// strip did not fit beside the card's button. The rows under it keep them.
const whole = (say, v) => (Number.isFinite(v) ? say(Math.round(v)).replace(/\.00$/, '') : say(v))

// `loading`: nothing has been read yet. "0 positions, $0.00" is a statement about the account, never a way to wait.
export default function OpenBookStats({ aggregates, noPrices, loading = false }) {
  const onBoard = useContext(BoardPartContext)
  const cash = v => (onBoard ? whole(money, v) : money(v))
  if (loading) {
    return (
      <div className={styles.statGroup} aria-busy="true">
        {/* Risk and Heat carry a second figure, on a line of its own in a narrow card: its line is there from the start. */}
        {['Positions', 'Value', 'Invested', 'Risk', 'Heat', 'Unrealized'].map(l => <StatPill key={l} label={l} value={l === 'Risk' || l === 'Heat' ? <>—<span className={styles.statSub}>&nbsp;</span></> : '—'} />)}
      </div>
    )
  }
  return (
    <div className={styles.statGroup}>
      <StatPill label="Positions" value={aggregates.count} />
      {/* No price for any holding is "not known", never $0.00; no price for some is said beside the total. */}
      <StatPill label="Value" value={noPrices ? '—' : <><span data-private>{cash(aggregates.value)}</span>
        {aggregates.unpriced > 0 && <span className={styles.statSub}>({aggregates.unpriced} without a price)</span>}</>} />
      <StatPill
        label="Invested"
        value={noPrices || aggregates.invested == null ? '—' : percent(aggregates.invested, { dp: 1 })}
      />
      <StatPill
        label="Risk"
        value={
          <>
            <span data-private>{cash(aggregates.risk)}</span>
            <span className={styles.statSub}>
              ({aggregates.riskPercent == null ? '—' : percent(aggregates.riskPercent, { dp: 2 })})
            </span>
          </>
        }
      />
      <StatPill
        label="Heat"
        value={noPrices ? '—' :
          <>
            <span data-private>{cash(aggregates.heat)}</span>
            <span className={styles.statSub}>
              ({aggregates.heatPercent == null ? '—' : percent(aggregates.heatPercent, { dp: 2 })})
            </span>
          </>
        }
      />
      <StatPill
        label="Unrealized"
        value={noPrices ? '—' :
          <span
            data-private
            className={
              aggregates.unrealized > 0
                ? styles.pos
                : aggregates.unrealized < 0
                  ? styles.neg
                  : ''
            }
          >
            {onBoard ? whole(moneySigned, aggregates.unrealized) : moneySigned(aggregates.unrealized)}
          </span>
        }
      />
    </div>
  )
}

/** The board widget: the same strip, from the same hook the holdings read. */
export function OpenBookSummary({ settings }) {
  const book = useOpenBook(settings)
  const { aggregates, noPrices, isLoading, error, failed, refreshPositions } = book
  // Only a book that was never read: one failed refresh (every 15 seconds) must not take the figures off the board.
  if (failed) return <LoadFailed compact what="your open positions" error={error} onRetry={refreshPositions} />
  if (isLoading) return <p role="status">Loading your open positions…</p>
  return aggregates.count ? <OpenBookStats aggregates={aggregates} noPrices={noPrices} /> : <p>{hiddenBook(book) || 'No open positions.'}</p>
}

function StatPill({ label, value }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue}>{value}</span>
    </div>
  )
}
