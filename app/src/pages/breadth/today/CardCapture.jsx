/**
 * The Today cards' camera (owner 2026-12-02: "a little camera button … so users can share this"): a quiet icon button
 * in the card's header that opens the Breadth snapshot panel (preview, size, "Copy image", "Download PNG") over a
 * capture of JUST that card (todayCapture.js, loaded on open). The card is the nearest [data-capture-root] around the
 * button. `open` / `onOpenChange` let a card's ⋯ menu open the same panel ("Capture image").
 */
import { useCallback, useContext, useRef, useState } from 'react'
import { AuthContext } from '../../../context/AuthContext'
import UIcon from '../../../components/ui/UIcon'
import BreadthSnapshotPopover from '../BreadthSnapshotPopover'
import s from '../../charts/WorkspaceShotButton.module.css'
import styles from './IntradayGrid.module.css'

export default function CardCapture({ filename, label = 'Card snapshot', fit = false, open: openProp, onOpenChange, buttonClassName = '' }) {
  const [openLocal, setOpenLocal] = useState(false)
  const open = openProp ?? openLocal
  const setOpen = useCallback(v => { if (onOpenChange) onOpenChange(v); else setOpenLocal(v) }, [onOpenChange])
  const btnRef = useRef(null)
  const user = useContext(AuthContext)?.user
  // a press on the camera while the panel is open closes it (outside press) — the click that follows must not reopen it
  const closedAt = useRef(0)
  const capture = useCallback(async () => {
    const card = btnRef.current?.closest('[data-capture-root]')
    const { captureCard } = await import('./todayCapture')
    return captureCard(card, { filename, fit, user })
  }, [filename, fit, user])
  return (
    <span className={`${s.wrap} ${styles.captureWrap}`} data-snapshot-skip="">
      <button ref={btnRef} type="button" className={`${styles.iconAction} ${styles.cameraBtn} ${buttonClassName}`}
              aria-label={`Capture ${label.toLowerCase()} as an image`} title="Capture image" aria-haspopup="dialog"
              aria-expanded={open} data-testid="card-capture" onClick={() => { if (Date.now() - closedAt.current > 250) setOpen(!open) }}>
        <UIcon name="camera" size={15} gold={false} />
      </button>
      {open && (
        <BreadthSnapshotPopover capture={capture} label={label} onClose={() => { closedAt.current = Date.now(); setOpen(false) }} returnFocusTo={btnRef} />
      )}
    </span>
  )
}
