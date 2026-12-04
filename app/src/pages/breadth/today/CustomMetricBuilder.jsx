import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Textarea from '../../../components/ui/Textarea'
import Input from '../../../components/ui/Input'
import useCustomMetrics, { compileMetric, previewMetric } from './useCustomMetrics'
import styles from './CustomMetricBuilder.module.css'

/**
 * Custom breadth metrics (owner 2026-12-04): describe it → we read it back → it's a card.
 *
 * The read-back is written by the server FROM THE RULE (never by a model), so what the member confirms is
 * exactly what is counted. "Right now" is the rule over the latest recorded minute; on Add the card fills
 * from today's open at once (the server keeps every minute's per-stock prices).
 */
export const STARTERS = [
  'At the high of the day',
  'At the low of the day',
  'Up 3% from the open',
  "Down 3% from yesterday's close",
  'Above the 50-day',
  'New 52-week highs',
]
const SHOW_AS = [{ value: 'count', label: 'Count' }, { value: 'pct', label: '% of stocks' }]
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const fmtNow = (now, measure) => {
  if (!now || now.value == null) return null
  if (measure === 'pct') return `${Number(now.value).toFixed(1)}%`
  if (measure === 'net') return `${now.value > 0 ? '+' : ''}${Number(now.value).toLocaleString()}`
  return Number(now.value).toLocaleString()
}

/** `editing` (a saved metric): rebuild it from its wording and save over it, same id (owner 2026-12-04). */
export default function CustomMetricBuilder({ onClose, onCreated, editing = null }) {
  const { metrics, max, create, update, remove } = useCustomMetrics()
  const [text, setText] = useState(editing?.text || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [draft, setDraft] = useState(null)        // { rule, name, readback, now, text }
  const [name, setName] = useState('')
  const dialogRef = useRef(null)
  const textId = useId()
  const nameId = useId()
  const errId = useId()
  const showId = useId()
  const [showOpen, setShowOpen] = useState(false)
  const full = !editing && metrics.length >= max

  useEffect(() => {
    const opener = document.activeElement
    dialogRef.current?.querySelector('textarea, input')?.focus()
    return () => { if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus() }
  }, [draft == null])  // eslint-disable-line react-hooks/exhaustive-deps

  const build = useCallback(async (given) => {
    const q = (given ?? text).trim()
    if (!q || busy) return
    if (given) setText(given)
    setBusy(true)
    setErr(null)
    try {
      const out = await compileMetric(q)
      if (!out?.ok) { setErr(out?.reason || 'That one could not be built. Try wording it differently.'); return }
      setDraft({ ...out, text: q })
      setName(editing?.name || out.name || '')
    } catch (e) {
      setErr(e.message || 'The metric builder is unavailable right now.')
    } finally {
      setBusy(false)
    }
  }, [text, busy])

  const setMeasure = useCallback(async measure => {
    if (!draft || busy || draft.rule.measure === measure) return
    setBusy(true)
    setErr(null)
    try {
      const out = await previewMetric({ ...draft.rule, measure })
      if (out?.ok) setDraft(d => ({ ...d, rule: out.rule, readback: out.readback, now: out.now }))
      else setErr(out?.reason || 'That change could not be made.')
    } catch (e) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }, [draft, busy])

  const add = useCallback(async () => {
    if (!draft || busy) return
    setBusy(true)
    setErr(null)
    try {
      const payload = { name: name.trim() || draft.name, rule: draft.rule, text: draft.text }
      const m = editing ? await update(editing.id, payload) : await create(payload)
      onCreated?.(m.key)
    } catch (e) {
      setErr(e.message || 'The metric could not be saved.')
      setBusy(false)
    }
  }, [draft, busy, create, update, editing, name, onCreated])

  const onKeyDown = useCallback(e => {
    if (e.key === 'Escape') {
      e.stopPropagation(); e.preventDefault()
      if (showOpen) setShowOpen(false)            // the open dropdown closes first
      else onClose?.()
      return
    }
    if (e.key !== 'Tab') return
    const root = dialogRef.current
    const nodes = root ? Array.from(root.querySelectorAll(FOCUSABLE)) : []
    if (!nodes.length) return
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    const here = root.ownerDocument.activeElement
    if (e.shiftKey && (here === first || here === root)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && here === last) { e.preventDefault(); first.focus() }
  }, [onClose, showOpen])

  const measure = draft?.rule?.measure
  const nowText = fmtNow(draft?.now, measure)

  return createPortal(
    <div className={styles.overlay} onMouseDown={e => { if (e.target === e.currentTarget) onClose?.() }}>
      <div ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" tabIndex={-1}
           aria-label={draft ? 'Confirm your breadth metric' : 'New breadth metric'} onKeyDown={onKeyDown}
           data-testid="custom-metric-builder">
        <div className={styles.head}>
          <h2 className={styles.title}>{draft ? 'Here is what we will count' : editing ? 'Edit breadth metric' : 'New breadth metric'}</h2>
          {draft && (
            <button type="button" className={styles.link} onClick={() => { setDraft(null); setErr(null) }}>
              Edit wording
            </button>
          )}
          <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                 strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        {!draft ? (
          <>
            <label htmlFor={textId} className={styles.label}>Describe what to count, in plain English</label>
            <Textarea id={textId} className={styles.textarea} rows={3} value={text} maxLength={300}
                      placeholder="How many stocks are within 1% of their high of the day"
                      error={err ? true : undefined} aria-describedby={err ? errId : undefined}
                      onChange={e => setText(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); build() } }}
                      disabled={busy || full} data-testid="custom-metric-text" />
            <div className={styles.starters} role="group" aria-label="Start from one of these">
              {STARTERS.map(s => (
                <button key={s} type="button" className={styles.starter} disabled={busy || full}
                        onClick={() => build(s)}>{s}</button>
              ))}
            </div>
            {err && <p id={errId} className={styles.error} role="alert">{err}</p>}
            {full && <p className={styles.note}>You have {max} custom metrics, the most you can keep. Delete one below to add another.</p>}
            <div className={styles.foot}>
              <span className={styles.note}>Counted across the UCT universe, every minute</span>
              <button type="button" className={styles.btn} onClick={() => build()}
                      disabled={busy || full || !text.trim()} data-testid="custom-metric-build">
                {busy ? 'Building…' : 'Build metric'}
              </button>
            </div>
            {!editing && metrics.length > 0 && (
              <div className={styles.mine}>
                <span className={styles.mineHead}>Your metrics</span>
                <ul className={styles.mineList}>
                  {metrics.map(m => (
                    <li key={m.id} className={styles.mineRow} title={m.readback}>
                      <span className={styles.mineName}>{m.name}</span>
                      <button type="button" className={styles.link} aria-label={`Delete ${m.name}`}
                              onClick={() => remove(m.id).catch(e => setErr(e.message))}>Delete</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <>
            <p className={styles.readback} data-testid="custom-metric-readback">{draft.readback}</p>
            <div className={styles.fields}>
              <div className={styles.field}>
                <label htmlFor={nameId} className={styles.label}>Name</label>
                <Input id={nameId} className={styles.input} value={name} maxLength={40}
                       onChange={e => setName(e.target.value)} data-testid="custom-metric-name" />
              </div>
              {measure !== 'net' && (
                <div className={styles.field}>
                  <span className={styles.label} id={showId}>Show as</span>
                  <button type="button" className={styles.choice} aria-haspopup="listbox" aria-expanded={showOpen}
                          aria-labelledby={showId} disabled={busy} onClick={() => setShowOpen(o => !o)}
                          data-testid="custom-metric-show">
                    <span>{SHOW_AS.find(o => o.value === measure)?.label}</span>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
                         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                  {showOpen && (
                    <ul className={styles.choiceList} role="listbox" aria-labelledby={showId}>
                      {SHOW_AS.map(o => (
                        <li key={o.value}>
                          <button type="button" role="option" aria-selected={o.value === measure} className={styles.option}
                                  onClick={() => { setShowOpen(false); setMeasure(o.value) }}>
                            <span className={styles.check} aria-hidden="true">{o.value === measure ? '✓' : ''}</span>
                            {o.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
            <div className={styles.now} data-testid="custom-metric-now">
              {nowText != null ? (
                <>
                  <span className={styles.note}>Right now</span>
                  <b className={styles.nowValue}>{nowText}</b>
                  <span className={styles.note}>
                    {measure === 'pct' ? `of ${Number(draft.now.of).toLocaleString()} stocks`
                      : `stocks, from the latest minute`}
                  </span>
                </>
              ) : (
                <span className={styles.note}>No minute recorded yet this session. The card fills from the next one.</span>
              )}
            </div>
            {err && <p className={styles.error} role="alert">{err}</p>}
            <div className={styles.foot}>
              <span className={styles.note}>Updates every minute, today and every day after</span>
              <button type="button" className={styles.btn} onClick={add} disabled={busy}
                      data-testid="custom-metric-add">{busy ? 'Saving…' : editing ? 'Save changes' : 'Add card'}</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
