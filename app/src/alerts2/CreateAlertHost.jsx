// app/src/alerts2/CreateAlertHost.jsx — the Create alert window (owner 12-28: "a button that says Create alert and a
// menu pops up where the user can use all alert capabilities we have"). One window, a rail of every kind we can check:
//   · Price level      — crosses above / below a price          (POST /api/watchlist-alerts, alert_type price)
//   · % move today     — moves up / down by a percent on the day (POST /api/watchlist-alerts, alert_type pct_move)
//   · Indicator        — the chart's own indicator alert form   (IndicatorAlertPopover, POST /api/indicator-alerts)
//   · Trendline        — needs a line on a chart, so it says how (a line alert is made from the line itself)
// Price and % move take a template (goes off, expires, sound, center alert) and can change any of it under
// "More options"; a note rides with the alert into the center alert, the bell, email and Discord.
// Trendline lists the lines drawn on the symbol; "Set alert" asks the chart showing it (`uct:drawing-alert`, StockChart)
// because only a chart has the bars a line is read against.
import { useEffect, useMemo, useRef, useState } from 'react'
import { CREATE_EVENT } from './popBus'
import useAlertSettings from './alertSettings'
import { templateById, rememberTemplate, templateSummary } from './alertTemplates'
import { playSound, soundName } from './alertSounds'
import { soundFor } from './alertSettings'
import { createPriceAlert } from '../hooks/useWatchlistAlerts'
import { alertRefusal } from '../lib/priceAlert'
import { PCT_MOVE, EXPIRY_CHOICES, REPEAT_CHOICES, NOTE_MAX, levelOk, newAlertBody } from '../lib/alertKinds'
import IndicatorAlertPopover from '../components/chart/IndicatorAlertPopover'
import useChartDrawings from '../components/chart/useChartDrawings'
import { alertKindFor } from '../components/chart/drawingAlertAnchors'
import useSWR from 'swr'
import { ALL_ALERTS_KEY } from '../hooks/useWatchlistAlerts'
import EditAlertWindow from './EditAlertWindow'
import { menusOfPage } from '../components/chart/menusOf'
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

const LINE_NAME = { horizontal: 'Horizontal line', hray: 'Horizontal ray', trendline: 'Trendline', ray: 'Ray', extended: 'Extended line' }
const fmtLvl = (p) => (Number.isFinite(+p) ? String(+(+p).toFixed(+p >= 1 ? 2 : 4)) : '…')

/** The lines drawn on `sym` that an alert can follow, each with Set alert (above / below). */
function LineList({ sym }) {
  const { drawings } = useChartDrawings(sym)
  const { data } = useSWR(ALL_ALERTS_KEY, (url) => fetch(url, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : [])))
  const lines = (drawings || []).filter((d) => LINE_NAME[d.type] && alertKindFor(d.type))
  const taken = new Set((Array.isArray(data) ? data : [])
    .filter((a) => a?.is_active && a.drawing_id).map((a) => String(a.drawing_id).split('#')[0]))
  const [state, setState] = useState({})               // drawing id -> { busy?, ok?, text? }
  const setAlert = async (d, direction) => {
    const detail = { sym, drawingId: d.id, direction, claimed: false, result: null }
    window.dispatchEvent(new CustomEvent('uct:drawing-alert', { detail }))
    if (!detail.claimed) {
      setState((m) => ({ ...m, [d.id]: { ok: false, text: `Open ${sym} on a chart, then set it here or right-click the line.` } }))
      return
    }
    setState((m) => ({ ...m, [d.id]: { busy: true } }))
    const r = await detail.result
    setState((m) => ({ ...m, [d.id]: r?.ok ? { ok: true, text: 'Alert set. It follows the line.' } : { ok: false, text: r?.error || 'Alert not set.' } }))
  }
  if (!lines.length) {
    return (
      <div className={s.card}>
        <div className={c.steps}>
          <div>No lines on {sym} yet.</div>
          <div>1. Open {sym} on a chart and pick the trendline or horizontal line tool.</div>
          <div>2. Draw the line. It shows up here, ready for an alert.</div>
        </div>
      </div>
    )
  }
  return (
    <div className={s.card} data-testid="create-alert-lines">
      {lines.map((d) => {
        const pts = d.points || []
        const lvl = pts.length > 1 && d.type !== 'horizontal' && d.type !== 'hray'
          ? `${fmtLvl(pts[0]?.price)} → ${fmtLvl(pts[1]?.price)}` : fmtLvl(pts[0]?.price)
        const st = state[d.id] || {}
        return (
          <div key={d.id} className={c.lineRow} data-testid="create-alert-line">
            <span className={c.lineName}>{LINE_NAME[d.type]}<span className={c.lineLvl}>{lvl}</span>
              {taken.has(d.id) && <span className={c.lineOn}>has an alert</span>}</span>
            {st.text ? <span className={st.ok ? c.lineOk : c.lineBad}>{st.text}</span> : (
              <span className={c.lineActs}>
                <button type="button" className={c.lineBtn} disabled={st.busy} onClick={() => setAlert(d, 'above')}>Crosses above</button>
                <button type="button" className={c.lineBtn} disabled={st.busy} onClick={() => setAlert(d, 'below')}>Crosses below</button>
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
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
  const [note, setNote] = useState('')
  const [more, setMore] = useState(false)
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
    const r = await createPriceAlert(newAlertBody({ sym: cleanSym, kind: move ? PCT_MOVE : 'price', value, direction: dir, repeat: fires === 'every', expiry: expires, note, templateId: tpl?.id || null }))
    const refused = alertRefusal(r)
    setBusy(false)
    if (refused) { setMsg({ ok: false, text: refused }); return }
    if (r?.alert?.id && tpl) rememberTemplate(r.alert.id, tpl.id)
    setMsg({ ok: true, text: `Alert set: ${sentence}.` })
    setValue(''); setNote('')
  }

  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose() }
  }
  return (
    <div className={s.scrim} data-menus={menusOfPage()} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialogRef} className={`${s.dialog} ${c.dialog}`} role="dialog" aria-modal="true" aria-label="Create alert" data-guide="alerts.createWindow" tabIndex={-1} onKeyDown={onKey}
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
                    <input ref={symRef} className={`${s.field} ${c.sym}`} value={sym} placeholder="Ticker" maxLength={10} spellCheck={false} aria-label="Ticker"
                      onChange={(e) => setSym(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === 'Enter') create() }} />
                  </label>
                  <label className={s.line}><span>Condition</span>
                    <select className={s.select} value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Condition" data-guide-dir="">
                      {move ? <><option value="above">Moves up</option><option value="below">Moves down</option></>
                        : <><option value="above">Crosses above</option><option value="below">Crosses below</option></>}
                    </select>
                  </label>
                  <label className={s.line}><span>{move ? 'By (percent)' : 'Price'}</span>
                    <input className={s.field} type="number" inputMode="decimal" step={move ? '0.1' : '0.01'} min="0" value={value} aria-label={move ? 'Percent' : 'Price'}
                      placeholder={move ? 'e.g. 3' : 'e.g. 150.00'} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') create() }} />
                  </label>
                  <label className={s.line}><span>Note</span>
                    <input className={`${s.field} ${c.note}`} value={note} maxLength={NOTE_MAX} placeholder="Optional, shown when it goes off"
                      onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') create() }} data-testid="create-alert-note" />
                  </label>
                </div>

                <button type="button" className={c.moreBtn} aria-expanded={more} onClick={() => setMore((v) => !v)} data-testid="create-alert-more">
                  <svg className={more ? c.moreOpen : ''} width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                  More options
                  {!more && <span className={c.moreSum}>{summary}</span>}
                </button>
                {more && <><div className={s.card}>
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
                <div className={s.hint}>{summary}</div></>}

                <div className={c.foot}>
                  <span className={c.sentence}>{sentence}</span>
                  <button type="button" className={s.ghost} onClick={onClose}>Close</button>
                  <button type="button" className={c.create} disabled={!ready} onClick={create} data-testid="create-alert-submit" data-guide="alerts.set">{busy ? 'Setting…' : 'Create alert'}</button>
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
                  ? <IndicatorAlertPopover key={cleanSym} sym={cleanSym} onClose={onClose} embedded embeddedFoot={<button type="button" className={s.ghost} onClick={onClose}>Close</button>} />
                  : <div className={s.hint}>Type a symbol to pick an indicator.</div>}
              </>
            )}

            {kind === 'trendline' && (
              <>
                <div className={s.card}>
                  <label className={s.line}><span>Symbol</span>
                    <input ref={symRef} className={`${s.field} ${c.sym}`} value={sym} placeholder="Ticker" maxLength={10} spellCheck={false}
                      onChange={(e) => setSym(e.target.value.toUpperCase())} />
                  </label>
                </div>
                {cleanSym ? <LineList key={cleanSym} sym={cleanSym} /> : <div className={s.hint}>Type a symbol to see the lines drawn on it.</div>}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
