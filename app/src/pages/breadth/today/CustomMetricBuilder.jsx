import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Textarea from '../../../components/ui/Textarea'
import Input from '../../../components/ui/Input'
import useCustomMetrics, { compileMetric, previewMetric, useCustomSources, sourceParts, sourceOf } from './useCustomMetrics'
import { UNIVERSE_CHOICES } from './intradayPanels'
import styles from './CustomMetricBuilder.module.css'
import { isPick, shortTotal, shownOf } from '../customColumns'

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
  'Above VWAP',
  'New 52-week highs',
]
const SHOW_AS = [{ value: 'count', label: 'Count' }, { value: 'pct', label: '% of stocks' }]
/** (owner 2026-12-05) which way the line is good news: read off the rule by the server, the member can turn it. */
const GOOD_WHEN = [{ value: 'higher', label: 'Higher' }, { value: 'lower', label: 'Lower' }]
/** (owner 2026-12-06) one line, or a bar per sector / industry / theme (the split card) */
const SPLIT_BY = [{ value: 'none', label: 'Nothing' }, { value: 'sector', label: 'Sector' },
  { value: 'industry', label: 'Industry' }, { value: 'theme', label: 'Theme' }]

/** A Signature dropdown (never a segmented control): a labelled button, a listbox, gold only on the chosen ✓. */
function Choice({ label, options, value, onPick, disabled, open, setOpen, testId }) {
  const id = useId()
  return (
    <div className={styles.field}>
      <span className={styles.label} id={id}>{label}</span>
      <button type="button" className={styles.choice} aria-haspopup="listbox" aria-expanded={open}
              aria-labelledby={id} disabled={disabled} onClick={() => setOpen(o => !o)} data-testid={testId}>
        <span className={styles.choiceText}>{options.find(o => o.value === value)?.label}</span>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
             strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <ul className={styles.choiceList} role="listbox" aria-labelledby={id}>
          {options.map(o => (o.header ? (
            <li key={`h-${o.header}`} className={styles.choiceHead} role="presentation">{o.header}</li>
          ) : (
            <li key={o.value}>
              <button type="button" role="option" aria-selected={o.value === value} className={styles.option}
                      onClick={() => { setOpen(false); onPick(o.value) }}>
                <span className={styles.check} aria-hidden="true">{o.value === value ? '✓' : ''}</span>
                {o.label}
              </button>
            </li>
          )))}
        </ul>
      )}
    </div>
  )
}
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const fmtNow = (now, measure, show) => {
  if (!now || now.value == null) return null
  if (isPick(measure)) return typeof now.value === 'string' ? now.value : null
  const words = shownOf(show, Number(now.value))
  if (words) return words
  if (measure === 'pct') return `${Number(now.value).toFixed(1)}%`
  if (measure === 'ratio') return Number(now.value).toFixed(2)
  if (measure === 'sum') return shortTotal(Number(now.value))
  if (measure === 'median' || measure === 'mean') return `${now.value > 0 ? '+' : now.value < 0 ? '−' : ''}${Math.abs(Number(now.value)).toFixed(2)}`
  if (measure === 'net') return `${now.value > 0 ? '+' : ''}${Number(now.value).toLocaleString()}`
  return Number(now.value).toLocaleString()
}

/** `editing` (a saved metric): rebuild it from its wording and save over it, same id (owner 2026-12-04). */
export default function CustomMetricBuilder({ onClose, onCreated, editing = null, forColumn = false }) {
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
  const [showOpen, setShowOpen] = useState(false)
  const [goodOpen, setGoodOpen] = useState(false)
  const [uniOpen, setUniOpen] = useState(false)
  const [splitOpen, setSplitOpen] = useState(false)
  // (owner 2026-12-06) what it counts across: a universe, or one of the member's own lists / saved scans
  const [source, setSource] = useState(sourceOf(editing?.rule))
  const { lists, scans } = useCustomSources()
  const sourceOptions = useMemo(() => [
    ...UNIVERSE_CHOICES,
    ...(lists.length ? [{ header: 'Your lists' }, ...lists.map(l => ({ value: `list:${l.id}`, label: l.name }))] : []),
    ...(scans.length ? [{ header: 'Your scans' }, ...scans.map(x => ({ value: `scan:${x.id}`, label: x.name }))] : []),
  ], [lists, scans])
  const only = which => o => {
    setShowOpen(which === 'show' && o); setGoodOpen(which === 'good' && o); setUniOpen(which === 'uni' && o)
    setSplitOpen(which === 'split' && o)
  }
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
      const { universe, within } = sourceParts(source)
      const out = await compileMetric(q, universe, within)
      if (!out?.ok) { setErr(out?.reason || 'That one could not be built. Try wording it differently.'); return }
      setSource(sourceOf(out.rule))                       // the wording may have named its own
      // an edited metric keeps the member's own "good when" while its wording is unchanged
      const kept = editing?.rule?.better && q === (editing.text || '').trim() ? editing.rule.better : null
      setDraft({ ...out, text: q, ...(kept ? { better: kept, rule: { ...out.rule, better: kept } } : {}) })
      setName(editing?.name || out.name || '')
    } catch (e) {
      setErr(e.message || 'The metric builder is unavailable right now.')
    } finally {
      setBusy(false)
    }
  }, [text, busy, editing, source])

  // (owner 2026-12-07: "that next screen … should also be extremely fast") a choice shows at once; the read-back and
  // "right now" follow a moment later. The latest choice wins; a refused one puts the last good rule back.
  const seq = useRef(0)
  const [pending, setPending] = useState(false)
  const choose = useCallback(async (rule, undo) => {
    const n = ++seq.current
    setPending(true)
    setErr(null)
    try {
      const out = await previewMetric(rule)
      if (n !== seq.current) return
      if (out?.ok) {
        setDraft(d => ({ ...d, rule: { ...out.rule, ...(d.better ? { better: d.better } : {}) }, readback: out.readback,
          now: out.now, history: out.history }))
      } else { undo(); setErr(out?.reason || 'That change could not be made.') }
    } catch (e) {
      if (n === seq.current) { undo(); setErr(e.message) }
    } finally {
      if (n === seq.current) setPending(false)
    }
  }, [])

  const setMeasure = useCallback(measure => {
    if (!draft || draft.rule.measure === measure) return
    const before = draft.rule
    const rule = { ...draft.rule, measure }
    setDraft(d => ({ ...d, rule }))
    choose(rule, () => setDraft(d => ({ ...d, rule: before })))
  }, [draft, choose])

  const pickSource = useCallback(v => {
    if (!draft) { setSource(v); return }
    if (sourceOf(draft.rule) === v) return
    const was = source
    const before = draft.rule
    const { universe, within } = sourceParts(v)
    const { within: _old, ...rest } = draft.rule
    const rule = { ...rest, universe, ...(within ? { within } : {}) }
    setSource(v)
    setDraft(d => ({ ...d, rule }))
    choose(rule, () => { setSource(was); setDraft(d => ({ ...d, rule: before })) })
  }, [draft, source, choose])

  const pickSplit = useCallback(v => {
    if (!draft || (draft.rule.by || 'none') === v) return
    const before = draft.rule
    const { by: _drop, ...rest } = draft.rule
    const rule = v === 'none' ? rest : { ...rest, by: v }
    setDraft(d => ({ ...d, rule }))
    choose(rule, () => setDraft(d => ({ ...d, rule: before })))
  }, [draft, choose])

  const setBetter = useCallback(better => {
    setDraft(d => (d && d.better !== better ? { ...d, better, rule: { ...d.rule, better } } : d))
  }, [])

  const add = useCallback(async () => {
    if (!draft || busy || pending) return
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
  }, [draft, busy, pending, create, update, editing, name, onCreated])

  const onKeyDown = useCallback(e => {
    if (e.key === 'Escape') {
      e.stopPropagation(); e.preventDefault()
      if (showOpen || goodOpen || uniOpen || splitOpen) only(null)(false)   // an open dropdown closes first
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
  }, [onClose, showOpen, goodOpen, uniOpen, splitOpen])

  const measure = draft?.rule?.measure
  const nowText = fmtNow(draft?.now, measure, draft?.rule?.show)

  return createPortal(
    <div className={styles.overlay} onMouseDown={e => { if (e.target === e.currentTarget) onClose?.() }}>
      <div ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" tabIndex={-1}
           aria-label={draft ? 'Confirm your breadth metric' : 'New breadth metric'} onKeyDown={onKeyDown}
           data-testid="custom-metric-builder">
        <div className={styles.head}>
          <h2 className={styles.title}>{draft ? 'Here is what we will count' : editing ? 'Edit breadth metric'
            : forColumn ? 'New Monitor column' : 'New breadth metric'}</h2>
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
                      placeholder="% of tech stocks above VWAP"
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
              <div className={styles.footChoice}>
                <Choice label="Count across" options={sourceOptions} value={source} onPick={setSource}
                        disabled={busy || full} open={uniOpen} setOpen={only('uni')} testId="custom-metric-universe" />
              </div>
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
            <p className={`${styles.readback}${pending ? ' ' + styles.stale : ''}`} aria-busy={pending || undefined}
               data-testid="custom-metric-readback">{draft.readback}</p>
            <div className={styles.field}>
              <label htmlFor={nameId} className={styles.label}>Name</label>
              <Input id={nameId} className={styles.input} value={name} maxLength={40}
                     onChange={e => setName(e.target.value)} data-testid="custom-metric-name" />
            </div>
            <div className={styles.fields}>
              <Choice label="Count across" options={sourceOptions} value={source} onPick={pickSource}
                      disabled={busy} open={uniOpen} setOpen={only('uni')} testId="custom-metric-universe" />
              {(measure === 'count' || measure === 'pct') && (
                <Choice label="Show as" options={SHOW_AS} value={measure} onPick={setMeasure} disabled={busy}
                        open={showOpen} setOpen={only('show')} testId="custom-metric-show" />
              )}
              <Choice label="Good when it is" options={GOOD_WHEN} value={draft.better ?? 'higher'} onPick={setBetter}
                      disabled={busy} open={goodOpen} setOpen={only('good')} testId="custom-metric-better" />
              <Choice label="Split by" options={SPLIT_BY} value={draft.rule.by || 'none'} onPick={pickSplit}
                      disabled={busy} open={splitOpen} setOpen={only('split')} testId="custom-metric-split" />
            </div>
            <div className={`${styles.now}${pending ? ' ' + styles.stale : ''}`} data-testid="custom-metric-now">
              {nowText != null ? (
                <>
                  <span className={styles.note}>Right now</span>
                  <b className={styles.nowValue}>{nowText}</b>
                  <span className={styles.note}>
                    {measure === 'pct' ? `of ${Number(draft.now.of).toLocaleString()} stocks`
                      : measure === 'median' || measure === 'mean' || measure === 'sum' ? `across ${Number(draft.now.count ?? 0).toLocaleString()} stocks`
                        : measure === 'ratio' || isPick(measure) || draft.rule?.show ? 'right now'
                          : 'stocks, from the latest minute'}
                  </span>
                </>
              ) : (
                <span className={styles.note}>No minute recorded yet this session. The card fills from the next one.</span>
              )}
            </div>
            {err && <p className={styles.error} role="alert">{err}</p>}
            <div className={styles.foot}>
              <span className={styles.note} data-testid="custom-metric-history">
                {forColumn
                  ? (draft.history?.ok === false
                    ? `${draft.history.reason} Updates every 2 seconds.`
                    : 'Its full daily history fills in behind it; today updates every 2 seconds.')
                  : 'Updates every 2 seconds, today and every day after'}
              </span>
              <button type="button" className={styles.btn} onClick={add} disabled={busy || pending}
                      data-testid="custom-metric-add">{busy ? 'Saving…' : editing ? 'Save changes' : forColumn ? 'Add column' : 'Add card'}</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
