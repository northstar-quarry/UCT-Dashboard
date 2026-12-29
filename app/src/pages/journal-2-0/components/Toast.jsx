/** Simple toast primitive — single in-flight toast, auto-dismiss after 4s, or 8s for what went wrong. A `busy` toast (work still running, e.g. the
 *  Notebook's "Adding …") stays until the sentence that replaces it.
 *  On <body>, whoever raises it: a board's card fades its foot with a mask as it scrolls, and a mask also cuts what is
 *  fixed inside it, so "Deleted 3 trades" from a scrolled Trade log was never painted. (The <body> of the window it was raised in.) */

import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import { useOwnPage } from '../../../components/mobile/ownPage'
import styles from './Toast.module.css'

export default function Toast({ message, tone = 'info', onDismiss }) {
  const page = useOwnPage()
  useEffect(() => {
    if (!message || tone === 'busy') return
    const t = setTimeout(() => onDismiss?.(), tone === 'error' ? 8000 : 4000)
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
        <UIcon name="x" size={14} gold={false} />
      </button>
    </div>,
    page.body,
  )
}
