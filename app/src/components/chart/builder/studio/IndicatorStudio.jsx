// app/src/components/chart/builder/studio/IndicatorStudio.jsx
//
// ─── ⭐⭐ CREATE INDICATOR, REBUILT (design round 2026-12-01; ruling: C as the base, B's start, A's counts) ──
//
// A trader who does not know indicator names SEES the result on their own chart while they talk, and changes
// its choices by tapping plain words.
//
//   LAYOUT (C)  the conversation is a column on the LEFT of the live chart; above the chart the rule is written
//               as plain-English chips. Gold-dot chips are choices the tool made for you: tap one for the other
//               readings the door offered (its flips) with how often each fires here, and pick one. On a phone
//               the chart sits on top with a compact chips row and the conversation below; nothing overlaps
//               the chart (ChartPane reserves the room: `ChartsWorkspace.module.css`, `.studioDocked` /
//               `.studioStacked`).
//   START (B)   goal tiles in trader words, each a guided first step; plain example ideas; the Formula /
//               Import / Library / Screenshot doors behind one small "More ways" menu. The same box takes a
//               pasted script, which is answered here in the conversation like any message (2026-12-21); the
//               script importer stays one press away, on the answer and under "More ways".
//   RESULT (A)  one card: the name, a one-line plain meaning, "fired N times in the last year" computed on THIS
//               chart (`fireCount.js`), what it does not do as a short list, and clear actions: Add to chart,
//               Save to My Indicators, View code, Copy.
//
// EVERYTHING THE ENGINE DID STAYS: questions with choices, flips, read-backs, refusals by name, stand-ins,
// settings, refine, ask about it, save, undo, history and saved versions, the edit flow, the draft kept while
// closed. The pipeline is `useIndicatorConversation` (unchanged contract, plus `flipTo`); this file is how it
// is shown. Every word passes through `plainWords.js` first: no engine code reaches a member.
//
// ⛔ THE PREVIEW IS NEVER CHART STATE (as before): it is reported up through `onPreview`; the only write is
// Save's, through `onChange`.
// ⚰️ The old panel (`CreateIndicatorPanel.jsx`) was deleted with its tests on 2026-12-02 (recover from git history).

import { GO_BACK_TO_THIS } from '../authoring/turnSteps'
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import * as engineRegistry from '../../engine/nativeRegistry'
import { withoutGuardIds } from '../../engine/ast/guardIdText'
import { offerableBuiltIns, applyOffer } from '../authoring/builtInOffer'
import { converseTurn } from '../authoring/converseClient'
import { isDefinitionOffered, subscribeServerDefinitions, serverDefinitionsVersion } from '../../engine/serverCompute'
import { conversationEditability, CARRIED_NOTE } from '../authoring/memberWords'
import { ackCheckboxText } from '../authoring/repaintWarning'
import { EMPTY_READ_DELAYS_MS, emptyOnThisChart, emptyOnChartWords, watchEmptyOnChart } from '../authoring/emptyOnChart'
import { settingsTurn, readingTurn } from '../authoring/authoringSession'
import { useMarkCompute } from '../inspect/markCompute'
import MessageLength from '../authoring/MessageLength'
import { messageLengthNote } from '../authoring/converseClient'
import { memoryNote } from '../limitWords'
import { LazyVariants } from '../../proof/variantsDoor'
import { tryAskOf } from '../../proof/variants'
import useReportsConfig from '../../supportLoop/useReportsConfig'
import useIndicatorConversation from './useIndicatorConversation'
import { claimPreview, releasePreview, installPreview, removePreview } from './previewChannel'
import { withPendingInputs } from './editPreview'
import { hasSomethingToSend } from './sendConversation'
import { GO_BACK, STEPS_NAME, VERSIONS_NAME, GO_BACK_RULE, historyLabel, placeWords, READING_TITLES, PREVIEW_CHIP, PREVIEW_CHIP_EDIT, SCRIPT_CHIP, PREVIEW_NAME, takenToMean, EDIT_FORMULA } from './studioWords'
import { escapeLeaves, replyAnnouncement, returnFocusTo, chipName } from './dockKeys'
import { menuKeyDown, focusFirstRow } from '../../menuKeys'
import ReportIssueButton from './ReportIssueButton'
import DockInsight from './DockInsight'
import { insightLane } from './insightLane'
import NotWhatIMeantButton from './NotWhatIMeantButton'
import SavedVersionsList from './SavedVersionsList'
import BenchChoice from './BenchChoice'
import { ASK_NEW, ASK_DISCARD, startedOverNote } from './benchWords'
import { STUDIO_PREVIEW_DEF_ID } from './chartPreview'
import { attachInPlaceOf, BOTH_STAY_LINE, TOOK_PLACE_NOTE } from './benchReplace'
import { saveReceipt as receiptOf } from './saveOutcomeReceipt'
import { alertOffer } from './alertOffer'
import { attachConversation, storeScriptDefinition } from '../conversationSave'
import { asVersionOf, editsSavedPine } from '../authoring/workingScript'
import { useScriptLaneOpen, SCRIPT_LANE_CLOSED_NOTE } from './scriptLane'
import { plainText, plainLines, plainSetting, flipWords, numberSwap, looksLikeScript } from './plainWords'
import { choiceHint, dockText, saidParts } from './dockText'
import { subscribeTableReads, tableReadOf } from '../../engine/tableReads.js'
import { countFires, newestMark, signalKeys, firedWords, lastWords } from './fireCount'
import { ruleChips, formulaLines } from './ruleChips'
import { partsShown, messageAbout } from './programParts'
import { readingsOf } from '../authoring/readings'
import { editorBox } from '../../smallChartPlaces'
import { sparkPath } from '../authoring/assumptionFlips'
import { logStudioAction } from '../authoring/studioTelemetry'

/** ⭐ Design A3: the member's "always read it this way" (the existing remembered-choice store, off by default). */
export const READING_MEMORY_URL = '/api/user-definitions/assistant-memory'
async function rememberReading(memory) {
  try {
    const r = await fetch(READING_MEMORY_URL, { method: 'PUT', credentials: 'include', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: memory.question, value: memory.value }) })
    return r.ok
  } catch { return false }
}
import { GOALS, EXAMPLE_IDEAS } from './goals'
import WaitLine from './WaitLine'
import { UNDO_FIX } from './chartLook'
import { useTurnClock } from './useTurnClock'
import MicButton from './MicButton'
import { PICTURE_ACCEPT, takePicture, pastedPictureFile, dragHoldsFile, droppedFile } from '../authoring/picturePick'
import PictureTray from './PictureTray'
import CodeView, { codeLines } from './CodeView'
import { readSplitWidth, writeSplitWidth, clampSplit, SPLIT_STEP, SPLIT_MIN, SPLIT_MAX, sheetHeight, sheetRoom, nextSnap, snapNear, SNAP_WORDS } from './studioLayout'
import useHistoryUserId from '../../useHistoryUserId'
import StudioSettingsWindow, { looksOf } from './StudioSettingsWindow'
import { setInstanceVisibility } from '../../engine/instanceControls'
import CopyCode from '../CopyCode'
import { jsCodeTabEnabled } from './jsCodeTabGate'
import { STARTER_SCRIPT, START_CODE_LABEL, START_CODE_KEPT, START_CODE_TAKEN } from './starterScript'
import { readError } from '../authoring/handEdit'
import StartRange from './StartRange'
import { PASTE_SCRIPT_HINT } from './rangeExamples'
import ScriptReadNotes from './ScriptReadNotes'
import styles from './IndicatorStudio.module.css'

const SendConversationDialog = lazy(() => import('./SendConversationDialog'))
// (2026-12-27) the Code tab of a JavaScript indicator, fetched when it is first opened (its editor and the list of what a
// program can call are not part of the dock). ⛔ A failed fetch is a line saying so, never a broken dock: the draft
// conversation is open.
function CodeTabUnavailable() {
  return <p className={styles.replyNote} role="alert" data-testid="create-indicator-js-code-unavailable">The code editor could not be loaded. Check your connection, then open this tab again. Your indicator is unchanged, and you can still change it by asking in Chat.</p>
}
const ScriptCodeView = lazy(() => import('./ScriptCodeView').catch(() => ({ default: CodeTabUnavailable })))

export { TOOK_PLACE_NOTE }
export const STUDIO_HINT = Object.freeze({
  fresh: 'Describe what to mark, or paste a script',
  working: 'Change it, e.g. "only on big volume"',
  edit: 'Describe a change, e.g. "make it 21"',
})
/** The phone sheet's share of the pane (the chart keeps the rest, above it). */
export const SHEET_SHARE = 0.46
const isEditable = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
const keepKeysInPanel = (e) => e.stopPropagation()
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()

/** Floating geometry, for a chart with no pane to dock in (`smallChartPlaces.editorBox`). */
function measureFloat(anchorRef) {
  if (typeof window === 'undefined') return { top: 8, left: 8, height: 600 }
  const el = anchorRef && anchorRef.current
  return editorBox(el ? el.getBoundingClientRect() : null, window.innerWidth, window.innerHeight)
}
function useFloatRect(anchorRef, active) {
  const [rect, setRect] = useState(() => measureFloat(null))
  useLayoutEffect(() => {
    if (!active) return undefined
    const measure = () => setRect(measureFloat(anchorRef))
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true) }
  }, [anchorRef, active])
  return rect
}

const meaningOf = (said) => saidParts(said).meaning

/** A chip popover: alternatives of a flip, or a number to change. */
function ChipPopover({ chip, rows, onPick, onSet, onClose, memberWords, busy, problem: pickProblem = null, remember = null }) {
  const ref = useRef(null)
  const [draft, setDraft] = useState(chip && chip.kind === 'setting' ? String(chip.value) : '')
  const [problem, setProblem] = useState(null)
  useEffect(() => {
    const away = (e) => { if (ref.current && !ref.current.contains(e.target) && !(e.target.closest && e.target.closest('[data-chip-id]'))) onClose() }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [onClose])
  if (!chip) return null
  if (chip.kind === 'setting') {
    const apply = () => {
      const v = Number(draft)
      if (!Number.isFinite(v)) { setProblem('Type a number.'); return }
      if (v === chip.value) { onClose(); return }
      const out = onSet(chip.setting, v) || { ok: false }
      if (out.ok || out.stale) onClose()
      else setProblem(plainText(out.message || 'That number could not be used.'))
    }
    return (
      <div ref={ref} className={styles.popover} role="dialog" aria-label={chip.name} data-testid="create-indicator-chip-edit"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
        <label className={styles.popLabel} htmlFor="studio-chip-number">{chip.name}</label>
        <div className={styles.popRow}>
          <input id="studio-chip-number" className={styles.popInput} inputMode="decimal" value={draft} autoFocus
            onChange={(e) => { setDraft(e.target.value); setProblem(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply() } }} />
          {chip.unit && chip.unit !== 'x' && <span className={styles.popUnit}>{chip.unit}</span>}
          <button type="button" className={styles.gold} disabled={busy} onClick={apply} data-testid="create-indicator-chip-apply">Use it</button>
        </div>
        {problem && <p className={styles.popProblem} role="alert">{problem}</p>}
      </div>
    )
  }
  return (
    <div ref={ref} className={styles.popover} role="dialog" aria-label={`Change: ${chip.text}`} data-testid="create-indicator-flip-pop"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <p className={styles.popLabel}>
        {memberWords ? <>You said “{memberWords}”. </> : null}{takenToMean(chip.topic)}
      </p>
      <ul className={styles.popList}>
        {rows.map((r) => (
          <li key={r.label}>
            <button type="button" className={r.current ? `${styles.option} ${styles.optionOn}` : styles.option}
              data-testid="create-indicator-flip-option" data-current={r.current ? 'true' : 'false'}
              disabled={busy || r.current} aria-pressed={r.current}
              onClick={() => !r.current && onPick(r.choice)}>
              <span className={styles.optionText}>{r.label}{r.current ? <span className={styles.optionNow}> (now)</span> : null}</span>
              {r.spark ? (
                <svg className={styles.optionSpark} width="60" height="14" viewBox="0 0 60 14" aria-hidden="true" data-testid="create-indicator-reading-spark">
                  <path d={r.spark} fill="none" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              ) : null}
              <span className={styles.optionCount} data-testid="create-indicator-flip-count">
                {Number.isInteger(r.count) ? r.count.toLocaleString('en-US') : (r.current ? '' : 'tap to try')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {remember && (
        <label className={styles.popNote} data-testid="create-indicator-reading-remember">
          <input type="checkbox" checked={remember.on} onChange={(e) => remember.set(e.target.checked)} /> Always read it this way for me
        </label>
      )}
      {pickProblem && <p className={styles.popProblem} role="alert" data-testid="create-indicator-reading-refused">{pickProblem}</p>}
      <p className={styles.popNote}>Counts are arrows in the last year on this chart. Your pick redraws it; Undo takes it back.</p>
    </div>
  )
}

/** ⭐ Design A: how the tool read the ask, as chips derived from the definition (Read as / Defaults / Limits). */
const READING_ROWS = [['readAs', READING_TITLES.readAs], ['defaults', READING_TITLES.defaults], ['limits', READING_TITLES.limits]]
function ReadingRows({ groups, press = null, openChipId = null, busy = false }) {
  if (!groups) return null
  const rows = READING_ROWS.filter(([k]) => groups[k] && groups[k].length)
  if (!rows.length) return null
  return (
    <div className={styles.readings} data-testid="create-indicator-readings">
      {rows.map(([k, title]) => (
        <div key={k} className={styles.readingRow} data-group={k}>
          <span className={styles.lead}>{title}:</span>
          {groups[k].map((c) => (
            c.pressable && press ? (
              <button key={c.id} type="button" data-chip-id={c.id} disabled={busy} aria-expanded={openChipId === c.id}
                className={`${styles.chip} ${styles.chipTap} ${styles.chipFlip} ${openChipId === c.id ? styles.chipOpen : ''}`}
                data-testid="create-indicator-reading" data-kind={c.kind} data-reading={c.reading.id} data-pressable="true"
                aria-label={chipName('reading', c.text)}
                title="How I read your ask: tap to see the other readings" onClick={(e) => press(e, c.id)}>
                <span className={styles.goldDot} aria-hidden="true" />
                {c.text}
              </button>
            ) : (
              <span key={c.id} className={`${styles.chip} ${k === 'limits' ? styles.chipGhost : ''}`} data-testid="create-indicator-reading"
                data-kind={c.kind} data-reading={c.reading.id}>
                {c.text}
              </span>
            )
          ))}
          {k !== 'limits' && k === rows.filter(([g]) => g !== 'limits').slice(-1)[0][0] && groups.more > 0
            && <span className={`${styles.chip} ${styles.chipGhost}`} data-testid="create-indicator-readings-more">+{groups.more} more</span>}
        </div>
      ))}
    </div>
  )
}

/** The rule as chips (above the chart, or at the top of the column where there is no pane). */
function RuleStrip({ rule, built, onChip, openChipId, popover, canUndo, onUndo, primary, busy, compact, standInName = null, scriptName = null, editing = false }) {
  // the popover hangs from the ROW (never inside the chips, which scroll sideways on a phone), under the chip pressed
  const stripRef = useRef(null)
  const [popLeft, setPopLeft] = useState(14)
  const press = (e, id) => {
    const row = stripRef.current
    if (row && e && e.currentTarget) {
      const left = e.currentTarget.getBoundingClientRect().left - row.getBoundingClientRect().left
      setPopLeft(Math.max(8, Math.min(left, row.clientWidth - 308)))
    }
    onChip(openChipId === id ? null : id)
  }
  return (
    <section ref={stripRef} className={compact ? `${styles.strip} ${styles.stripCompact}` : styles.strip} data-studio-part="strip"
      data-testid="create-indicator-rule" data-built={built || standInName ? "true" : "false"} aria-label="Your rule" onKeyDown={keepKeysInPanel}>
      <div className={styles.chips}>
        {!built && standInName ? (
          <>
            <span className={styles.lead}>Showing</span>
            <span className={styles.chip} data-testid="create-indicator-chip" data-kind="standin">{standInName}</span>
            <span className={`${styles.chip} ${styles.chipGhost}`}>{editing ? PREVIEW_CHIP_EDIT : PREVIEW_CHIP}</span>
          </>
        ) : !built && scriptName ? (
          <>
            <span className={styles.lead}>{editing ? 'Changing' : 'Working on'}</span>
            <span className={styles.chip} data-testid="create-indicator-chip" data-kind="script">{scriptName}</span>
            {!compact && <span className={`${styles.chip} ${styles.chipGhost}`}>{SCRIPT_CHIP}</span>}
          </>
        ) : !built ? (
          <>
            <span className={`${styles.chip} ${styles.chipGhost}`}>Your rule shows up here in plain words</span>
            {!compact && <span className={`${styles.chip} ${styles.chipGhost}`}>tap a gold-dot piece to change it</span>}
          </>
        ) : (
          <>
            {rule.lead && <span className={styles.lead}>{rule.lead}</span>}
            {rule.chips.map((c) => (
              <span key={c.id} className={styles.chipWrap}>
                {c.kind === 'plain' ? (
                  <span className={styles.chip} data-testid="create-indicator-chip" data-kind="plain">{c.text}</span>
                ) : (
                  <button type="button" data-chip-id={c.id} disabled={busy}
                    className={`${styles.chip} ${styles.chipTap} ${c.kind === 'flip' ? styles.chipFlip : ''} ${openChipId === c.id ? styles.chipOpen : ''}`}
                    data-testid="create-indicator-chip" data-kind={c.kind} aria-expanded={openChipId === c.id}
                    aria-label={chipName(c.kind, c.text, c.name)}
                    title={c.kind === 'flip' ? 'A choice I made for you: tap to see the other readings' : `Change ${c.name || c.text}`}
                    onClick={(e) => press(e, c.id)}>
                    {c.kind === 'flip' && <span className={styles.goldDot} aria-hidden="true" />}
                    {c.text}
                  </button>
                )}
              </span>
            ))}
          </>
        )}
      </div>
      {built && <ReadingRows groups={rule.groups} press={press} openChipId={openChipId} busy={busy} />}
      {popover && <div className={styles.popHost} style={{ left: popLeft }}>{popover}</div>}
      <div className={styles.stripActions} data-studio-part="strip-actions">
        {built && <button type="button" className={styles.ghost} disabled={!canUndo} onClick={onUndo} data-testid="create-indicator-strip-undo">Undo</button>}
        {built ? primary : <span hidden>{primary}</span>}
      </div>
    </section>
  )
}

/** ⭐⭐ (2026-12-10) the words a picture sent with none of its own carries to the door */
export const PICTURE_ONLY_WORDS = 'Recreate the indicator in this picture.'

function StudioBody({
  onClose, settings = null, onChange = null, sym = null, tf = null, anchorRef = null, onOpenScript = null,
  onPreview, onOpenBuilder = null, onOpenLibrary = null, converse = converseTurn,
  dockHost = null, onDocked = null, sessionKey = null, editRow = null, onEditFormula = null,
  seed = null, sendSeed = false, previewChartRef = null, readHistory = undefined, engineChart = null,
  onOpenDraftInEditor = null, startedOver = null, onStartOver = null,
  openOnCode = false, onOpenOnCodeTaken = null, onShowBar = null,
}) {
  const chartRef = useRef(engineChart)
  useEffect(() => { chartRef.current = engineChart }, [engineChart])
  const chartOf = useCallback(() => {
    const c = chartRef.current
    return c && c.ctx && Array.isArray(c.bars) ? c : null
  }, [])
  const [open] = useState(() => (editRow && editRow.definition && editRow.def_id
    ? { def: editRow.definition, defId: editRow.def_id, version: Number(editRow.version) || 1 } : null))
  const editMode = !!open
  const editability = useMemo(() => (open ? conversationEditability(open.def) : null), [open])
  const blocked = !!(editability && !editability.editable)
  /** ⭐⭐ (2026-12-02) this studio is changing a saved SCRIPT indicator (Pine or JavaScript) by asking */
  const scriptEdit = !!(editMode && editability && editability.script)
  /** ⭐⭐ (2026-12-12) ...and it is a JavaScript one: a Pine answer ("write it in Pine") cannot be its next version. ⚰️ The button
   *  said "save as version 2" and a second indicator was saved over the first, both drawn. */
  const pineIsAnother = !!(scriptEdit && open.def.compute && open.def.compute.kind === 'script')
  const serverVersion = useSyncExternalStore(subscribeServerDefinitions, serverDefinitionsVersion, () => 0)
  const builtIns = useMemo(
    () => offerableBuiltIns({ registry: engineRegistry, isOffered: isDefinitionOffered, canWrite: !!onChange }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- serverVersion is the re-read signal
    [serverVersion, onChange])
  const anchorOf = useCallback(() => (anchorRef && anchorRef.current) || null, [anchorRef])
  const conv = useIndicatorConversation({ sym, tf, converse, sessionKey, open, builtIns, chartOf, anchorOf, ...(readHistory ? { readHistory } : {}) })
  const { state, transcript, rb, busy, saving, previewDefinition } = conv
  const [message, setMessage] = useState(() => (!conv.restored && typeof seed === 'string' ? seed : ''))
  // the wait: what is usual here for this kind of turn, and each answered turn's time kept for the next (`waitWords.js`)
  const waitClock = useTurnClock(busy, transcript, { editing: editMode })
  // ⭐⭐ (2026-12-10) A PICTURE OF A CHART FOR THE NEXT TURN (`picturePick.js`), sent through the same conversation as the
  // words: the door reads it beside them and every lane can answer it, scripts with boxes, labels and tables included.
  // "From a screenshot" opens this picker (it once opened the separate picture reader, which offers formulas only).
  const [picture, setPictureState] = useState(null)
  const pictureRef = useRef(null)
  const pictureInputRef = useRef(null)
  const [pictureNote, setPictureNote] = useState('')
  const setPicture = useCallback((p) => { pictureRef.current = p; setPictureState(p); if (!p) setPictureNote('') }, [])
  // (2026-12-21) one way in for the picker, a paste and a drop: a file the door cannot read is not attached, the
  // sentence says why (`picturePick.takePicture`), and a picture already attached stays as it was
  const takeFile = useCallback(async (file) => {
    if (!file) return
    const got = await takePicture(file)
    if (got.picture) setPicture(got.picture)
    setPictureNote(got.problem)
  }, [setPicture])
  const pickPicture = useCallback((e) => {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    return takeFile(file)
  }, [takeFile])
  const pastePicture = useCallback((e) => {
    const file = pastedPictureFile(e.clipboardData)
    if (!file) return                               // pasted words (or nothing of ours): the box takes them as always
    e.preventDefault()
    takeFile(file)
  }, [takeFile])
  const [pictureDrop, setPictureDrop] = useState(false)
  const overPicture = useCallback((e) => {
    if (!dragHoldsFile(e.dataTransfer)) return
    e.preventDefault()                              // the dock takes the file: the browser never opens it in the tab
    setPictureDrop(true)
  }, [])
  const dropPicture = useCallback((e) => {
    if (!dragHoldsFile(e.dataTransfer)) return
    e.preventDefault()
    setPictureDrop(false)
    takeFile(droppedFile(e.dataTransfer))
  }, [takeFile])
  // ⭐ (review of #3762, H1 / L11) a script is the working artifact: the member can start a new indicator instead, and
  // is told up front when changing a script by asking is closed to this account
  const scriptLaneOpen = useScriptLaneOpen(!!(conv.workingScript && onOpenScript))
  const laneClosedNote = !!conv.workingScript && scriptLaneOpen === false
  // (2026-12-21, member-experience audit item 13) A PASTED SCRIPT STAYS IN THE CONVERSATION. It was taken out of the
  // box and opened in the script importer, a second window with its own words, before the door ever saw it; the door
  // opens a bare paste as written with no model call, and a paste that comes with an instruction ("why does this never
  // fire? fix it") is an edit of it, which the importer could not do. ⛔ Only an account the door has said cannot take
  // a script by asking (the lane read is `false`, never merely unread) still goes to the importer, as before.
  const pasteLane = useScriptLaneOpen(!editMode && !!onOpenScript && looksLikeScript(message))
  const pasteLaneRef = useRef(pasteLane)
  pasteLaneRef.current = pasteLane
  // the start screen's "A script you have": the box says what to do with it
  const [pasteHint, setPasteHint] = useState(false)
  const canStartNew = !!conv.workingScript && !editMode && !busy && !saving
  // ...and with a formula build on the bench, where every message changes that build (asked first: `benchWords.js`)
  const canStartNewOverDraft = !!state.working && !editMode && !busy && !saving && !!onStartOver
  const floating = !dockHost
  const rect = useFloatRect(anchorRef, floating)

  // ─── THE ROOM: the pane reserves the column (left) and the rule row (above the chart) in the same paint ───
  // ⭐ (2026-12-02) `dock` (a column beside the chart) or `overlay` (a phone or a narrow pane: a sheet under it), as the
  // pane decided it (`data-studio-dock` on the host)
  const [dockMode, setDockMode] = useState(() => (dockHost && dockHost.getAttribute ? dockHost.getAttribute('data-studio-dock') : null))
  useLayoutEffect(() => {
    if (!dockHost || typeof MutationObserver === 'undefined') { setDockMode(dockHost && dockHost.getAttribute ? dockHost.getAttribute('data-studio-dock') : null); return undefined }
    const read = () => setDockMode(dockHost.getAttribute('data-studio-dock'))
    read()
    const mo = new MutationObserver(read)
    mo.observe(dockHost, { attributes: true, attributeFilter: ['data-studio-dock'] })
    return () => mo.disconnect()
  }, [dockHost])
  const stacked = !!dockHost && dockMode === 'overlay'
  const docked = !!dockHost && dockMode === 'dock'
  // ⭐ THE SPLIT, remembered per member in this browser (`studioLayout.js`); null = the pane's own 40% rule
  const userId = useHistoryUserId()
  const [splitW, setSplitW] = useState(() => readSplitWidth(userId))
  useEffect(() => { setSplitW(readSplitWidth(userId)) }, [userId])
  // ⭐ THE PHONE SHEET's snap point
  const [snap, setSnap] = useState('half')
  const [dragH, setDragH] = useState(null)
  const roomRef = useRef({ splitW, snap })
  roomRef.current = { splitW, snap }
  const reportRef = useRef(null)
  const stripRef = useRef(null)
  const onDockedRef = useRef(onDocked)
  useLayoutEffect(() => { onDockedRef.current = onDocked })
  useLayoutEffect(() => {
    if (!dockHost) return undefined
    onDockedRef.current?.(true)
    return () => onDockedRef.current?.(false)
  }, [dockHost])
  useLayoutEffect(() => {
    if (!dockHost) return undefined
    const report = () => {
      const strip = stripRef.current ? Math.ceil(stripRef.current.getBoundingClientRect().height) : 0
      const h = dockHost.clientHeight || 0
      const overlay = dockHost.getAttribute && dockHost.getAttribute('data-studio-dock') === 'overlay'
      const room = roomRef.current
      onDockedRef.current?.(true, { strip, sheet: overlay ? sheetRoom(room.snap, h) : Math.round(h * SHEET_SHARE),
        ...(room.splitW ? { column: room.splitW } : {}) })
    }
    reportRef.current = report
    report()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(report)
    if (stripRef.current) ro.observe(stripRef.current)
    ro.observe(dockHost)
    return () => ro.disconnect()
  }, [dockHost])
  useLayoutEffect(() => { reportRef.current?.() }, [splitW, snap, dockMode])
  const [hostSize, setHostSize] = useState(0)
  useLayoutEffect(() => {
    if (!dockHost) return undefined
    const read = () => setHostSize(dockHost.clientHeight || 0)
    read()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(read)
    ro.observe(dockHost)
    return () => ro.disconnect()
  }, [dockHost])

  // ─── THE PHONE SHEET: drag the grabber between its snap points; a press or the arrow keys move one step ───
  const grabRef = useRef(null)
  const grabMoved = useRef(false)
  const onGrabDown = useCallback((e) => {
    grabRef.current = { y: e.clientY, h: sheetHeight(roomRef.current.snap, hostSize) }
    grabMoved.current = false
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* not capturable */ }
  }, [hostSize])
  const onGrabMove = useCallback((e) => {
    const d = grabRef.current
    if (!d) return
    const dy = d.y - e.clientY
    if (Math.abs(dy) > 6) grabMoved.current = true
    if (grabMoved.current) setDragH(Math.max(sheetHeight('peek', hostSize), Math.min(sheetHeight('full', hostSize), d.h + dy)))
  }, [hostSize])
  const onGrabUp = useCallback((e) => {
    const d = grabRef.current
    grabRef.current = null
    if (d && grabMoved.current) setSnap(snapNear(d.h + (d.y - e.clientY), hostSize))
    setDragH(null)
  }, [hostSize])
  const onGrabClick = useCallback(() => {
    if (grabMoved.current) { grabMoved.current = false; return }
    setSnap((s) => (s === 'full' ? 'peek' : nextSnap(s, 1)))
  }, [])
  const onGrabKey = useCallback((e) => {
    const to = e.key === 'ArrowUp' ? nextSnap(roomRef.current.snap, 1) : e.key === 'ArrowDown' ? nextSnap(roomRef.current.snap, -1)
      : e.key === 'Home' ? 'peek' : e.key === 'End' ? 'full' : null
    if (!to) return
    e.preventDefault()
    setSnap(to)
  }, [])

  // ─── THE SPLIT (desktop): drag the column's edge; the width is remembered for this member ───
  const splitDrag = useRef(null)
  const onSplitDown = useCallback((e) => {
    const col = e.currentTarget.parentElement
    splitDrag.current = { x: e.clientX, w: col ? col.getBoundingClientRect().width : (roomRef.current.splitW || 360) }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* not capturable */ }
    e.preventDefault()
  }, [])
  const onSplitMove = useCallback((e) => {
    const d = splitDrag.current
    if (d) setSplitW(clampSplit(d.w + e.clientX - d.x))
  }, [])
  const onSplitUp = useCallback(() => {
    if (!splitDrag.current) return
    splitDrag.current = null
    writeSplitWidth(userId, roomRef.current.splitW)
  }, [userId])
  const onSplitKey = useCallback((e) => {
    if (e.key === 'Home') { e.preventDefault(); setSplitW(null); writeSplitWidth(userId, null); return }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const col = e.currentTarget.parentElement
    const now = roomRef.current.splitW || (col ? Math.round(col.getBoundingClientRect().width) : 360) || 360
    const next = clampSplit(now + (e.key === 'ArrowRight' ? SPLIT_STEP : -SPLIT_STEP))
    setSplitW(next)
    writeSplitWidth(userId, next)
  }, [userId])

  const logEndRef = useRef(null)
  const inputRef = useRef(null)
  const settingsRef = useRef(settings)
  const onPreviewRef = useRef(onPreview)
  useLayoutEffect(() => { settingsRef.current = settings; onPreviewRef.current = onPreview })

  // ─── A STAND-IN DRAWS (audit T12): the newest runnable script answer is shown on the chart while nothing is built ───
  // ⭐⭐ (2026-12-12) A COMPANION STANDS BESIDE THE SCRIPT IT CAME WITH, as it does beside a formula: the script stays the one drawn
  // here, and the companion is added on its own, never saved as that script's next version.
  const newestJs = useMemo(() => [...transcript].reverse().find((t) => t && t.kind === 'script-js') || null, [transcript])
  const besideScript = !!(newestJs && newestJs.jsScript && newestJs.jsScript.companion === true && conv.workingScript && !conv.workingScript.companion)
  const standInEntry = useMemo(() => (!besideScript ? newestJs
    // (the entry that IS the working script: a saved indicator put back as it was opened is drawn by the chart itself)
    : [...transcript].reverse().find((t) => t && t.kind === 'script-js' && t.jsScript && !t.jsScript.companion
      && t.jsScript.source === conv.workingScript.source) || null), [transcript, newestJs, besideScript, conv.workingScript])
  const standIn = !state.working && standInEntry && standInEntry.jsScript && standInEntry.jsScript.runs && standInEntry.jsScript.definition
    ? standInEntry.jsScript.definition : null
  const standInPreview = useMemo(() => (standIn ? { ...standIn, id: STUDIO_PREVIEW_DEF_ID } : null), [standIn])
  // ⭐⭐ (2026-12-22, rig idea M009) THE STAND-IN IS A SCRIPT THAT TOOK THE FORMULA'S PLACE (`replaces_bench`,
  // `authoringState.scriptTakesBench`): the formula is one Undo away and is no longer drawn. While a SAVED formula is the
  // one being changed, its instances on this chart step aside for the script too (`takesPlaceOf`, the preview's own
  // `replaces`), and "Add to chart" puts the script in their place (`benchReplace.attachInPlaceOf`).
  // ⛔ Read off the BENCH (a formula stands one step behind an empty bench), never off the newest entry's mark: an edit of
  // the rewrite is an ordinary script answer, and the saved formula must not come back beside it.
  const tookBench = !!(standIn && conv.originalAside)
  const takesPlaceOf = tookBench && open && !scriptEdit ? open.defId : null
  // (2026-12-25, speed census) the program the door says it will answer with, drawn ahead of its words (`earlyDraw.js`):
  // shown as a stand-in is, until the turn ends (then the answer's own stand-in, or nothing, takes its place)
  const early = conv.provisional && conv.provisional.definition
  const earlyPreview = useMemo(() => (early ? { ...early, id: STUDIO_PREVIEW_DEF_ID } : null), [early])
  const shownPreview = previewDefinition || earlyPreview || standInPreview
  // ⭐ (2026-12-30) A SAVED PROGRAM BEING CHANGED IS DRAWN IN ITS OWN PLACE, with the settings this chart has for it: what
  // "Save as version N" will give. ⚰️ It was drawn beside the saved one, at the program's own defaults. (A separate indicator
  // built meanwhile is never the stand-in: `besideScript`.)

  // ─── THE PREVIEW (unchanged): one id, re-installed per working revision ───
  const [previewToken] = useState(() => ({ surface: 'dock' }))
  const previewCalcTf = (state && state.requests && state.requests.calculationTimeframe) || null
  const previewBase = (state && state.base) || null
  useEffect(() => {
    if (!shownPreview) {
      removePreview(engineRegistry, onPreviewRef.current)
      releasePreview(previewToken)
      return
    }
    claimPreview(previewToken, previewChartRef, () => removePreview(engineRegistry, onPreviewRef.current), 'dock')
    const isStandIn = shownPreview === standInPreview || shownPreview === earlyPreview
    installPreview({ definition: shownPreview, edit: open && (!isStandIn || scriptEdit) ? { defId: open.defId } : null,
      base: !isStandIn ? previewBase : scriptEdit ? open.def : null,
      calcTf: isStandIn ? null : previewCalcTf, settings: settingsRef.current, registry: engineRegistry, onPreview: onPreviewRef.current, shapeEdit: withPendingInputs,
      ...(shownPreview === standInPreview && takesPlaceOf ? { replaces: takesPlaceOf } : {}) })
  }, [shownPreview, standInPreview, earlyPreview, previewBase, open, previewCalcTf, previewChartRef, previewToken, takesPlaceOf, scriptEdit])
  const clearPreview = useCallback(() => { removePreview(engineRegistry, onPreviewRef.current); releasePreview(previewToken) }, [previewToken])
  useEffect(() => clearPreview, [clearPreview])

  // What the preview does not show on this chart (read from what the chart drew)
  const [emptyOnChart, setEmptyOnChart] = useState(null)
  useEffect(() => {
    if (!previewDefinition) return undefined
    return watchEmptyOnChart({
      read: () => {
        const c = chartRef.current
        if (!c || typeof c.bindings !== 'function' || !Array.isArray(c.bars)) return null
        return emptyOnThisChart({ bindings: c.bindings(), definition: previewDefinition, barCount: c.bars.length })
      },
      onResult: (items) => setEmptyOnChart({ of: previewDefinition, items }),
    })
  }, [previewDefinition])
  const emptyLines = useMemo(() => {
    if (!emptyOnChart || emptyOnChart.of !== previewDefinition || !emptyOnChart.items.length) return []
    const outputs = (rb && rb.outputs) || []
    const nameOf = (key) => { if (outputs.length < 2) return null; const o = outputs.find((x) => x && x.key === key); return (o && (o.name || o.label)) || null }
    return plainLines(emptyOnChart.items.map((it) => emptyOnChartWords(it, { name: nameOf(it.key) })))
  }, [emptyOnChart, previewDefinition, rb])

  // ─── FIRE COUNTS (A): computed here, on this chart's bars, from the indicator's own columns ───
  const compute = useMarkCompute(!!state.working)
  const bars = engineChart && Array.isArray(engineChart.bars) ? engineChart.bars : null
  const sigKeys = useMemo(() => signalKeys(state.working, rb.outputs), [state.working, rb])
  const fire = useMemo(() => (compute && state.working && bars && sigKeys.length
    ? countFires(compute, state.working, bars, { keys: sigKeys, tf, symbol: sym }) : null), [compute, state.working, bars, sigKeys, tf, sym])
  // ⭐ (2027-01-01) a program's newest mark: its marks are read once the chart has run it, so it is asked for a few times
  // ⛔ per new bar, never per tick: a live chart hands over a new array every second
  const [programMark, setProgramMark] = useState(null)
  const newestBar = bars && bars.length ? `${bars.length}:${bars[bars.length - 1].t ?? bars[bars.length - 1].time}` : null
  useEffect(() => {
    if (!standIn || !newestBar || !onShowBar) return undefined
    const timers = EMPTY_READ_DELAYS_MS.map((ms) => setTimeout(() => {
      const c = chartRef.current
      const f = c ? newestMark(engineRegistry.computeFor, standIn, c.bars, c.ctx) : null
      if (f) { setProgramMark({ of: standIn, fire: f }); timers.forEach(clearTimeout) }
    }, ms))
    return () => timers.forEach(clearTimeout)
  }, [standIn, newestBar, onShowBar])
  // ⭐ (2026-12-09) "Why did it fire?" (a formula, a program) / "Inspect a bar" (a Pine script): the editor's readers, here (`DockInsight.jsx`)
  const insight = insightLane({ working: state.working, workingScript: conv.workingScript })
  // counts of readings already seen on this chart, by their words (a flip's previous reading keeps its count)
  const knownCounts = useRef(new Map())

  // ─── THE CURRENT BUILD AND ITS CHOICES (flips) ───
  // ⭐ (2026-12-02) …and after an Undo back to a build, that build again (by its very definition object): its gold-dot
  // choices come back with it, so Undo after a chip pick lands on the previous reading WITH its choices
  const buildByWorking = useRef(new WeakMap())
  const buildEntry = useMemo(() => {
    const exact = [...transcript].reverse().find((t) => t && t.role === 'uct'
      && (t.kind === 'created' || t.kind === 'patched') && t.revision === state.revision && !t.bySetting) || null
    if (exact && state.working) buildByWorking.current.set(state.working, exact)
    return exact || (state.working ? buildByWorking.current.get(state.working) || null : null)
  }, [transcript, state.revision, state.working])
  const flips = useMemo(() => ((buildEntry && Array.isArray(buildEntry.flips) && state.working) ? buildEntry.flips : []), [buildEntry, state.working])
  // ⭐⭐ (2026-12-17) what the build's results table reads on this chart (`engine/tableReads.js`), for UCT's own line about
  // it in the newest build's reply (`dockText.withTableRead`). The preview's while it is one, the saved indicator's after.
  const lastBuilt = useMemo(() => [...transcript].reverse().find((t) => t && t.role === 'uct'
    && (t.kind === 'created' || t.kind === 'patched' || t.kind === 'script-js' || t.kind === 'script')) || null, [transcript])
  const savedDefId = state.defId || null
  const tableRows = useSyncExternalStore(subscribeTableReads,
    () => tableReadOf(STUDIO_PREVIEW_DEF_ID) || (savedDefId ? tableReadOf(savedDefId) : null), () => null)
  const settingsList = conv.settings
  // ⭐ Design A: the member's own words, ONLY to tell a default from a number they said (never the assistant's reply)
  const memberAsk = useMemo(() => transcript.filter((t) => t && t.role === 'member').map((t) => t.text).join(' '), [transcript])
  const readings = useMemo(() => (state.working ? readingsOf(state.working, { request: memberAsk, tf }) : []), [state.working, memberAsk, tf])
  const rule = useMemo(() => ruleChips({ def: state.working, outputs: rb.outputs, settings: settingsList, flips, tf, readings }),
    [state.working, rb, settingsList, flips, tf, readings])
  useEffect(() => {
    if (!fire || !Number.isInteger(fire.count)) return
    for (const f of flips) { const w = flipWords(f); if (w.current) knownCounts.current.set(norm(w.current), fire.count) }
  }, [fire, flips])
  const memberWordsOf = useCallback((entry) => {
    if (!entry) return ''
    const i = transcript.indexOf(entry)
    for (let j = i - 1; j >= 0; j -= 1) if (transcript[j] && transcript[j].role === 'member') return transcript[j].text
    return ''
  }, [transcript])

  // ⭐ (2026-12-02) ON A PHONE, A NEW BUILD LOWERS THE SHEET TO ITS PEEK: the member sees the result on the chart, and
  // the chips row and one line say what it is (dragging or pressing the grabber brings the conversation back)
  const lastBuildRef = useRef(null)
  // the looks it was built with (the settings window's "Reset to how it was built")
  const builtLooksRef = useRef(null)
  useEffect(() => {
    if (!buildEntry || buildEntry === lastBuildRef.current) return
    lastBuildRef.current = buildEntry
    if (state.working) builtLooksRef.current = looksOf(state.working)
    if (stacked) setSnap('peek')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read at the build only
  }, [buildEntry, stacked])

  // ⭐ Design A3: a door flip no built node backs is dropped from the chips and logged once per build
  const unsitedKey = (rule.unsited || []).join(',')
  useEffect(() => {
    if (!unsitedKey) return
    logStudioAction(state.lineage, 'flip_without_site', { surface: 'studio' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per set of dropped flips
  }, [unsitedKey])
  const [openChip, setOpenChip] = useState(null)
  useEffect(() => { setOpenChip(null) }, [state.revision])
  const chipNow = rule.chips.find((c) => c.id === openChip)
    || (rule.groups ? rule.groups.readAs.find((c) => c.id === openChip) : null) || null
  const flipRows = useMemo(() => {
    if (chipNow && chipNow.reading) {
      // ⭐ Design A: each sibling reading counted on this chart by applying it locally (no request)
      const r = chipNow.reading
      const spark = (f) => (f && f.values ? sparkPath(f.values, { w: 60, h: 14 }) : '')
      const rows = [{ label: r.current.label.charAt(0).toUpperCase() + r.current.label.slice(1), current: true, count: fire ? fire.count : null, spark: spark(fire) }]
      for (const c of r.choices) {
        let count = null
        let line = ''
        if (c.tree && compute && bars) {
          const out = readingTurn(state, r, c.key, { gateCtx: { tf, symbol: sym } })
          const f = out && out.ok ? countFires(compute, out.state.working, bars, { keys: sigKeys, tf, symbol: sym }) : null
          if (f) { count = f.count; line = spark(f) }
        }
        rows.push({ label: c.label, choice: c, current: false, count: Number.isInteger(count) ? count : null, spark: line })
      }
      return rows
    }
    if (!chipNow || chipNow.kind !== 'flip') return []
    const w = flipWords(chipNow.flip)
    const rows = [{ label: w.current.charAt(0).toUpperCase() + w.current.slice(1), current: true, count: fire ? fire.count : null }]
    for (const c of chipNow.flip.choices || []) {
      let count = knownCounts.current.get(norm(c.label))
      if (!Number.isInteger(count) && compute && bars) {
        // a reading that differs only in one number: the same rule with that number, counted here (no request)
        const swap = numberSwap(w.current, c.label)
        const hit = swap ? settingsList.filter((s) => s.value === swap.from) : []
        if (hit.length) {
          const out = settingsTurn(state, hit.map((s) => ({ setting: s, value: swap.to })), { gateCtx: { tf, symbol: sym } })
          const f = out && out.ok ? countFires(compute, out.state.working, bars, { keys: sigKeys, tf, symbol: sym }) : null
          if (f) { count = f.count; knownCounts.current.set(norm(c.label), count) }
        }
      }
      rows.push({ label: c.label, choice: c, current: false, count: Number.isInteger(count) ? count : null })
    }
    return rows
  }, [chipNow, fire, compute, bars, settingsList, state, sigKeys, tf, sym])

  // "Done. 5 arrows this year instead of 159." after a pick
  const [flipNote, setFlipNote] = useState(null)   // {from: count|null, revision}
  const [readProblem, setReadProblem] = useState(null)
  const [rememberPick, setRememberPick] = useState(false)
  useEffect(() => { setRememberPick(false) }, [openChip])
  useEffect(() => { setReadProblem(null) }, [openChip])
  const pickFlip = useCallback(async (choice) => {
    if (chipNow && chipNow.reading) {
      const r = chipNow.reading
      if (choice && choice.tree) {
        const out = conv.readingTo(r, choice.key) || { ok: false }
        if (out.ok && rememberPick && choice.memory) void rememberReading(choice.memory)
        if (out.ok) { setFlipNote({ from: fire ? fire.count : null, revision: state.revision }); setOpenChip(null) }
        else if (out.stale) setOpenChip(null)
        else setReadProblem(plainText(out.message || "I couldn't build that reading, so nothing changed."))
        return
      }
      if (!choice || typeof choice.message !== 'string' || !buildEntry) return
      setOpenChip(null)
      await conv.flipTo(buildEntry, { id: `reading:${r.id}`, about: r.says, choices: r.choices }, choice, { working: state.working })
      return
    }
    if (!chipNow || !buildEntry) return
    setOpenChip(null)
    setFlipNote({ from: fire ? fire.count : null, revision: state.revision })
    await conv.flipTo(buildEntry, chipNow.flip, choice, { working: state.working })
  }, [chipNow, buildEntry, conv, fire, state.revision, state.working, rememberPick])

  // ─── FOCUS (the 2026-10-06 contract): the box takes focus on open and after a turn ───
  const panelRef = useRef(null)
  // (2026-12-21) what had focus when the dock opened takes it back when the dock closes and focus is left nowhere
  const [opener] = useState(() => (typeof document !== 'undefined' && document.activeElement !== document.body ? document.activeElement : null))
  useEffect(() => () => { setTimeout(() => returnFocusTo(opener), 0) }, [opener])
  const focusComposer = useCallback((allowFrom) => {
    const input = inputRef.current
    if (!input || input.disabled || typeof document === 'undefined') return
    const active = document.activeElement
    if (active === input) return
    const inPanel = !!(active && panelRef.current && panelRef.current.contains(active))
    if (!active || active === document.body || inPanel || (allowFrom && allowFrom(active))) input.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const fromAnythingButAField = (el) => !isEditable(el) || !el.isConnected
    focusComposer(fromAnythingButAField)
    const t = setTimeout(() => focusComposer(fromAnythingButAField), 0)
    return () => clearTimeout(t)
  }, [focusComposer])
  const lastQuestion = transcript.length && transcript[transcript.length - 1].kind === 'question' ? transcript[transcript.length - 1] : null
  const hasChoices = conv.questions.some((q) => Array.isArray(q.choices) && q.choices.length)
  useEffect(() => {
    if (busy) return
    if (!hasChoices) { focusComposer(null); return }
    const active = typeof document !== 'undefined' ? document.activeElement : null
    const lost = !active || active === document.body || (panelRef.current && panelRef.current.contains(active) && !isEditable(active))
    if (lost) panelRef.current?.querySelector('[data-testid="create-indicator-choices"] button:not(:disabled)')?.focus({ preventScroll: true })
  }, [busy, hasChoices, focusComposer])
  useEffect(() => {
    const body = logEndRef.current && logEndRef.current.parentElement
    if (body) body.scrollTop = body.scrollHeight
  }, [transcript.length, busy])

  // ⭐ THE BOX GROWS WITH A LONG IDEA (audit: "one row tall, long ideas scroll out of view")
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [message])

  // ─── TURNS ───
  const [variantAsk, setVariantAsk] = useState(null)
  const [goal, setGoal] = useState(null)
  // ⭐⭐ (2026-12-02) a script changed while EDITING a saved Pine script opens in the editor as that indicator's next
  // version (its store row rides along: the editor saves a revision of the same id), never as a new indicator.
  // ⛔ (review of #3762, L10) ONLY a saved PINE script's row: a saved JavaScript row with Pine opened beside it is refused
  // by the editor (it edits Pine), and the Pine would be lost. That Pine opens as a new script.
  const openScript = useCallback((pine, { companion = false } = {}) => {
    if (!onOpenScript) return
    clearPreview()
    onOpenScript({ pine, ...(!companion && editsSavedPine(open, editRow) ? { editRow } : {}),
      ...(!companion && pineIsAnother && editRow ? { replaces: { defId: editRow.def_id, name: (open.def.meta && open.def.meta.name) || null } } : {}) })
  }, [onOpenScript, clearPreview, open, editRow, pineIsAnother])
  const submit = useCallback(async (text) => {
    const picked = pictureRef.current
    const words = String(text ?? message).trim() || (picked ? PICTURE_ONLY_WORDS : '')
    if (!words || busy || saving) return
    // a pasted script is sent like any message; the importer takes it only where the door cannot (`pasteLane`)
    if (!picked && !editMode && looksLikeScript(words) && onOpenScript && pasteLaneRef.current === false) { setMessage(''); openScript(words); return }
    const ask = state.working && !picked ? tryAskOf(words, conv.settings) : null
    if (ask) { setMessage(''); setVariantAsk((prev) => ({ ...ask, text: words, seq: ((prev && prev.seq) || 0) + 1 })); return }
    setMessage('')
    setGoal(null)
    setPicture(null)                                // the picture rides with THIS turn (and its repairs) only
    await conv.send(words, picked ? { picture: picked } : undefined)
  }, [message, busy, saving, conv, state.working, editMode, onOpenScript, openScript, setPicture])
  const seedSentRef = useRef(false)
  useEffect(() => {
    if (!sendSeed || seedSentRef.current) return
    if (conv.restored || blocked || typeof seed !== 'string' || !seed.trim()) return
    seedSentRef.current = true
    submit(seed)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at the opening that carried it
  }, [])
  const takeOffer = useCallback((entry) => {
    if (!entry || !entry.offer || busy || saving) return
    const out = applyOffer(entry.offer, { settings: settingsRef.current, registry: engineRegistry, isOffered: isDefinitionOffered, tf })
    if (out.ok && onChange) onChange(out.next)
    conv.settleOffer(entry.id, out.ok && !onChange ? 'This chart cannot be changed from here, so nothing was added.' : out.line)
  }, [busy, saving, conv, onChange, tf])
  const openDoor = useCallback((fn) => { clearPreview(); fn() }, [clearPreview])
  /** A next step's press: send its words, or open the door it names. */
  const takeStep = useCallback((step) => {
    if (!step) return
    if (step.message) { submit(step.message); return }
    if (step.action === 'library' && onOpenLibrary) { openDoor(onOpenLibrary); return }
    if (step.action === 'formula' && onOpenBuilder) { openDoor(() => onOpenBuilder('formula')); return }
    // the member's own words come back to be changed, never an empty box
    setMessage(step.words || (step.action === 'describe' ? 'Show me when ' : ''))
    inputRef.current?.focus()
  }, [submit, onOpenLibrary, onOpenBuilder, openDoor])
  /** A part of the program, tapped: the message box starts a message about it. */
  const aboutPart = useCallback((name) => { setMessage((m) => messageAbout(name, m)); inputRef.current?.focus() }, [])

  // ─── LEAVING, SAVING ───
  const close = useCallback(() => { clearPreview(); onClose?.() }, [clearPreview, onClose])
  const cancel = useCallback(() => { conv.discard(); clearPreview(); onClose?.() }, [conv, clearPreview, onClose])
  const [confirmLeave, setConfirmLeave] = useState(null)
  const askOrClose = useCallback(() => { if (editMode && conv.dirty) setConfirmLeave('close'); else close() }, [editMode, conv.dirty, close])
  const askOrCancel = useCallback(() => { if (editMode && conv.dirty) setConfirmLeave('discard'); else cancel() }, [editMode, conv.dirty, cancel])
  // ⭐ (2026-12-02) THE SETTINGS WINDOW (Inputs / Style / Visibility / Defaults) and the timeframes it is shown on,
  // kept here until the indicator is added (then stored on the chart's copy, `setInstanceVisibility`)
  const [settingsWin, setSettingsWin] = useState(false)
  const [visibility, setVisibility] = useState(null)
  // ⭐ (2026-12-02) the timeframes chosen in the settings window ride on the chart's copy: the instance this save adds
  // (or, editing, every copy of the indicator on this chart) gets them through the chart's own writer
  const visibilityRef = useRef(visibility)
  visibilityRef.current = visibility
  const withVisibility = useCallback((write, defId = null) => (typeof write !== 'function' ? write : (next) => {
    const vis = visibilityRef.current
    if (!vis || !next || !Array.isArray(next.indicatorInstances)) { write(next); return }
    const had = new Set(((settingsRef.current && settingsRef.current.indicatorInstances) || []).map((i) => i && i.instanceId))
    let out = next
    for (const inst of next.indicatorInstances) {
      if (inst && inst.instanceId && (!had.has(inst.instanceId) || (defId && inst.defId === defId))) out = setInstanceVisibility(out, inst.instanceId, vis, engineRegistry)
    }
    write(out)
  }), [])
  /** `alertOn` ({plotKey}): an alert was asked for, so the chart's alert form opens on it after the save (`alertOffer.js`). */
  const save = useCallback(async (alertOn = null) => {
    const res = await conv.save({ settings: settingsRef.current, onChange: withVisibility(onChange, editMode ? open.defId : null), beforeAttach: clearPreview })
    if (res.ok) onClose?.({ saved: res, receipt: res.receipt, ...(alertOn ? { alertOn: { plotKey: alertOn.plotKey } } : {}) })
  }, [conv, onChange, clearPreview, onClose, withVisibility, editMode, open])
  /** Save to My Indicators WITHOUT adding it to this chart (the preview goes, nothing is added). */
  const saveOnly = useCallback(async () => {
    const res = await conv.save({ settings: null, onChange: null, beforeAttach: clearPreview })
    if (!res.ok) return
    const items = (res.receipt && res.receipt.items ? res.receipt.items : []).map((it) => (it.kind === 'chart'
      ? { ...it, ok: true, text: 'Not added to this chart. Add it from Indicators whenever you want it.' } : it))
    const receipt = res.receipt ? { ...res.receipt, items, status: items.every((i) => i.ok) ? 'complete' : 'partial',
      title: items.every((i) => i.ok) ? 'Saved to My Indicators' : res.receipt.title } : null
    onClose?.({ saved: res, receipt })
  }, [conv, clearPreview, onClose])

  // (2026-12-21, member-experience audit item 22) THE DRAFT ON THE BENCH IS ASKED ABOUT, NEVER LOST SILENTLY
  // (`benchWords.js`): starting a new indicator over a formula build, and Discard once something is built.
  const [benchAsk, setBenchAsk] = useState(null)
  const benchName = plainText(rb.name || (conv.workingScript && conv.workingScript.name) || '')
  const hasBench = !editMode && (!!state.working || !!conv.workingScript)
  const canAddBench = conv.canSave && !!onChange
  const answerBench = useCallback(async (answer) => {
    const ask = benchAsk
    if (answer === 'keep' || !ask) { setBenchAsk(null); return }
    if (ask === ASK_DISCARD) { setBenchAsk(null); cancel(); return }
    if (answer === 'discard') {
      conv.discard()
      clearPreview()
      onStartOver?.(startedOverNote('discard', { name: benchName }))
      return
    }
    // kept through the one save door, as Add to chart and Save to My Indicators are; a save that did not happen says so
    // in the conversation and nothing is started over
    const res = await conv.save(answer === 'add'
      ? { settings: settingsRef.current, onChange: withVisibility(onChange), beforeAttach: clearPreview }
      : { settings: null, onChange: null, beforeAttach: clearPreview })
    if (!res.ok) { setBenchAsk(null); return }
    const receipt = answer === 'add' ? res.receipt : null
    onStartOver?.(startedOverNote(answer, { name: benchName, receipt }))
  }, [benchAsk, cancel, conv, clearPreview, onStartOver, benchName, withVisibility, onChange])

  /** ⭐ (2026-12-02) SAVE AS NEW (editing a saved indicator): the one being edited stays as it is; this is stored as a
   *  new indicator and added to the chart beside it. */
  const saveAsNew = useCallback(async () => {
    const res = await conv.save({ settings: settingsRef.current, onChange: withVisibility(onChange), beforeAttach: clearPreview, asNew: true })
    if (res.ok) onClose?.({ saved: res, receipt: res.receipt })
  }, [conv, onChange, clearPreview, onClose, withVisibility])
  /** ⭐ (2026-12-02) OPEN IN EDITOR, FOR A DRAFT TOO: the formula of its main line opens in the formula editor. The
   *  conversation is kept (closing keeps the draft), so coming back finds it as it was. */
  const draftSource = useMemo(() => {
    if (editMode || !state.working) return null
    const lines = codeLines(state.working)
    return lines.length ? lines[0].text : null
  }, [editMode, state.working])
  const openDraftInEditor = useCallback(() => {
    if (!draftSource || !onOpenDraftInEditor) return
    clearPreview()
    onOpenDraftInEditor({ source: draftSource, name: (state.working && state.working.meta && state.working.meta.name) || null })
  }, [draftSource, onOpenDraftInEditor, clearPreview, state.working])
  const canOpenEditor = (editMode && !!onEditFormula) || (!!draftSource && !!onOpenDraftInEditor)
  const openEditor = useCallback(() => {
    if (editMode && onEditFormula) openDoor(onEditFormula)
    else openDraftInEditor()
  }, [editMode, onEditFormula, openDraftInEditor, openDoor])

  /** Add a stand-in (a script answer that runs here) to the chart: saved to My Indicators and added, as one press. */
  const [standInProblem, setStandInProblem] = useState(null)
  // ⭐⭐ (2026-12-12) ONE PRESS, ONE SAVE, AND THE BUTTON SAYS SO. A script's save is this component's own, so the button
  // showed nothing while it ran: on a slow connection a press read as ignored, and a second press saved the indicator
  // twice (2 of 5 double presses in the browser). The ref stops the second press in the same tick; the state is the look.
  const standInBusyRef = useRef(false)
  // a save the store REFUSED (a full list of saved indicators, a program it will not keep) fails the same way on every
  // press, so its own reason is said; "try again" is for a save that did not get through
  const whyNotSaved = (res, kept) => (res && [400, 413, 422].includes(res.status) && res.error
    ? `It was not saved: ${plainText(res.error)}` : `It could not be saved just now, so ${kept}. Try again in a moment.`)
  const [standInBusy, setStandInBusy] = useState(false)
  // the full-list refusal (`entitlements.ToolkitLimitExceeded`) names a place: one press goes there
  const standInProblemLine = standInProblem ? (
    <>
      <p className={styles.popProblem} role="alert">{standInProblem}</p>
      {onOpenLibrary && standInProblem.includes('your plan keeps at most') && (
        <div className={styles.cardActions}>
          <button type="button" className={styles.ghost} data-testid="create-indicator-open-yours" onClick={() => openDoor(onOpenLibrary)}>Open Your indicators</button>
        </div>
      )}
    </>
  ) : null
  const oneSave = useCallback(async (run, failed) => {
    if (standInBusyRef.current) return
    standInBusyRef.current = true
    setStandInBusy(true)
    setStandInProblem(null)
    try { await run() } catch { setStandInProblem(failed) } finally { standInBusyRef.current = false; setStandInBusy(false) }
  }, [])
  const addStandIn = useCallback((definition, alertOn = null) => (!definition || saving ? undefined : oneSave(async () => {
    // the one definition writer, through the conversation save door (never a write of its own here)
    const res = await storeScriptDefinition(definition)
    if (!res || !res.ok) { setStandInProblem(whyNotSaved(res, 'nothing was added')); return }
    const storedDoc = res.storedDoc
    clearPreview()
    let attached
    try {
      // (2026-12-22) a script that took a saved formula's place takes it on the chart too: ONE indicator, in its slot
      // (`benchReplace.attachInPlaceOf`). Anything else is added as always.
      const inPlace = takesPlaceOf && definition === standIn ? attachInPlaceOf({ storedDoc, fromDefId: takesPlaceOf,
        name: (open && open.def && open.def.meta && open.def.meta.name) || null, settings: settingsRef.current }) : null
      attached = inPlace && inPlace.settings ? inPlace
        : attachConversation({ storedDoc, created: true, requests: null, settings: settingsRef.current })
      if (inPlace && inPlace.kept) attached = { ...attached, outcomes: [...(attached.outcomes || []), { kind: 'chart', ok: false, text: BOTH_STAY_LINE }] }
      if (onChange && settingsRef.current && attached.settings !== settingsRef.current) onChange(attached.settings)
    } catch {
      attached = { outcomes: [{ kind: 'chart', ok: false, text: 'Saved, but it could not be added to the chart. Add it from Indicators.' }] }
    }
    conv.discard()
    // (2027-01-02) an alert was asked for: the toolbar opens its form on this signal once the chart holds the indicator
    onClose?.({ receipt: receiptOf({ storedDoc, created: true, outcomes: attached.outcomes || [] }), ...(alertOn ? { alertOn: { plotKey: alertOn.plotKey } } : {}) })
  }, 'It could not be saved just now, so nothing was added. Try again in a moment.')), [saving, oneSave, clearPreview, onChange, conv, onClose, takesPlaceOf, standIn, open])

  /** ⭐⭐ (2026-12-12, canary multi_part-008 checked in a browser) ADD A COMPANION BESIDE THE INDICATOR BEING BUILT. A second
   *  indicator written beside the bench ran, said it is "drawn beside it when you add it", and had no button: the dock
   *  offered one only with nothing on the bench. Saved and added like a stand-in; the draft, its history and this
   *  conversation stay as they are. */
  const [besideAdded, setBesideAdded] = useState(null)
  const [besideBusy, setBesideBusy] = useState(false)
  const addBeside = useCallback(async (definition) => {
    if (!definition || saving || besideBusy) return
    setStandInProblem(null)
    setBesideBusy(true)
    try {
      const res = await storeScriptDefinition(definition)
      if (!res || !res.ok) { setStandInProblem(whyNotSaved(res, 'nothing was added')); return }
      setBesideAdded(definition)                    // saved: never offered a second time, whatever the chart does next
      const attached = attachConversation({ storedDoc: res.storedDoc, created: true, requests: null, settings: settingsRef.current })
      if (onChange && settingsRef.current && attached.settings !== settingsRef.current) onChange(attached.settings)
    } catch {
      setStandInProblem('Saved, but it could not be added to the chart. Add it from Indicators.')
    } finally {
      setBesideBusy(false)
    }
  }, [saving, besideBusy, onChange])

  /** ⭐⭐ (2026-12-02) SAVE THE CHANGED SCRIPT AS THE NEXT VERSION of the saved JavaScript indicator this studio opened:
   *  the same id, a revision the store refuses if it moved on since it was opened; every copy on the chart redraws it. */
  const saveScriptVersion = useCallback((definition, alertOn = null) => (!definition || saving || !open ? undefined : oneSave(async () => {
    const res = await storeScriptDefinition(asVersionOf(definition, { defId: open.defId, version: open.version }),
      { defId: open.defId, baseVersion: open.version })
    if (!res || !res.ok) {
      setStandInProblem(res && res.stage === 'conflict'
        ? 'This indicator was changed somewhere else after you opened it, so nothing was saved. Close this and open it again.'
        : whyNotSaved(res, 'nothing changed'))
      return
    }
    const storedDoc = res.storedDoc
    clearPreview()
    let attached
    try {
      attached = attachConversation({ storedDoc, created: false, requests: null, settings: settingsRef.current, base: open.def })
      if (onChange && settingsRef.current && attached.settings !== settingsRef.current) onChange(attached.settings)
    } catch {
      attached = { outcomes: [{ kind: 'chart', ok: false, text: 'Saved, but the chart could not redraw it. Reload the chart to see it.' }] }
    }
    conv.discard()
    onClose?.({ receipt: receiptOf({ storedDoc, created: false, outcomes: attached.outcomes || [] }), ...(alertOn ? { alertOn: { plotKey: alertOn.plotKey } } : {}) })
  }, 'It could not be saved just now, so nothing changed. Try again in a moment.')), [saving, oneSave, open, clearPreview, onChange, conv, onClose])

  const [moreOpen, setMoreOpen] = useState(false)
  // (2026-12-21) "More ways" is a menu: it opens with focus on its first row, the arrow keys move between rows
  // (`menuKeys.js`), and Escape or a press anywhere else closes it
  const moreBtnRef = useRef(null)
  const moreMenuRef = useRef(null)
  useEffect(() => {
    if (!moreOpen) return undefined
    focusFirstRow(moreMenuRef.current)
    const away = (e) => { if (!(e.target && e.target.closest && e.target.closest('[data-studio-more]'))) setMoreOpen(false) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [moreOpen])
  // ⭐ (2026-12-02) CHAT and CODE: two views of the one working indicator
  const [view, setView] = useState('chat')
  // ⭐⭐ (2026-12-27) ...and a JAVASCRIPT indicator has a Code tab too: its program, to change by hand (`ScriptCodeView.jsx`).
  // `jsCode` is that program while it is the working script and no formula is on the bench; `hasCode` is "there is a Code tab".
  const jsCode = !state.working && conv.workingScript && conv.workingScript.lane === 'js' && !conv.workingScript.companion && jsCodeTabEnabled()
    ? conv.workingScript : null
  const hasCode = !!state.working || !!jsCode
  const inCode = view === 'code' && hasCode
  useEffect(() => { if (!hasCode) setView('chat') }, [hasCode])
  // what the member typed in that program and has not applied: the dock's, so Chat and back keeps it
  const [jsDraft, setJsDraft] = useState(null)
  // ⭐⭐ (2026-12-28) "Write the code myself" (`starterScript.js`): the starting program, checked by the sandbox like any
  // hand edit, opens in the Code tab. No model call. Where the conversation already holds an indicator, it says so.
  // (a saved indicator being changed is never started over: nothing here runs in edit mode. The start card that holds
  // the link is itself absent once a conversation has started, or where the indicator cannot be changed here.)
  const canStartCode = jsCodeTabEnabled() && !editMode
  const [codeStartNote, setCodeStartNote] = useState(null)
  const startingCode = useRef(false)
  const beginCode = useCallback(async () => {
    if (startingCode.current) return
    // a draft kept from before already holds an indicator: its own code is what opens, never a new program over it
    if (state.working || conv.workingScript) {
      if (hasCode) setView('code')
      setCodeStartNote(hasCode ? START_CODE_KEPT : START_CODE_TAKEN)
      return
    }
    startingCode.current = true
    setCodeStartNote(null)
    try {
      const out = await conv.startScript(STARTER_SCRIPT)
      if (out && out.ok) setView('code')
      else setCodeStartNote(readError(out && out.error).message || 'The starting program could not be opened.')
    } finally {
      startingCode.current = false
    }
  }, [conv, state.working, hasCode])
  // the note is about the opening it was said at: the next step in the conversation (an applied edit, a message) ends it
  // (cleared on a CHANGE of length only, never on the effect merely running: a development build runs each effect twice at
  // mount, and the second pass wiped the note the opening had just said)
  const noteAtLength = useRef(transcript.length)
  useEffect(() => {
    if (noteAtLength.current === transcript.length) return
    noteAtLength.current = transcript.length
    setCodeStartNote(null)
  }, [transcript.length])
  // ⛔ The flag is taken WHEN IT ARRIVES, not only at the opening: the dock already open on this definition (its `key`
  // does not change) is not mounted again, and a flag nobody took would start a program at the NEXT opening instead.
  // Taken once per arrival (the ref: a development build runs an effect twice before the parent has taken it back).
  const openOnCodeAsked = useRef(false)
  const codeInHand = !!jsCode
  useEffect(() => {
    if (!openOnCode) { openOnCodeAsked.current = false; return }
    if (openOnCodeAsked.current) return
    openOnCodeAsked.current = true
    onOpenOnCodeTaken?.()                            // handed back: the next opening of the dock is an ordinary one
    if (canStartCode) beginCode()
    // (2026-12-28) a saved JavaScript indicator opened by its "Edit code" door: its Code tab. Its program is in hand
    // from the first render (the transcript is built from the saved row), so there is nothing to wait for; a formula
    // or a Pine script has no such tab and stays where it is.
    else if (editMode && codeInHand) setView('code')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival of the flag
  }, [openOnCode])
  useEffect(() => { if (!jsCode) setJsDraft(null) }, [jsCode])
  const [codeOpen, setCodeOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const code = useMemo(() => (codeOpen || copied ? formulaLines(state.working) : []), [codeOpen, copied, state.working])
  const copy = useCallback(async () => {
    const lines = formulaLines(state.working)
    const text = [rb.name || 'Indicator', ...lines].join('\n')
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { setCodeOpen(true) }
  }, [state.working, rb.name])
  const reportsCfg = useReportsConfig(hasSomethingToSend(transcript))
  const [sendOpen, setSendOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const stepCount = conv.steps.length
  const hasSavedVersions = editMode && open.version > 1
  const historyAvailable = stepCount >= 2 || hasSavedVersions
  useEffect(() => { if (!historyAvailable) setHistoryOpen(false) }, [historyAvailable])
  const loadVersions = conv.loadVersions
  useEffect(() => { if (historyOpen && hasSavedVersions) loadVersions() }, [historyOpen, hasSavedVersions, loadVersions])

  const started = transcript.length > 0 || !!state.working
  const title = editMode ? 'Modify indicator' : 'Create indicator'
  const editName = (open && open.def && open.def.meta && open.def.meta.name) || 'this indicator'
  const plainSettings = useMemo(() => settingsList.map((s) => {
    const p = plainSetting(s, { tf })
    return { ...s, caption: p.name, captionFull: p.name, role: p.unit === 'x' ? 'times' : (p.unit || 'number') }
  }), [settingsList, tf])
  const primaryLabel = editMode ? (saving ? 'Saving…' : 'Save changes') : (saving ? 'Adding…' : 'Add to chart')
  const canPrimary = conv.canSave && (!!onChange || editMode)
  const primary = (
    <button type="button" className={styles.gold} data-testid="create-indicator-save" disabled={!canPrimary} onClick={() => save()}>{primaryLabel}</button>
  )

  // ⭐ LEARNING LOOP P3 -- "Not what I meant" on a reply that built something: the member's ask, what was built (the
  // reply's own first sentence), the lane and the chart; a follow-up when an earlier member turn came before the ask
  const notMeant = (t, built, lane) => {
    const words = memberWordsOf(t)
    const before = transcript.slice(0, Math.max(0, transcript.indexOf(t))).filter((x) => x && x.role === 'member').length
    return (
      <NotWhatIMeantButton className={styles.sendLink} request={words} built={built} lane={lane} sym={sym} tf={tf}
        followup={before > 1} />
    )
  }

  // (2027-01-02) AN ALERT ASKED FOR: one press under the newest reply adds the program and opens the alert form (`alertOffer.js`)
  const alertButton = (t, lead) => {
    const built = standIn || (!conv.workingScript && state.working) || null      // the program drawn here, else the formula on the bench
    if (!built || !onChange || !sym || t !== transcript[transcript.length - 1] || (!standIn && !canPrimary)) return null
    const offer = alertOffer(built, memberWordsOf(t), lead, { editing: !!scriptEdit || editMode })
    const press = () => (!standIn ? save(offer) : scriptEdit ? saveScriptVersion(standIn, offer) : addStandIn(standIn, offer))
    return offer && (
      <div className={styles.cardActions}>
        <button type="button" className={styles.stepBtn} data-testid="create-indicator-alert-offer" disabled={busy || saving || standInBusy}
          onClick={press}>{standInBusy ? 'Adding...' : offer.label}</button>
      </div>
    )
  }

  // ─── ONE REPLY ───
  const renderUct = (t) => {
    const words = memberWordsOf(t)
    const isBuild = t.kind === 'created' || t.kind === 'patched'
    // ⭐ (2026-12-12) every word of the reply comes from `dockText`; this component only lays it out
    const d = dockText(t, { current: t === buildEntry, words, tableRows: t === lastBuilt ? tableRows : null })
    const lead = d.text[0] || ''
    // ⭐⭐ (2026-12-12) the rest of a long reply: one press away, never cut (`foldReply.js`)
    const more = d.more ? (
      <details className={styles.support} data-testid="create-indicator-more"><summary>More about this</summary><p className={styles.replyText}>{d.more}</p></details>
    ) : null
    if (t.kind === 'refusal' || t.kind === 'unsupported' || t.kind === 'stopped') {
      return (
        <div className={styles.reply} data-tone={d.tone} data-testid="create-indicator-refusal">
          <p className={styles.replyText}>{lead}</p>
          {d.notes.map((n, i) => <p key={i} className={styles.replyNote}>{n}</p>)}
          {d.steps.length > 0 && (
            <div className={styles.nextSteps} data-testid="create-indicator-next-steps">
              {t.kind !== 'stopped' && d.steps.length > 1 && <span className={styles.nextLabel}>{d.tone === 'retry' ? 'Try one of these:' : 'What I can do instead:'}</span>}
              {d.steps.map((s) => (
                <button key={s.label} type="button" className={styles.stepBtn} disabled={busy || saving}
                  data-testid="create-indicator-next-step" onClick={() => takeStep(s)}>{s.label}</button>
              ))}
            </div>
          )}
          {t.kind !== 'stopped' && (
            <ReportIssueButton className={styles.sendLink} request={words} gate={t.gate || null} outcome={t.kind} />
          )}
          {Array.isArray(t.details) && t.details.length > 0 && (
            <details className={styles.support} data-testid="create-indicator-error-detail">
              <summary>Details for support</summary>
              {t.details.map((d, i) => <div key={i}>{d}</div>)}
            </details>
          )}
        </div>
      )
    }
    if (t.kind === 'question') {
      return (
        <div className={styles.reply}>
          {d.text.map((l, i) => <p key={i} className={styles.replyText}>{l}</p>)}
        </div>
      )
    }
    if (t.kind === 'script') {
      return (
        <div className={styles.reply} data-testid="create-indicator-script" data-runs={t.script && t.script.runs ? 'true' : 'false'}>
          {lead && <p className={styles.replyText}>{lead}</p>}{more}
          {d.notIncluded.length > 0 && <DoesNot items={d.notIncluded} />}
          {d.notes[0] && <p className={styles.replyNote}>{d.notes[0]}</p>}
          {t.script && typeof t.script.pine === 'string' && onOpenScript && (
            <div className={styles.cardActions}>
              <button type="button" className={styles.gold} data-testid="create-indicator-open-script" disabled={busy || saving}
                onClick={() => openScript(t.script.pine, { companion: t.script.companion === true })}>{t.script.runs
                  ? (t.script.companion ? 'Draw it on my chart' : pineIsAnother ? 'Open it to put it on my chart' : scriptEdit ? `Open it to save as version ${open.version + 1}` : 'Draw it on my chart')
                  : 'Open it to fix it'}</button>
              <CopyCode text={t.script.pine} className={styles.ghost} testId="create-indicator-copy-script" />
            </div>
          )}
          {t.script && typeof t.script.pine === 'string' && (
            <details className={styles.support} data-testid="create-indicator-script-text"><summary>View code</summary><pre className={styles.code}>{t.script.pine}</pre></details>
          )}
          {t.script && t.script.runs && pineIsAnother && !t.script.companion && (
            <p className={styles.replyNote} data-testid="create-indicator-pine-beside">It can take your JavaScript indicator’s place, or be added as its own.</p>
          )}
          {t.script && t.script.runs && notMeant(t, lead, 'pine')}
        </div>
      )
    }
    if (t.kind === 'script-js') {
      const js = t.jsScript || {}
      const live = js.runs && js.definition && t === standInEntry && !state.working
      const beside = js.runs && js.definition && js.companion === true && t === newestJs && (!!state.working || besideScript)
      const added = beside && besideAdded === js.definition
      const liveLine = scriptEdit ? 'It is drawn on your chart now. Nothing is saved until you save it.'
        : tookBench ? TOOK_PLACE_NOTE : 'It is drawn on your chart now. Nothing is added until you say so.'
      return (
        <div className={styles.reply} data-testid="create-indicator-standin" data-runs={js.runs ? 'true' : 'false'}>
          {lead && <p className={styles.replyText}>{lead}</p>}{more}
          {d.changed && <p className={styles.replyNote} data-testid="create-indicator-what-changed">{d.changed}</p>}
          {live && <PartsList def={js.definition} disabled={busy || saving} onPick={laneClosedNote ? null : aboutPart} />}
          {d.notIncluded.length > 0 && <DoesNot items={d.notIncluded} />}
          {/* (2026-12-29) the live card's "drawn" line is said by the asker of the chart, which knows whether it is true */}
          {live && typeof js.source === 'string'
            ? <ScriptReadNotes source={js.source} readNotes={conv.scriptReadNotes} line={liveLine} />
            : <p className={styles.replyNote}>{js.runs ? (live ? liveLine : added ? 'It is on your chart now, and saved to My Indicators.' : 'It ran on your chart.') : d.notes[0]}</p>}
          {/* (2027-01-02) the finished chart is being looked at (`chartLook.js`); nothing here waits for it */}
          {live && conv.lookStage && <p className={styles.replyNote} role="status" data-testid="create-indicator-look">{conv.lookStage}</p>}
          {live && Number.isInteger(t.fixOf) && (
            <div className={styles.cardActions}>
              <button type="button" className={styles.ghost} data-testid="create-indicator-undo-fix" disabled={busy || saving}
                onClick={() => conv.goBackToEntry(t.fixOf)}>{UNDO_FIX}</button>
            </div>
          )}
          {live && onShowBar && programMark && programMark.of === js.definition && (
            <div className={styles.cardStats}>
              <span>{lastWords(programMark.fire).replace('Last on', 'Newest mark:')}</span>
              <button type="button" className={styles.linkBtn} data-testid="create-indicator-show-last" title="Move the chart to the newest one"
                onClick={() => onShowBar(programMark.fire.lastBar)}>Show it</button>
            </div>
          )}
          {live && (
            <div className={styles.cardActions}>
              {scriptEdit ? (
                <button type="button" className={styles.gold} data-testid="create-indicator-standin-save-version" disabled={busy || saving || standInBusy}
                  onClick={() => saveScriptVersion(js.definition)}>{standInBusy ? 'Saving...' : `Save as version ${open.version + 1}`}</button>
              ) : (
                <button type="button" className={styles.gold} data-testid="create-indicator-standin-add" disabled={busy || saving || standInBusy || !onChange}
                  onClick={() => addStandIn(js.definition)}>{standInBusy ? 'Adding...' : 'Add to chart'}</button>
              )}
              {tookBench && !scriptEdit && (
                <button type="button" className={styles.ghost} data-testid="create-indicator-keep-original"
                  disabled={!conv.canUndo || standInBusy} onClick={conv.undo}>Keep the original</button>
              )}
            </div>
          )}
          {beside && !added && (
            <div className={styles.cardActions}>
              <button type="button" className={styles.gold} data-testid="create-indicator-beside-add"
                disabled={busy || saving || besideBusy || !onChange} onClick={() => addBeside(js.definition)}>Add to chart</button>
            </div>
          )}
          {live && alertButton(t, lead)}
          {standInProblem && (live || beside) && standInProblemLine}
          {typeof js.source === 'string' && (
            <details className={styles.support}><summary>View code</summary><pre className={styles.code}>{js.source}</pre></details>
          )}
          {js.runs && notMeant(t, lead, 'js')}
        </div>
      )
    }
    if (t.kind === 'answer') {
      return (
        <div className={styles.reply} data-testid="create-indicator-answer">
          {lead && <p className={styles.replyText}>{lead}</p>}{more}
          {d.notIncluded.length > 0 && <DoesNot items={d.notIncluded} />}
          {t.offer && (
            <div className={styles.cardActions}>
              <button type="button" className={styles.gold} data-testid="create-indicator-offer" disabled={busy || saving}
                onClick={() => takeOffer(t)}>{d.steps[0].label}</button>
            </div>
          )}
          {!t.offer && alertButton(t, lead)}
          {!t.offer && d.steps.length > 0 && (
            <div className={styles.nextSteps} data-testid="create-indicator-next-steps">
              {d.steps.map((s) => (
                <button key={s.label} type="button" className={styles.stepBtn} disabled={busy || saving}
                  data-testid="create-indicator-next-step" onClick={() => takeStep(s)}>{s.label}</button>
              ))}
            </div>
          )}
        </div>
      )
    }
    if (isBuild) {
      const current = t === buildEntry
      return (
        <div className={styles.reply}>
          {lead && <p className={styles.replyText} data-testid={t.said ? 'create-indicator-said' : undefined}>{lead}</p>}{more}
          {d.changed && <p className={styles.replyNote} data-testid="create-indicator-what-changed">{d.changed}</p>}
          {flipNote && current && t.revision > flipNote.revision && fire && Number.isInteger(flipNote.from) && (
            <p className={styles.replyNote} data-testid="create-indicator-flip-done">
              Done. {fire.count.toLocaleString('en-US')} {fire.count === 1 ? 'arrow' : 'arrows'} in the last year instead of {flipNote.from.toLocaleString('en-US')}.
            </p>
          )}
          {current && flips.length > 0 && (
            <p className={styles.replyNote}>
              {flips.length === 1 ? 'One thing I decided for you is' : `${flips.length} things I decided for you are`} marked with a gold dot in the rule. Tap one to see the other reading.
            </p>
          )}
          {d.notIncluded.length > 0 && <DoesNot items={d.notIncluded} />}
          {d.notes.map((n) => <p key={n} className={styles.replyNote} data-testid="create-indicator-door-note">{n}</p>)}
          {current && alertButton(t, lead)}
          {!t.bySetting && notMeant(t, [d.meaning, lead].filter(Boolean).join(' '), 'formula')}
        </div>
      )
    }
    // undo, offer settled, saved, flip, opened, …: the pipeline's own short lines, plain
    return <div className={styles.reply}>{d.text.map((l, i) => <p key={i} className={styles.replyQuiet}>{l}</p>)}</div>
  }

  const card = state.working ? (
    <section className={styles.card} data-testid="create-indicator-readback" data-status={rb.status} aria-label="Your indicator">
      <div className={styles.cardEyebrow}>Your indicator</div>
      <div className={styles.cardName} data-testid="create-indicator-name" title={rb.name || undefined}>{plainText(rb.name) || 'Untitled indicator'}</div>
      {buildEntry && buildEntry.said && <p className={styles.cardMeaning} data-testid="create-indicator-meaning">{meaningOf(buildEntry.said)}</p>}
      <div className={styles.cardStats}>
        {fire && <span data-testid="create-indicator-fire-count" data-count={fire.count}><b>{firedWords(fire)}</b></span>}
        {fire && lastWords(fire) && <span>{lastWords(fire)}</span>}
        {/* ⭐ (2027-01-01) ten builds of 117 worked and looked empty: their newest signal was further back than the screen shows */}
        {fire && fire.lastBar != null && onShowBar && (
          <button type="button" className={styles.linkBtn} data-testid="create-indicator-show-last" title="Move the chart to the newest one"
            onClick={() => onShowBar(fire.lastBar)}>Show it</button>
        )}
        <span data-testid="create-indicator-place">{placeWords(!!(state.working.placement && state.working.placement.target === 'price'))}</span>
      </div>
      {emptyLines.length > 0 && (
        <div className={styles.cardWarn} data-testid="create-indicator-empty-on-chart" role="note">
          {emptyLines.map((n, i) => <span key={i}>{n}</span>)}
        </div>
      )}
      {rb.outputs.some((o) => o.status === 'refused' && !o.pending) && (
        <div className={styles.cardWarn} role="note">
          {rb.outputs.filter((o) => o.status === 'refused' && !o.pending).map((o) => <span key={o.key}>{plainText(`${o.name || o.label}: ${withoutGuardIds(o.reason)}`)}</span>)}
        </div>
      )}
      {conv.needsAck.length > 0 && (
        <label className={styles.ack}>
          <input type="checkbox" checked={conv.acked} onChange={(e) => conv.setAcked(e.target.checked)} data-testid="create-indicator-ack" />
          <span>{ackCheckboxText(rb.ack)}</span>
        </label>
      )}
      <div className={styles.cardActions}>
        <button type="button" className={styles.gold} data-testid="create-indicator-card-save" disabled={!canPrimary} onClick={() => save()}>{primaryLabel}</button>
        {!editMode && <button type="button" className={styles.ghost} data-testid="create-indicator-save-only" disabled={!conv.canSave} onClick={saveOnly}>Save to My Indicators</button>}
        {editMode && <button type="button" className={styles.ghost} data-testid="create-indicator-save-as-new" disabled={!conv.canSaveAsNew}
          title="Keep the saved one as it is and save this as a new indicator" onClick={saveAsNew}>Save as new</button>}
        {canOpenEditor && <button type="button" className={styles.ghost} data-testid="create-indicator-edit-formula" onClick={openEditor}
          title={editMode ? 'Open it in the formula editor' : 'Open this draft in the formula editor. Your conversation is kept.'}>{EDIT_FORMULA}</button>}
      </div>
      {!onChange && !editMode && <p className={styles.replyNote} data-testid="create-indicator-no-chart">No chart can be changed from here, so it can be saved to My Indicators but not added.</p>}
      <div className={styles.cardLinks}>
        <button type="button" className={styles.linkBtn} aria-haspopup="dialog" data-testid="create-indicator-settings-toggle"
          onClick={() => setSettingsWin(true)}>{plainSettings.length ? `Settings (${plainSettings.length})` : 'Settings'}</button>
        <button type="button" className={styles.linkBtn} aria-expanded={codeOpen} data-testid="create-indicator-view-code" onClick={() => setCodeOpen((v) => !v)}>View code</button>
        <button type="button" className={styles.linkBtn} data-testid="create-indicator-copy" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        {historyAvailable && (
          <button type="button" className={styles.linkBtn} data-testid="create-indicator-card-versions" aria-expanded={historyOpen}
            disabled={busy || saving || (!conv.canUndo && !hasSavedVersions)} onClick={() => setHistoryOpen((v) => !v)}>
            {historyLabel({ savedVersions: hasSavedVersions ? open.version : 0, steps: stepCount })}
          </button>
        )}
        <ReportIssueButton className={styles.linkBtn} request={memberWordsOf(buildEntry) || lastMemberWords(transcript)} outcome="built" />
      </div>
      {insight === 'formula' && (
        <DockInsight lane="formula" definition={previewDefinition || state.working} bars={bars} tf={tf} sym={sym}
          className={styles.insight} buttonClassName={styles.linkBtn} />
      )}
      {codeOpen && (
        <div className={styles.codeBox} data-testid="create-indicator-code">
          <pre className={styles.code}>{code.join('\n') || 'No formula to show.'}</pre>
          <ul className={styles.exact}>{rb.outputs.map((o) => <li key={o.key}>{plainText(o.phrase || o.sentence || o.label)}</li>)}</ul>
        </div>
      )}
    </section>
  ) : null

  const visibleGoal = GOALS.find((g) => g.id === goal) || null
  const start = !started && !blocked ? (
    <div className={styles.start} data-testid="create-indicator-intro">
      <div className={styles.eyebrow}>UCT Agent</div>
      <h2 className={styles.headline}>What do you want to catch?</h2>
      <p className={styles.lede}>Pick a goal or say it in your own words. It draws on this chart as we go, and no indicator names are needed.</p>
      {visibleGoal ? (
        <div className={styles.guided} data-testid="create-indicator-goal" data-goal={visibleGoal.id}>
          <div className={styles.guidedHead}>
            <span className={styles.guidedTitle}>{visibleGoal.title}</span>
            <button type="button" className={styles.linkBtn} onClick={() => setGoal(null)}>All goals</button>
          </div>
          <p className={styles.lede}>Which one is closest?</p>
          {visibleGoal.ideas.map((idea) => (
            <button key={idea} type="button" className={styles.idea} disabled={busy} data-testid="create-indicator-goal-idea" onClick={() => submit(idea)}>{idea}</button>
          ))}
        </div>
      ) : (
        <>
          <div className={styles.goals} data-testid="create-indicator-goals">
            {GOALS.map((g) => (
              <button key={g.id} type="button" className={styles.goal} disabled={busy} data-testid="create-indicator-goal-tile" data-goal={g.id} onClick={() => setGoal(g.id)}>
                <span className={styles.goalTitle}>{g.title}</span>
                <span className={styles.goalLine}>{g.line}</span>
              </button>
            ))}
          </div>
          <div className={styles.ideasLabel}>Or try an idea</div>
          <div className={styles.ideas}>
            {EXAMPLE_IDEAS.map((ex) => (
              <button key={ex} type="button" className={styles.idea} disabled={busy} data-testid="create-indicator-example" onClick={() => submit(ex)}>{ex}</button>
            ))}
          </div>
          <StartRange disabled={busy} onAsk={submit}
            onPaste={() => { setPasteHint(true); inputRef.current?.focus() }}
            onPicture={() => pictureInputRef.current?.click()} />
          {canStartCode && (
            <button type="button" className={styles.linkBtn} disabled={busy || saving} data-testid="create-indicator-start-code" onClick={beginCode}>{START_CODE_LABEL} →</button>
          )}
        </>
      )}
    </div>
  ) : null

  const moreWays = (onOpenBuilder || onOpenLibrary) && !editMode ? (
    <div className={styles.more} data-studio-more="">
      <button ref={moreBtnRef} type="button" className={styles.linkBtn} aria-haspopup="menu" aria-expanded={moreOpen} data-testid="create-indicator-more" onClick={() => setMoreOpen((v) => !v)}>More ways</button>
      {moreOpen && (
        <div ref={moreMenuRef} className={styles.moreMenu} role="menu" aria-label="More ways to make an indicator" data-testid="create-indicator-doors"
          onKeyDown={(e) => menuKeyDown(e, { onClose: (why) => { setMoreOpen(false); if (why === 'escape') moreBtnRef.current?.focus() } })}>
          {onOpenBuilder && <button type="button" role="menuitem" className={styles.moreItem} onClick={() => openDoor(() => onOpenBuilder('formula'))}>Write a formula</button>}
          {onOpenBuilder && <button type="button" role="menuitem" className={styles.moreItem} onClick={() => openDoor(() => onOpenBuilder('pine'))}>Import a TradingView script</button>}
          {onOpenLibrary && <button type="button" role="menuitem" className={styles.moreItem} onClick={() => openDoor(onOpenLibrary)}>Browse the library</button>}
          <button type="button" role="menuitem" className={styles.moreItem} data-testid="create-indicator-from-screenshot"
            onClick={() => { setMoreOpen(false); pictureInputRef.current?.click() }}>From a screenshot</button>
        </div>
      )}
    </div>
  ) : null

  const strip = (
    <div ref={stripRef} className={styles.stripHost} data-studio-part="strip-host">
      <RuleStrip rule={rule} built={!!state.working} onChip={setOpenChip} openChipId={openChip} busy={busy || saving}
        compact={floating} standInName={standIn ? plainText((standIn.meta && standIn.meta.name) || PREVIEW_NAME) : null}
        scriptName={!standIn && jsCode && jsCode.name ? plainText(jsCode.name) : null} editing={editMode}
        popover={chipNow ? <ChipPopover chip={chipNow} rows={flipRows} onPick={pickFlip} busy={busy || saving}
          onSet={(s, v) => conv.setNumber(s, v)} onClose={() => setOpenChip(null)} memberWords={memberWordsOf(buildEntry)} problem={readProblem}
          remember={chipNow.reading && chipNow.reading.choices.some((c) => c.memory) ? { on: rememberPick, set: setRememberPick } : null} /> : null}
        canUndo={conv.canUndo} onUndo={conv.undo} primary={primary} />
    </div>
  )

  // (2026-12-21) a message over the limit is held here, with the count under the box saying by how much: it was sent
  // whole and refused by the server, after the wait
  const tooLong = !!(messageLengthNote(message) || {}).over
  // (2026-12-21) ESCAPE CLOSES THE DOCK, as its close button does (the draft is kept; an edit with unsaved changes is
  // asked about first, and a second Escape answers "Keep editing"). `dockKeys.escapeLeaves` says when it must not.
  const onPanelKey = (e) => {
    e.stopPropagation()
    if (!escapeLeaves(e)) return
    e.preventDefault()
    if (confirmLeave) setConfirmLeave(null)
    else askOrClose()
  }
  // (2026-12-21) the one reply a screen reader is told about: the newest, once it has arrived
  const newestReply = [...transcript].reverse().find((t) => t && t.role === 'uct') || null
  const announced = newestReply && transcript[transcript.length - 1] === newestReply
    ? replyAnnouncement(dockText(newestReply, { current: newestReply === buildEntry, words: memberWordsOf(newestReply) }), { kind: newestReply.kind, busy })
    : ''
  const sheetPx = stacked ? (dragH ?? sheetHeight(snap, hostSize)) : null
  const columnStyle = floating ? { top: rect.top, left: rect.left, height: rect.height } : (stacked ? { height: sheetPx } : undefined)
  const peekLine = busy ? 'Working on it…'
    : state.working ? `${plainText(rb.name) || 'Your indicator'}${fire ? ` · ${firedWords(fire)}` : ''}`
      : (started ? 'Your conversation' : 'Describe what to mark')
  const column = (
    <aside
      className={floating ? `${styles.column} ${styles.columnFloat}` : (stacked ? `${styles.column} ${styles.columnSheet}` : styles.column)}
      ref={panelRef}
      style={columnStyle}
      onKeyDown={onPanelKey} onKeyUp={keepKeysInPanel} onKeyPress={keepKeysInPanel}
      role="dialog" aria-modal="false" aria-label={title}
      data-testid="create-indicator" data-studio-part="column"
      data-mode={editMode ? 'edit' : 'create'} data-def-id={state.defId || ''} data-dirty={conv.dirty ? 'true' : 'false'}
      data-lineage={state.lineage} data-revision={state.revision}
      data-snap={stacked ? (dragH !== null ? 'drag' : snap) : undefined} data-view={view}
      data-picture-drop={pictureDrop && !blocked ? 'true' : undefined}
      onDragOver={blocked ? undefined : overPicture} onDrop={blocked ? undefined : dropPicture}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setPictureDrop(false) }}
    >
      {stacked && (
        <button type="button" className={styles.grabber} data-testid="create-indicator-sheet-grabber" data-snap={snap}
          aria-label={`Conversation size: ${SNAP_WORDS[snap]}. Press to change it, or use the up and down arrow keys.`}
          onPointerDown={onGrabDown} onPointerMove={onGrabMove} onPointerUp={onGrabUp} onPointerCancel={onGrabUp}
          onClick={onGrabClick} onKeyDown={onGrabKey}>
          <span className={styles.grabberBar} aria-hidden="true" />
        </button>
      )}
      {stacked && snap === 'peek' && dragH === null && (
        <button type="button" className={styles.peekLine} data-testid="create-indicator-peek" onClick={() => setSnap('half')}>
          <span className={styles.peekText}>{peekLine}</span><span className={styles.peekMore}>Show</span>
        </button>
      )}
      {docked && (
        <div className={styles.splitter} role="separator" aria-orientation="vertical" tabIndex={0}
          aria-label="Resize the conversation. Left and right arrow keys change its width; Home resets it."
          aria-valuemin={SPLIT_MIN} aria-valuemax={SPLIT_MAX} aria-valuenow={splitW || 360}
          data-testid="create-indicator-splitter"
          onPointerDown={onSplitDown} onPointerMove={onSplitMove} onPointerUp={onSplitUp} onPointerCancel={onSplitUp}
          onKeyDown={onSplitKey} onDoubleClick={() => { setSplitW(null); writeSplitWidth(userId, null) }} />
      )}
      <header className={styles.head}>
        <div className={styles.headText}>
          <span className={styles.title}>{title}</span>
          <span className={styles.sub}>{editMode ? `Changing “${plainText(editName)}”. Nothing is saved until you save.` : 'Talk here. Your chart shows the result as you go.'}</span>
        </div>
        {moreWays}
        <button type="button" className={styles.close} onClick={askOrClose} aria-label={`Close ${title} (your draft is kept)`}
          title="Close. Your draft is kept" data-testid="create-indicator-close">✕</button>
      </header>
      {hasCode && (
        <div className={styles.viewTabs} role="tablist" aria-label="Show the conversation or the code" data-testid="create-indicator-view-tabs"
          onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const next = view === 'chat' ? 'code' : 'chat'; setView(next); panelRef.current?.querySelector(`[data-view-tab="${next}"]`)?.focus() } }}>
          {[['chat', 'Chat'], ['code', 'Code']].map(([key, label]) => (
            <button key={key} type="button" role="tab" id={`studio-tab-${key}`} aria-selected={view === key} aria-controls="studio-view-panel"
              tabIndex={view === key ? 0 : -1} data-view-tab={key} data-testid={`create-indicator-tab-${key}`}
              className={view === key ? `${styles.viewTab} ${styles.viewTabOn}` : styles.viewTab} onClick={() => { setView(key); setCodeStartNote(null) }}>{label}</button>
          ))}
        </div>
      )}
      {floating && strip}
      {codeStartNote && <div className={styles.notice} role="status" data-testid="create-indicator-code-start-note">{plainText(codeStartNote)}</div>}

      {confirmLeave && (
        <div className={styles.notice} role="alertdialog" aria-label="Unsaved changes" data-testid="create-indicator-confirm-leave">
          <span>{confirmLeave === 'discard' ? `Discard your unsaved changes to “${plainText(editName)}”? The saved version stays as it is.` : 'You have unsaved changes. Keep them as a draft for later, or discard them?'}</span>
          <div className={styles.cardActions}>
            {confirmLeave === 'close' && <button type="button" className={styles.ghost} data-testid="create-indicator-keep-draft" onClick={() => { setConfirmLeave(null); close() }}>Keep draft</button>}
            <button type="button" className={styles.ghost} data-testid="create-indicator-discard-confirm" onClick={() => { setConfirmLeave(null); cancel() }}>Discard changes</button>
            <button type="button" className={styles.ghost} data-testid="create-indicator-keep-editing" onClick={() => setConfirmLeave(null)}>Keep editing</button>
          </div>
        </div>
      )}

      <BenchChoice ask={benchAsk} busy={busy || saving} onAnswer={answerBench}
        bench={{ name: benchName, canAdd: canAddBench, canSave: conv.canSave, needsTick: conv.needsAck.length > 0 && !conv.acked }} />

      {inCode && jsCode ? (
        <div className={styles.body} role="tabpanel" id="studio-view-panel" aria-labelledby="studio-tab-code">
          <Suspense fallback={<p className={styles.replyNote} role="status">Opening the code…</p>}>
            <ScriptCodeView source={jsCode.source} name={jsCode.name} runs={!!(conv.scriptCarrier && conv.scriptCarrier.runs)}
              check={conv.checkScript} apply={conv.applyScript} busy={busy || saving} draft={jsDraft} onDraft={setJsDraft}
              onShowChat={() => setView('chat')} look={conv.lookScript} readNotes={conv.scriptReadNotes} tf={tf} />
          </Suspense>
        </div>
      ) : inCode ? (
        <div className={styles.body} role="tabpanel" id="studio-view-panel" aria-labelledby="studio-tab-code">
          <CodeView def={state.working} revision={state.revision} checkCode={conv.checkCode} applyCode={conv.applyCode}
            busy={busy || saving} onOpenEditor={canOpenEditor ? openEditor : null} />
        </div>
      ) : (
      <div className={styles.body} {...(hasCode ? { role: 'tabpanel', id: 'studio-view-panel', 'aria-labelledby': 'studio-tab-chat' } : {})}>
        {startedOver && !started && <div className={styles.notice} role="status" data-testid="create-indicator-started-over">{startedOver}</div>}
        {start}
        {editMode && blocked && (
          <div className={styles.notice} role="note" data-testid="create-indicator-not-editable" data-code={editability.code}>
            {plainText(editability.text)}
            {onEditFormula && <div className={styles.cardActions}><button type="button" className={styles.ghost} data-testid="create-indicator-edit-formula" onClick={() => openDoor(onEditFormula)}>Edit the formula instead</button></div>}
          </div>
        )}
        {editMode && !blocked && editability && editability.carried > 0 && <div className={styles.notice} role="note" data-testid="create-indicator-carried">{CARRIED_NOTE}</div>}
        {conv.restored && (
          <div className={styles.notice} data-testid="create-indicator-restored" data-recovered={conv.recovered ? 'true' : undefined}>
            {conv.recovered ? 'Recovered your unsaved draft from before the page reloaded. Nothing is saved until you add it; Discard throws it away.' : 'Your draft is back. Discard throws it away.'}
          </div>
        )}
        {conv.dropped && (
          <div className={styles.notice} role="note" data-testid="create-indicator-draft-dropped" data-reason={withoutGuardIds(conv.dropped.reason)}>
            {conv.dropped.reason === 'stale'
              ? `Your unsaved changes were made to version ${conv.dropped.from ?? 'an earlier version'}, and this indicator has been saved since (now version ${conv.dropped.now}). They were not restored, so nothing newer is overwritten.`
              : 'An unsaved draft from before the page reloaded could not be restored.'}
          </div>
        )}

        {transcript.length > 0 && (
          <ol className={styles.log} data-testid="create-indicator-log" aria-label="Conversation">
            {transcript.map((t, ti) => (t.role === 'member'
              ? <li key={t.id} className={styles.member} data-role="member">{t.text}{t.picture ? <span className={styles.replyNote} style={{ display: 'block' }} data-testid="create-indicator-member-picture">Picture attached: {t.picture}</span> : null}</li>
              : (
                <li key={t.id} className={styles.uct} data-role="uct" data-kind={t.kind}>
                  {renderUct(t)}
                  {/* ⭐⭐ (2026-12-10, picture round 2) the parts a picture build left for later: ONE planned step */}
                  {t.nextStep && (
                    <div className={styles.nextSteps} data-testid="create-indicator-planned-step">
                      <button type="button" className={styles.stepBtn} disabled={busy || saving}
                        data-testid="create-indicator-planned-step-take" onClick={() => takeStep(t.nextStep)}>{t.nextStep.label}</button>
                    </div>
                  )}
                  {/* ⭐⭐ (2026-12-12) the words could have meant a new indicator: one quiet way out, on the newest answer only */}
                  {t.couldBeNew === true && ti === transcript.length - 1 && !busy && (
                    <button type="button" className={styles.sendLink} disabled={saving} data-testid="create-indicator-make-separate"
                      onClick={() => conv.makeSeparate(ti)}>Make this a separate indicator instead</button>
                  )}
                  {t === buildEntry && card}
                  {/* ⭐⭐ (2026-12-06, ruling (a)) each turn that changed the indicator can be gone back to; stored nowhere */}
                  {conv.stepActionOf(ti) && (
                    <div className={styles.cardActions}>
                      <button type="button" className={styles.stepBtn} disabled={busy || saving} data-testid="create-indicator-go-back-to-this"
                        onClick={() => conv.goBackToEntry(ti)}>{GO_BACK_TO_THIS}</button>
                    </div>
                  )}
                </li>
              )))}
          </ol>
        )}
        {state.working && !buildEntry && card}
        {insight === 'script' && (
          <DockInsight lane="script" source={conv.workingScript.source} look={conv.lookScript} bars={bars} tf={tf}
            className={styles.insight} buttonClassName={styles.linkBtn} />
        )}
        {insight === 'pine' && (
          <DockInsight lane="pine" source={conv.workingScript.source} bars={bars} tf={tf} sym={sym}
            className={styles.insight} buttonClassName={styles.linkBtn} />
        )}

        {hasChoices && (
          <div className={styles.choices} data-testid="create-indicator-choices">
            {conv.questions.flatMap((q) => (q.choices || []).map((c) => (
              <button key={`${q.id}:${c}`} type="button" className={styles.choice} disabled={busy} onClick={() => submit(c)}>
                {plainText(c)}
                {choiceHint(lastQuestion, c) && <span className={styles.choiceHint} data-testid="create-indicator-choice-hint">{choiceHint(lastQuestion, c)}</span>}
              </button>
            )))}
          </div>
        )}
        {busy && <WaitLine onStop={conv.stop} typical={waitClock.typical} kind={waitClock.kind || 'words'} stage={waitClock.stage || 'followup'}
          serverStage={conv.turnStage} drawn={!!early} />}
        {!busy && reportsCfg && reportsCfg.reportsEnabled && hasSomethingToSend(transcript) && (
          <button type="button" className={styles.sendLink} data-testid="create-indicator-send-to-uct" onClick={() => setSendOpen(true)}>Something not right? Send this conversation to UCT</button>
        )}
        <div ref={logEndRef} />
      </div>
      )}
      {/* (2026-12-21) the newest reply, said once: the list above is not a live region (it read out the member's own
          words and every count that changed in an older reply) */}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="create-indicator-announce">{announced}</p>

      {historyOpen && historyAvailable && (
        <div className={styles.history} role="region" data-testid="create-indicator-history"
          aria-label={hasSavedVersions ? `${STEPS_NAME} and ${VERSIONS_NAME.toLowerCase()}` : STEPS_NAME}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setHistoryOpen(false) } }}>
          <div className={styles.historyHead}>
            <span>{stepCount >= 2 ? STEPS_NAME : VERSIONS_NAME}</span>
            <button type="button" className={styles.linkBtn} data-testid="create-indicator-history-close" onClick={() => setHistoryOpen(false)}>Close</button>
          </div>
          <p className={styles.replyNote} data-testid="create-indicator-history-rule">{GO_BACK_RULE}</p>
          {stepCount >= 2 && (
            <ol className={styles.historyList} reversed>
              {[...conv.steps].reverse().map((st) => (
                <li key={st.index} className={styles.historyRow} data-testid="create-indicator-history-step" data-step={st.step}>
                  <span className={styles.historyWhat}>Step {st.step}: {st.empty ? 'before anything was built' : plainText(st.name || (st.lines[0] || 'Indicator'))}</span>
                  <button type="button" className={styles.ghost} disabled={!conv.canUndo} data-testid="create-indicator-history-go"
                    aria-label={`${GO_BACK}: step ${st.step}`} onClick={() => { if (conv.goBackTo(st.index)) setHistoryOpen(false) }}>{GO_BACK}</button>
                </li>
              ))}
            </ol>
          )}
          {hasSavedVersions && (
            <div data-testid="create-indicator-versions">
              {stepCount >= 2 && <div className={styles.historyHead}><span>{VERSIONS_NAME}</span></div>}
              {conv.savedVersionsError ? <p className={styles.replyNote} role="alert" data-testid="create-indicator-versions-error">{conv.savedVersionsError}</p>
                : !conv.savedVersions ? <p className={styles.replyNote} data-testid="create-indicator-versions-loading">Reading the saved versions…</p>
                  : (
                    <SavedVersionsList rows={conv.savedVersions} busy={busy || saving} onLabel={conv.labelVersion}
                      onUse={(version) => { if (conv.restoreVersion(version).ok) setHistoryOpen(false) }} />
                  )}
            </div>
          )}
        </div>
      )}

      {conv.allowanceLeft !== null && conv.allowanceLeft < 0.5 && !(transcript.length && transcript[transcript.length - 1].gate === 'cost:user') && (
        <p className={styles.allowance} data-testid="create-indicator-allowance" role="status">
          {conv.allowanceLeft <= 0 ? "Today's UCT Agent allowance is used up. It renews each day." : `About ${Math.max(5, Math.round(conv.allowanceLeft * 100))}% of today's UCT Agent allowance is left.`}
        </p>
      )}
      {laneClosedNote && <p className={`${styles.replyNote} ${styles.columnNote}`} role="note" data-testid="create-indicator-script-lane-closed">{SCRIPT_LANE_CLOSED_NOTE}</p>}
      {canStartNew && (
        <p className={`${styles.replyNote} ${styles.columnNote}`} data-testid="create-indicator-start-new-row">
          <button type="button" className={styles.linkBtn} data-testid="create-indicator-start-new" onClick={conv.startNew}
            title="Your next message starts a new indicator instead of changing this script">Start a new indicator</button>
        </p>
      )}
      {canStartNewOverDraft && (
        <p className={`${styles.replyNote} ${styles.columnNote}`} data-testid="create-indicator-start-new-row">
          <button type="button" className={styles.linkBtn} data-testid="create-indicator-start-new" aria-haspopup="dialog"
            title="Start another indicator. You are asked what to do with this one first" onClick={() => setBenchAsk(ASK_NEW)}>Start a new indicator</button>
        </p>
      )}
      {!inCode && <div className={styles.composer}>
        <textarea ref={inputRef} className={styles.input} rows={1} value={message} disabled={saving || blocked}
          placeholder={editMode ? STUDIO_HINT.edit : (state.working ? STUDIO_HINT.working : (pasteHint && !started ? PASTE_SCRIPT_HINT : STUDIO_HINT.fresh))}
          aria-label="Message the UCT Agent" data-testid="create-indicator-input"
          onFocus={() => { if (stacked && snap === 'peek') setSnap('half') }}
          onChange={(e) => setMessage(e.target.value)} onPaste={pastePicture}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!tooLong) submit() } }} />
        <MicButton value={message} onChange={setMessage} disabled={busy || saving || blocked} />
        <input ref={pictureInputRef} type="file" accept={PICTURE_ACCEPT} hidden data-testid="create-indicator-picture-input" onChange={pickPicture} />
        <button type="button" className={styles.linkBtn} data-testid="create-indicator-attach-picture" disabled={busy || saving || blocked}
          title="Attach a picture of a chart: the UCT Agent builds what it shows. You can also paste one into the box or drop it here." onClick={() => pictureInputRef.current?.click()}>
          {picture ? 'Change picture' : 'Picture'}</button>
        <button type="button" className={styles.send} data-testid="create-indicator-send"
          disabled={busy || saving || blocked || tooLong || !(message.trim() || picture)} onClick={() => submit()}>Send</button>
      </div>}
      {!inCode && <PictureTray picture={picture} note={pictureNote} onRemove={() => setPicture(null)} />}
      {view !== 'code' && <MessageLength message={message} testId="create-indicator-length" style={{ padding: '0 14px' }} />}
      {/* (2026-12-21) a long conversation: what is still being read, said once it is no longer all of it */}
      {view !== 'code' && memoryNote(transcript.length) && (
        <p className={styles.replyNote} style={{ padding: '0 14px' }} role="note" data-testid="create-indicator-memory-note">{memoryNote(transcript.length)}</p>
      )}
      <div className={styles.foot}>
        <span className={styles.footHint}>{!started && !editMode && onOpenScript ? 'You can also paste a TradingView script.' : ''}</span>
        <button type="button" className={styles.linkBtn} data-testid="create-indicator-undo" disabled={!conv.canUndo} onClick={conv.undo}>Undo</button>
        {historyAvailable && (
          <button type="button" className={styles.linkBtn} data-testid="create-indicator-history-toggle" aria-expanded={historyOpen}
            disabled={busy || saving || (!conv.canUndo && !hasSavedVersions)} onClick={() => setHistoryOpen((v) => !v)}>{historyLabel({ savedVersions: hasSavedVersions ? open.version : 0, steps: stepCount, count: false })}</button>
        )}
        <button type="button" className={styles.linkBtn} data-testid="create-indicator-cancel" onClick={editMode ? askOrCancel : (hasBench ? () => setBenchAsk(ASK_DISCARD) : cancel)}
          title={started ? 'Throw this draft away and close' : 'Close'}>{editMode ? (conv.dirty ? 'Discard' : 'Cancel') : (started ? 'Discard' : 'Cancel')}</button>
      </div>
    </aside>
  )

  const tree = (
    <>
      {column}
      {!floating && strip}
      {settingsWin && state.working && (
        <StudioSettingsWindow open onClose={() => setSettingsWin(false)} def={state.working} settings={plainSettings}
          onSetNumber={(s, v) => conv.setNumber(settingsList.find((x) => x.id === s.id) || s, v)}
          onSetStyle={conv.setStyle} onSetLooks={conv.setLooks} builtLooks={builtLooksRef.current}
          visibility={visibility} onVisibility={setVisibility} userId={userId} busy={busy || saving}
          extra={!blocked && settingsList.length > 0 ? (
            <LazyVariants state={state} getBars={() => (chartOf() ? chartOf().bars : [])} tf={tf} sym={sym}
              onKeep={conv.keepVariant} ask={variantAsk} busy={busy || saving} />
          ) : null} />
      )}
      {sendOpen && (
        <Suspense fallback={null}>
          <SendConversationDialog open onClose={() => setSendOpen(false)} transcript={transcript}
            working={state.working} readbackLines={rb.lines} sym={sym} tf={tf}
            maxSourceBytes={reportsCfg ? reportsCfg.maxSourceBytes : undefined}
            maxNoteChars={reportsCfg ? reportsCfg.maxNoteChars : undefined} />
        </Suspense>
      )}
    </>
  )
  if (typeof document === 'undefined') return tree
  return createPortal(tree, dockHost || document.body)
}

/**
 * (2026-12-21) THE STUDIO, AND A NEW INDICATOR STARTED INSIDE IT. "Start a new indicator" over a draft ends that
 * conversation (kept or thrown away, as the member answered: `benchWords.js`) and begins another in the same dock: the
 * body is mounted again, with no seed and nothing opened, and told what became of the last one.
 */
export default function IndicatorStudio(props) {
  const [round, setRound] = useState({ n: 0, note: null })
  const startOver = useCallback((note) => setRound((r) => ({ n: r.n + 1, note: note || null })), [])
  const fresh = round.n ? { seed: null, sendSeed: false, editRow: null, openOnCode: false } : null
  return <StudioBody key={round.n} {...props} {...fresh} startedOver={round.note} onStartOver={startOver} />
}

function lastMemberWords(transcript) {
  for (let j = transcript.length - 1; j >= 0; j -= 1) if (transcript[j] && transcript[j].role === 'member') return transcript[j].text
  return ''
}

/** What the program on the chart holds, by name; a tap starts a message about that part (`programParts.js`). With no
 *  `onPick` (asking cannot change a program on this account) the names are only read. */
function PartsList({ def, disabled, onPick }) {
  const parts = useMemo(() => partsShown(def), [def])
  if (!parts) return null
  return (
    <div className={styles.parts} data-testid="create-indicator-parts">
      <span className={styles.doesNotLabel}>In this indicator:</span>
      <ul>
        {parts.shown.map((name) => (
          <li key={name}>
            {onPick
              ? <button type="button" className={styles.part} disabled={disabled} title={`Change ${name}`}
                  data-testid="create-indicator-part" onClick={() => onPick(name)}>{name}</button>
              : <span className={`${styles.part} ${styles.partRead}`} data-testid="create-indicator-part">{name}</span>}
          </li>
        ))}
        {parts.more > 0 && <li className={styles.partsMore}>and {parts.more} more</li>}
      </ul>
      {onPick && <span className={styles.support}>Tap one to change it.</span>}
    </div>
  )
}

function DoesNot({ items }) {
  return (
    <div className={styles.doesNot} data-testid="create-indicator-does-not">
      <span className={styles.doesNotLabel}>Not included:</span>
      <ul>{items.map((x) => <li key={x}>{x}</li>)}</ul>
    </div>
  )
}
