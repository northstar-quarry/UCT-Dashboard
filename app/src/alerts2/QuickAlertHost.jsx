// app/src/alerts2/QuickAlertHost.jsx — Alerts v2: right-click the chart → Add alert → this small popup.
//
// The level comes from where the member clicked, the side from the last price (above the price → "crosses
// above"), and everything else from a TEMPLATE (their default, or one more pick). Set alert writes through the
// one writer (`createPriceAlert`); "More options" sets it the same way and opens it in the chart's alert card
// (AlertSpotlightCard), which edits level, side, once / every time and expiry.
import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { createPriceAlert } from '../hooks/useWatchlistAlerts'
import { alertRefusal } from '../lib/priceAlert'
import { setAlertSpotlight } from '../lib/alertSpotlight'
import { QUICK_EVENT, openAlertSettings } from './popBus'
import useAlertSettings from './alertSettings'
import { bodyFor, rememberTemplate, templateById, templateSummary } from './alertTemplates'
import { playSound, soundName, listMySounds, onMySoundsChange, NO_SOUND } from './alertSounds'
import { menusOfPage } from '../components/chart/menusOf'
import styles from './QuickAlert.module.css'

const W = 296

export default function QuickAlertHost() {
  const { settings, defaultSound, soundOn } = useAlertSettings()
  const [q, setQ] = useState(null)          // { sym, price, x, y, digits }
  const [price, setPrice] = useState('')
  const [side, setSide] = useState('above')
  const [tplId, setTplId] = useState(null)
  const [tplOpen, setTplOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [mine, setMine] = useState([])
  const ref = useRef(null)

  useEffect(() => {
    const onOpen = (e) => {
      const d = e.detail || {}
      if (!d.sym || !Number.isFinite(d.price)) return
      const digits = Number.isFinite(d.digits) ? d.digits : (d.price >= 1 ? 2 : 4)
      setQ({ ...d, digits })
      setPrice(d.price.toFixed(digits))
      setSide(Number.isFinite(d.currentPrice) && d.price < d.currentPrice ? 'below' : 'above')
      setTplId(null); setTplOpen(false); setMsg(''); setBusy(false)
    }
    window.addEventListener(QUICK_EVENT, onOpen)
    return () => window.removeEventListener(QUICK_EVENT, onOpen)
  }, [])
  useEffect(() => { let live = true; const load = () => listMySounds().then((m) => { if (live) setMine(m) }); load(); const off = onMySoundsChange(load); return () => { live = false; off() } }, [])

  const close = useCallback(() => { setQ(null); setTplOpen(false) }, [])
  useEffect(() => {
    if (!q) return undefined
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) close() }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [q, close])

  const tpl = templateById(settings, tplId || settings.defaultTemplate)
  const tplSound = tpl.sound || ''
  const soundKey = tplSound || settings.customDefault || defaultSound
  const soundLabel = !soundOn ? 'sounds off' : tplSound === NO_SOUND ? 'no sound' : soundName(soundKey, mine)
  const pos = useMemo(() => {
    if (!q) return null
    const vw = window.innerWidth, vh = window.innerHeight
    return { left: Math.max(8, Math.min(q.x + 6, vw - W - 8)), top: Math.max(8, Math.min(q.y + 6, vh - 260)) }
  }, [q])

  const set = async (thenEdit) => {
    const p = Number.parseFloat(price)
    if (!Number.isFinite(p) || p <= 0) { setMsg('Type a price above 0.'); return }
    setBusy(true); setMsg('')
    const r = await createPriceAlert(bodyFor({ sym: q.sym, price: p, direction: side }, tpl))
    setBusy(false)
    const refused = alertRefusal(r)
    if (refused) { setMsg(refused); return }
    if (r.alert?.id) rememberTemplate(r.alert.id, tpl.id)
    close()
    if (thenEdit && r.alert?.id) setAlertSpotlight({ id: r.alert.id, sym: q.sym, price: p })
  }

  if (!q || !pos) return null
  return createPortal(
    <div
      ref={ref}
      className={styles.pop}
      data-menus={menusOfPage()}
      style={{ left: pos.left, top: pos.top, width: W }}
      role="dialog"
      aria-label={`Alert on ${q.sym}`}
      data-testid="quick-alert"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}
    >
      <div className={styles.head}>
        <span className={styles.title}>Alert on {q.sym}</span>
        <button type="button" className={styles.icon} aria-label="Alert settings" title="Alert settings" onClick={() => { close(); openAlertSettings('templates') }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
        </button>
        <button type="button" className={styles.icon} aria-label="Close" onClick={close}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
      <div className={styles.row}>
        <select className={styles.select} aria-label="When the price" value={side} onChange={(e) => setSide(e.target.value)}>
          <option value="above">Crosses above</option>
          <option value="below">Crosses below</option>
        </select>
        <input
          className={styles.input} aria-label="Price" inputMode="decimal" value={price} autoFocus
          onChange={(e) => setPrice(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !busy) set(false) }}
        />
      </div>
      <div className={styles.tplWrap}>
        <button type="button" className={styles.tpl} aria-haspopup="listbox" aria-expanded={tplOpen} onClick={() => setTplOpen((o) => !o)}>
          <span className={styles.tplCap}>Template</span>
          <span className={styles.tplName}>{tpl.name || 'Untitled'}</span>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        {tplOpen && (
          <div className={styles.menu} role="listbox" aria-label="Templates">
            {settings.templates.map((t) => (
              <button key={t.id} type="button" role="option" aria-selected={t.id === tpl.id} className={styles.opt}
                onClick={() => { setTplId(t.id); setTplOpen(false) }}>
                <span>{t.name || 'Untitled'}{t.id === settings.defaultTemplate && <span className={styles.dim}> · default</span>}</span>
                {t.id === tpl.id && <svg className={styles.check} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>}
              </button>
            ))}
            <div className={styles.sep} />
            <button type="button" className={styles.opt} onClick={() => { close(); openAlertSettings('templates') }}>Edit templates…</button>
          </div>
        )}
      </div>
      <div className={styles.sum}>{templateSummary(tpl, soundLabel)}</div>
      {msg && <div className={styles.err} role="alert">{msg}</div>}
      <div className={styles.foot}>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => set(false)}>{busy ? 'Setting…' : 'Set alert'}</button>
        <button type="button" className={styles.icon} aria-label="Hear this template's sound" title="Hear the sound"
          onClick={() => { if (tplSound !== NO_SOUND) playSound(soundKey, settings.volume) }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16.5 8.5a5 5 0 0 1 0 7" /></svg>
        </button>
        <button type="button" className={styles.link} disabled={busy} onClick={() => set(true)}>More options</button>
      </div>
    </div>,
    document.body,
  )
}
