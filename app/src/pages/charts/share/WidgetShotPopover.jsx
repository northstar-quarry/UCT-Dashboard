import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import { AuthContext } from '../../../context/AuthContext'
import { popoverSpot } from './widgetShotContext'
import SendToDiscord from './SendToDiscord'
import menu from '../WorkspaceShotButton.module.css'
import s from './WidgetShotButton.module.css'

const NO_COPY = 'Copy isn’t available here. Use Download PNG'

/** Taken on open, copied to the clipboard at once, then: the picture, Copy image, Download PNG. `take(user)` → { blob, … }. */
export default function WidgetShotPopover({ anchor, take, onClose }) {
  const doc = anchor.ownerDocument
  const [state, setState] = useState({ status: 'busy' })   // busy | ready (shot, url) | error
  const [note, setNote] = useState('')
  const ref = useRef(null)
  const jobRef = useRef(null)   // one picture per opening, however often the effect runs
  const [spot] = useState(() => popoverSpot(anchor.getBoundingClientRect(), doc.defaultView || window))
  const closeRef = useRef(onClose)
  const user = useContext(AuthContext)?.user
  const takeRef = useRef(null)
  useLayoutEffect(() => { closeRef.current = onClose; takeRef.current = () => take(user) })

  useEffect(() => {
    let live = true
    let url = null
    ;(async () => {
      try {
        const [mod, shot] = await Promise.all([import('../workspaceShot'), (jobRef.current ??= takeRef.current())])
        if (!live) return
        try { url = URL.createObjectURL(shot.blob) } catch { /* no object URLs: no thumbnail */ }
        setState({ status: 'ready', shot, url })
        const copied = await mod.copyPng(shot.blob)
        if (live) setNote(copied ? 'Copied to your clipboard' : NO_COPY)
      } catch (err) {
        if (import.meta.env?.DEV) console.warn('[widget-shot]', err)
        if (live) setState({ status: 'error' })
      }
    })()
    return () => { live = false; if (url) { try { URL.revokeObjectURL(url) } catch { /* jsdom */ } } }
  }, [])

  // the keyboard is where the actions are, so Esc is heard here (in a popped-out window too)
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [])
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchor.focus?.() } }

  useEffect(() => {
    // the camera itself toggles, so a press on it is not an outside press
    const onDown = (e) => { if (!ref.current?.contains(e.target) && !anchor.contains(e.target)) closeRef.current() }
    doc.addEventListener('pointerdown', onDown, true)
    return () => { doc.removeEventListener('pointerdown', onDown, true) }
  }, [doc, anchor])

  const copy = useCallback(async () => {
    const { copyPng } = await import('../workspaceShot')
    setNote((await copyPng(state.shot.blob)) ? 'Copied to your clipboard' : NO_COPY)
  }, [state])
  const download = useCallback(async () => {
    const { downloadBlob } = await import('../workspaceShot')
    try { await downloadBlob(state.shot.blob, state.shot.filename); setNote('Saved') } catch { setNote('Couldn’t save. Try again') }
  }, [state])

  return createPortal(
    <div ref={ref} className={`${menu.menu} ${s.pop}`} style={{ right: 'auto', top: 'auto', maxHeight: `calc(100vh - ${(spot.top ?? spot.bottom) + 8}px)`, ...spot }} role="dialog" tabIndex={-1} onKeyDown={onKey} aria-label="Picture of this widget"
      data-testid="widget-shot-menu" data-shot-exclude="">
      {state.status === 'busy' && <div className={menu.status} role="status">Making the picture…</div>}
      {state.status === 'error' && <div className={menu.status} role="alert">Couldn’t make the picture. Try again</div>}
      {state.status === 'ready' && (<>
        {state.url && <img className={menu.thumb} src={state.url} alt="Preview of the picture" />}
        <div className={menu.meta} role="status">{note || `${state.shot.width} × ${state.shot.height}`}</div>
        <button type="button" className={menu.item} onClick={copy}>
          <span className={menu.glyph}><UIcon name="copy" size={15} gold={false} /></span>Copy image
        </button>
        <button type="button" className={menu.item} onClick={download}>
          <span className={menu.glyph}><UIcon name="download" size={15} gold={false} /></span>Download PNG
        </button>
        <SendToDiscord shot={state.shot} view={doc.defaultView || window} />
      </>)}
    </div>,
    doc.body,
  )
}
