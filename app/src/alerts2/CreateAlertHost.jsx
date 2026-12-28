// app/src/alerts2/CreateAlertHost.jsx — the Create alert window (owner 12-28: "a button that says Create alert and a
// menu pops up where the user can use all alert capabilities we have"). One window, a rail of every kind we can check:
//   · Price level      — crosses above / below a price          (POST /api/watchlist-alerts, alert_type price)
//   · % move today     — moves up / down by a percent on the day (POST /api/watchlist-alerts, alert_type pct_move)
//   · Indicator        — the chart's own indicator alert form   (IndicatorAlertPopover, POST /api/indicator-alerts)
//   · Trendline        — needs a line on a chart, so it says how (a line alert is made from the line itself)
// Price and % move take a template (goes off, expires, sound, center alert) and can change any of it here.
import { useEffect, useMemo, useRef, useState } from 'react'
import { CREATE_EVENT } from './popBus'
import useAlertSettings from './alertSettings'
import { templateById, rememberTemplate, templateSummary } from './alertTemplates'
import { playSound, soundName } from './alertSounds'
import { soundFor } from './alertSettings'
import { createPriceAlert } from '../hooks/useWatchlistAlerts'
import { alertRefusal } from '../lib/priceAlert'
import { PCT_MOVE, EXPIRY_CHOICES, REPEAT_CHOICES, levelOk, newAlertBody } from '../lib/alertKinds'
import IndicatorAlertPopover from '../components/chart/IndicatorAlertPopover'
import EditAlertWindow from './EditAlertWindow'
import s from './AlertSettings.module.css'
import c from './CreateAlert.module.css'

const KINDS = [
  ['price', 'Price level', 'When the price crosses a level you pick.'],
  [PCT_MOVE, '% move today', 'When the stock is up or down by a percent on the day.'],
  ['indicator', 'Indicator', 'When an indicator crosses a value: RSI, moving averages, MACD and the rest.'],
  ['trendline', 'Trendline', 'When the price crosses a line you drew on a chart.'],
]

export default function CreateAlertHost() {
  const [open, setOpen] = useState(null)
  useEffect(() => {
    const on = (e) => setOpen({ ...(e.detail || {}), at: Date.now() })
    window.addEventListener(CREATE_EVENT, on)
    return () => window.removeEventListener(CREATE_EVENT, on)
  }, [])
  if (!open) return null
  // openCreateAlert({ edit: row }): the same host opens the edit window for one waiting alert.
  if (open.edit) return <EditAlertWindow key={open.at} alert={open.edit} onClose={() => setOpen(null)} />
  return <CreateAlertWindow key={open.at} start={open} onClose={() => setOpen(null)} />
}

function CreateAlertWindow({ start, onClose }) {
  const { settings, soundOn, defaultSound } = useAlertSettings()
  const [kind, setKind] = useState(KINDS.some(([k]) => k === start.kind) ? start.kind : 'price')
  const [sym, setSym] = useState(String(start.sym || '').toUpperCase())
  const [dir, setDir] = useState('above')
  const [value, setValue] = useState(start.price != null ? String(start.price) : '')
  const [tplId, setTplId] = useState(settings.defaultTemplate)
  const tpl = templateById(settings, tplId)
  const [fires, setFires] = useState(tpl?.fires === 'every' ? 'every' : 'once')
  const [expires, setExpires] = useState(tpl?.expires || 'never')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)                 // { ok, text }
  const dialogRef = useRef(null)
  const symRef = useRef(null)

  useEffect(() => { symRef.current?.focus() }, [kind])
  const pickTemplate = (id) => {
    setTplId(id)
    const t = templateById(settings, id)
    setFires(t?.fires === 'every' ? 'every' : 'once')
    setExpires(t?.expires || 'never')
  }
  const move = kind === PCT_MOVE
  const cleanSym = sym.trim().toUpperCase()
  const ready = !!cleanSym && levelOk(kind, value, dir) && !busy
  const sound = soundFor(settings, { template: tpl, direction: dir }, defaultSound)
  const summary = useMemo(() => {
    const t = { ...tpl, fires, expires }
    return templateSummary(t, soundOn ? soundName(sound) : 'sounds off')
  }, [tpl, fires, expires, sound, soundOn])
  const sentence = !cleanSym ? 'Pick a symbol.'
    : move ? `${cleanSym} ${dir === 'above' ? 'is up' : 'is down'} ${value || '…'}% on the day`
    : `${cleanSym} crosses ${dir} ${value || '…'}`

  const create = async () => {
    if (!ready) return
    setBusy(true); setMsg(null)
    const r = await createPriceAlert(newAlertBody({ sym: cleanSym, kind: move ? PCT_MOVE : 'price', value, direction: dir, repeat: fires === 'every', expiry: expires }))
    const refused = alertRefusal(r)
    setBusy(false)
    if (refused) { setMsg({ ok: false, text: refused }); return }
    if (r?.alert?.id && tpl) rememberTemplate(r.alert.id, tpl.id)
    setMsg({ ok: true, text: `Alert set: ${sentence}.` })
    setValue('')
  }

  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose() }
  }
  return (
    <div className={s.scrim} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialogRef} className={`${s.dialog} ${c.dialog}`} role="dialog" aria-modal="true" aria-label="Create alert" tabIndex={-1} onKeyDown={onKey}
        data-testid="create-alert">
        <nav className={s.rail} aria-label="Kind of alert">
          <div className={s.railTitle}>Create alert</div>
          {KINDS.map(([k, label]) => (
            <button key={k} type="button" className={`${s.railItem}${kind === k ? ' ' + s.railOn : ''}`} aria-current={kind === k ? 'true' : undefined}
              onClick={() => { setKind(k); setMsg(null) }}>{label}</button>
          ))}
        </nav>
        <div className={s.body}>
          <div className={s.head}>
            <h2 className={s.h}>{KINDS.find(([k]) => k === kind)[1]}</h2>
            <button type="button" className={s.close} onClick={onClose} aria-label="Close">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <div className={s.scroll}>
            <p className={s.lede}>{KINDS.find(([k]) => k === kind)[2]}</p>

            {(kind === 'price' || kind === PCT_MOVE) && (
              <>
                <div className={s.card}>
                  <label className={s.line}><span>Symbol</span>
                    <input ref={symRef} className={`${s.field} ${c.sym}`} value={sym} placeholder="Ticker" maxLength={10} spellCheck={false}
                      onChange={(e) => setSym(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === 'Enter') create() }} />
                  </label>
                  <label className={s.line}><span>Condition</span>
                    <select className={s.select} value={dir} onChange={(e) => setDir(e.target.value)}>
                      {move ? <><option value="above">Moves up</option><option value="below">Moves down</option></>
                        : <><option value="above">Crosses above</option><option value="below">Crosses below</option></>}
                    </select>
                  </label>
                  <label className={s.line}><span>{move ? 'By (percent)' : 'Price'}</span>
                    <input className={s.field} type="number" inputMode="decimal" step={move ? '0.1' : '0.01'} min="0" value={value}
                      placeholder={move ? 'e.g. 3' : 'e.g. 150.00'} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') create() }} />
                  </label>
                </div>

                <div className={s.cap}>Options</div>
                <div className={s.card}>
                  <label className={s.line}><span>Template</span>
                    <select className={s.select} value={tplId} onChange={(e) => pickTemplate(e.target.value)}>
                      {settings.templates.map((t) => <option key={t.id} value={t.id}>{(t.name || 'Untitled') + (t.id === settings.defaultTemplate ? ' (default)' : '')}</option>)}
                    </select>
                  </label>
                  <label className={s.line}><span>Goes off</span>
                    <select className={s.select} value={fires} onChange={(e) => setFires(e.target.value)}>
                      {REPEAT_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </label>
                  <label className={s.line}><span>Expires</span>
                    <select className={s.select} value={expires} onChange={(e) => setExpires(e.target.value)}>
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

                <div className={c.foot}>
                  <span className={c.sentence}>{sentence}</span>
                  <button type="button" className={s.ghost} onClick={onClose}>Close</button>
                  <button type="button" className={c.create} disabled={!ready} onClick={create} data-testid="create-alert-submit">{busy ? 'Setting…' : 'Create alert'}</button>
                </div>
                {msg && <div role={msg.ok ? 'status' : 'alert'} className={msg.ok ? c.ok : c.bad}>{msg.text}</div>}
              </>
            )}

            {kind === 'indicator' && (
              <>
                <div className={s.card}>
                  <label className={s.line}><span>Symbol</span>
                    <input ref={symRef} className={`${s.field} ${c.sym}`} value={sym} placeholder="Ticker" maxLength={10} spellCheck={false}
                      onChange={(e) => setSym(e.target.value.toUpperCase())} />
                  </label>
                </div>
                {cleanSym
                  ? <div className={c.indicatorHost}><IndicatorAlertPopover key={cleanSym} sym={cleanSym} onClose={onClose} /></div>
                  : <div className={s.hint}>Type a symbol to pick an indicator.</div>}
              </>
            )}

            {kind === 'trendline' && (
              <div className={s.card}>
                <div className={c.steps}>
                  <div>1. Open the chart and pick the trendline tool from the drawing tools.</div>
                  <div>2. Draw the line.</div>
                  <div>3. Right-click the line and choose <b>Set alert…</b>. The alert follows the line as it slopes.</div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
