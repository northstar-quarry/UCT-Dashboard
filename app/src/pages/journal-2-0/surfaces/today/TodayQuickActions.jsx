/**
 * Today's quick actions: the ways out of the page in one quiet row. Shortcuts to what already exists, not homes of their own.
 *   Log trade      the add flow (`onLogTrade`: the page owns the window)
 *   Open Notebook  the notes
 *   Daily brief    the Notebook's notes day
 *   Review a trade the closed trades
 */
import { useNavigate } from 'react-router-dom'
import UIcon from '../../../../components/ui/UIcon'
import { NOTEBOOK_TODAY_TO } from '../../lib/dailyBriefLink'
import p from '../../components/pageParts.module.css'
import s from './TodayQuickActions.module.css'

export default function TodayQuickActions({ onLogTrade }) {
  const navigate = useNavigate()
  const actions = [
    { id: 'qa-log-trade', label: 'Log trade', icon: 'plus', run: onLogTrade },
    { id: 'qa-open-journal', label: 'Open Notebook', icon: 'journal', run: () => navigate('/journal/notebook') },
    { id: 'qa-daily-brief', label: 'Daily brief', icon: 'calendar', run: () => navigate(NOTEBOOK_TODAY_TO) },
    { id: 'qa-review-trade', label: 'Review a trade', icon: 'search', run: () => navigate('/journal/trades?seg=closed') },
  ]
  return (
    <section className={s.actions} aria-label="Quick actions">
      {actions.map((a) => (
        <button key={a.id} type="button" data-testid={a.id} className={p.btn} onClick={a.run}>
          <UIcon name={a.icon} size={14} gold={false} aria-hidden="true" />
          <span>{a.label}</span>
        </button>
      ))}
    </section>
  )
}
