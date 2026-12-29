import { useRef, useState, useEffect } from 'react'
import UIcon from '../ui/UIcon'
import styles from './VisionAttachButton.module.css'
import Input from '../ui/Input'

/**
 * Paperclip on the orb cluster — attach a chart screenshot (file upload OR
 * clipboard paste) and get GPT-4o vision analysis inline. Posts to the
 * existing /api/voice/vision/upload endpoint.
 *
 * The returned analysis is shown in a popover near the orb so the user can
 * read it AND say "what do you think of that breakout?" — Compass then has
 * the visual context via the user's verbal recap.
 *
 * UX:
 *  - Click → file picker
 *  - Cmd/Ctrl+V while button is hovered/focused → paste image from clipboard
 *  - "Analyzing..." spinner while the upload + GPT-4o pass runs
 *  - Result panel shows: pattern, key levels, recommendation, confidence
 *
 * `onInUse(on)`: a picture is being picked, read or shown, so the orb stays where it is.
 * `inRow`: it stands in a row of the Compass sheet. The reading is then drawn under the row, and stays until the sheet is closed.
 */
export default function VisionAttachButton({ onInUse, inRow = false }) {
  const fileRef = useRef(null)
  const wrapRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [previewSrc, setPreviewSrc] = useState(null)
  const [picking, setPicking] = useState(false)   // the computer's own file window is open, and the pointer is over there

  const inUse = picking || open
  useEffect(() => { onInUse?.(inUse); return () => onInUse?.(false) }, [inUse, onInUse])
  // The file window was closed without a picture. React hands on no `cancel` from a field.
  useEffect(() => {
    const field = fileRef.current
    const off = () => setPicking(false)
    field?.addEventListener('cancel', off)
    return () => field?.removeEventListener('cancel', off)
  }, [])

  async function upload(file) {
    if (!file) return
    setResult(null)
    setOpen(true)   // before the size check: what is wrong with the picture is said in this box, and it stayed shut
    if (file.size > 5 * 1024 * 1024) {
      setError('It is larger than 5 MB. Take a smaller one.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      // Local preview
      const reader = new FileReader()
      reader.onload = (e) => setPreviewSrc(e.target.result)
      reader.readAsDataURL(file)

      const fd = new FormData()
      fd.append('image', file)
      const r = await fetch('/api/voice/vision/upload', {
        method: 'POST',
        body: fd,
        credentials: 'include',
      })
      if (!r.ok) {
        // The server's own sentence when it sends one ({detail: "image too large
        // (max 5MB)"}). This used to show the reply's raw text, JSON and all.
        // The request has already failed here, and the member is told so either way: a
        // body that is not JSON only means there is no sentence to quote.
        let said = null
        try {
          const refusal = await r.json()
          if (typeof refusal?.detail === 'string') said = refusal.detail
        } catch { /* not JSON: the sentence below is all there is */ }
        throw new Error(said || 'Could not read that image. Try again.')
      }
      const data = await r.json()
      setResult(data)
    } catch (e) {
      // a TypeError is the browser's ("Failed to fetch"): the picture never arrived
      setError(e instanceof TypeError ? 'It could not be sent. Check your connection and try again.' : e.message)
    } finally {
      setBusy(false)
    }
  }

  // Clipboard paste while the popover is open or the button is focused
  useEffect(() => {
    function onPaste(e) {
      if (!open && document.activeElement !== wrapRef.current?.querySelector('button')) return
      const items = e.clipboardData?.items || []
      for (const item of items) {
        if (item.type?.startsWith('image/')) {
          const blob = item.getAsFile()
          if (blob) {
            e.preventDefault()
            upload(blob)
            return
          }
        }
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [open])

  // Click outside / Escape closes
  useEffect(() => {
    if (!open || inRow) return
    function onClick(e) {
      if (!wrapRef.current?.contains(e.target)) setOpen(false)
    }
    function onKey(e) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, inRow])

  const onFile = (e) => {
    setPicking(false)
    const f = e.target.files?.[0]
    if (f) upload(f)
    if (fileRef.current) fileRef.current.value = ''
  }

  const onButtonClick = () => {
    if (busy) return
    if (open && result) {
      setOpen(false)
      return
    }
    setPicking(true)
    fileRef.current?.click()
  }

  return (
    <div ref={wrapRef} className={`${styles.wrap} ${inRow ? styles.inRow : ''}`}>
      <button
        type="button"
        className={styles.btn}
        onClick={onButtonClick}
        aria-label="Attach a chart screenshot for vision analysis (or paste from clipboard)"
        title="Attach chart for vision analysis · paste from clipboard supported"
      >
        <UIcon name="paperclip" size={16} gold={false} />
      </button>
      <Input aria-label="Attach image"
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={onFile}
      />
      {open && (
        <div className={styles.popover} role="dialog" aria-label="Chart vision result">
          {busy && (
            <div className={styles.busy}>
              <div className={styles.spinner} />
              <div className={styles.busyLabel}>Reading the chart…</div>
            </div>
          )}
          {!busy && error && (
            <div className={styles.error}>
              <div className={styles.errorTitle}>The picture could not be read</div>
              <div className={styles.errorBody}>{error}</div>
            </div>
          )}
          {!busy && result && (
            <div className={styles.result}>
              {previewSrc && (
                <img src={previewSrc} alt="" className={styles.preview} />
              )}
              <div className={styles.header}>
                <div className={styles.title}>
                  {result.pattern || result.recommendation || 'Chart analysis'}
                </div>
                {result.confidence != null && (
                  <div className={styles.confidence}>
                    {Math.round(Number(result.confidence) * 100)}% sure
                  </div>
                )}
              </div>
              {result.narration && (
                <div className={styles.narration}>{result.narration}</div>
              )}
              {result.key_levels && (
                <div className={styles.levels}>
                  {result.key_levels.entry != null && (
                    <span>Entry: ${result.key_levels.entry}</span>
                  )}
                  {result.key_levels.stop != null && (
                    <span>Stop: ${result.key_levels.stop}</span>
                  )}
                  {result.key_levels.target != null && (
                    <span>Target: ${result.key_levels.target}</span>
                  )}
                </div>
              )}
              {result.pattern && result.recommendation && (
                <div className={styles.rec}>{result.recommendation}</div>
              )}
              <div className={styles.hint}>
                Now ask Compass “What do you think of that chart?”. It has just read it.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
