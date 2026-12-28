/**
 * What Compass wants the member to know right now, a line each: "You are down $2,500 today". The colour is in the icon and in
 * a faint wash behind the line.
 *
 * Props:
 *   interventions: [{id, rule, severity, message}]
 *   onDismiss?(id): void
 */

import UIcon from '../../../components/ui/UIcon'
import PrivateDollars from '../../../components/a11y/PrivateDollars'
import styles from './InterventionBanner.module.css'

const ICONS = { info: 'info', warning: 'warning', danger: 'noEntry' }

export default function InterventionBanner({ interventions = [], onDismiss }) {
  if (!Array.isArray(interventions) || interventions.length === 0) return null
  return (
    <ul className={styles.list} aria-label="Compass heads-up">
      {interventions.map((i) => {
        const severity = ICONS[i.severity] ? i.severity : 'warning'
        return (
          <li key={i.id} data-severity={severity}>
            <UIcon name={ICONS[severity]} size={14} gold={false} />
            <div><PrivateDollars text={i.message} /></div>
            {onDismiss && <button type="button" onClick={() => onDismiss(i.id)}>Dismiss</button>}
          </li>
        )
      })}
    </ul>
  )
}
