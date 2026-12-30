/**
 * The lock in the log forms: why entering a trade is locked, when each reason ends, and the member's own way past it.
 *
 * Props:
 *   state: discipline state object from useJ2DisciplineState (may be null/undefined)
 *   overrideArmed: boolean
 *   onArmOverride: () => void
 */

import { useEffect, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { lockReasons } from './disciplineLockWords'
import styles from './AlertBanner.module.css'

export default function DisciplineLockBanner({ state, overrideArmed, onArmOverride }) {
  const reasons = lockReasons(state)
  const isLocked = reasons.length > 0

  // The minutes that are left go down while the form is open.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!isLocked) return undefined
    const id = setInterval(() => setTick((t) => t + 1), 10_000)
    return () => clearInterval(id)
  }, [isLocked])

  if (!isLocked) return null

  return (
    <div role="alert" className={`${styles.alert} ${styles.lock}`}>
      <UIcon name="lock" size={14} gold={false} />
      <div className={styles.lockWords}>
        <strong>Trade entry locked</strong>
        {reasons.map((r) => <p key={r.key}>{r.words}.</p>)}
        {overrideArmed && <p>Override is on. Save will log it anyway.</p>}
      </div>
      {!overrideArmed && <button type="button" onClick={onArmOverride} className={styles.alertOverrideBtn}>Override</button>}
    </div>
  )
}
