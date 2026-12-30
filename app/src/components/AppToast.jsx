// The page's one general toast (lib/appToast.js is its store and says why it exists). Mounted once in Layout.
import { useEffect, useState } from 'react'
import { dismissAppToast, subscribeAppToast } from '../lib/appToast'
import ReportThis from './ReportThis'
import UIcon from './ui/UIcon'
import styles from './AppToast.module.css'

export const SHOW_MS = 6000

export default function AppToast() {
  const [toast, setToast] = useState(null)
  useEffect(() => subscribeAppToast(setToast), [])
  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => dismissAppToast(toast.id), SHOW_MS)
    return () => clearTimeout(t)
  }, [toast])
  if (!toast) return null
  return (
    <div className={`${styles.toast} ${toast.tone === 'error' ? styles.error : ''}`} role="status" aria-live="polite"
      data-testid="app-toast">
      <span className={styles.msg}>{toast.message}</span>
      {/* the caller said this sentence is a failure (lib/appToast.js FAILED_TOAST): a quiet way to tell the team,
          with the sentence in the box (ReportThis.jsx). The tone does not decide it. Pressing it closes the toast:
          its sentence is in the box now, and the toast would sit over the box on a phone. */}
      {toast.report && (
        <ReportThis said={toast.message} className={styles.report} onOpen={() => dismissAppToast(toast.id)} />
      )}
      <button type="button" className={styles.dismiss} onClick={() => dismissAppToast(toast.id)} aria-label="Dismiss">
        <UIcon name="x" size={14} gold={false} />
      </button>
    </div>
  )
}
