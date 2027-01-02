/**
 * "Are you sure?", for anything that deletes or replaces: a position, a note, a folder, a saved view, a version.
 *
 * The keyboard part is deliberate (WCAG 2.4.3; rail: ConfirmModal.test.jsx):
 *   - focus opens on the SAFE button (Cancel), so a stray Enter cancels;
 *   - Tab stays in the window and Escape closes it (the app's Sheet does both);
 *   - on close, focus goes back to what opened it, but only when it was LOST with the window: a caller that has already put it
 *     somewhere on purpose (the Notebook moves to the next row after a delete) keeps it there;
 *   - when the confirmed action took the opener away with it (a row deletes itself), focus goes to `fallbackFocus`: a ref, an
 *     element, or a function that finds one, asked as the window closes (helpers: lib/focusAfterRemoval.js).
 */
import { useEffect, useRef, useState } from 'react'
import { useOwnPage } from '../../../components/mobile/ownPage'
import { firstFocusable } from '../lib/focusAfterRemoval'
import { CancelButton, DangerButton, FormWindow, MainButton } from './FormWindow'
import f from './formParts.module.css'

const onPage = (el) => !!el && el !== el.ownerDocument?.body && el.isConnected && typeof el.focus === 'function'

export default function ConfirmModal({ title, body, confirmLabel = 'Delete', cancelLabel = 'Cancel', tone = 'danger', onConfirm, onClose, fallbackFocus = null }) {
  const [busy, setBusy] = useState(false)
  const page = useOwnPage()
  // The latest fallback: a caller's function reads the page as it is when the window closes.
  const fallback = useRef(fallbackFocus)
  useEffect(() => { fallback.current = fallbackFocus })
  // Where the focus goes, worked out by the window at the moment it closes.
  const [goTo] = useState(() => {
    const opener = page.activeElement
    return {
      get current() {
        if (onPage(page.activeElement)) return page.activeElement
        return onPage(opener) ? opener : firstFocusable(fallback.current)
      },
    }
  })
  const confirm = async () => {
    setBusy(true)
    try { await onConfirm?.() } finally { setBusy(false) }
    onClose?.()
  }
  const Go = tone === 'danger' ? DangerButton : MainButton
  return (
    <FormWindow title={title} onClose={onClose} width={420} returnFocusTo={goTo}
      foot={<><CancelButton autoFocus onClick={onClose}>{cancelLabel}</CancelButton><Go onClick={confirm} disabled={busy}>{confirmLabel}</Go></>}>
      <div className={f.words}>{typeof body === 'string' ? <p>{body}</p> : body}</div>
    </FormWindow>
  )
}
