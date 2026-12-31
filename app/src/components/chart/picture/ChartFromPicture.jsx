// CREATE FROM PICTURE (owner 2026-12-30): a screenshot of a chart from TradingView, DeepVue, TC2000 … in, a UCT chart
// template that matches it out. The server reads the picture once (`/api/chart-picture/read`); `pictureTemplate.js` turns
// the answer into settings. The member sees their picture, their own chart drawn with those settings under it
// (`PicturePreview.jsx`), and every setting in grouped cards. A row's × or a sentence in the bar below changes it
// (`pictureChanges.js`), and nothing is saved or changed on their chart until they press a button.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../ui/UIcon'
import useFocusTrap from '../../mobile/useFocusTrap'
import { menusOfPage } from '../menusOf'
import { CHART_TEMPLATE_NAME_MAX } from '../chartTemplateApply'
import { templateFromPicture, freeName } from './pictureTemplate'
import { applyChange, chartNow } from './pictureChanges'
import PicturePreview from './PicturePreview'
import styles from './ChartFromPicture.module.css'

const ENDPOINT = '/api/chart-picture/read'
const CHANGE = '/api/chart-picture/change'
const GROUPS = ['Candles', 'Lines', 'Canvas']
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

async function askChange(words, now) {
  const res = await fetch(CHANGE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ words, now }) })
  if (res.ok) return res.json()
  if (res.status === 428) return { ok: false, reason: 'Changing it in words needs your OK to use AI. Send it again to be asked.' }
  return { ok: false, reason: "That change couldn't be made just now. Try again in a minute." }
}
/** "A", "A and B", "A, B and C" */
const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

export default function ChartFromPicture({ onClose, onSave, onUse, takenNames = [], measurePane = null, sym = null, chartTf = null, themeVars = null, menus = menusOfPage() }) {
  const [picture, setPicture] = useState(null)   // { file, url }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readAs, setReadAs] = useState(null)     // what the picture was read as; `changes` are made on top of it
  const [changes, setChanges] = useState([])     // [{ said, change }], newest last
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState(false)      // a sentence is being worked out
  const [reply, setReply] = useState('')         // what came back when nothing was changed
  const [typed, setTyped] = useState(null)       // the member's own name for it; null = the suggested one
  const [over, setOver] = useState(false)
  const [own, setOwn] = useState(null)           // the indicators UCT has no built-in for: { busy, built: { [index]: … } }
  const [saving, setSaving] = useState(false)
  const [room] = useState(() => measurePane?.() || null)   // the chart behind this window; it can't change size while this is open
  const layer = useRef(null)
  const shown = useRef(null)                     // the rebuilt indicators the preview draws, taken off this page on the way out
  const asking = useRef(null)

  const answer = useMemo(() => (readAs ? changes.reduce((a, c) => applyChange(a, c.change), readAs) : null), [readAs, changes])
  const build = useCallback((custom) => {
    if (!answer) return null
    const p = answer.measured?.price_pane, low = answer.measured?.lower_panes || []
    const tall = p ? (p[3] - p[1]) / ((p[3] - p[1]) + low.reduce((s, b) => s + b[3] - b[1], 0)) : 1
    return templateFromPicture(answer, { pane: room ? { w: room.w, h: room.h * tall } : null, custom })
  }, [answer, room])
  const made = useMemo(() => build(Object.fromEntries(Object.entries(own?.built || {}).map(([i, b]) => [i, { name: b.name, defId: b.defId || b.previewId }]))), [build, own])

  const read = useCallback(async (file) => {
    asking.current?.abort()
    const mine = new AbortController()
    asking.current = mine
    layer.current?.focus({ preventScroll: true })   // the button just pressed is about to go; the keyboard stays in here
    setBusy(true); setError(''); setReadAs(null); setTyped(null); setOwn(null); setChanges([]); setReply(''); setWords('')
    let out
    try { out = await readPicture(file, mine.signal) } catch { out = { ok: false, reason: OFFLINE } }
    if (asking.current !== mine || mine.signal.aborted) return
    setBusy(false)
    if (!out.ok) { setError(out.reason); return }
    setReadAs(out)
    // The template is on screen now. An indicator UCT has no built-in for is rebuilt after it, and joins the list when ready.
    const { unmatched } = templateFromPicture(out)
    if (!unmatched.length) return
    setOwn({ busy: true, built: {} })
    let built = {}
    try {
      const ind = await import('./pictureIndicators')
      built = await ind.buildIndicators(file, unmatched, mine.signal)
      if (asking.current !== mine || mine.signal.aborted) return
      shown.current?.()
      built = ind.showIndicators(built)
      shown.current = () => ind.hideIndicators(built)
    } catch { /* they stay under "Not matched" */ }
    if (asking.current === mine && !mine.signal.aborted) setOwn({ busy: false, built })
  }, [])

  const change = (said, made) => { setReply(''); setChanges((all) => [...all, { said, change: made }]) }
  const send = async (e) => {
    e.preventDefault()
    const text = words.trim()
    if (!text || asked || !made) return
    const mine = asking.current
    setAsked(true); setReply('')
    let out
    try { out = await askChange(text, chartNow(answer, made)) } catch { out = { ok: false, reason: 'That couldn\'t be sent. Check your connection and try again.' } }
    setAsked(false)
    if (asking.current !== mine) return   // another picture was chosen meanwhile
    if (!out?.ok) { setReply(out?.reason || "That change couldn't be made just now."); return }
    setWords('')
    if (out.settings?.length || out.lines?.length) change(out.said || text, { settings: out.settings, lines: out.lines })
    else setReply(out.said || "That can't be changed here.")
  }

  const take = useCallback((file) => {
    if (!file || !String(file.type || '').startsWith('image/')) { if (file) setError('Choose a picture: PNG, JPG or WebP.'); return }
    setPicture({ file, url: URL.createObjectURL(file) })
    read(file)
  }, [read])

  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.url) }, [picture])
  useEffect(() => () => { asking.current?.abort(); shown.current?.() }, [])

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
  const finish = async (use) => {
    let kept = made
    // one the member took off is not saved either
    const wanted = Object.fromEntries(Object.entries(own?.built || {}).filter(([i]) => !answer.read.indicators[i].removed))
    if (Object.keys(wanted).length) {
      setSaving(true); setError('')
      const { custom, failed } = await (await import('./pictureIndicators')).keepIndicators(wanted)
      setSaving(false)
      // said once; pressed again, the template is kept without the ones that couldn't be saved
      if (failed) { setError(failed); setOwn({ busy: false, built: Object.fromEntries(Object.entries(custom).map(([i, c]) => [i, { ...own.built[i], ...c }])) }); return }
      kept = build(custom)
    }
    const template = { name: name.trim() || suggested, settings: kept.settings }
    onSave?.(template)
    if (use) onUse?.(template, made.tf)
    onClose?.()
  }
  // The keyboard is always inside this window (the trap, and `read`), so its Escape is heard here and needs no page-wide
  // listener. Chart Settings below reads `defaultPrevented` and stays open.
  const onKeyDown = (e) => { if (e.key === 'Escape') { e.preventDefault(); onClose?.() } }
  const guesses = made ? made.items.filter((i) => i.guess).map((i) => i.name) : []
  const last = changes[changes.length - 1]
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
          <div className={`${styles.dropZone} ${over ? styles.dropOver : ''}`}>
            <UIcon name="camera" size={26} gold={false} aria-hidden="true" />
            <p className={styles.dropTitle}>Drop a screenshot of a chart here, or paste it</p>
            <p className={styles.dim}>One chart, with its legend and watermark in view. TradingView, DeepVue, TC2000 and others.</p>
            {chooser('Choose a picture')}
            {error && <p className={styles.error} role="alert">{error}</p>}
          </div>
        ) : (
          <div className={styles.body}>
            <div className={styles.charts}>
              <h4 className={styles.sub}>Your picture</h4>
              <div className={`${styles.shot} ${over ? styles.dropOver : ''}`}><img src={picture.url} alt="The chart you uploaded" /></div>
              <h4 className={styles.sub}>On your chart</h4>
              {made && sym ? <PicturePreview sym={sym} tf={made.tf || chartTf || 'D'} settings={made.settings} room={room} /> : <div className={styles.preview} />}
            </div>
            <div className={styles.side}>
              <div className={styles.found}>
                {busy && <div className={styles.reading} role="status"><span className={styles.bar} aria-hidden="true" />Reading the chart…</div>}
                {error && (
                  <div className={styles.error} role="alert">
                    <p>{error}</p>
                    {!made && <button type="button" className={styles.btn} onClick={() => read(picture.file)}>Read picture</button>}
                  </div>
                )}
                {own?.busy && <div className={styles.reading} role="status"><span className={styles.bar} aria-hidden="true" />Building the custom indicators…</div>}
                {made && (<>
                  {GROUPS.map((group) => {
                    const rows = made.items.filter((i) => i.group === group)
                    return rows.length > 0 && (
                      <section key={group}>
                        <h4 className={styles.sub}>{group}</h4>
                        <ul className={styles.card}>
                          {rows.map((r) => (
                            <li key={r.line ?? r.name} className={styles.row}>
                              {r.line != null && <span className={styles.line} style={{ background: r.colors[0] }} aria-hidden="true" />}
                              <span className={styles.what}>{r.name}</span>
                              {r.drop && <button type="button" className={styles.drop} aria-label={`Remove ${r.name}`} onClick={() => change(`Removed ${r.name}`, r.drop)}><UIcon name="x" size={11} strokeWidth={2} gold={false} /></button>}
                              <span className={styles.value} title={r.value}>{r.value}</span>
                              {(r.line == null ? r.colors : r.colors.slice(1)).map((c) => <span key={c} className={styles.swatch} style={{ background: c }} title={c} aria-hidden="true" />)}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )
                  })}
                  {guesses.length > 0 && <p className={styles.note}>Best guess, read from what is drawn: {listed(guesses)}.</p>}
                  {Object.keys(own?.built || {}).length > 0 && <p className={styles.note}>A rebuilt custom indicator is saved with your own indicators when you save the template.</p>}
                  {made.missing.length > 0 && (<>
                    <h4 className={styles.sub}>Not matched</h4>
                    <ul className={styles.missing}>{made.missing.map((m) => <li key={m}>{m}</li>)}</ul>
                  </>)}
                </>)}
              </div>
              {made && (
                <div className={styles.ask}>
                  {(reply || last) && (
                    <div className={styles.said} role="status">
                      <span>{reply || last.said}</span>
                      {!reply && <button type="button" className={styles.undo} onClick={() => setChanges((all) => all.slice(0, -1))}>Undo</button>}
                    </div>
                  )}
                  <form className={styles.words} onSubmit={send}>
                    <span className={styles.spark}><UIcon name="sparkle" size={15} gold={false} aria-hidden="true" /></span>
                    <input value={words} maxLength={400} autoComplete="off" aria-label="Change it in plain words" onChange={(e) => setWords(e.target.value)}
                      placeholder={`Change it in plain words, e.g. ${made.items.some((i) => i.line != null) ? `remove the ${made.items.find((i) => i.line != null).name}` : 'make the background black'}`} />
                    <button type="submit" className={styles.go} disabled={asked || !words.trim()} aria-label="Update the chart">
                      {asked ? <span className={styles.spin} aria-hidden="true" /> : <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 12V2.5M3 6.3l4-4 4 4" /></svg>}
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
        )}

        {picture && (
          <div className={styles.footer}>
            {chooser('Choose another picture')}
            {made && (
              <div className={styles.save}>
                <input className={styles.name} value={name} maxLength={CHART_TEMPLATE_NAME_MAX} aria-label="Template name" placeholder="Template name" onChange={(e) => setTyped(e.target.value)} />
                <button type="button" className={styles.btn} disabled={saving || own?.busy} onClick={() => finish(false)}>Save</button>
                <button type="button" className={`${styles.btn} ${styles.primary}`} disabled={saving || own?.busy} onClick={() => finish(true)}>Save and use on this chart</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
