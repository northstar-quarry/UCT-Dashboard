/**
 * TradeScreenshots — the chart pictures kept with a closed trade, a field of its page's "Notes and tags".
 *
 * Three ways to add one — press to browse, drag-and-drop, and PASTE (⌘V a screenshot straight from the clipboard).
 * A press on a picture shows it large; its ✕ deletes it (a second press confirms, no window.confirm — dialog rule).
 * Screenshots key on the trade server-side (stable trade_ref), so this component only needs the route id.
 *
 * Endpoints (all cookie-auth, same-origin):
 *   GET    /api/j2/trades/{id}/attachments        → { attachments: [{id,url,label,createdAt}] }
 *   POST   /api/j2/trades/{id}/attachments         (multipart FormData field `file`) → attachment
 *   DELETE /api/j2/trades/attachments/{attachmentId}
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import { sectionFetcher } from '../../../../components/research/sections/sectionFetch'
import UIcon from '../../../../components/ui/UIcon'
import p from '../pageParts.module.css'
import styles from './TradeScreenshots.module.css'
import Input from '../../../../components/ui/Input'

// Keys the page's prev/next handler owns — while the zone is focused (so the
// user can paste), swallow these so a keystroke doesn't navigate away mid-paste.
const NAV_KEYS = new Set(['j', 'k', 'ArrowLeft', 'ArrowRight'])

/** One picture, large, over the page. Its keys are its own (Esc closes it, not the page), and focus goes back to the
 *  small one it was opened from. */
function Preview({ shot, onClose }) {
  const close = useRef(null)
  useEffect(() => {
    const from = document.activeElement
    close.current?.focus()
    return () => from?.focus?.()
  }, [])
  const onKeyDown = (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    if (e.key === 'Tab') e.preventDefault()   // its close button is the only thing to stand on
  }
  return createPortal(
    <div className={styles.preview} role="dialog" aria-modal="true" aria-label="Screenshot preview" tabIndex={-1} onClick={onClose} onKeyDown={onKeyDown}>
      <img src={shot.url} alt={shot.label || 'Trade screenshot'} onClick={(e) => e.stopPropagation()} />
      <button ref={close} type="button" className={styles.previewClose} onClick={onClose} aria-label="Close preview" title="Close"><UIcon name="x" size={16} gold={false} /></button>
    </div>,
    document.body,
  )
}

export default function TradeScreenshots({ tradeId }) {
  const key = tradeId ? `/api/j2/trades/${encodeURIComponent(tradeId)}/attachments` : null
  const { data, error: unread, mutate } = useSWR(key, sectionFetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  const attachments = data?.attachments || []

  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState(null)
  const [dragActive, setDragActive] = useState(false)
  const [preview, setPreview] = useState(null)       // the picture being looked at
  const [pendingDelete, setPendingDelete] = useState(null)  // id armed for confirm
  const inputRef = useRef(null)
  const confirmTimer = useRef(null)

  useEffect(() => () => clearTimeout(confirmTimer.current), [])

  const upload = useCallback(
    async (file) => {
      if (!file) return
      setError(null)
      setUploading(true)
      try {
        const fd = new FormData()
        fd.append('file', file)
        const res = await fetch(`/api/j2/trades/${encodeURIComponent(tradeId)}/attachments`, {
          method: 'POST',
          credentials: 'include',
          body: fd,
        })
        if (!res.ok) {
          let msg = 'The screenshot was not added. Try again.'
          try { const j = await res.json(); if (j?.detail) msg = j.detail } catch { /* non-JSON */ }
          setError(msg)
          return
        }
        await mutate()
        // fire-and-forget telemetry
        fetch('/api/j2/telemetry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ event: 'screenshot_added' }),
        }).catch(() => {})
      } catch {
        setError('The screenshot was not added. Try again.')
      } finally {
        setUploading(false)
      }
    },
    [tradeId, mutate],
  )

  const remove = useCallback(
    async (id) => {
      setError(null)
      try {
        const res = await fetch(`/api/j2/trades/attachments/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'include',
        })
        if (!res.ok) { setError('That screenshot was not removed. Try again.'); return }
        await mutate()
      } catch {
        setError('That screenshot was not removed. Try again.')
      }
    },
    [mutate],
  )

  const onDeleteClick = useCallback(
    (id) => {
      clearTimeout(confirmTimer.current)
      if (pendingDelete === id) {
        setPendingDelete(null)
        remove(id)
      } else {
        setPendingDelete(id)
        confirmTimer.current = setTimeout(() => setPendingDelete(null), 3000)
      }
    },
    [pendingDelete, remove],
  )

  // Take the first image from a FileList (the endpoint stores one file per POST).
  const takeFiles = useCallback((files) => { if (files && files[0]) upload(files[0]) }, [upload])

  const onDrop = useCallback((e) => {
    e.preventDefault()
    setDragActive(false)
    takeFiles(e.dataTransfer?.files)
  }, [takeFiles])

  const onPaste = useCallback((e) => {
    const files = e.clipboardData?.files
    if (files && files.length) {
      e.preventDefault()
      takeFiles(files)
    }
  }, [takeFiles])

  const zoneHandlers = {
    onPaste,
    onDrop,
    onDragOver: (e) => { e.preventDefault(); if (!dragActive) setDragActive(true) },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragActive(false) },
    // Keep prev/next keys from firing while the zone is focused for pasting.
    onKeyDown: (e) => { if (NAV_KEYS.has(e.key)) e.stopPropagation() },
  }

  return (
    <div className={styles.root} data-drag={dragActive || undefined} {...zoneHandlers}>
      <Input aria-label="Add screenshots"
        ref={inputRef}
        type="file"
        accept="image/*"
        className={styles.hiddenInput}
        onChange={(e) => { takeFiles(e.target.files); e.target.value = '' }}
      />

      {attachments.length > 0 && (
        <div className={styles.grid}>
          {attachments.map((att) => {
            const armed = pendingDelete === att.id
            return (
              <div key={att.id} className={styles.thumb}>
                <button type="button" className={styles.thumbBtn} onClick={() => setPreview(att)} aria-label={`View screenshot${att.label ? ` ${att.label}` : ''}`}>
                  <img src={att.url} alt={att.label || 'Trade screenshot'} />
                </button>
                <button type="button" className={styles.remove} data-armed={armed || undefined} onClick={() => onDeleteClick(att.id)}
                  aria-label={armed ? 'Click again to delete' : 'Remove screenshot'} title={armed ? 'Click again to delete' : 'Remove screenshot'}>
                  {armed ? 'Delete?' : <UIcon name="x" size={12} gold={false} />}
                </button>
              </div>
            )
          })}
        </div>
      )}

      {unread && (
        <p className={p.wrong} role="alert">The screenshots could not be loaded. <button type="button" className={p.link} onClick={() => mutate()}>Try again</button></p>
      )}
      <button type="button" className={styles.drop} onClick={() => inputRef.current?.click()} disabled={uploading}
        aria-label={attachments.length ? 'Add another screenshot' : 'Add a screenshot'}>
        <UIcon name="plus" size={13} gold={false} />
        <span>{uploading ? 'Adding…' : 'Paste or drop a chart screenshot'}</span>
      </button>
      {error && <p className={p.wrong} role="alert">{error}</p>}

      {preview && <Preview shot={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}
