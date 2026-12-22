// The page's one general toast (lib/appToast.js is its store and says why it exists). Mounted once in Layout.
import { useEffect, useState } from 'react'
import { dismissAppToast, subscribeAppToast } from '../lib/appToast'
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
      <button type="button" className={styles.dismiss} onClick={() => dismissAppToast(toast.id)} aria-label="Dismiss">
        ×
      </button>
    </div>
  )
}
