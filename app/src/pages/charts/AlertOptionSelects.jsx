// The alert options a desktop surface offers (Lane R1, 2026-12-22): kind (Price / % move today), Goes off (Once /
// Every time) and Expires (Never / today / 1 week / 1 month). The phone alert sheet offers the same three in the
// same words (pages/charts/mobile/MobileAlertSheet.jsx); both read lib/alertKinds.js. Dropdowns, per the UCT
// Signature style for menus and pickers. A select's `value` is a draft: nothing is sent until the surface's own
// Set / Save button.
import { KIND_CHOICES, REPEAT_CHOICES, EXPIRY_CHOICES } from '../../lib/alertKinds'
import styles from './AlertOptionSelects.module.css'

/**
 * @param {object} p
 * @param {string} [p.kind]       'price' | 'pct_move'; leave out (with onKind) to show no kind picker (an edit: the kind is fixed)
 * @param {boolean} p.repeat
 * @param {string} p.expiry       an EXPIRY_CHOICES key, or 'keep'
 * @param {string|null} [p.keepLabel] "Until Dec 29": offered first as 'keep' when the alert already has an expiry
 */
export default function AlertOptionSelects({ kind, onKind, repeat, onRepeat, expiry, onExpiry, keepLabel = null, className = '' }) {
  return (
    <div className={`${styles.row} ${className}`} data-testid="alert-option-selects">
      {onKind && (
        <label className={styles.field}>
          <span className={styles.label}>Alert on</span>
          <select className={styles.select} aria-label="Alert kind" value={kind} onChange={(e) => onKind(e.target.value)}>
            {KIND_CHOICES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
      )}
      <label className={styles.field}>
        <span className={styles.label}>Goes off</span>
        <select className={styles.select} aria-label="Goes off" value={repeat ? 'every' : 'once'}
          onChange={(e) => onRepeat(e.target.value === 'every')}>
          {REPEAT_CHOICES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <label className={styles.field}>
        <span className={styles.label}>Expires</span>
        <select className={styles.select} aria-label="Expires" value={expiry} onChange={(e) => onExpiry(e.target.value)}>
          {keepLabel && <option value="keep">{keepLabel}</option>}
          {EXPIRY_CHOICES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
    </div>
  )
}
