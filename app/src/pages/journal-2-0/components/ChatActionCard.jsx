/**
 * What Compass asks before it changes something: what it would do, what to think of, and the two answers.
 *
 * Props:
 *   pendingAction: { name, args, preview: {narration, contextual_warnings, confirm_label, elevated, profile?} }
 *     // profile: the whole text it would keep about the member, to be read before the answer
 *   onConfirm(): void
 *   onCancel(): void
 *   disabled?: bool
 */

import UIcon from '../../../components/ui/UIcon'
import { renderInline, renderMarkdown } from '../lib/coachMarkdown'
import styles from './CoachWriting.module.css'

export default function ChatActionCard({ pendingAction, onConfirm, onCancel, disabled }) {
  if (!pendingAction) return null
  const { preview } = pendingAction
  const elevated = preview?.elevated
  return (
    <div role="region" aria-label="Pending Compass action" className={styles.ask}>
      <div className={styles.from}><UIcon name="compass" size={12} gold={false} />Compass wants to:</div>
      <div className={styles.what}>{renderInline(preview?.narration)}</div>
      {preview?.profile && <div className={styles.whole} role="region" aria-label="What it would keep about you" tabIndex={0}>{renderMarkdown(preview.profile)}</div>}
      {Array.isArray(preview?.contextual_warnings) && preview.contextual_warnings.length > 0 && (
        <div className={styles.said}>
          Heads up:
          <ul className={styles.list}>
            {preview.contextual_warnings.map((w, i) => <li key={i}>{renderInline(w)}</li>)}
          </ul>
        </div>
      )}
      <div className={styles.foot}>
        <button type="button" disabled={disabled} onClick={onConfirm} className={styles.act} data-main={elevated ? 'danger' : 'yes'}>
          {preview?.confirm_label || 'Confirm'}
        </button>
        <button type="button" disabled={disabled} onClick={onCancel} className={styles.act}>
          Not now
        </button>
      </div>
    </div>
  )
}
