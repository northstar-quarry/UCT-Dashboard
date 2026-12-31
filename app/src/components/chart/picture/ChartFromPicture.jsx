// CREATE FROM PICTURE (owner 2026-12-30): a screenshot of a chart from TradingView, DeepVue, TC2000 … in, a UCT chart
// template that matches it out. The server reads the picture once (`/api/chart-picture/read`); `pictureTemplate.js` turns
// the answer into settings. The member sees their picture beside the list of what was matched, what was a guess and what
// could not be matched, and nothing is saved or changed until they press a button.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../ui/UIcon'
import useFocusTrap from '../../mobile/useFocusTrap'
import { menusOfPage } from '../menusOf'
import { CHART_TEMPLATE_NAME_MAX } from '../chartTemplateApply'
import { templateFromPicture, freeName } from './pictureTemplate'
import styles from './ChartFromPicture.module.css'

const ENDPOINT = '/api/chart-picture/read'
const ACCEPT = 'image/png,image/jpeg,image/webp'
const UNREAD = "The picture couldn't be read just now. Try again in a minute."
const OFFLINE = "The picture couldn't be sent. Check your connection and try again."

async function readPicture(file, signal) {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(ENDPOINT, { method: 'POST', body: form, signal })
  // (an answer that is not JSON throws, and the caller says the picture couldn't be sent)
  if (res.ok) {
    const body = await res.json()
    return body?.ok ? body : { ok: false, reason: body?.reason || UNREAD }
  }
  if (res.status === 428) return { ok: false, reason: 'Reading a picture needs your OK to use AI. Press Read picture to be asked again.' }
  if (res.status >= 500) return { ok: false, reason: UNREAD }
  const { detail } = await res.json()
  return { ok: false, reason: typeof detail === 'string' ? detail : UNREAD }
}

export default function ChartFromPicture({ onClose, onSave, onUse, takenNames = [], measurePane = null, themeVars = null, menus = menusOfPage() }) {
  const [picture, setPicture] = useState(null)   // { file, url }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState(null)
  const [typed, setTyped] = useState(null)       // the member's own name for it; null = the suggested one
  const [over, setOver] = useState(false)
  const layer = useRef(null)
  const asking = useRef(null)

  const made = useMemo(() => {
    if (!answer) return null
    const p = answer.measured?.price_pane, low = answer.measured?.lower_panes || []
    const tall = p ? (p[3] - p[1]) / ((p[3] - p[1]) + low.reduce((s, b) => s + b[3] - b[1], 0)) : 1
    const room = measurePane?.()
    return templateFromPicture(answer, { pane: room ? { w: room.w, h: room.h * tall } : null })
  }, [answer, measurePane])

  const read = useCallback(async (file) => {
    asking.current?.abort()
    const mine = new AbortController()
    asking.current = mine
    layer.current?.focus({ preventScroll: true })   // the button just pressed is about to go; the keyboard stays in here
    setBusy(true); setError(''); setAnswer(null); setTyped(null)
    let out
    try { out = await readPicture(file, mine.signal) } catch { out = { ok: false, reason: OFFLINE } }
    if (asking.current !== mine || mine.signal.aborted) return
    setBusy(false)
    if (out.ok) setAnswer(out)
    else setError(out.reason)
  }, [])

  const take = useCallback((file) => {
    if (!file || !String(file.type || '').startsWith('image/')) { if (file) setError('Choose a picture: PNG, JPG or WebP.'); return }
    setPicture({ file, url: URL.createObjectURL(file) })
    read(file)
  }, [read])

  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.url) }, [picture])
  useEffect(() => () => asking.current?.abort(), [])

  // A screenshot on the clipboard: Ctrl/Cmd+V anywhere while this is open.
  useEffect(() => {
    const onPaste = (e) => {
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'))
      if (file) { e.preventDefault(); take(file) }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [take])
  useEffect(() => {
    const back = document.activeElement
    layer.current?.focus({ preventScroll: true })
    return () => { if (back?.isConnected) back.focus?.({ preventScroll: true }) }
  }, [])
  useFocusTrap(true, layer)

  const suggested = made ? freeName(made.name, takenNames) : ''
  const name = typed ?? suggested
  const finish = (use) => {
    const template = { name: name.trim() || suggested, settings: made.settings }
    onSave?.(template)
    if (use) onUse?.(template, made.tf)
    onClose?.()
  }
  // The keyboard is always inside this window (the trap, and `read`), so its Escape is heard here and needs no page-wide
  // listener. Chart Settings below reads `defaultPrevented` and stays open.
  const onKeyDown = (e) => { if (e.key === 'Escape') { e.preventDefault(); onClose?.() } }
  const guesses = made ? made.items.filter((i) => i.guess).length : 0
  const chooser = (label) => (
    <label className={styles.choose}>
      <input type="file" accept={ACCEPT} className={styles.file} aria-label={label}
        onChange={(e) => { take(e.target.files?.[0]); e.target.value = '' }} />
      {label}
    </label>
  )

  return createPortal(
    <div ref={layer} tabIndex={-1} className={styles.backdrop} data-chart-settings-popout="" data-menus={menus} onMouseDown={onClose} onKeyDown={onKeyDown} role="dialog" aria-modal="true" aria-label="Create a chart template from a picture">
      <div className={styles.panel} style={(!menus && themeVars) || undefined} onMouseDown={(e) => e.stopPropagation()}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false) }}
        onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer?.files?.[0]) }}>
        <div className={styles.header}>
          <span className={styles.title}>Create from picture</span>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close"><UIcon name="x" size={12} strokeWidth={2} gold={false} /></button>
        </div>

        {!picture ? (
          <div className={`${styles.drop} ${over ? styles.dropOver : ''}`}>
            <UIcon name="camera" size={26} gold={false} aria-hidden="true" />
            <p className={styles.dropTitle}>Drop a screenshot of a chart here, or paste it</p>
            <p className={styles.dim}>One chart, with its legend and watermark in view. TradingView, DeepVue, TC2000 and others.</p>
            {chooser('Choose a picture')}
            {error && <p className={styles.error} role="alert">{error}</p>}
          </div>
        ) : (
          <div className={styles.body}>
            <div className={`${styles.shot} ${over ? styles.dropOver : ''}`}>
              <img src={picture.url} alt="The chart you uploaded" />
            </div>
            <div className={styles.found}>
              {busy && <div className={styles.reading} role="status"><span className={styles.bar} aria-hidden="true" />Reading the chart…</div>}
              {error && (
                <div className={styles.error} role="alert">
                  <p>{error}</p>
                  <button type="button" className={styles.btn} onClick={() => read(picture.file)}>Read picture</button>
                </div>
              )}
              {made && (<>
                <h4 className={styles.sub}>Matched</h4>
                <ul className={styles.list}>
                  {made.items.map((it, i) => (
                    <li key={`${it.label}-${i}`}>
                      <span className={styles.swatch} style={it.color ? { background: it.color } : undefined} data-none={it.color ? undefined : ''} aria-hidden="true" />
                      <span className={styles.what}>{it.label}</span>
                      {it.guess && <span className={styles.guess}>Best guess</span>}
                    </li>
                  ))}
                </ul>
                {made.missing.length > 0 && (<>
                  <h4 className={styles.sub}>Not matched</h4>
                  <ul className={styles.missing}>{made.missing.map((m) => <li key={m}>{m}</li>)}</ul>
                </>)}
                {guesses > 0 && <p className={styles.dim}>A best guess was read from the line itself. You can change it in Chart settings after.</p>}
              </>)}
            </div>
          </div>
        )}

        {picture && (
          <div className={styles.footer}>
            {chooser('Choose another picture')}
            {made && (
              <div className={styles.save}>
                <input className={styles.name} value={name} maxLength={CHART_TEMPLATE_NAME_MAX} aria-label="Template name" placeholder="Template name" onChange={(e) => setTyped(e.target.value)} />
                <button type="button" className={styles.btn} onClick={() => finish(false)}>Save</button>
                <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={() => finish(true)}>Save and use on this chart</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
