// app/src/alerts2/EditAlertWindow.jsx — Alerts v2: edit one waiting alert in the middle of the screen (owner 12-28: "fix
// and redesign the menu that pops up when the user clicks an alert to edit it… middle of screen"). The Create alert
// window's look, without the rail: what it is, the level and side, template / goes off / expires / sound, then
// Delete · Close · Save. Opened by openCreateAlert({ edit: alertRow }).
// Every state (owner 12-28: no more of the chart's old card): a waiting alert saves its changes; a TRIGGERED one is a
// record, so "Set again" creates a new alert of the same kind; an EXPIRED one "Renew"s (a new one, the old row
// cleared). A waiting LINE alert follows its drawing: move the line to change it, so only its options are shown.
// ⛔ ONE WRITER PER VERB: editPriceAlert / deletePriceAlert (hooks/priceAlertEdits.js). Save sends only what changed,
// so an untouched option is never rewritten (the same rule as the chart's alert card).
// Round 10 (2026-12-28): a note (shown when it goes off), the template kept on the server (`template_id`), and
// Pause / Resume for a waiting alert (kept, not checked: setPriceAlertPaused).
import { useEffect, useMemo, useRef, useState } from 'react'
import useAlertSettings, { soundFor } from './alertSettings'
import { templateById, templateOf, rememberTemplate, templateSummary } from './alertTemplates'
import { playSound, soundName } from './alertSounds'
import { editPriceAlert, deletePriceAlert, setPriceAlertPaused } from '../hooks/priceAlertEdits'
import { PCT_MOVE, EXPIRY_CHOICES, REPEAT_CHOICES, NOTE_MAX, levelOk, expiryFor, isMoveAlert, alertState, followsLine, newAlertBody, renewExpiry } from '../lib/alertKinds'
import { createPriceAlert } from '../hooks/useWatchlistAlerts'
import { alertRefusal } from '../lib/priceAlert'
import { alertPriceText } from '../lib/alertPrice'
import { menusOfPage } from '../components/chart/menusOf'
import s from './AlertSettings.module.css'
import c from './CreateAlert.module.css'

const fmtDay = (iso) => {
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
}

export default function EditAlertWindow({ alert: a, onClose }) {
  const { settings, soundOn, defaultSound } = useAlertSettings()
  const move = isMoveAlert(a)
  const sym = String(a.sym || '').toUpperCase()
  const startLevel = Number(a.target_price)
  const startSide = a.direction === 'below' ? 'below' : 'above'
  const startRepeat = !!a.repeat
  const state = alertState(a) || 'armed'
  const armed = state === 'armed'
  const line = followsLine(a)
  const hadExpiry = armed && !!a.expires_at
  const [dir, setDir] = useState(startSide)
  const [value, setValue] = useState(Number.isFinite(startLevel) ? String(+startLevel.toFixed(startLevel >= 1 || move ? 2 : 4)) : '')
  const startTplId = (templateOf(settings, a) || templateById(settings, settings.defaultTemplate))?.id
  const [tplId, setTplId] = useState(startTplId)
  const tpl = templateById(settings, tplId)
  const [fires, setFires] = useState(startRepeat ? 'every' : 'once')
  const [expires, setExpires] = useState(hadExpiry ? 'keep' : state === 'expired' ? renewExpiry(a).choice : 'never')
  const startNote = String(a.note || '')
  const [note, setNote] = useState(startNote)
  const [paused, setPaused] = useState(!!a.paused)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [confirmDel, setConfirmDel] = useState(false)       // Delete asks first: Delete → Delete? → gone
  const priceRef = useRef(null)
  useEffect(() => { priceRef.current?.focus(); priceRef.current?.select?.() }, [])

  const pickTemplate = (id) => {
    setTplId(id)
    const t = templateById(settings, id)
    setFires(t?.fires === 'every' ? 'every' : 'once')
    setExpires(t?.expires || 'never')
  }
  const level = Number(value)
  const ok = levelOk(move ? PCT_MOVE : 'price', value, dir)
  const changes = {}
  if (Math.abs(level - startLevel) > 1e-9 && value !== String(+startLevel.toFixed(startLevel >= 1 || move ? 2 : 4))) changes.target_price = level
  if (dir !== startSide) changes.direction = dir
  if ((fires === 'every') !== startRepeat) changes.repeat = fires === 'every'
  if (expires !== 'keep' && !(expires === 'never' && !hadExpiry)) changes.expires_at = expiryFor(expires)
  const tplChanged = !!tpl && tpl.id !== startTplId
  if (tplChanged) changes.template_id = tpl.id
  if (note.replace(/\s+/g, ' ').trim() !== startNote.trim()) changes.note = note.replace(/\s+/g, ' ').trim()
  const changed = !armed || Object.keys(changes).length > 0
  const sound = soundFor(settings, { template: tpl, direction: dir }, defaultSound)
  const summary = useMemo(() => templateSummary({ ...tpl, fires, expires: expires === 'keep' ? tpl?.expires : expires },
    soundOn ? soundName(sound) : 'sounds off'), [tpl, fires, expires, sound, soundOn])
  const sentence = move ? `${sym} ${dir === 'above' ? 'is up' : 'is down'} ${value || '…'}% on the day`
    : `${sym} crosses ${dir} ${value ? alertPriceText(sym, level, { dollar: false }) : '…'}`

  const save = async () => {
    if (!ok || !changed || busy) return
    setBusy(true); setMsg(null)
    if (!armed) {
      // Triggered = a record; expired = done. Either way a NEW alert of the same kind, with the options as set here.
      const r = await createPriceAlert(newAlertBody({ sym, kind: move ? PCT_MOVE : 'price', value: level, direction: dir, repeat: fires === 'every', expiry: expires, note, templateId: tpl?.id || null }))
      const refused = alertRefusal(r)
      if (refused) { setBusy(false); setMsg({ ok: false, text: refused }); return }
      if (state === 'expired') await deletePriceAlert(a.id)
      if (r?.alert?.id && tpl) rememberTemplate(r.alert.id, tpl.id)
      setBusy(false)
      onClose()
      return
    }
    if (Object.keys(changes).length > 0) {
      // The server takes level and side together; send both when either changed.
      const r = await editPriceAlert(a.id, { target_price: level, direction: dir, repeat: changes.repeat, expires_at: changes.expires_at,
        note: changes.note, template_id: changes.template_id })
      if (!r.ok) { setBusy(false); setMsg({ ok: false, text: r.error }); return }
    }
    if (tpl) rememberTemplate(a.id, tpl.id)
    setBusy(false)
    onClose()
  }
  const remove = async () => {
    if (busy) return
    if (!confirmDel) { setConfirmDel(true); return }
    setBusy(true)
    const done = await deletePriceAlert(a.id)
    setBusy(false)
    if (done) onClose()
    else setMsg({ ok: false, text: 'Could not delete it. Check your connection and try again.' })
  }
  const togglePause = async () => {
    if (busy || !armed) return
    setBusy(true); setMsg(null)
    const r = await setPriceAlertPaused(a.id, !paused)
    setBusy(false)
    if (r.ok) setPaused(!paused)
    else setMsg({ ok: false, text: r.error })
  }
  const onEnter = (e) => { if (e.key === 'Enter') save() }

  return (
    <div className={s.scrim} data-menus={menusOfPage()} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`${s.dialog} ${c.editDialog}`} role="dialog" aria-modal="true" aria-label={armed ? `Edit the ${sym} alert` : `The ${sym} alert`} tabIndex={-1}
        data-testid="edit-alert" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
        <div className={s.body}>
          <div className={`${s.head} ${c.editHead}`}>
            <span className={`${c.editLight} ${state === 'fired' ? c.editLightFired : state === 'expired' ? c.editLightExpired : paused ? c.editLightPaused : ''}`} aria-hidden="true" />
            <h2 className={s.h}>{sym}</h2>
            <span className={c.editKind}>{move ? '% move today' : line ? 'Trendline alert' : 'Price alert'} · {armed ? (paused ? 'Paused' : 'Waiting') : state === 'fired' ? `Triggered${a.triggered_at ? ` ${fmtDay(a.triggered_at)}` : ''}` : 'Expired'}</span>
            <span className={c.grow} />
            <button type="button" className={s.close} onClick={onClose} aria-label="Close">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <div className={`${s.scroll} ${c.editScroll}`}>
            {line && (
              <p className={c.lineNote}>This alert follows a line on your chart. {armed ? 'Move the line to change it.' : 'Right-click the line and choose Set alert… to set it again.'}</p>
            )}
            {!line && (<>
            <div className={s.card}>
              <label className={s.line}><span>Condition</span>
                <select className={s.select} value={dir} onChange={(e) => setDir(e.target.value)}>
                  {move ? <><option value="above">Moves up</option><option value="below">Moves down</option></>
                    : <><option value="above">Crosses above</option><option value="below">Crosses below</option></>}
                </select>
              </label>
              <label className={s.line}><span>{move ? 'By (percent)' : 'Price'}</span>
                <input ref={priceRef} className={s.field} type="number" inputMode="decimal" step={move ? '0.1' : '0.01'} min="0"
                  value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={onEnter} aria-invalid={!ok} data-testid="edit-alert-level" />
              </label>
              <label className={s.line}><span>Note</span>
                <input className={`${s.field} ${c.note}`} value={note} maxLength={NOTE_MAX} placeholder="Optional, shown when it goes off"
                  onChange={(e) => setNote(e.target.value)} onKeyDown={onEnter} data-testid="edit-alert-note" />
              </label>
            </div>
            {paused && <div className={s.hint}>Paused: kept as it is and not checked until you resume it.</div>}
            <div className={s.card}>
              <label className={s.line}><span>Template</span>
                <select className={s.select} value={tplId} onChange={(e) => pickTemplate(e.target.value)}>
                  {settings.templates.map((t) => <option key={t.id} value={t.id}>{(t.name || 'Untitled') + (t.id === settings.defaultTemplate && !/^default$/i.test((t.name || '').trim()) ? ' (default)' : '')}</option>)}
                </select>
              </label>
              <label className={s.line}><span>Goes off</span>
                <select className={s.select} value={fires} onChange={(e) => setFires(e.target.value)}>
                  {REPEAT_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label className={s.line}><span>Expires</span>
                <select className={s.select} value={expires} onChange={(e) => setExpires(e.target.value)}>
                  {hadExpiry && <option value="keep">{`Until ${fmtDay(a.expires_at)}`}</option>}
                  {EXPIRY_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <div className={s.line}><span>Sound</span>
                <span className={s.inline}>
                  <span className={s.hint}>{soundOn ? soundName(sound) : 'Sounds are off'}</span>
                  <button type="button" className={s.iconBtn} aria-label="Play the sound" onClick={() => playSound(sound, settings.volume)}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                  </button>
                </span>
              </div>
            </div>
            <div className={s.hint}>{summary}</div>
            </>)}
            {msg && <div role="alert" className={c.bad}>{msg.text}</div>}
          </div>
          <div className={c.editFoot}>
            <button type="button" className={confirmDel ? `${c.delete} ${c.deleteAsk}` : c.delete} onClick={remove} onBlur={() => setConfirmDel(false)} disabled={busy}
              data-testid="edit-alert-delete" aria-label={confirmDel ? `Confirm: delete the ${sym} alert` : undefined}>{confirmDel ? "Delete?" : "Delete"}</button>
            {armed && <button type="button" className={c.pause} onClick={togglePause} disabled={busy} data-testid="edit-alert-pause">{paused ? 'Resume' : 'Pause'}</button>}
            <span className={c.sentence}>{sentence}</span>
            <button type="button" className={s.ghost} onClick={onClose}>Close</button>
            {!line && <button type="button" className={c.create} disabled={!ok || !changed || busy} onClick={save} data-testid="edit-alert-save">{busy ? 'Saving…' : armed ? 'Save' : state === 'fired' ? 'Set again' : 'Renew'}</button>}
          </div>
        </div>
      </div>
    </div>
  )
}
