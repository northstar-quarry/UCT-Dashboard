import { useVoice } from '../../context/VoiceContext'
import styles from './VoiceErrorBanner.module.css'

/**
 * Visible, retryable voice error surface. Renders (bottom-right, above the orb)
 * whenever the voice store is in `status: 'error'` — replacing the old jarring
 * native alert()s and silent console errors. Every voice failure (paid-gate,
 * usage cap, mic denied, connection lost, mint failed) now lands here with a
 * plain-language message + a "Try again" button, so a failure is never a
 * dead-end and never invisible.
 *
 * Presentational only: the parent (GlobalVoiceLayer) wires onRetry/onDismiss to
 * the realtime session's connect/disconnect so this component owns no session.
 */
export default function VoiceErrorBanner({ onRetry, onDismiss }) {
  const { status, errorMessage } = useVoice()
  if (status !== 'error') return null

  return (
    <div role="alert" aria-live="assertive" className={styles.box}>
      <div className={styles.title}>Compass could not start</div>
      <div className={styles.words}>{errorMessage || 'Something interrupted the voice session.'}</div>
      <div className={styles.actions}>
        <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>Try again</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  )
}
