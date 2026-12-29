/**
 * What Compass wants the member to know right now, a line each: "You are down $2,500 today". The colour is in the icon and in
 * a faint wash behind the line.
 *
 * Props:
 *   interventions: [{id, rule, severity, message}]
 *   onDismiss?(id): void | Promise   a promise that fails is said under the lines, and the line stays
 */

import { useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import PrivateDollars from '../../../components/a11y/PrivateDollars'
import { SaveFailed } from './LoadFailed'
import styles from './InterventionBanner.module.css'

const ICONS = { info: 'info', warning: 'warning', danger: 'noEntry' }

export default function InterventionBanner({ interventions = [], onDismiss }) {
  const [failed, setFailed] = useState(false)
  if (!Array.isArray(interventions) || interventions.length === 0) return null
  const dismiss = async (id) => {
    setFailed(false)
    try { await onDismiss(id) } catch { setFailed(true) }
  }
  return (
    <>
      <ul className={styles.list} aria-label="Compass heads-up">
        {interventions.map((i) => {
          const severity = ICONS[i.severity] ? i.severity : 'warning'
          return (
            <li key={i.id} data-severity={severity}>
              <UIcon name={ICONS[severity]} size={14} gold={false} />
              <div><PrivateDollars text={i.message} /></div>
              {onDismiss && <button type="button" onClick={() => dismiss(i.id)}>Dismiss</button>}
            </li>
          )
        })}
      </ul>
      {failed && <SaveFailed message="It could not be dismissed. Try again." />}
    </>
  )
}
