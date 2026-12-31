// What was traded on a day (DayDetailPage.jsx): the closed trades, and the options of the open book whose last day it is.
import { Link } from 'react-router-dom'
import useJ2OptionMarks from '../../hooks/useJ2OptionMarks'
import { fmtSignedDollar, fmtSignedPct, fmtSignedR, todayET } from '../../lib/calendar'
import { money } from '../../../../lib/journal-2-0'
import { dayInOnePiece, strategyFace } from '../../lib/optionCalcs'
import { RESULTS } from '../../lib/tradeLog'
import p from '../pageParts.module.css'
import styles from './DayDetailPage.module.css'

const NONE = <span className={styles.none}>—</span>
const price = (n) => (Number.isFinite(n) ? money(n) : NONE)
const tone = (n) => (n > 0 ? styles.pos : n < 0 ? styles.neg : '')

/** The day's closed trades, shares and options together as in the trade log; a row opens its trade. A narrow page keeps the
 *  name and the result, with the rest under them. */
export default function DayTrades({ trades, onOpen }) {
  // The sign says win or loss. Only a trade inside the member's breakeven range needs the word.
  const said = trades.some((t) => t.result === 'BE')
  return (
    <div className={styles.trades}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Symbol</th>
            <th scope="col" data-spare="">Side</th>
            <th scope="col" data-spare="">Setup</th>
            <th scope="col" data-spare="" data-number="" title="How many were closed. For an option, contracts">Shares</th>
            <th scope="col" data-spare="" data-number="">Entry</th>
            <th scope="col" data-spare="" data-number="">Exit</th>
            <th scope="col" data-number="">P&amp;L</th>
            <th scope="col" data-spare="" data-number="">P&amp;L %</th>
            <th scope="col" data-spare="" data-number="">R</th>
            {said && <th scope="col" data-spare="">Result</th>}
          </tr>
        </thead>
        <tbody>
          {trades.map((t) => {
            const r = t.rMultiple == null ? null : fmtSignedR(t.rMultiple)
            const pct = t.pnlPercent == null ? null : fmtSignedPct(t.pnlPercent, t.isOption ? 1 : 2)
            return (
              <tr key={`${t.isOption ? 'o' : 's'}-${t.id}`} role="button" tabIndex={0} onClick={() => onOpen(t)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(t) } }}>
                <td className={t.isOption ? styles.long : undefined}>
                  <span className={styles.symbol}>{dayInOnePiece(t.symbol)}</span>
                  <span className={styles.under}>{[t.side, t.setup, t.result === 'BE' && RESULTS.BE].filter(Boolean).join(' · ')}</span>
                </td>
                <td data-spare="">{t.side}</td>
                <td data-spare="" className={styles.setup}>{t.setup || NONE}</td>
                <td data-spare="" data-number=""><span data-private>{t.shares ?? '—'}</span></td>
                <td data-spare="" data-number="">{/* privacy: price */ price(t.entryPrice)}</td>
                <td data-spare="" data-number="">{/* privacy: price */ price(t.exitPrice)}</td>
                <td data-number="">
                  <span className={tone(t.pnlDollar)} data-private>{fmtSignedDollar(t.pnlDollar) || '—'}</span>
                  <span className={styles.under}>{[pct, r].filter(Boolean).join(' · ')}</span>
                </td>
                <td data-spare="" data-number="">{pct ?? NONE}</td>
                <td data-spare="" data-number="">{r ?? NONE}</td>
                {said && <td data-spare="">{RESULTS[t.result] || t.result}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** Options still open on their last day, with what each is worth against what was paid for it. They are closed and marked on
 *  the open book. */
export function DayExpiring({ strategies, date }) {
  const { marks } = useJ2OptionMarks()
  const title = date < todayET() ? 'Expired on this day, still open' : 'Expiring on this day'
  return (
    <section className={p.card} aria-label={title}>
      <div className={styles.expiringHead}>
        <h2 className={p.title}>{title}</h2>
        <Link className={p.link} to="/journal/trades?seg=open">Open book</Link>
      </div>
      <ul className={p.rows}>
        {strategies.map((s) => {
          const face = strategyFace(s)
          const now = marks?.[s.id]?.currentValue
          const worth = Number.isFinite(now) ? now : s.brokerCurrentValue
          const made = Number.isFinite(worth) && Number.isFinite(s.netEntry) ? worth - s.netEntry : null
          return (
            <li key={s.id} className={styles.expiring}>
              <span><span className={styles.symbol}>{dayInOnePiece(face.symbol)}</span> {[face.side, s.setup].filter(Boolean).join(' · ')}</span>
              {made != null && <span className={tone(made)} title="Open P&amp;L" data-private>{fmtSignedDollar(made)}</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
