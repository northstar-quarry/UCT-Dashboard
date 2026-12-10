/**
 * Admin confirm dialog (2026-12-09, Admin console). Every admin action that changes a member's account or the whole
 * site asks first: comp, revoke, delete, bulk actions, maintenance mode. Before this only "Delete" asked, through
 * window.confirm; the rest fired on one click.
 *
 *   const [confirm, confirmDialog] = useConfirm()
 *   if (!(await confirm({ title, body, confirmLabel, danger, typeToConfirm }))) return
 *   ...
 *   return <>{page}{confirmDialog}</>
 *
 * Focus starts on Cancel (a stray Enter never confirms), Tab stays inside, Escape and the scrim cancel, and focus
 * returns to the control that opened it. `typeToConfirm` asks for an exact text (an email) before the confirm button
 * enables: for the actions nothing can undo. Keys are handled on the dialog (onKeyDown), never on window.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './AdminConfirm.module.css'

function ConfirmDialog({ title, body, confirmLabel = 'Confirm', danger = false, typeToConfirm = '', onCancel, onConfirm }) {
  const id = useId()
  const boxRef = useRef(null)
  const cancelRef = useRef(null)
  const [typed, setTyped] = useState('')

  useEffect(() => {
    const opener = document.activeElement
    cancelRef.current?.focus()
    return () => { if (opener && typeof opener.focus === 'function') opener.focus() }
  }, [])

  const ready = !typeToConfirm || typed.trim().toLowerCase() === typeToConfirm.trim().toLowerCase()

  function onKeyDown(e) {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onCancel(); return }
    if (e.key !== 'Tab') return
    const items = boxRef.current?.querySelectorAll('button:not(:disabled), input')
    if (!items?.length) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  return createPortal(
    <div className={styles.scrim} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <div
        ref={boxRef}
        className={`uct-sig ${styles.box}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-b`}
        onKeyDown={onKeyDown}
      >
        <h2 id={`${id}-t`} className={styles.title}>{title}</h2>
        <div id={`${id}-b`} className={styles.body}>{body}</div>
        {typeToConfirm && (
          <label className={styles.typeRow}>
            <span>Type <strong>{typeToConfirm}</strong> to confirm</span>
            <input
              className={styles.input}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && ready) { e.preventDefault(); onConfirm() } }}
              autoComplete="off"
              spellCheck={false}
              aria-label={`Type ${typeToConfirm} to confirm`}
            />
          </label>
        )}
        <div className={styles.actions}>
          <button ref={cancelRef} type="button" className={styles.btn} onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className={danger ? styles.btnDanger : styles.btnPrimary}
            onClick={onConfirm}
            disabled={!ready}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function useConfirm() {
  const [req, setReq] = useState(null)
  const confirm = useCallback((opts) => new Promise((resolve) => setReq({ ...opts, resolve })), [])
  const settle = (v) => { req?.resolve(v); setReq(null) }
  const dialog = req ? (
    <ConfirmDialog
      title={req.title}
      body={req.body}
      confirmLabel={req.confirmLabel}
      danger={req.danger}
      typeToConfirm={req.typeToConfirm}
      onCancel={() => settle(false)}
      onConfirm={() => settle(true)}
    />
  ) : null
  return [confirm, dialog]
}
