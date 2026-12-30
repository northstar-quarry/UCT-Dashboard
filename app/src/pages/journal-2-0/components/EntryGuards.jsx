// A trade that risks more than the member allows themselves, said above the form's buttons where it is typed (hooks/useEntryGuards.js).
// The member's own lock is known before anything is typed, so it stands at the top of the form (DisciplineLockBanner).
import UIcon from '../../../components/ui/UIcon'
import DefaultSizeMarker from '../../../components/account/DefaultSizeMarker'
import styles from './AlertBanner.module.css'

export default function EntryGuards({ settings, limit, risk, riskAllowed, allowRisk }) {
  if (!limit.over) return null
  return (
    <div role="alert" className={`${styles.alert} ${styles.lock}`}>
      <UIcon name="warning" size={14} gold={false} />
      <div className={styles.lockWords}>
        <strong>Over your risk limit</strong>
        <p>
          This risks {risk.toFixed(2)}% of the account. Your limit is {limit.cap}%{limit.raised && ` for an A+ setup (${limit.base}% times ${limit.times})`}. <DefaultSizeMarker settings={settings} />
        </p>
        {riskAllowed && <p>Override is on. Save will log it anyway.</p>}
      </div>
      {!riskAllowed && <button type="button" onClick={allowRisk} className={styles.alertOverrideBtn}>Override</button>}
    </div>
  )
}
