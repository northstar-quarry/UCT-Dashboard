import { useEffect, useMemo, useRef, useState } from 'react'
import useNoteProperties from '../../hooks/useNoteProperties'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import plainReason from '../../lib/plainReason'
import { createLine } from '../../lib/inLine'
import useJ2PropertyDefs from '../../hooks/useJ2PropertyDefs'
import UIcon from '../../../../components/ui/UIcon'
import RelationPropertyValue from './RelationPropertyValue'
import ComputedValue from './ComputedValue'
import { heldModule, useHeldModule } from '../../lib/heldModule'
import whenIdle from '../../lib/whenIdle'
import useSWR from 'swr'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import { isOfferable } from '../../lib/kindOfNoteOffer'
import { checkFormula, displayExpression, formulaInputIds, rollupReady } from '../../lib/formula/computed'
import { templateRevealFor } from '../../lib/templatePropertyDefs'
import {
  AUTOFILL_FAILED_SENTENCE, AUTOFILL_NOTHING_SENTENCE, AUTOFILL_NOT_SAVED, AUTOFILL_SOURCE_LABEL, autofillAlreadySetSentence,
  autofillCandidates, requestAutofill,
} from '../../lib/propertyAutofill'
import styles from './PropertiesSection.module.css'

import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../lib/notebookTelemetry'
import Input from '../../../../components/ui/Input'

// S13 (audit 2026-11-05): the formula editor (the trader formulas and the raw "Write your own" box) shows only when a
// member writes or edits a formula, so it loads then, never with the note. Rail: PropertiesSection.formulaLazy.test.js.
// Follow-up B, item 3c: it was a `lazyChunk` in a `null` Suspense, which holds the reveal back about 300 ms even when
// the chunk is in hand (measured on the find bar: a typed letter landed in the note). It is held the way the rollup
// editor below is: a module-level slot, warmed once the panel is idle (formulas on) and by the slot itself, drawn
// straight from it; a failed fetch is said, and asked for again the next time the editor opens.
export const formulaEditorLoaders = { editor: () => import('./FormulaEditor') }
export const formulaEditorModule = heldModule(() => formulaEditorLoaders.editor())
const unavailable = (what) => `Couldn't load the ${what}. Close this and open it again to retry.`
export const FORMULA_EDITOR_UNAVAILABLE = unavailable('formula editor')
/** One held editor's slot: drawn straight from its module once loaded (warmed on mount), nothing before, and the
 *  sentence when the fetch failed. The formula and rollup editors share it (first-open bytes, follow-up B 3c). */
function heldEditorSlot(held, unavailable) {
  return function HeldEditorSlot(props) {
    const { status, Component } = useHeldModule(held)
    useEffect(() => { held.warm() }, [])
    if (Component) return <Component {...props} />
    return status === 'failed' ? <div className={styles.error} role="alert">{unavailable}</div> : null
  }
}
export const FormulaEditorSlot = heldEditorSlot(formulaEditorModule, FORMULA_EDITOR_UNAVAILABLE)
// Go-live wave 1, fix round 2 (first-open bytes, paying for the find bar's stand-in): the rollup editor (native selects)
// shows only while a member sets up or edits a rollup, so it is a chunk of its own, fetched once the panel is idle into
// a module-level slot and drawn straight from it (lib/heldModule.js: never React.lazy, which holds a first render back
// about 300 ms). Before it lands nothing is drawn (Save stays disabled: `rollupReady` is computed.js's); a fetch that
// failed is said, and asked for again the next time the editor opens.
export const rollupEditorLoaders = { editor: () => import('./RollupEditor') }
export const rollupEditorModule = heldModule(() => rollupEditorLoaders.editor())
export const ROLLUP_EDITOR_UNAVAILABLE = unavailable('rollup settings')
export const RollupEditorSlot = heldEditorSlot(rollupEditorModule, ROLLUP_EDITOR_UNAVAILABLE)

const savedViewsFetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

const NEW_PROPERTY_TYPES = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'select', label: 'Choose one' },
  { value: 'multi_select', label: 'Choose several' },
  { value: 'date', label: 'Date' },
  { value: 'checkbox', label: 'Tick box' },
  { value: 'url', label: 'Web link' },
  // Wave 6: links to other notes (a list of note ids).
  { value: 'relation', label: 'Links to notes' },
]
// ⛔ ONE FACT IN TWO FILES with the server's `note_properties._VALID_TYPES`,
// pinned by tests/test_journal_two_relation_property_router.py (it PARSES this
// list, so keep it a literal array of `{ value: '…', label: '…' }`).

// Wave 11 (lane 11B): the two CALCULATED types, offered only while
// `notebook_formulas_enabled` is on. ⛔ ONE FACT IN TWO FILES with the server's
// `note_computed.COMPUTED_TYPES`, pinned by tests/test_notebook_formula_properties.py
// (which PARSES this literal, same as the list above).
export const COMPUTED_PROPERTY_TYPES = [
  { value: 'formula', label: 'Formula' },
  { value: 'rollup', label: 'Rollup' },
]

/** What each kind is, for the ones whose name does not say it. */
const TYPE_HINTS = { formula: 'worked out from other numbers', rollup: 'adds up linked notes or trades' }

const NO_OMIT = Object.freeze([])
/** What the server knows from the note's ticker: read-only, so one line instead of a row each. */
const FROM_TICKER = new Set(['builtin:sector', 'builtin:industry', 'builtin:theme'])
const NOT_SAVED = 'That did not save. Try again.'
/** Quick ticks in "Choose several": each save holds the whole choice, so they go one after the other and the last one stays. */
const oneByOne = createLine()

/**
 * Wave E — the note's own properties, as rows of its details. Progressive
 * disclosure by design (checkpoint §21): a note with nothing set shows only
 * "Add property". A value reads as plain text until it is pointed at; a
 * choice is the app's own menu, a date and a tick the browser's.
 */
export default function PropertiesSection({ noteId, updateNote, ticker, autofillOn = false, omit = NO_OMIT }) {
  const { properties: resolved, isLoading, error: loadError, refresh } = useNoteProperties(noteId)
  // Fix round 2: the rollup editor's chunk, once the panel is idle (in hand before a member opens a rollup).
  // Follow-up B, item 3c: the formula editor's too, while formulas are on (so "Add a formula" draws it at once).
  useEffect(() => whenIdle(() => {
    rollupEditorModule.warm()
    if (notebookFlag('notebook_formulas_enabled') === true) formulaEditorModule.warm()
  }), [])
  // Notebook UX pass (2026-10-10): the editor's ONE ticker control is its own row in the note's
  // details, so the read-only `builtin:ticker` mirror of that same value is left out here
  // (`omit`). The server still derives it; the AUTHORITY is the note's `ticker` column, written
  // through the editor's metadata door. Showing both was the "ticker twice" the owner saw.
  const properties = useMemo(
    () => (omit.length ? resolved.filter((p) => !omit.includes(p.id)) : resolved),
    [resolved, omit],
  )
  // The Ticker/Sector/Industry/Theme/Trade rows are computed server-side
  // from the note's OWN ticker field (a DIFFERENT save path -- the editor's
  // Ticker field, not this section) -- this section's own SWR cache has no
  // way to know that field changed underneath it. Refetch whenever the
  // caller's own note.ticker changes so the derived rows never sit stale
  // until a full reload (same principle as Wave D's rename-staleness fix,
  // applied here before it could ever be reported as a real gap).
  const prevTickerRef = useRef(ticker)
  useEffect(() => {
    if (prevTickerRef.current !== ticker) {
      prevTickerRef.current = ticker
      refresh()
    }
  }, [ticker, refresh])
  const { propertyDefs, create: createDef, updateConfig, refresh: refreshDefs } = useJ2PropertyDefs()
  // Wave 11 (lane 11B): formula + rollup properties, offered only while the flag
  // is on (latched per tab). Off, the type list and every row are exactly as before
  // -- the server hides computed definitions too, so there is nothing to render.
  const formulasOn = notebookFlag('notebook_formulas_enabled') === true
  // The member's saved views, for a rollup over one -- fetched ONLY while the flag
  // is on (same SWR key as useJ2SavedViews, so it shares that cache), so a member
  // without the feature makes no new request when a note opens.
  const { data: viewsData } = useSWR(formulasOn ? '/api/j2/saved-views' : null, savedViewsFetcher)
  const savedViews = viewsData?.savedViews ?? []
  const [newFormula, setNewFormula] = useState('')
  const [newRollup, setNewRollup] = useState({})
  // Final fix (B3): Save (and Create) wait for the rollup editor to be drawn. An EXISTING complete rollup is "ready"
  // before its editor's chunk lands, and the late editor then pushes the row down: a click aimed at Save could land
  // on whatever moved under it.
  const rollupEditorDrawn = useHeldModule(rollupEditorModule).status === 'ready'
  // Follow-up B, item 3c: the same wait for the formula editor, for the same reason.
  const formulaEditorDrawn = useHeldModule(formulaEditorModule).status === 'ready'
  // The computed property being edited in place: { id, type, text | config, error }.
  const [editing, setEditing] = useState(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  // Wave 12 (12B-2): a note just made from a template that declares property
  // definitions (the Position Tracker) shows them while still empty -- this tab only.
  const [manuallyShown, setManuallyShown] = useState(() => new Set(templateRevealFor(noteId)))
  const [newPropOpen, setNewPropOpen] = useState(false)
  const [newPropName, setNewPropName] = useState('')
  const [newPropType, setNewPropType] = useState('text')
  const [newPropOptions, setNewPropOptions] = useState('')
  // A property's id -> { value } while that is on its way to the server: the row shows it at once, and goes back if it is refused.
  const [pending, setPending] = useState({})
  const newest = useRef({})      // the last one chosen for each: what an earlier save comes back with takes nothing of it away
  const [error, setError] = useState(null)
  // Wave 10 (G-165, R-3): Compass's SUGGESTED values -- held here, never in the
  // note, until the member accepts one (lib/propertyAutofill.js says why).
  // 'idle' | 'loading' | 'ready' | 'error'
  const [suggestState, setSuggestState] = useState('idle')
  const [suggestions, setSuggestions] = useState([])
  const [suggestModel, setSuggestModel] = useState(null)
  const [suggestError, setSuggestError] = useState(null)
  const suggestAbortRef = useRef(null)
  // A note switch drops the other note's suggestions (and any request still out).
  useEffect(() => {
    setSuggestState('idle')
    setSuggestions([])
    setSuggestError(null)
    return () => suggestAbortRef.current?.abort()
  }, [noteId])

  // Wave 11: a formula shows once any input it reads has a value on this note, a
  // rollup once its set has rows -- so a trade plan shows its R-multiple without
  // the member adding it, and an unrelated note is not cluttered by it.
  const valuesById = useMemo(
    () => Object.fromEntries(properties.filter((p) => p.source === 'user_set' && !p.computed).map((p) => [p.id, p.value])),
    [properties],
  )
  const shown = (p) => {
    if (p.value !== null || manuallyShown.has(p.id)) return true
    if (!p.computed) return false
    if (p.type === 'rollup') return (p.computedValue?.setSize || 0) > 0
    return formulaInputIds(p.config?.expression).some((id) => valuesById[id] !== null && valuesById[id] !== undefined)
  }
  const visible = useMemo(
    () => properties.filter(shown),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [properties, manuallyShown, valuesById],
  )
  const hidden = useMemo(
    () => properties.filter((p) => p.source === 'user_set' && !shown(p)
      // Notebook P1: Kind of note is OFFERED only while journal styles are on; a note that already
      // has one shows it either way (spec P1.7c -- the switch gates creating, never rendering).
      && isOfferable(p)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [properties, manuallyShown, valuesById],
  )

  // ⛔ F4 / A2R-07 (WCAG 2.4.3): "ADD PROPERTY" NEVER DROPS FOCUS. Lane 10E-2's keyboard walk:
  // Enter on "Add property" left focus on <body>. On a note with nothing set, that button is
  // the empty state's, and opening the picker swaps the whole section for the list layout --
  // the focused button goes with it. The same happens when a picked property's button
  // disappears, and when Escape (now handled) closes the picker. After each of those, focus
  // goes where the member's next act is: the re-mounted "Add property" toggle, or the control
  // of the property just added -- and only when focus was LOST, never taken from elsewhere.
  const rootRef = useRef(null)
  const addToggleRef = useRef(null)
  const focusAfterRef = useRef(null) // null | { toggle: true } | { prop: <property id> }
  useEffect(() => {
    const plan = focusAfterRef.current
    if (!plan) return
    focusAfterRef.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    let target = null
    if (plan.prop && rootRef.current) {
      const row = [...rootRef.current.querySelectorAll('[data-prop-row]')]
        .find((el) => el.getAttribute('data-prop-row') === plan.prop)
      target = row?.querySelector('input, select, textarea, button, [tabindex]:not([tabindex="-1"])') || null
    }
    ;(target || addToggleRef.current)?.focus()
  })
  const closePicker = () => {
    focusAfterRef.current = { toggle: true }
    setNewPropOpen(false)
    setPickerOpen(false)
  }
  const onPickerKeyDown = (e) => {
    if (e.key !== 'Escape' || !pickerOpen || e.isDefaultPrevented()) return
    e.preventDefault()
    e.stopPropagation()
    closePicker()
  }
  // The whole form of a new property is brought into sight, also when choosing its kind makes it longer.
  const formRef = useRef(null)
  useEffect(() => {
    if (newPropOpen) formRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [newPropOpen, newPropType])
  // A press outside the list closes it (the form of a new property stays: it holds the member's words).
  const pickerRef = useRef(null)
  const listOpen = pickerOpen && !newPropOpen
  useEffect(() => {
    if (!listOpen) return undefined
    const onDown = (e) => { if (!pickerRef.current?.contains(e.target)) setPickerOpen(false) }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [listOpen])

  if (isLoading) return null
  // Wave 10 F7 (Part A, 5d): a failed read is said -- an empty section here would read as
  // "this note has no properties", which is not what happened.
  if (loadError && !properties.length) {
    return <LoadFailed compact what="this note's properties" error={loadError} onRetry={refresh} />
  }

  // The property door: ONE property, through the note's own `update` (which
  // lands its revision). -> true when it saved.
  const setValue = async (propertyId, value) => {
    const mine = { value }
    newest.current[propertyId] = mine
    setPending((all) => ({ ...all, [propertyId]: mine }))
    setError(null)
    try {
      await oneByOne(`${noteId} ${propertyId}`, () => updateNote({ properties: { [propertyId]: value } }))
      await refresh()
      return true
    } catch (e) {
      // What was chosen after it is still being saved, and says for itself how that went.
      if (newest.current[propertyId] === mine) setError(plainReason(e, NOT_SAVED))
      return false
    } finally {
      setPending((all) => (all[propertyId] === mine ? Object.fromEntries(Object.entries(all).filter(([id]) => id !== propertyId)) : all))
    }
  }

  // -- Wave 10 (G-165): Suggest values ----------------------------------------
  const canSuggest = autofillOn && autofillCandidates(properties).length > 0
  const suggest = async () => {
    suggestAbortRef.current?.abort()
    const ctl = new AbortController()
    suggestAbortRef.current = ctl
    setSuggestState('loading')
    setSuggestError(null)
    setSuggestions([])
    try {
      const { suggestions: list, model } = await requestAutofill(noteId, { signal: ctl.signal })
      if (ctl.signal.aborted) return
      setSuggestions(list)
      setSuggestModel(model)
      setSuggestState('ready')
    } catch (e) {
      if (e?.name === 'AbortError') return
      if (e?.notNow) { setSuggestState('idle'); return }
      setSuggestError(plainReason(e, AUTOFILL_FAILED_SENTENCE))
      setSuggestState('error')
    }
  }
  const closeSuggestions = () => {
    suggestAbortRef.current?.abort()
    setSuggestState('idle')
    setSuggestions([])
    setSuggestError(null)
  }
  const dropSuggestion = (propertyId) => {
    setSuggestions((list) => {
      const next = list.filter((x) => x.propertyId !== propertyId)
      // The last one handled closes the panel -- an empty list here would
      // otherwise read as "Compass found nothing".
      if (!next.length) setSuggestState('idle')
      return next
    })
  }
  // ⛔ THE ONLY WRITE A SUGGESTION CAN CAUSE: the member's Accept, one
  // property, through `setValue` (the door above). A failed save keeps the
  // suggestion on screen with the door's own error beside it.
  const acceptSuggestion = async (s) => {
    // ⛔ STILL EMPTY? asked at ACCEPT time, not at Suggest time (review M-2).
    // The member (or another tab) may have set this property while the
    // suggestion sat on screen; a suggestion only ever fills an EMPTY
    // property, so a value set since then wins and nothing is written. The
    // freshest read is the one we fetch now; the render's list is the fallback.
    let current = properties
    try {
      const fresh = await refresh()
      if (Array.isArray(fresh?.properties)) current = fresh.properties
    } catch { /* keep the render's list */ }
    const now = current.find((p) => p.id === s.propertyId)
    if (now && now.value != null) {
      dropSuggestion(s.propertyId)
      setError(autofillAlreadySetSentence(s.name))
      return
    }
    const ok = await setValue(s.propertyId, s.value)
    if (!ok) return
    // Wave 10 (10D, R-16): an autofill suggestion the member ACCEPTED is writing help that
    // reached the note — the action word only, never the property or its value.
    trackNotebookEvent(NOTEBOOK_EVENTS.WRITING_HELP_USED, { action: 'autofill', scope: 'property', replaced: false })
    setManuallyShown((prev) => new Set(prev).add(s.propertyId))
    dropSuggestion(s.propertyId)
  }

  // ⛔ `autofillOn` gates the PANEL too, not only the button (review M-4): a
  // note locked while suggestions sat on screen must not keep an Accept. ONE
  // mechanism, in the render (no reset effect beside it -- two would leave this
  // one unprovable). Unlocked again, the panel the member left open returns;
  // its Accept still asks whether the property is empty (M-2) before writing.
  const suggestButton = autofillOn && canSuggest && (
    <button type="button" className={styles.addLink} onClick={suggest}
      disabled={suggestState === 'loading'} aria-label="Suggest values with Compass">
      <UIcon name="sparkle" size={16} gold={false} />
      {suggestState === 'loading' ? 'Suggesting…' : 'Suggest values'}
    </button>
  )
  const suggestPanel = autofillOn && (suggestState === 'ready' || suggestState === 'error') && (
    <div className={styles.form} role="region" aria-label="Suggested values">
      <div className={styles.suggestHead} title={suggestModel || undefined}>
        <span className={styles.suggestSource}>
          {suggestState === 'ready' && suggestions.length > 0
            ? <>{AUTOFILL_SOURCE_LABEL}. <span>{AUTOFILL_NOT_SAVED}</span></>
            : <span role="status">{suggestState === 'error' ? suggestError : AUTOFILL_NOTHING_SENTENCE}</span>}
        </span>
        <button type="button" className={styles.iconBtn} onClick={closeSuggestions} aria-label="Close" title="Close">
          <UIcon name="x" size={16} gold={false} />
        </button>
      </div>
      {suggestState === 'ready' && suggestions.length > 0 && (
        <ul className={styles.list}>
          {suggestions.map((s) => (
            <li key={s.propertyId} className={`${styles.row} ${styles.suggested}`} data-suggestion={s.propertyId}>
              <span className={styles.label}>{s.name}</span>
              <span className={styles.control}>
                <span className={styles.text}>{String(s.display ?? '')}</span>
                {s.evidence ? <q className={styles.evidence}>{s.evidence}</q> : null}
                <span className={styles.suggestActions}>
                  <button type="button" className={styles.softBtn} disabled={!!pending[s.propertyId]}
                    onClick={() => acceptSuggestion(s)} aria-label={`Accept ${s.name}: ${String(s.display ?? '')}`}>
                    Accept
                  </button>
                  <button type="button" className={styles.ghostBtn}
                    onClick={() => dropSuggestion(s.propertyId)} aria-label={`Dismiss ${s.name}`}>
                    Dismiss
                  </button>
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )

  const addExisting = (propertyId) => {
    focusAfterRef.current = { prop: propertyId }
    setManuallyShown((prev) => new Set(prev).add(propertyId))
    setPickerOpen(false)
  }

  const isChoiceType = newPropType === 'select' || newPropType === 'multi_select'
  const isFormula = newPropType === 'formula'
  const isRollup = newPropType === 'rollup'
  const typeChoices = formulasOn ? [...NEW_PROPERTY_TYPES, ...COMPUTED_PROPERTY_TYPES] : NEW_PROPERTY_TYPES
  const canCreate = Boolean(newPropName.trim())
    && (!isFormula || (formulaEditorDrawn && checkFormula(newFormula, propertyDefs).ok))
    && (!isRollup || (rollupEditorDrawn && rollupReady(newRollup)))

  // A starter formula names the number properties it reads; this makes the ones
  // the member does not have yet, so a first formula is one click from working.
  const createMissing = async (names) => {
    setError(null)
    try {
      for (const name of names) await createDef(name, 'number')
      await refresh()
    } catch (e) {
      setError(plainReason(e, NOT_SAVED))
    }
  }

  const startEdit = (p) => {
    setError(null)
    setEditing(p.type === 'formula'
      ? { id: p.id, type: 'formula', name: p.name, text: displayExpression(p.config?.expression, propertyDefs), error: null }
      : { id: p.id, type: 'rollup', name: p.name, config: { ...(p.config || {}) }, error: null })
  }
  const saveEdit = async () => {
    if (!editing) return
    let config
    if (editing.type === 'formula') {
      const checked = checkFormula(editing.text, propertyDefs, editing.id)
      if (!checked.ok) { setEditing({ ...editing, error: checked.message }); return }
      config = { expression: checked.stored }
    } else {
      config = editing.config
    }
    try {
      await updateConfig(editing.id, config)
      await refresh()
      focusAfterRef.current = { prop: editing.id }
      setEditing(null)
    } catch (e) {
      setEditing({ ...editing, error: plainReason(e, NOT_SAVED) })
    }
  }

  const createAndAdd = async () => {
    const name = newPropName.trim()
    if (!name) return
    try {
      // A select/multi_select property created with zero options renders a
      // dropdown/checklist with nothing pickable -- collect the labels here
      // rather than shipping a property type nothing can ever set (option
      // rename/add-later is still a known frontend gap, tracked separately;
      // this is what makes the type usable at all on creation).
      const options = isChoiceType
        ? newPropOptions.split(',').map((s) => s.trim()).filter(Boolean).map((label) => ({ label }))
        : undefined
      let config
      if (isFormula) {
        const checked = checkFormula(newFormula, propertyDefs)
        if (!checked.ok) { setError(checked.message); return }
        config = { expression: checked.stored }
      } else if (isRollup) {
        config = newRollup
      }
      // An ordinary property is created with exactly the call it always was; only a
      // computed one carries a fourth argument.
      const def = config ? await createDef(name, newPropType, options, config) : await createDef(name, newPropType, options)
      if (config) await refreshDefs()
      // createDef only invalidates the property-defs list -- this note's OWN
      // resolved-properties cache (useNoteProperties, a separate SWR key) has
      // no way to know a new def now exists. Without this refresh the new
      // property is server-created but invisible here until a full reload
      // (caught live: the picker's own "+ New property..." flow left the new
      // property vanished until F5, the same staleness shape as the
      // ticker-change fix above).
      await refresh()
      focusAfterRef.current = { prop: def.id }
      setManuallyShown((prev) => new Set(prev).add(def.id))
      setNewPropName('')
      setNewPropType('text')
      setNewPropOptions('')
      setNewFormula('')
      setNewRollup({})
      setNewPropOpen(false)
      setPickerOpen(false)
    } catch (e) {
      setError(plainReason(e, NOT_SAVED))
    }
  }

  const plus = <UIcon name="plus" size={16} gold={false} />
  if (!visible.length && !pickerOpen) {
    return (
      <div className={styles.section} ref={rootRef}>
        <div className={styles.adds}>
          <button
            ref={addToggleRef}
            type="button"
            className={styles.addLink}
            aria-expanded={false}
            data-tour="properties-add-empty"
            onClick={() => { focusAfterRef.current = { toggle: true }; setPickerOpen(true) }}
          >
            {plus}
            Add property
          </button>
          {suggestButton}
        </div>
        {suggestPanel}
        <SaveFailed message={error} onDismiss={() => setError(null)} />
      </div>
    )
  }

  const fromTicker = visible.filter((p) => FROM_TICKER.has(p.id))
  const rows = visible.filter((p) => !FROM_TICKER.has(p.id))

  return (
    <div className={styles.section} data-export-exclude ref={rootRef}>
      <ul className={styles.list}>
        {fromTicker.length > 0 && (
          <li className={styles.row}>
            <span className={styles.label}>From the ticker</span>
            <span className={`${styles.text} ${styles.facts}`}>
              {fromTicker.map((p) => (
                <span key={p.id} data-prop-row={p.id} title={p.name}><span className="sr-only">{`${p.name}: `}</span>{String(p.value)}</span>
              ))}
            </span>
          </li>
        )}
        {rows.map((p) => {
          // The label span is only VISUALLY beside its control: aria-labelledby is what names the control for a
          // screen reader ("Thesis status", not just "combobox, Active").
          const labelId = `j2-prop-label-${p.id}`
          if (p.computed) {
            const isEditing = editing?.id === p.id
            return (
              <li key={p.id} className={styles.row} data-prop-row={p.id}>
                <span className={styles.label} id={labelId} title={p.name}>{p.name}</span>
                <span className={styles.control}>
                  <span className={styles.text}
                    data-tour="computed-value">
                    <ComputedValue cell={p.computedValue} />
                  </span>
                  <button type="button" className={styles.ghostBtn} onClick={() => (isEditing ? setEditing(null) : startEdit(p))}
                    aria-expanded={isEditing} aria-label={`Edit ${p.type} ${p.name}`}
                    data-tour="computed-edit">
                    {isEditing ? 'Close' : 'Edit'}
                  </button>
                </span>
                {isEditing && (
                  <div className={styles.form}
                    onKeyDown={(e) => { if (e.key === 'Escape' && !e.isDefaultPrevented()) { e.stopPropagation(); setEditing(null); focusAfterRef.current = { prop: p.id } } }}>
                    {p.type === 'formula' ? (
                      <FormulaEditorSlot value={editing.text} onChange={(text) => setEditing({ ...editing, text, error: null })}
                        defs={propertyDefs} previewProps={valuesById} selfId={p.id} onCreateMissing={createMissing} />
                    ) : (
                      <RollupEditorSlot value={editing.config} onChange={(config) => setEditing({ ...editing, config, error: null })}
                        defs={propertyDefs} savedViews={savedViews} selfId={p.id} />
                    )}
                    {editing.error && <div className={styles.error} role="alert">{editing.error}</div>}
                    <div className={styles.formActions}>
                      <button type="button" className={styles.mainBtn} onClick={saveEdit}
                        disabled={p.type === 'rollup' ? !(rollupEditorDrawn && rollupReady(editing.config)) : !formulaEditorDrawn}>Save</button>
                      <button type="button" className={styles.ghostBtn} onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </li>
            )
          }
          return (
            <li key={p.id} className={styles.row} data-prop-row={p.id}>
              <span className={styles.label} id={labelId} title={p.name}>{p.name}</span>
              <span className={styles.control}>
                <PropertyControl
                  prop={pending[p.id] ? { ...p, value: pending[p.id].value } : p}
                  noteId={noteId}
                  fixed={p.source !== 'user_set'}
                  onChange={(v) => setValue(p.id, v)}
                  labelId={labelId}
                />
              </span>
            </li>
          )
        })}
      </ul>
      <SaveFailed message={error} onDismiss={() => setError(null)} />
      {newPropOpen ? (
        <div className={styles.form} role="group" aria-label="New property" ref={formRef} onKeyDown={onPickerKeyDown}>
          <div className={styles.row}>
            <span className={styles.label}>Name</span>
            <span className={styles.control}>
              <input
                type="text"
                className={styles.field}
                placeholder="Property name"
                aria-label="Property name"
                value={newPropName}
                onChange={(e) => setNewPropName(e.target.value)}
                autoFocus
              />
            </span>
          </div>
          <div className={styles.row}>
            <span className={styles.label}>Kind</span>
            <span className={styles.control}>
              <ChoiceMenu ariaLabel="Property type" value={newPropType} onChange={setNewPropType}
                options={typeChoices.map((t) => ({ ...t, hint: TYPE_HINTS[t.value] }))} />
            </span>
          </div>
          {isChoiceType && (
            <div className={styles.row}>
              <span className={styles.label}>Choices</span>
              <span className={styles.control}>
                <Input aria-label="Property options, comma separated"
                  type="text"
                  className={styles.field}
                  placeholder="Low, Medium, High"
                  value={newPropOptions}
                  onChange={(e) => setNewPropOptions(e.target.value)}
                />
              </span>
            </div>
          )}
          {isFormula && (
            <FormulaEditorSlot value={newFormula} onChange={setNewFormula} defs={propertyDefs}
              previewProps={valuesById} onCreateMissing={createMissing}
              onStarter={(st) => { if (!newPropName.trim()) setNewPropName(st.name) }} />
          )}
          {isRollup && (
            <RollupEditorSlot value={newRollup} onChange={setNewRollup} defs={propertyDefs} savedViews={savedViews} />
          )}
          <div className={styles.formActions}>
            <button type="button" className={styles.mainBtn} onClick={createAndAdd} disabled={!canCreate}>
              Create
            </button>
            <button type="button" className={styles.ghostBtn} onClick={closePicker}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className={styles.adds} ref={pickerRef} onKeyDown={onPickerKeyDown}>
          <button
            ref={addToggleRef}
            type="button"
            className={styles.addLink}
            aria-expanded={pickerOpen}
            data-tour="properties-add"
            onClick={() => setPickerOpen((o) => !o)}
          >
            {plus}
            Add property
          </button>
          {suggestButton}
          {pickerOpen && (
            <div className={styles.picker} role="group" aria-label="Add property">
              {/* P0.14: a formula is one step from here, with its type already chosen and its starters showing. */}
              {formulasOn && (
                <button
                  type="button"
                  className={styles.pickerItem}
                  onClick={() => { setNewPropOpen(true); setNewPropType('formula') }}
                >
                  Add a formula
                </button>
              )}
              <button type="button" className={styles.pickerItem} onClick={() => setNewPropOpen(true)}>
                New property
              </button>
              {hidden.length > 0 && <span className={styles.pickerLine} aria-hidden="true" />}
              {hidden.map((p) => (
                <button key={p.id} type="button" className={styles.pickerItem} onClick={() => addExisting(p.id)}>
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {suggestPanel}
    </div>
  )
}

const NOT_SET = 'Not set'

function PropertyControl({ prop, fixed, onChange, labelId, noteId = null }) {
  const { type, value } = prop
  if (fixed) {
    // Worked out by the app (financial_derived) or kept from the moment of writing (captured): plain text, never
    // an input a member could take for one of theirs. A captured choice stores its option's id; the member reads
    // the option's label (the house word: "amber" is shown as "Yellow").
    const option = type === 'select' && value != null ? (prop.options || []).find((o) => o.id === value) : null
    return <span className={styles.text}>{value === null ? '—' : (option ? option.label : String(value))}</span>
  }
  if (type === 'relation') {
    return (
      <RelationPropertyValue value={value} onChange={onChange} labelId={labelId} currentNoteId={noteId} />
    )
  }
  if (type === 'checkbox') {
    return (
      <input
        type="checkbox"
        checked={Boolean(value)}
        onChange={(e) => onChange(e.target.checked)}
        className={styles.checkbox}
        aria-labelledby={labelId}
      />
    )
  }
  if (type === 'date') {
    return (
      <input
        type="date"
        value={value || ''}
        onChange={(e) => onChange(e.target.value || null)}
        className={`${styles.input} ${styles.date}`}
        data-empty={value ? undefined : ''}
        aria-labelledby={labelId}
      />
    )
  }
  if (type === 'number') {
    return (
      <DeferredTextInput
        type="number"
        step="any"
        value={value ?? ''}
        onCommit={(v) => onChange(v === '' ? null : Number(v))}
        className={styles.input}
        placeholder={NOT_SET}
        aria-labelledby={labelId}
      />
    )
  }
  if (type === 'select') {
    return (
      <ChoiceMenu ariaLabel={prop.name} value={value || ''} onChange={(v) => onChange(v || null)}
        btnClassName={`${styles.choice} ${value ? '' : styles.unset}`}
        options={[{ value: '', label: NOT_SET }, ...(prop.options || []).map((o) => ({ value: o.id, label: o.label }))]} />
    )
  }
  if (type === 'multi_select') {
    const selected = Array.isArray(value) ? value : []
    const toggle = (optId) => {
      const next = selected.includes(optId) ? selected.filter((id) => id !== optId) : [...selected, optId]
      onChange(next.length ? next : null)
    }
    return (
      <div className={styles.multiSelect} role="group" aria-labelledby={labelId}>
        {(prop.options || []).map((o) => (
          <label key={o.id} className={styles.multiSelectOption}>
            <input type="checkbox" checked={selected.includes(o.id)} onChange={() => toggle(o.id)} />
            {o.label}
          </label>
        ))}
      </div>
    )
  }
  // text / url -- committed on blur/Enter, never on every keystroke (a property save is a network PUT; the note
  // body's own debounced autosave exists for the same reason).
  return (
    <>
      <DeferredTextInput
        type="text"
        value={value || ''}
        onCommit={(v) => onChange(v || null)}
        className={styles.input}
        placeholder={type === 'url' ? 'https://…' : NOT_SET}
        aria-labelledby={labelId}
      />
      {type === 'url' && /^https?:\/\//i.test(value || '') && (
        <a className={styles.iconBtn} href={value} target="_blank" rel="noopener noreferrer"
          aria-label={`Open ${prop.name} in a new tab`} title="Open in a new tab">
          <UIcon name="popOut" size={16} gold={false} />
        </a>
      )}
    </>
  )
}

/** Local-state text input that only calls onCommit on blur or Enter --
 * every OTHER property control type commits immediately because each is a
 * single discrete action (a click, a date pick), not continuous typing. */
function DeferredTextInput({ value, onCommit, ...inputProps }) {
  const [local, setLocal] = useState(value)
  useEffect(() => setLocal(value), [value])
  return (
    <input
      {...inputProps}
      value={local}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => { if (local !== value) onCommit(local) }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.currentTarget.blur() }
        if (e.key === 'Escape') { setLocal(value); e.currentTarget.blur() }
      }}
    />
  )
}
