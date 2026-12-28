/** Simple toast primitive — single in-flight toast, auto-dismiss 4s. A `busy` toast (work still running, e.g. the
 *  Notebook's "Adding …") stays until the sentence that replaces it.
 *  On <body>, whoever raises it: a board's card fades its foot with a mask as it scrolls, and a mask also cuts what is
 *  fixed inside it, so "Deleted 3 trades" from a scrolled Trade log was never painted. */

import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import styles from './Toast.module.css'

export default function Toast({ message, tone = 'info', onDismiss }) {
  useEffect(() => {
    if (!message || tone === 'busy') return
    const t = setTimeout(() => onDismiss?.(), 4000)
    return () => clearTimeout(t)
  }, [message, tone, onDismiss])

  if (!message) return null

  return createPortal(
    <div
      className={`${styles.toast} ${styles[`tone_${tone}`]}`}
      role="status"
      aria-live="polite"
    >
      <span className={styles.msg}>{message}</span>
      <button
        type="button"
        className={styles.dismiss}
        onClick={onDismiss}
        aria-label="Dismiss"
      >
        ×
      </button>
    </div>,
    document.body,
  )
}
