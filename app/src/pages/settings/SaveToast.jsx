// The Settings "Saved" toast, with Undo (owner's pick B, 2026-12-06): every preference saves at once; the toast
// offers to put the old value back for a few seconds instead of asking before the change.
import { useCallback, useRef, useState } from 'react'
import UIcon from '../../components/ui/UIcon'
import styles from '../Settings.module.css'

export function useSaveToast() {
  const [state, setState] = useState(null)
  const timer = useRef(null)
  const clear = useCallback(() => { if (timer.current) clearTimeout(timer.current); setState(null) }, [])
  const trigger = useCallback((text = 'Saved', undo = null) => {
    setState({ text, undo })
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState(null), undo ? 5000 : 1800)
  }, [])
  return { state, trigger, clear }
}

export function SaveToast({ toast }) {
  const s = toast.state
  if (!s) return null
  return (
    <div className={styles.saveToast} role="status" aria-live="polite">
      <span className={styles.toastCheck} aria-hidden="true"><UIcon name="check" size={13} gold={false} strokeWidth={2.2} /></span>
      <span>{s.text}</span>
      {s.undo && (
        <button type="button" className={styles.toastUndo} onClick={() => { const u = s.undo; toast.clear(); u() }}>Undo</button>
      )}
    </div>
  )
}
