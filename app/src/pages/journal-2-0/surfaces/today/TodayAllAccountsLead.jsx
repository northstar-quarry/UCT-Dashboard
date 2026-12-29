/**
 * Today with all accounts chosen: what they made together today and this week. Positions and goals belong to one account, so it
 * says how to see them.
 *
 * Props:
 *   overview  coach overview payload fetched with the `_all_` scope
 */
import { moneySigned } from '../../../../lib/journal-2-0'
import FigureStrip, { Figure } from '../../components/calendar/FigureStrip'
import p from '../../components/pageParts.module.css'
import s from './leads.module.css'

export default function TodayAllAccountsLead({ overview }) {
  const { net_pnl_dollar: day, trade_count: dayTrades } = overview?.today || {}
  const { net_pnl_dollar: week, trade_count: weekTrades } = overview?.week_to_date || {}
  return (
    <section className={p.card} data-testid="today-all-accounts" aria-label="All accounts overview">
      <h2 className={p.title}>All accounts</h2>
      <FigureStrip>
        <Figure label="P&L today" value={day == null ? '—' : moneySigned(day)} sign={day} money />
        <Figure label="Trades today" value={dayTrades ?? '—'} />
        <Figure label="P&L this week" value={week == null ? '—' : moneySigned(week)} sign={week} money />
        <Figure label="Trades this week" value={weekTrades ?? '—'} />
      </FigureStrip>
      <p className={`${p.quiet} ${s.foot}`}>Select a single account to see its positions and goals.</p>
    </section>
  )
}
