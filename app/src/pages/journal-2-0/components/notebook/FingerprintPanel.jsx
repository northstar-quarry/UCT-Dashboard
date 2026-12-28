/**
 * Wave 13 lane 13I-2 — the technical fingerprint under a chart block in a note: one closed line that says what it holds,
 * opened by the member, or by a walkthrough that points into it.
 *
 * ── VIEWING NEVER WRITES ─────────────────────────────────────────────────────────────────────
 * The freeze is a write into the note (see below), so it happens only when the member caused
 * it: for a chart they added while this note has been open in this tab (`addedThisVisit`: the
 * write rides the save that insert already started), or when they press "Freeze the
 * fingerprint". A chart that was already in the note when it was opened is never frozen by
 * being looked at: no request, no node write, no new "last edited" time.
 *
 * ── THE FREEZE GOES THROUGH THE MEMBER'S OWN SAVE PATH ────────────────────────────────────────
 * When a chart is inserted, the panel asks 13I-1 to freeze the block's fingerprint
 * (`POST /api/j2/notebook-fingerprint/blocks/{note}/{embed}/freeze`). That route answers 404
 * until the note's save has LANDED (the block exists only once the save path's sidecar holds
 * it), so the panel retries on a short backoff — "after the save lands" is the server's answer,
 * not a guess here. The returned fingerprint is then written into the chart's `ta.fingerprint`
 * with `updateAttributes` — an editor transaction on the member's own note, saved by the
 * member's own autosave. ⛔ This file never writes a note over the network (plan R-12): there
 * is no PUT/PATCH to /api/j2/notes here, and a rail holds that.
 *
 * Frozen means frozen: an attr that already carries a fingerprint is shown, never re-fetched
 * or replaced. A chart whose symbol changed after its freeze says so and offers an explicit
 * re-freeze (the one door that replaces).
 *
 * ── THE SETUP TAG ──────────────────────────────────────────────────────────────────────────────
 * The member picks a tag from the ONE alias map (lib/setupTagMap.js). With the visual playbook
 * gate on, the pattern engine's CONFIRMED detections in the frozen fingerprint are OFFERED as
 * suggestions; a suggestion is applied only by the member's click, never automatically.
 *
 * ── THE CHECKLIST AUTOFILL ─────────────────────────────────────────────────────────────────────
 * "Plan this setup" creates a new note from the tag's 12B setup-plan template with each
 * checklist item marked by its fingerprint evidence (lib/fingerprintChecklist.js), through the
 * shared note-creation call (lib/noteCreation.js). It creates; it never edits this note.
 *
 * Gates: `notebook_ta_fingerprint_enabled` (the panel, the freeze, the autofill) and
 * `notebook_visual_playbook_enabled` (the suggestion and the playbook door). Both latched.
 */
import { Component, Suspense, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'
import useSWR from 'swr'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import { withFingerprint, withSetupTag } from '../../lib/chartPlan'
import { SETUP_FAMILIES, SETUP_TAGS, setupFamily, suggestTags, planTemplateForTag } from '../../lib/setupTagMap'
import { FIELD_LABELS, annotateSetupPlanDoc, formatFingerprintValue } from '../../lib/fingerprintChecklist'
import { getTemplate } from '../../lib/notebookTemplates'
import { assembleTemplateContext } from '../../lib/templateContext'
import { createNoteViaApi } from '../../lib/noteCreation'
import { lazyLeaf } from '../../lib/lazyChunk'
import { NOTEBOOK_DOORS, onNotebookDoor } from '../../lib/notebookDoors'
import { TOUR_REVEAL_EVENT } from './onboarding/tourAnchorVisibility'
import { isoDayText } from './captureStamp'
import styles from './FingerprintPanel.module.css'

// Through lazyChunk's leaf form (one in-place retry, never a page reload; wave 7 I-1).
const VisualPlaybook = lazyLeaf(() => import('./VisualPlaybook'))

/** A playbook chunk that fails to load says so in the panel instead of reaching the note. */
class PlaybookBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed
      ? <p className={styles.error} role="alert">The visual playbook could not load. Reload the page to try again.</p>
      : this.props.children
  }
}

export const FINGERPRINT_FLAG = 'notebook_ta_fingerprint_enabled'
export const VISUAL_PLAYBOOK_FLAG = 'notebook_visual_playbook_enabled'
const BASE = '/api/j2/notebook-fingerprint'

/** The retry schedule while the note's save has not landed yet (ms; ~45 s in all). */
export const FREEZE_RETRY_MS = Object.freeze([1500, 2500, 4000, 6000, 8000, 10000, 13000])

/** The fields shown first, before the full list. */
const SUMMARY_FIELDS = ['rs_rank', 'adr_pct', 'base_depth_pct', 'pole_pct', 'ma_stack']

const SOURCE_LABELS = {
  screener_row: 'Nightly screener',
  bars: 'Daily bars',
  pattern_vision: 'Pattern engine, confirmed only',
}

/** The closed line's words while there is no fingerprint, and the sentence inside. */
const NONE_YET = {
  unfrozen: ['none yet', 'No fingerprint is frozen for this chart yet: its RS rank, ADR, base depth, prior run and moving averages on this day.'],
  idle: ['freezing…', 'Freezing the fingerprint for this chart…'],
  waiting: ['freezing…', 'Waiting for this note to save, then the fingerprint freezes…'],
  notSaved: ['not frozen', 'This note has not saved yet, so the fingerprint is not frozen.'],
  unfreezable: ['none for this chart', 'This chart names no symbol or day, so it has no fingerprint.'],
  unreadable: ['not frozen', 'The chart data could not be read just now.'],
  error: ['not frozen', 'The fingerprint could not be frozen.'],
}

const SETUP_CHOICES = [
  { value: '', label: 'No setup' },
  ...SETUP_FAMILIES.flatMap((fam) => SETUP_TAGS.filter((t) => setupFamily(t) === fam).map((t) => ({ value: t, label: t, hint: fam }))),
]

export const fingerprintEnabled = () => notebookFlag(FINGERPRINT_FLAG) === true
export const visualPlaybookEnabled = () => notebookFlag(VISUAL_PLAYBOOK_FLAG) === true

/** The block's identity in 13I-1's index: its embedId, else the legacy key. */
export function embedKeyFor(attrs) {
  return attrs?.embedId || `chart|${attrs?.capturedAt || ''}`
}

/**
 * Whether this block was added while the member has had this note open in this tab: its own
 * `capturedAt` (stamped when the block is built) is not older than the moment the note's
 * editor opened (`openedAt`, set once per editor in NoteEditorPage). Fails closed: with either
 * time missing the answer is no, and the freeze waits for the button.
 */
export function addedThisVisit(attrs, editor) {
  const openedAt = editor?.storage?.uctJournalWidgets?.openedAt
  const captured = Date.parse(attrs?.capturedAt || '')
  return Number.isFinite(openedAt) && Number.isFinite(captured) && captured >= openedAt
}

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    const err = new Error(`Fingerprint request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return res.json()
}

async function postFreeze(noteId, embedKey) {
  const res = await fetch(`${BASE}/blocks/${encodeURIComponent(noteId)}/${encodeURIComponent(embedKey)}/freeze`, {
    method: 'POST', credentials: 'include',
  })
  if (!res.ok) {
    const err = new Error(`Freeze failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return res.json()
}

/** The server's `missing` codes in a member's words; one that is not here is said as the server says it. */
const WHY_MISSING = {
  no_bars: 'no daily bars are stored up to this day',
  not_enough_history: 'too few sessions so far',
  series_contradicts_itself: 'the price history contradicts itself here',
  no_flat_base: 'no flat base ends at this day',
  no_benchmark: 'no SPY bars to compare with',
  rank_is_nightly_only: 'the RS rank of a past day is not kept',
  not_in_screener_row: 'that night’s screener has no value for it',
  patterns_current_window_only: 'confirmed patterns are kept for seven days',
  patterns_unavailable: 'the confirmed patterns could not be read',
}

/** Every field: the known ones as rows, the rest as one line per reason. */
function AllFields({ fields, reasons }) {
  const known = []
  const missing = new Map()
  for (const f of Object.keys(FIELD_LABELS)) {
    const cell = fields[f]
    const shown = formatFingerprintValue(f, cell?.value)
    if (shown != null) { known.push([f, shown, SOURCE_LABELS[cell?.source] || '']); continue }
    const why = WHY_MISSING[cell?.missing] || reasons?.[cell?.missing] || 'no value'
    missing.set(why, [...(missing.get(why) || []), FIELD_LABELS[f]])
  }
  return (
    <>
      {known.length > 0 && (
        <table className={styles.table}>
          <caption className={styles.srOnly}>Every fingerprint field with a value, and where it came from</caption>
          <thead>
            <tr><th scope="col">Field</th><th scope="col">Value</th><th scope="col">Source</th></tr>
          </thead>
          <tbody>
            {known.map(([f, shown, source]) => (
              <tr key={f} data-fp-field={f}>
                <th scope="row" className={styles.fieldName}>{FIELD_LABELS[f]}</th>
                <td className={styles.value}>{shown}</td>
                <td className={styles.source}>{source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {[...missing].map(([why, names]) => (
        <p key={why} className={styles.note} data-fp-missing="">Not available: {why}. <span className={styles.missing}>{names.join(', ')}</span></p>
      ))}
    </>
  )
}

/** What a suggestion rests on: ", 82% confidence, Sep 30, 2026". */
const evidenceOf = (s) => [
  typeof s.confidence === 'number' ? `${Math.round(s.confidence)}% confidence` : null,
  s.asOf ? isoDayText(s.asOf) : null,
].filter(Boolean).map((w) => `, ${w}`).join('')

export default function FingerprintPanel({ attrs, updateAttributes, editor, shareView = false }) {
  const editable = editor?.isEditable !== false && !shareView
  const ta = attrs?.ta || null
  const frozen = ta?.fingerprint && Object.keys(ta.fingerprint).length ? ta.fingerprint : null
  const symbol = attrs?.params?.symbol ? String(attrs.params.symbol).toUpperCase() : null
  const embedKey = embedKeyFor(attrs)
  const vpOn = visualPlaybookEnabled()
  const attrsRef = useRef(attrs)
  attrsRef.current = attrs

  // Decided once, when the panel mounts: was this chart added during this visit?
  const autoRef = useRef(null)
  if (autoRef.current === null) autoRef.current = addedThisVisit(attrs, editor)
  const [asked, setAsked] = useState(false)       // the member pressed the button
  const [state, setState] = useState(frozen ? 'frozen' : autoRef.current ? 'idle' : 'unfrozen')
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const panelRef = useRef(null)
  useEffect(() => {
    const onReveal = (e) => {
      const { region, anchor } = e.detail || {}
      // Several charts hold the same anchors: the engine points at the first one on the page.
      if (region === 'fingerprint' && panelRef.current?.contains(document.querySelector(`[data-tour="${anchor}"]`))) setOpen(true)
    }
    window.addEventListener(TOUR_REVEAL_EVENT, onReveal)
    return () => window.removeEventListener(TOUR_REVEAL_EVENT, onReveal)
  }, [])
  const routerHistory = useContext(UNSAFE_NavigationContext)?.navigator
  const [expanded, setExpanded] = useState(false)
  const [dismissed, setDismissed] = useState([])
  const [planMsg, setPlanMsg] = useState(null)
  const [creating, setCreating] = useState(false)
  const [playbookOpen, setPlaybookOpen] = useState(false)
  // Lane KEYS3 (Q22): the command palette's "Visual playbook" opens this chart's own sheet,
  // exactly as the button below does. One panel answers: a chart with a setup tag is asked
  // first (its sheet offers "Only this chart's setup"); an untagged one answers only when no
  // tagged chart did. With the gate off nobody listens.
  const hasTag = Boolean(ta?.setupTag)
  useEffect(() => {
    if (!vpOn) return undefined
    return onNotebookDoor(NOTEBOOK_DOORS.VISUAL_PLAYBOOK, (d) => {
      if (!hasTag && !d.anyChart) return false
      setPlaybookOpen(true)
      return true
    })
  }, [vpOn, hasTag])
  const [nonce, setNonce] = useState(0)
  const timer = useRef(null)
  const attempts = useRef(0)
  const latch = useRef(null)

  const { data: meta } = useSWR(`${BASE}/meta`, getJson, { revalidateOnFocus: false })
  const reasons = meta?.missingReasons || {}

  const write = useCallback((fingerprint, replace = false) => {
    // ⛔ THE ONE WRITE: an attr on the member's own node, saved by the member's own autosave.
    updateAttributes?.({ ta: withFingerprint(attrsRef.current?.ta, fingerprint, { replace }) })
  }, [updateAttributes])

  const freezeNow = useCallback(async ({ replace = false } = {}) => {
    const noteId = editor?.storage?.uctJournalWidgets?.noteId
    if (!noteId) {
      setState('waiting')
      return 'retry'
    }
    try {
      const { block } = await postFreeze(noteId, embedKey)
      if (block?.fingerprint) {
        write(block.fingerprint, replace)
        setState('frozen')
        return 'done'
      }
      setState('error')
      return 'stop'
    } catch (e) {
      if (e.status === 404) { setState('waiting'); return 'retry' }   // the save has not landed yet
      if (e.status === 422) { setState('unfreezable'); return 'stop' }
      if (e.status === 503) { setState('unreadable'); return 'stop' }
      setState('error')
      return 'stop'
    }
  }, [editor, embedKey, write])

  // Freeze once per block, after the save lands (the route's 404 until then drives the retry).
  // ⛔ Only for a chart added during this visit, or after the member asked: viewing never writes.
  useEffect(() => {
    if (frozen || !editable || !symbol || !fingerprintEnabled()) return undefined
    if (!autoRef.current && !asked) return undefined
    if (latch.current === embedKey) return undefined
    latch.current = embedKey
    attempts.current = 0
    let cancelled = false
    let settled = false
    const run = async () => {
      if (cancelled) return
      const out = await freezeNow()
      if (cancelled) return
      if (out !== 'retry') { settled = true; return }
      const delay = FREEZE_RETRY_MS[attempts.current]
      attempts.current += 1
      if (delay == null) { settled = true; setState('notSaved'); return }
      timer.current = setTimeout(run, delay)
    }
    run()
    return () => {
      cancelled = true
      clearTimeout(timer.current)
      // A run cut short mid-retry frees the latch, so the next pass picks the freeze up again
      // instead of leaving "Waiting for this note to save" on screen with no way forward.
      if (!settled && latch.current === embedKey) latch.current = null
    }
  }, [frozen, editable, symbol, embedKey, freezeNow, nonce, asked])

  const retry = () => { latch.current = null; setAsked(true); setState('idle'); setNonce((n) => n + 1) }

  const setTag = (tag) => updateAttributes?.({ ta: withSetupTag(attrsRef.current?.ta, tag || null) })
  // FIN-A11Y (review R4, M-7): Use and Dismiss remove the suggestion row their button sits
  // in. Focus goes to the Setup picker, the control a suggestion is about.
  const setupRef = useRef(null)
  const focusSetupPicker = () => setupRef.current?.querySelector('button')?.focus()

  const suggestions = useMemo(() => (vpOn && frozen ? suggestTags(frozen) : [])
    .filter((s) => s.tag !== ta?.setupTag && !dismissed.includes(s.tag)), [vpOn, frozen, ta?.setupTag, dismissed])

  const templateKey = planTemplateForTag(ta?.setupTag)
  const symbolMoved = frozen && symbol && frozen.symbol && String(frozen.symbol).toUpperCase() !== symbol

  const planThisSetup = async () => {
    const tpl = getTemplate(templateKey)
    if (!tpl || !frozen) return
    setCreating(true)
    setPlanMsg(null)
    try {
      let ctx
      try { ctx = await assembleTemplateContext({ ticker: symbol, needs: tpl.needs }) } catch { ctx = { ticker: symbol } }
      const created = await createNoteViaApi({
        title: tpl.defaultTitle(ctx),
        bodyJson: annotateSetupPlanDoc(tpl.build(ctx), templateKey, frozen, reasons),
        tags: tpl.tags,
        ticker: ctx.ticker || symbol,
      })
      setPlanMsg({ ok: true, id: created?.id, title: tpl.defaultTitle(ctx) })
    } catch (e) {
      console.warn('[fingerprint] the plan was not created', e)
      setPlanMsg({ ok: false, text: 'The plan was not created. Try again.' })
    } finally {
      setCreating(false)
    }
  }

  if (!fingerprintEnabled()) return null

  const fields = frozen?.fields || {}
  const [said, sentence] = NONE_YET[state] || NONE_YET.unfrozen
  const setup = ta?.setupTag || (editable && suggestions.length > 0 ? `${suggestions[0].tag} suggested` : null)
  const when = !frozen ? said : frozen.as_of ? `as of ${isoDayText(frozen.as_of)}` : null
  const choices = ta?.setupTag && !SETUP_TAGS.includes(ta.setupTag)
    ? [...SETUP_CHOICES, { value: ta.setupTag, label: ta.setupTag }] : SETUP_CHOICES
  const planHref = planMsg?.id ? `/journal?j2tab=notebook&note=${encodeURIComponent(planMsg.id)}` : null

  return (
    <section ref={panelRef} className={styles.panel} contentEditable={false} data-testid="fingerprint-panel" data-tour-reveal="fingerprint"
      aria-label={`Technical fingerprint${symbol ? ` for ${symbol}` : ''}`}>
      <div className={styles.head}>
        <h3 className={styles.title}>
          <button type="button" className={styles.fold} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
            <UIcon name="chevronRight" size={16} gold={false} className={styles.chevron} />
            Technical fingerprint
          </button>
        </h3>
        <span className={styles.meta} role="status">{[setup, when].filter(Boolean).join(' · ')}</span>
      </div>

      <div id={bodyId} className={open ? styles.body : styles.shut}>
      {!frozen && <p className={styles.note}>{sentence}</p>}
      {!frozen && state === 'unfrozen' && editable && symbol && (
        <button type="button" className={styles.btn} onClick={retry}>Freeze the fingerprint</button>
      )}
      {!frozen && ['notSaved', 'unreadable', 'error'].includes(state) && editable && (
        <button type="button" className={styles.btn} onClick={retry}>Try again</button>
      )}

      {frozen && (
        <>
          {symbolMoved && (
            <p className={styles.warn}>
              Frozen for {frozen.symbol}; this chart now shows {symbol}.{' '}
              {editable && (
                <button type="button" className={styles.btn} onClick={() => freezeNow({ replace: true })}>
                  Freeze for {symbol}
                </button>
              )}
            </p>
          )}
          <ul className={styles.summary} aria-label="Fingerprint summary" data-tour="fp-summary">
            {SUMMARY_FIELDS.map((f) => {
              const shown = formatFingerprintValue(f, fields[f]?.value)
              return (
                <li key={f} className={styles.figure} data-fp-summary={f}>
                  <span className={styles.figureName}>{FIELD_LABELS[f]}</span>
                  {shown == null ? <span className={styles.missing} title="Not available">—</span> : <span className={styles.value}>{shown}</span>}
                </li>
              )
            })}
          </ul>
          <button type="button" className={`${styles.quiet} ${styles.flush}`} aria-expanded={expanded} data-tour="fp-all-fields"
            onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Hide all fields' : 'Show all fields and sources'}
          </button>
          {expanded && <AllFields fields={fields} reasons={reasons} />}
        </>
      )}

      <div ref={setupRef} className={styles.tagRow} data-tour="fp-setup-tag">
        <span className={styles.tagLabel} aria-hidden={editable || undefined}>Setup</span>
        {editable
          ? <ChoiceMenu ariaLabel="Setup" value={ta?.setupTag || ''} options={choices} onChange={setTag} />
          : <span className={styles.value}>{ta?.setupTag || 'None'}</span>}
      </div>

      {editable && suggestions.length > 0 && (
        <ul className={styles.suggestions} aria-label="Suggested setup tags">
          {suggestions.slice(0, 2).map((s) => (
            <li key={s.tag} className={styles.suggestion} data-testid="tag-suggestion">
              <span>
                The pattern engine confirmed <strong>{s.tag}</strong> here{evidenceOf(s)}.
              </span>
              <span className={styles.suggestionActions}>
                <button type="button" className={styles.btn}
                  onClick={() => { setTag(s.tag); focusSetupPicker() }}>Use “{s.tag}”</button>
                <button type="button" className={styles.quiet} aria-label={`Dismiss the suggested tag ${s.tag}`}
                  onClick={() => { setDismissed((d) => [...d, s.tag]); focusSetupPicker() }}>
                  Dismiss
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {(editable || vpOn) && (
        <div className={styles.actions}>
          {editable && frozen && templateKey && (
            <button type="button" className={styles.btn} onClick={planThisSetup} disabled={creating} data-tour="fp-plan">
              {creating ? 'Creating the plan…' : `Plan this setup (${getTemplate(templateKey)?.label || templateKey})`}
            </button>
          )}
          {vpOn && (
            <button type="button" className={styles.btn} onClick={() => setPlaybookOpen(true)} data-tour="fp-visual-playbook">
              Visual playbook
            </button>
          )}
        </div>
      )}
      {/* Always mounted and refilled: a status that mounts with its text is often not
          announced (FIN-A11Y, review R4 M-16). */}
      <p className={`${styles.note} ${styles.statusLine}`} role="status">
        {planMsg?.ok && (
          <>
          Created “{planMsg.title}” with the checklist marked from this fingerprint.{' '}
          {planHref && (
            <a className={styles.link} href={planHref}
              onClick={(e) => {
                if (!routerHistory || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
                e.preventDefault()
                routerHistory.push(planHref)
              }}>
              Open the plan
            </a>
          )}
          </>
        )}
      </p>
      {planMsg && !planMsg.ok && <p className={styles.error} role="alert">{planMsg.text}</p>}
      </div>

      {playbookOpen && (
        <PlaybookBoundary>
          <Suspense fallback={null}>
            <VisualPlaybook open={playbookOpen} onClose={() => setPlaybookOpen(false)}
              initialSetup={ta?.setupTag || null} landOnSetup />
          </Suspense>
        </PlaybookBoundary>
      )}
    </section>
  )
}
