/** Options that are past their last day and still counted as open: one line, with the one thing to do about it. */
import { computeDaysToExpiration } from '../../lib/optionCalcs'
import UIcon from '../../../../components/ui/UIcon'
import p from '../pageParts.module.css'
import s from './ExpiredBanner.module.css'

const NAMED = 5

export default function ExpiredBanner({ strategies = [], onMarkAll, onDismiss }) {
  const expired = strategies.filter((o) => o.status === 'open' && (computeDaysToExpiration(o.legs) ?? 0) < 0)
  if (!expired.length) return null
  const names = [...new Set(expired.map((o) => o.underlying))]
  return (
    <div className={s.line} role="alert">
      <span className={s.icon}><UIcon name="warning" size={15} gold={false} /></span>
      <span className={s.words}>
        {expired.length === 1 ? 'An option has expired' : `${expired.length} options have expired`}: {names.slice(0, NAMED).join(', ')}{names.length > NAMED ? ` and ${names.length - NAMED} more` : ''}.
      </span>
      <button type="button" className={p.btn} onClick={() => onMarkAll(expired)}>Close as expired</button>
      <button type="button" className={s.shut} aria-label="Dismiss" title="Not now" onClick={onDismiss}><UIcon name="x" size={14} gold={false} /></button>
    </div>
  )
}
