/**
 * Today before the open: the date, what the member carries into the day and the focus of the week, with the way to the day's
 * plan. A trading lock is said right under it, by the page's own strip.
 *
 * Props:
 *   overview  coach overview payload (this_weeks_focus)
 */
import { Link } from 'react-router-dom'
import useJ2OptionStrategies from '../../hooks/useJ2OptionStrategies'
import useJ2Positions from '../../hooks/useJ2Positions'
import { dayInWords, todayET } from '../../lib/calendar'
import p from '../../components/pageParts.module.css'
import s from './leads.module.css'

export default function TodayPremarketLead({ overview }) {
  const { positions } = useJ2Positions()
  const { strategies } = useJ2OptionStrategies({ status: 'open' })
  const today = todayET()
  const owned = positions.length + strategies.length
  const focus = overview?.this_weeks_focus

  return (
    <section className={p.card} data-testid="today-premarket" aria-label="Pre-market readiness">
      <div className={s.head}>
        <h2 className={p.title}>{dayInWords(today)}</h2>
        <Link to={`/journal-2-0/calendar/${today}`} state={{ from: '/journal' }} className={p.btn}>Write today’s plan</Link>
      </div>
      <ul className={p.rows}>
        <li className={s.fact}>
          {owned === 0 ? 'You carry no position into today.' : `You carry ${owned} ${owned === 1 ? 'position' : 'positions'} into today. Check ${owned === 1 ? 'its stop' : 'their stops'}.`}
        </li>
        {focus && <li className={s.fact}>This week’s focus: <b>{focus}</b></li>}
      </ul>
    </section>
  )
}
