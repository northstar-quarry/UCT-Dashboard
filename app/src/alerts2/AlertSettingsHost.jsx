// app/src/alerts2/AlertSettingsHost.jsx — Alerts v2: the Alert settings window.
//
// Opened from the bell menu's gear, the quick alert popup's gear and its "Edit templates…", and the Alerts widget's
// settings menu (`openAlertSettings(section)`). Every change saves at once (useAlertSettings → one preference).
// Sections: Templates · Sounds (built-ins, the member's recordings and uploads) · Center alert · Quiet hours.
import { useEffect, useRef, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { SETTINGS_EVENT, popSampleAlert } from './popBus'
import Switch from '../components/ui/Switch'
import useAlertSettings, { FIRES, EXPIRES, POPUP_WHERE, POPUP_HIDE, QUIET } from './alertSettings'
import { templateSummary } from './alertTemplates'
import {
  BUILT_IN_GROUPS, MAX_BYTES, MAX_SECONDS, NO_SOUND, blobSeconds, deleteMySound, isMine, listMySounds,
  onMySoundsChange, playSound, renameMySound, saveMySound, soundName,
} from './alertSounds'
import { menusOfPage } from '../components/chart/menusOf'
import styles from './AlertSettings.module.css'

const SECTIONS = [['templates', 'Templates'], ['sounds', 'Sounds'], ['popup', 'Center alert'], ['quiet', 'Quiet hours']]

const Check = () => (
  <svg className={styles.check} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
)
const Play = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
)

// A whole-row switch on the shared primitive (components/ui/Switch, row mode): its semantics, this window's look.
function Toggle({ on, onChange, label }) {
  return (
    <Switch checked={!!on} knob={false} className={styles.toggleRow} aria-label={label} onClick={() => onChange(!on)}>
      <span className={`${styles.sq} ${on ? styles.sqOn : ''}`} aria-hidden="true">{on && <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4"><path d="M5 12l5 5 9-10" /></svg>}</span>
      {label}
    </Switch>
  )
}

function SoundSelect({ value, onChange, mine, label, includeDefault = true }) {
  return (
    <select className={styles.select} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {includeDefault && <option value="">Default sound</option>}
      <option value={NO_SOUND}>No sound</option>
      {BUILT_IN_GROUPS.map((g) => (
        <optgroup key={g.name} label={g.name}>{g.keys.map((k) => <option key={k} value={k}>{soundName(k)}</option>)}</optgroup>
      ))}
      {mine.length > 0 && <optgroup label="Your sounds">{mine.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>}
    </select>
  )
}

/** Record with the microphone: up to MAX_SECONDS, then preview, name, save. */
function Recorder({ volume, onSaved }) {
  const [state, setState] = useState('idle')   // idle | asking | recording | done | denied
  const [secs, setSecs] = useState(0)
  const [blob, setBlob] = useState(null)
  const [name, setName] = useState('My recording')
  const recRef = useRef(null)
  const tickRef = useRef(null)
  const stopTracks = () => { try { recRef.current?.stream?.getTracks().forEach((t) => t.stop()) } catch { /* gone */ } }
  useEffect(() => () => { clearInterval(tickRef.current); stopTracks() }, [])

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setState('denied'); return }
    setState('asking')
    let stream
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch { setState('denied'); return }
    const rec = new MediaRecorder(stream)
    const chunks = []
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data) }
    rec.onstop = () => {
      clearInterval(tickRef.current)
      stream.getTracks().forEach((t) => t.stop())
      setBlob(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }))
      setState('done')
    }
    recRef.current = rec
    rec.start()
    setSecs(0); setState('recording')
    const t0 = Date.now()
    tickRef.current = setInterval(() => {
      const s = (Date.now() - t0) / 1000
      setSecs(s)
      if (s >= MAX_SECONDS && rec.state === 'recording') rec.stop()
    }, 100)
  }
  const stop = () => { if (recRef.current?.state === 'recording') recRef.current.stop() }
  const preview = () => { if (!blob) return; const a = new Audio(URL.createObjectURL(blob)); a.volume = volume; a.play().catch(() => {}) }
  const save = async () => {
    if (!blob) return
    const id = await saveMySound({ name, kind: 'recorded', blob })
    setBlob(null); setState('idle'); setName('My recording')
    onSaved(id)
  }

  return (
    <div className={styles.recorder}>
      <div className={styles.recTop}>
        <span className={styles.recTitle}>Record your own</span>
        <span className={styles.hint}>Say anything, like “Hey, your alert went off.” Up to {MAX_SECONDS} seconds.</span>
      </div>
      {state === 'denied' && <div className={styles.err}>The microphone is blocked or not available. Allow it in your browser’s site settings, then try again.</div>}
      <div className={styles.recRow}>
        {state !== 'recording' ? (
          <button type="button" className={styles.btn} onClick={start} disabled={state === 'asking'}>
            <span className={styles.recDot} aria-hidden="true" />{state === 'done' ? 'Record again' : state === 'asking' ? 'Allow the microphone…' : 'Record'}
          </button>
        ) : (
          <button type="button" className={styles.btn} onClick={stop}><span className={styles.stopSq} aria-hidden="true" />Stop · {secs.toFixed(1)} s</button>
        )}
        {state === 'recording' && <div className={styles.meter} aria-hidden="true"><div style={{ width: `${Math.min(100, (secs / MAX_SECONDS) * 100)}%` }} /></div>}
        {state === 'done' && blob && (
          <>
            <button type="button" className={styles.iconBtn} aria-label="Play the recording" onClick={preview}><Play /></button>
            <input className={styles.field} aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <button type="button" className={styles.primary} onClick={save}>Save</button>
          </>
        )}
      </div>
    </div>
  )
}

export default function AlertSettingsHost() {
  const { settings, save, soundOn, setSoundOn, defaultSound, setDefaultSound } = useAlertSettings()
  const [open, setOpen] = useState(false)
  const [sec, setSec] = useState('templates')
  const [sel, setSel] = useState(null)
  const [mine, setMine] = useState([])
  const [uploadMsg, setUploadMsg] = useState('')
  const fileRef = useRef(null)
  const dialogRef = useRef(null)

  useEffect(() => {
    const onOpen = (e) => { setSec(e.detail?.section || 'templates'); setOpen(true) }
    window.addEventListener(SETTINGS_EVENT, onOpen)
    return () => window.removeEventListener(SETTINGS_EVENT, onOpen)
  }, [])
  const reload = useCallback(() => listMySounds().then(setMine), [])
  useEffect(() => { reload(); return onMySoundsChange(reload) }, [reload])
  useEffect(() => { if (open) dialogRef.current?.focus() }, [open])

  if (!open) return null
  const tpls = settings.templates
  const cur = tpls.find((t) => t.id === sel) || tpls.find((t) => t.id === settings.defaultTemplate) || tpls[0]
  const setT = (patch) => save({ templates: tpls.map((t) => (t.id === cur.id ? { ...t, ...patch } : t)) })
  const newTemplate = () => {
    const id = `t${Date.now().toString(36)}`
    save({ templates: [...tpls, { ...cur, id, name: `${cur.name || 'Untitled'} copy` }] })
    setSel(id)
  }
  const removeTemplate = () => {
    if (tpls.length < 2) return
    const rest = tpls.filter((t) => t.id !== cur.id)
    save({ templates: rest, defaultTemplate: settings.defaultTemplate === cur.id ? rest[0].id : settings.defaultTemplate })
    setSel(rest[0].id)
  }
  const play = (key) => playSound(key || settings.customDefault || defaultSound, settings.volume)
  const theDefault = settings.customDefault || defaultSound
  const chooseDefault = (key) => {
    if (isMine(key)) save({ customDefault: key })
    else { save({ customDefault: '' }); setDefaultSound(key) }
    play(key)
  }
  const upload = async (file) => {
    setUploadMsg('')
    if (!file) return
    if (!file.type.startsWith('audio/')) { setUploadMsg('That file is not audio. Pick an mp3, wav, m4a or ogg file.'); return }
    if (file.size > MAX_BYTES) { setUploadMsg('That file is over 2 MB. Pick a shorter sound.'); return }
    const secs = await blobSeconds(file)
    if (Number.isFinite(secs) && secs > MAX_SECONDS + 0.5) { setUploadMsg(`That sound is ${Math.round(secs)} seconds. Alerts take up to ${MAX_SECONDS}.`); return }
    const id = await saveMySound({ name: file.name.replace(/\.[^.]+$/, ''), kind: 'uploaded', blob: file })
    play(id)
  }
  const close = () => setOpen(false)

  return createPortal(
    <div className={styles.scrim} data-menus={menusOfPage()} onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Alert settings"
        data-testid="alert-settings"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}
      >
        <nav className={styles.rail} aria-label="Alert settings sections">
          <div className={styles.railTitle}>Alert settings</div>
          {SECTIONS.map(([id, label]) => (
            <button key={id} type="button" className={`${styles.railItem} ${sec === id ? styles.railOn : ''}`} aria-current={sec === id ? 'page' : undefined} onClick={() => setSec(id)}>{label}</button>
          ))}
        </nav>
        <div className={styles.body}>
          <div className={styles.head}>
            <h2 className={styles.h}>{SECTIONS.find((s) => s[0] === sec)[1]}</h2>
            <button type="button" className={styles.close} aria-label="Close" onClick={close}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
          <div className={styles.scroll}>
            {sec === 'templates' && (
              <>
                <p className={styles.lede}>A template is a saved setup for new alerts: everything except the price. The quick alert uses your default, and you can switch templates there in one click.</p>
                <div className={styles.tplGrid}>
                  <div className={styles.tplList}>
                    <div className={styles.card}>
                      {tpls.map((t) => (
                        <button key={t.id} type="button" className={`${styles.listRow} ${t.id === cur.id ? styles.listOn : ''}`} onClick={() => setSel(t.id)}>
                          <span>{t.name || 'Untitled'}</span>
                          {t.id === settings.defaultTemplate && <span className={styles.tag}>Default</span>}
                        </button>
                      ))}
                    </div>
                    <button type="button" className={styles.btn} onClick={newTemplate}>+ New template</button>
                  </div>
                  <div className={styles.tplEdit}>
                    <div className={styles.card}>
                      <label className={styles.line}><span>Name</span><input className={styles.field} value={cur.name} onChange={(e) => setT({ name: e.target.value.slice(0, 40) })} placeholder="Untitled" /></label>
                      <label className={styles.line}><span>Goes off</span>
                        <select className={styles.select} value={cur.fires} onChange={(e) => setT({ fires: e.target.value })}>{FIRES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                      </label>
                      <label className={styles.line}><span>Expires</span>
                        <select className={styles.select} value={cur.expires} onChange={(e) => setT({ expires: e.target.value })}>{EXPIRES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                      </label>
                      <div className={styles.line}><span>Sound</span>
                        <span className={styles.inline}>
                          <button type="button" className={styles.iconBtn} aria-label="Play this template's sound" onClick={() => cur.sound !== NO_SOUND && play(cur.sound)}><Play /></button>
                          <SoundSelect label="Template sound" value={cur.sound || ''} onChange={(v) => setT({ sound: v })} mine={mine} />
                        </span>
                      </div>
                      <div className={styles.lineToggle}><Toggle on={cur.popup !== false} onChange={(v) => setT({ popup: v })} label="Show the center alert" /></div>
                    </div>
                    <div className={styles.sum}>{templateSummary(cur, cur.sound === NO_SOUND ? 'no sound' : soundName(cur.sound || theDefault, mine))}</div>
                    <div className={styles.rowBtns}>
                      <button type="button" className={styles.btn} disabled={settings.defaultTemplate === cur.id} onClick={() => save({ defaultTemplate: cur.id })}>
                        {settings.defaultTemplate === cur.id ? 'This is your default' : 'Make default'}
                      </button>
                      <button type="button" className={styles.btn} onClick={newTemplate}>Duplicate</button>
                      <button type="button" className={styles.ghost} disabled={tpls.length < 2} onClick={removeTemplate}>Delete</button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {sec === 'sounds' && (
              <>
                <div className={styles.card}>
                  <div className={styles.lineToggle}><Toggle on={soundOn} onChange={setSoundOn} label="Play sounds when an alert goes off" /></div>
                  <label className={styles.line}><span>Volume</span>
                    <span className={styles.inline}>
                      <input type="range" min="0" max="100" step="5" className={styles.range} value={Math.round(settings.volume * 100)}
                        onChange={(e) => save({ volume: Number(e.target.value) / 100 })} onMouseUp={() => play(theDefault)} onKeyUp={() => play(theDefault)} />
                      <span className={styles.num}>{Math.round(settings.volume * 100)}%</span>
                    </span>
                  </label>
                  <div className={styles.line}><span>Up moves <span className={styles.hint}>crosses above</span></span>
                    <span className={styles.inline}>
                      <button type="button" className={styles.iconBtn} aria-label="Play the up-move sound" onClick={() => play(settings.upSound)}><Play /></button>
                      <SoundSelect label="Up-move sound" value={settings.upSound} onChange={(v) => { save({ upSound: v }); play(v) }} mine={mine} />
                    </span>
                  </div>
                  <div className={styles.line}><span>Down moves <span className={styles.hint}>crosses below</span></span>
                    <span className={styles.inline}>
                      <button type="button" className={styles.iconBtn} aria-label="Play the down-move sound" onClick={() => play(settings.downSound)}><Play /></button>
                      <SoundSelect label="Down-move sound" value={settings.downSound} onChange={(v) => { save({ downSound: v }); play(v) }} mine={mine} />
                    </span>
                  </div>
                </div>

                <div className={styles.cap}>Library <span className={styles.hint}>press play to hear one · the ✓ is your default</span></div>
                <div className={styles.libGrid}>
                  {BUILT_IN_GROUPS.map((g) => (
                    <div key={g.name} className={styles.card}>
                      <div className={styles.groupName}>{g.name}</div>
                      {g.keys.map((k) => (
                        <div key={k} className={styles.soundRow}>
                          <button type="button" className={styles.iconBtn} aria-label={`Play ${soundName(k)}`} onClick={() => play(k)}><Play /></button>
                          <button type="button" className={styles.soundName} onClick={() => chooseDefault(k)} aria-pressed={theDefault === k}>{soundName(k)}</button>
                          {theDefault === k && <Check />}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>

                <div className={styles.cap}>Your sounds <span className={styles.hint}>kept in this browser for now</span></div>
                <div className={styles.card}>
                  {mine.length === 0 && <div className={styles.empty}>No sounds yet. Record one or upload a file below.</div>}
                  {mine.map((m) => (
                    <div key={m.id} className={styles.soundRow}>
                      <button type="button" className={styles.iconBtn} aria-label={`Play ${m.name}`} onClick={() => play(m.id)}><Play /></button>
                      <input className={styles.nameField} aria-label="Sound name" defaultValue={m.name} onBlur={(e) => renameMySound(m.id, e.target.value)} />
                      <span className={styles.hint}>{m.kind === 'recorded' ? 'recorded' : 'uploaded'}</span>
                      <button type="button" className={styles.link} onClick={() => chooseDefault(m.id)}>{theDefault === m.id ? 'Default' : 'Use as default'}</button>
                      {theDefault === m.id && <Check />}
                      <button type="button" className={styles.ghost} onClick={() => { if (settings.customDefault === m.id) save({ customDefault: '' }); deleteMySound(m.id) }}>Delete</button>
                    </div>
                  ))}
                </div>
                <Recorder volume={settings.volume} onSaved={(id) => play(id)} />
                <div className={styles.uploadRow}>
                  <button type="button" className={styles.btn} onClick={() => fileRef.current?.click()}>Upload a sound</button>
                  <span className={styles.hint}>mp3, wav, m4a or ogg · up to {MAX_SECONDS} seconds and 2 MB</span>
                  <input ref={fileRef} type="file" accept="audio/*" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
                </div>
                {uploadMsg && <div className={styles.err} role="alert">{uploadMsg}</div>}
              </>
            )}

            {sec === 'popup' && (
              <>
                <p className={styles.lede}>The small card in the middle of the screen when an alert goes off. Everything also lands in the bell.</p>
                <div className={styles.card}>
                  <label className={styles.line}><span>Show it</span>
                    <select className={styles.select} value={settings.popupWhere} onChange={(e) => save({ popupWhere: e.target.value })}>{POPUP_WHERE.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                  </label>
                  <label className={styles.line}><span>Hide it</span>
                    <select className={styles.select} value={String(settings.popupHide)} onChange={(e) => save({ popupHide: Number(e.target.value) })}>{POPUP_HIDE.map((o) => <option key={o.value} value={String(o.value)}>{o.label}</option>)}</select>
                  </label>
                </div>
                <button type="button" className={styles.btn} onClick={popSampleAlert} data-testid="settings-preview-alert">Preview</button>
              </>
            )}

            {sec === 'quiet' && (
              <>
                <div className={styles.card}>
                  {QUIET.map((o) => (
                    <button key={o.value} type="button" role="radio" aria-checked={settings.quiet === o.value} className={styles.radioRow} onClick={() => save({ quiet: o.value })}>
                      <span className={styles.radioText}><span>{o.label}</span><span className={styles.hint}>{o.hint}</span></span>
                      {settings.quiet === o.value && <Check />}
                    </button>
                  ))}
                </div>
                {settings.quiet === 'custom' && (
                  <div className={styles.card}>
                    <label className={styles.line}><span>From</span><input type="time" className={styles.field} value={settings.quietFrom} onChange={(e) => save({ quietFrom: e.target.value })} /></label>
                    <label className={styles.line}><span>To</span><input type="time" className={styles.field} value={settings.quietTo} onChange={(e) => save({ quietTo: e.target.value })} /></label>
                  </div>
                )}
                <p className={styles.lede}>During quiet hours nothing pops up and nothing plays. Alerts still land in the bell. The Test alert button always shows, so you can check your choices any time.</p>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
