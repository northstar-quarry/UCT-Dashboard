/**
 * Today while the market is open, for an account without a broker: what the day made, the open positions, and the way to log
 * what was traded. There is no account value to draw a line of.
 *
 * Props:
 *   overview   the coach overview payload (today.net_pnl_dollar / trade_count)
 *   positions  open share positions (for the list)
 *   prices     live price map (for the list)
 *   onLogTrade / onLogPosition  open the add flows (owned by the surface)
 */
import { moneySigned } from '../../../../lib/journal-2-0'
import HoldingsList from '../../components/HoldingsList'
import FigureStrip, { Figure } from '../../components/calendar/FigureStrip'
import p from '../../components/pageParts.module.css'
import s from './leads.module.css'

export default function TodayNoSync({ overview, positions = [], prices = {}, onLogTrade, onLogPosition }) {
  const { net_pnl_dollar: pnl, trade_count: trades } = overview?.today || {}
  return (
    <section className={p.card} data-testid="today-no-sync" aria-label="Today (manual account)">
      <div className={s.head}>
        <FigureStrip>
          <Figure label="P&L today" value={pnl == null ? '—' : moneySigned(pnl)} sign={pnl} money />
          <Figure label="Trades today" value={trades ?? '—'} />
        </FigureStrip>
        <div className={p.btns}>
          <button type="button" className={p.btn} onClick={onLogPosition}>Log a position</button>
          <button type="button" className={`${p.btn} ${s.main}`} onClick={onLogTrade}>Log a trade</button>
        </div>
      </div>
      {positions.length > 0
        ? <HoldingsList positions={positions} prices={prices} />
        : <p className={p.quiet}>You have no open share positions.</p>}
    </section>
  )
}
