/**
 * "Trade entry locked", said once: above the board that is open (board/BoardLead.jsx), and on the older Today page when
 * its coach strip is hidden. One line with every reason and when it ends, and the way to Compass. Nothing when the account
 * is not locked.
 */
import { useNavigate } from 'react-router-dom'
import PrivateDollars from '../../../components/a11y/PrivateDollars'
import UIcon from '../../../components/ui/UIcon'
import useJ2DisciplineState from '../hooks/useJ2DisciplineState'
import { COMPASS_ROUTE } from './coachLock'
import { lockReasons } from './disciplineLockWords'
import p from './pageParts.module.css'
import s from './DisciplineLockStrip.module.css'

export default function DisciplineLockStrip({ accountId }) {
  const navigate = useNavigate()
  const { state } = useJ2DisciplineState(accountId)
  const reasons = lockReasons(state)
  if (reasons.length === 0) return null
  return (
    <div className={s.line} data-testid="discipline-lock-strip" role="region" aria-label="Trade entry locked">
      <UIcon name="lock" size={14} gold={false} />
      <p role="status" className={s.words}>
        <strong>Trade entry locked.</strong>{' '}
        <PrivateDollars text={`${reasons.map((r) => r.words).join('. ')}.`} />
      </p>
      <button type="button" className={p.btn} onClick={() => navigate(COMPASS_ROUTE)}>Open Compass</button>
    </div>
  )
}
