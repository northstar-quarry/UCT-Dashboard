// app/src/components/chart/builder/ConverseBox.jsx
//
// ─── ⭐⭐ P2 — BUILD AN INDICATOR BY CONVERSATION (function first) ────────────
//
// THE MODEL DOES NOT OWN THE INDICATOR. Each member turn goes to the server,
// which answers with a structured PATCH envelope (or a refusal). The patch is
// applied here by the deterministic engine (`applyTurn`, atomic) to a WORKING
// definition held in memory, and UCT's reply is the READBACK computed from the
// resulting definition — never the model's prose. The model `note` is not
// shown at all.
//
// ⛔ Nothing is stored until Save, and Save is the existing door
// (`conversationSave.js`: prepareSave → saveUserDefinition → install →
// addInstance → the stored info-value / alert requests).
//
// ⛔ A refused patch changes nothing; the failing op is named. "Apply just the
// valid part" is an explicit member choice that sends a NEW patch through the
// same engine door — never automatic.
//
// ⛔ A question turn applies nothing; its choices are buttons that send the
// answer as the next turn.
//
// ⭐⭐ SLICE 2 — A TURN IS NOT "CHANGE MY INDICATOR" (`classifyTurn`): an ANSWER or
// an UNSUPPORTED reply is the assistant's words and nothing else happens; only a
// CHANGE (and a CLARIFY's questions) reaches the engine. "Unsaved" is `isDirty`
// — the working definition against the persisted base — never the transcript.
// The conversation lives under `sessionKey` (in memory, per tab) so closing the
// sheet does not lose it; when the sheet hosts the box (`onCommitState`), its
// commit is the sheet footer's ONE primary button, not a second "Save changes".

import { withoutGuardIds } from '../engine/ast/guardIdText'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  newAuthoringState, openAuthoringState, applyTurn, undo, readback, isDirty, PATCH_CONTRACT,
} from './authoring'
import { converseTurn, earlierAsks, transcriptSnippets, distinctNotUnderstood, dataGapLines } from './authoring/converseClient'
import { scriptCarrierBlock, currentScriptOf, isUndoAsk, withEarlier } from './authoring/workingScript'
import MessageLength from './authoring/MessageLength'
import { classifyTurn, OUTCOMES } from './authoring/turnOutcome'
import { settleScript, checkScript, scriptNeedsFixing, scriptCheckLine, fixRequest } from './authoring/scriptAnswer'
import { settleJs } from './authoring/jsScriptAnswer'
import { preflight } from './authoring/preflight'
import { readSession, writeSession, clearSession, editKey } from './authoring/conversationSessions'
import { storeConversation, attachConversation, armConversationAlerts } from './conversationSave'
import PreviewPane from './editor/PreviewPane'
import { CONVERSE_PREVIEW_DEF_ID } from './editor/previewDefinition'
import { stampSemantics } from '../engine/definitionSemantics'
import { memberError, memberSaveError, conversationEditability, memberRefusal, chartRefusalWords } from './authoring/memberWords'
import { logStudioAction, definitionKinds, clientFailureOf } from './authoring/studioTelemetry'
import { outputNamer } from './authoring/readback'
import { nameFromAssistant, settingTurn, typedUndoTurn, presetTurn, undoTurn, benchAfterScript, originalBehind } from './authoring/authoringSession'
import { TOOK_PLACE_NOTE } from './studio/benchReplace'
import { settingsOf } from './authoring/derivedSettings'
import SettingsFields from './studio/SettingsFields'
import { keepAssistantName, keepAssistantLabel } from './authoring/readableName'
import { renamePatch } from './authoring/memberNamePatch'
import { ackCheckboxText } from './authoring/repaintWarning'
import { marksOf, checkMarks, newlyFailing, failureLines } from './inspect/expectations'
import { useMarkCompute, markComputeNow, loadMarkCompute, LOAD_FAILED } from './inspect/markCompute'
import { PICTURE_ACCEPT, readPicture } from './authoring/picturePick'
import { compareReadings, sparkPath, firstDrawn } from './authoring/assumptionFlips'
// ⭐⭐ G3 — the app's one dictation button (Whisper through `/api/voice/transcribe`, the browser's speech as the
// fallback): no second transcription path, no new dependency
import VoiceInputButton from '../../../pages/journal-2-0/components/VoiceInputButton'
import { useReloadHold } from '../../../lib/useReloadHold'

// ⭐ UCT Signature (Direction A, owner 2026-11-16): sentence-case labels, an input well,
// soft buttons — the primary one step brighter, never gold. Gold is only the ✦ mark.
const S = {
  box: { display: 'flex', flexDirection: 'column', gap: 8 },
  head: { fontSize: 11.5, fontWeight: 600, color: '#c9c6be' },
  identity: { fontSize: 13, color: '#f8f7f3', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' },
  muted: { fontSize: 11.5, color: '#93939a' },
  script: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, marginTop: 6 },
  pre: { margin: '6px 0 0', maxHeight: 220, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap', color: '#c9c6be' },
  list: { margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12, color: '#c9c6be' },
  transcript: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' },
  member: { alignSelf: 'flex-end', fontSize: 13, color: '#f8f7f3', background: '#222327', padding: '6px 10px', borderRadius: 9 },
  uct: { fontSize: 12, color: '#c9c6be', padding: '8px 10px', background: '#1a1b1f', borderRadius: 9 },
  /** ⭐ P3: the agent's own words beside the readback — clearly SECONDARY. */
  assistantReply: { margin: '4px 0 0', fontSize: 11.5, fontStyle: 'italic', color: '#93939a' },
  refusal: { fontSize: 12, color: '#ededed', padding: '8px 10px', border: '1px solid var(--loss-border)', background: 'var(--loss-bg)', borderRadius: 9 },
  well: { display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 12px 10px', background: '#0f1012', border: '1px solid #26282c', borderRadius: 9 },
  input: { width: '100%', minHeight: 44, padding: 0, resize: 'none', background: 'transparent', color: '#ededed', border: 0, outline: 'none', font: '500 13.5px/1.45 var(--font-sans, inherit)' },
  wellRow: { display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  hint: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#93939a' },
  spark: { color: 'var(--ut-gold, #dcbb5e)' },
  row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  button: { minHeight: 28, padding: '0 12px', background: 'rgba(248,247,243,.06)', color: '#ededed', border: 0, borderRadius: 7, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  choice: { minHeight: 28, padding: '5px 12px', background: 'rgba(248,247,243,.06)', color: '#ededed', border: 0, borderRadius: 7, fontSize: 12.5, fontWeight: 600, textAlign: 'left', cursor: 'pointer' },
  primary: { minHeight: 28, padding: '0 12px', background: 'rgba(248,247,243,.08)', color: '#f8f7f3', border: 0, borderRadius: 7, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  flips: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 },
  card: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left', maxWidth: 240,
    padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border, #444)', background: 'transparent',
    color: 'inherit', cursor: 'pointer', font: 'inherit' },
  cardPreview: { fontSize: '0.85em', opacity: 0.75 },
  picture: { display: 'flex', flexDirection: 'column', gap: 4, padding: 6, background: '#0f1012', border: '1px solid #26282c', borderRadius: 7 },
}
const dim = (style, disabled) => (disabled ? { ...style, opacity: 0.45, cursor: 'not-allowed' } : style)

/** ⭐⭐ G5 — one reading drawn small: the last bars of its first drawn output, computed on this chart's bars. */
function FlipPicture({ caption, outputs, testId }) {
  const out = firstDrawn(outputs)
  const d = out ? sparkPath(out.values) : ''
  return (
    <figure style={{ ...S.picture, margin: 0 }} data-testid={testId}>
      <svg width="140" height="40" viewBox="0 0 140 40" role="img" aria-label={`${caption}: ${out ? out.key : 'nothing drawn'}`}>
        {d ? <path d={d} fill="none" stroke="#c9c6be" strokeWidth="1.2" /> : null}
      </svg>
      <figcaption style={S.muted}>{caption}{d ? '' : ': nothing drawn on this chart'}</figcaption>
    </figure>
  )
}

/** Deterministic words for the engine's own disclosures (not model prose). */
/** ⭐ 2026-12-07 — the door's choice cards ({label, preview}), only well-shaped ones; [] shows the plain buttons. */
export function choiceCards(cards) {
  if (!Array.isArray(cards)) return []
  return cards.filter((c) => c && typeof c.label === 'string' && c.label.trim())
    .map((c) => ({ label: c.label, preview: typeof c.preview === 'string' ? c.preview : '' })).slice(0, 6)
}

/** ⭐ LEARNING LOOP P2 — what the door learned from the member's repeated edits this turn (its own sentences). */
export function learnedLines(res) {
  const learned = res && Array.isArray(res.learned) ? res.learned : []
  return learned.map((l) => (l && typeof l.said === 'string' ? l.said.trim() : '')).filter(Boolean)
}

function changeLine(c) {
  switch (c.kind) {
    case 'type-changed': return `${c.output} is now ${c.to} (was ${c.from}).`
    case 'refused-on-chart': return `${c.output} cannot be drawn here: ${chartRefusalWords(c.guard, c.text) || withoutGuardIds(c.text)}`
    case 'foreign-source-replaced': return `${c.output}'s imported ${c.dialect || ''} text is replaced by the canonical formula (the original is kept aside).`
    case 'requests-cleared': return `Requests on ${c.output} were cancelled with it.`
    case 'intent-cleared': return `The signal choice on ${c.output} was cleared with it.`
    case 'paint-removed': return c.text ? `${c.output}: ${withoutGuardIds(c.text)}` : null
    case 'scan-moved': return `Running this over a list now reads ${c.output}: the line it read (${c.from}) was removed.`
    default: return null
  }
}

/** ⭐ P2X: a member reads a plain name for each patch op, never the wire id
 *  (`request_alert`). The engine's machine code stays in brackets for support. */
const OP_WORDS = Object.freeze({
  create: 'create the indicator', rename_definition: 'rename', add_output: 'add a line',
  remove_output: 'remove a line', rename_output: 'rename a line', set_output_tree: 'change the formula',
  set_slot: 'change a number', add_clause: 'add a condition', remove_clause: 'remove a condition',
  set_intent: 'set what it is for', set_placement: 'move it', set_style: 'change the style',
  set_marker: 'add a marker', remove_marker: 'remove a marker', set_paint: 'add a color',
  remove_paint: 'remove a color', request_info_value: 'header value request',
  request_alert: 'alert request', cancel_request: 'cancel a request',
})
const opWords = (op) => `${OP_WORDS[op.op] || 'a change'}${op.output ? ` on ${op.output}` : ''}`

/** One errors[] entry → a member sentence that names the op (P3 UX: the
 *  engine's code and message are the entry's secondary detail, `memberError`). */
function errorLine(e, ops, working = null) {
  const op = Number.isInteger(e.op) && ops && ops[e.op] ? ops[e.op] : null
  const { text } = memberError(e, { nameOf: working ? outputNamer(working) : null })
  return op ? `Change ${e.op + 1} (${opWords(op)}): ${text}` : text
}

/**
 * @param {object} props
 * @param {object|null} props.settings  the chart's settings (null off-chart)
 * @param {Function|null} props.onChange the chart's settings writer
 * @param {string|null} props.sym / props.tf  the chart the sheet was opened over
 * @param {{defId, version, prior}|null} props.editing the sheet's stored definition being edited
 * @param {boolean} props.disabled
 * @param {Function} props.converse  injectable converse client (tests)
 * @param {Function|null} props.onSaved `(defId, version)` after a conversational save
 * @param {string|null} props.sessionKey  SLICE 2 — the opaque authoring context (`edit:<defId>` /
 *                                       `new:<scope>`) the conversation is kept under
 * @param {Function|null} props.onCommitState SLICE 2 — the host footer owns the ONE save button:
 *                                       `({dirty, canSave, saving, label})` on every change
 * @param {{current: object|null}|null} props.commitRef SLICE 2 — `{save}` for that button
 * @param {{text: string}|null} props.prefill UCT Signature R2 — words to PUT in the input (a fresh
 *                                       object per opening); never sent, the member presses Send
 */
export default function ConverseBox({
  settings = null, onChange = null, sym = null, tf = null, editing = null, disabled = false,
  converse = converseTurn, onSaved = null, sessionKey = null, onCommitState = null, commitRef = null,
  variant = 'ask', prefill = null, onOpenScript = null, engineChart = null, onAttachScript = null,
  /* ⭐⭐ H5 — the chart's bars, oldest first: the member's marked bars are re-checked on them */
  bars = null,
  /* ⭐⭐ (2026-12-02) the script in the editor's box while a saved Pine script is open for edit (`{lane, source, name}`):
     the Ask tab changes THAT script (`workingScript.js`), and its answer goes back into the box */
  workingScript = null,
  /* ⭐ coverage C (2026-12-06, audit item 6) — each member ask, as sent (the sheet opens the backtest card on a "backtest" ask) */
  onAsk = null,
}) {
  // whether this box is still on screen: a script answer that is being checked when the sheet closes stops
  // waiting and sends no more repair calls (`scriptAnswer.settleScript`, `cancelled`)
  const openRef = useRef(true)
  useEffect(() => { openRef.current = true; return () => { openRef.current = false } }, [])
  /** ⭐ DIRECTION A — 'start' is the start view's "Describe it" well (nothing to undo,
   *  no identity line until there is an indicator); 'ask' is the editor's Ask tab. */
  const startWell = variant === 'start'
  // ⭐ 2026-11-17 — THE START VIEW OPENS WITH THE CURSOR IN "DESCRIBE IT". Measured on production: the
  // window opened with focus on the dialog itself, so after "Create indicator" (or the palette's
  // "Describe an indicator") a member still had to click the box before typing. After the sheet's own
  // focus handling has run (a tick later), and never over something the member is already typing in.
  // ⛔ NOT ON A TOUCH SCREEN: a keyboard that opens by itself covers the four doors under the box.
  const inputRef = useRef(null)
  useEffect(() => {
    if (!startWell) return undefined
    const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(pointer: coarse)').matches
    if (coarse) return undefined
    const t = setTimeout(() => {
      const el = inputRef.current
      const at = typeof document !== 'undefined' ? document.activeElement : null
      const typing = at && at !== el && (at.tagName === 'INPUT' || at.tagName === 'TEXTAREA' || at.isContentEditable)
      if (el && !el.disabled && !typing) el.focus()
    }, 0)
    return () => clearTimeout(t)
  }, [startWell])
  const [initial] = useState(() => readSession(sessionKey))
  /** The key this conversation is kept under. A NEW definition's conversation
   *  moves to its `edit:<id>` key once saved, so "New formula" later starts clean
   *  and editing that definition later continues it. */
  const [activeKey, setActiveKey] = useState(sessionKey)
  const [state, setState] = useState(() => (initial && initial.state) || newAuthoringState())
  const stateRef = useRef(state)
  const commit = useCallback((next) => { stateRef.current = next; setState(next) }, [])
  const [savedVersion, setSavedVersion] = useState(() => (initial ? initial.savedVersion : null))
  const [transcript, setTranscript] = useState(() => (initial && initial.transcript) || [])
  const [message, setMessage] = useState(() => (prefill && typeof prefill.text === 'string' ? prefill.text : ''))
  // ⭐ UCT SIGNATURE R2 — a new prefill (each opening hands a fresh object) replaces what is in the
  // box. It is only TYPED: no request is made until the member presses Send.
  useEffect(() => { if (prefill && typeof prefill.text === 'string') setMessage(prefill.text) }, [prefill])
  // ⭐⭐ G1 — a picture of a chart for the next turn (`picturePick.js`), or null; the ref is what `send` reads
  const [picture, setPictureState] = useState(null)
  const pictureRef = useRef(null)
  const setPicture = useCallback((p) => { pictureRef.current = p; setPictureState(p) }, [])
  const fileRef = useRef(null)
  const [pictureNote, setPictureNote] = useState('')
  const pick = useCallback(async (e) => {
    const file = e && e.target && e.target.files ? e.target.files[0] : null
    if (e && e.target) e.target.value = ''
    if (!file) return
    const got = await readPicture(file)
    setPicture(got)
    setPictureNote(got ? '' : 'That file could not be read as a picture.')
  }, [setPicture])
  // ⭐⭐ G3 — a spoken request is TYPED into the box, never sent: the member reads it, changes it, presses Send
  const heard = useCallback((spoken) => {
    const said = String(spoken || '').trim()
    if (!said) return
    setMessage((m) => (m && m.trim() ? `${m.trimEnd()} ${said}` : said))
    if (inputRef.current) inputRef.current.focus()
  }, [])
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [acked, setAcked] = useState(false)
  /** The last refused envelope, for the explicit "apply just the valid part". */
  const [partial, setPartial] = useState(null)
  /** ⭐⭐ H5 — a change held back because it breaks a marked bar: `{apply}`, or null. Nothing is applied
   *  while it is set; "Apply anyway" is the member's explicit act, "Keep it as it was" changes nothing. */
  const [markHold, setMarkHold] = useState(null)
  const barsRef = useRef(bars)
  useEffect(() => { barsRef.current = bars }, [bars])
  /** The stored document this session last opened or saved — the `prior` the
   *  preview's semantics rule reads, exactly as the sheet's preview does. */
  const storedRef = useRef(null)
  // ⭐ A SCRIPT ANSWER, HERE TOO (2026-11-19). This box sits beside the script editor: a script the
  // assistant writes is checked by this window's engine (the dock's own check and repair loop,
  // `scriptAnswer.settleScript`), shown with the engine's verdict, and opened IN the script editor
  // (`onOpenScript`, the host's). ⛔ It tells the door it accepts a script ONLY where it can open one:
  // the start view of a NEW indicator, with a host that handed it the opener. The editor's Ask tab
  // changes an indicator that exists; a script would replace it, so it stays on the formula turn.
  const opensScripts = typeof onOpenScript === 'function' && ((startWell && !editing) || !!scriptCarrierBlock(workingScript))
  const gateCtx = useMemo(() => (opensScripts ? { tf, symbol: sym, showsScripts: true } : { tf, symbol: sym }),
    [tf, sym, opensScripts])
  /** The chart's bars and compute context, as they are when a script is checked (`runsHere.js`). */
  const chartRef = useRef(engineChart)
  useEffect(() => { chartRef.current = engineChart }, [engineChart])
  const say = useCallback((entry) => setTranscript((t) => [...t, { id: t.length, ...entry }]), [])

  // ⭐⭐ H5 — THE MEMBER'S MARKS ARE RE-RUN ON EVERY CHANGE, BEFORE IT IS APPLIED. `applyTurn` and
  // `settingTurn` are pure, so the change's own working definition is checked against the one on screen;
  // a mark it BREAKS (failing after, not before) holds the change with the bar, what was expected, what
  // the change gives and the condition's parts named. ⛔ Never fixed for them, never held without words.
  useMarkCompute(marksOf(state.working).length > 0)
  const heldForMarks = useCallback((cur, nextWorking, apply) => {
    const marks = marksOf(cur.working).length ? marksOf(cur.working) : marksOf(nextWorking)
    if (!marks.length) return false
    const compute = markComputeNow()
    if (!compute) {
      say({ role: 'uct', kind: 'marks', lines: [`Your ${marks.length} marked bar${marks.length === 1 ? ' is' : 's are'} not checked on this change: the check is still loading.`] })
      return false
    }
    const chart = { bars: barsRef.current, symbol: sym, tf, compute }
    const broken = newlyFailing(checkMarks(cur.working, marks, chart), checkMarks(nextWorking, marks, chart))
    if (!broken.length) return false
    say({ role: 'uct', kind: 'marks', lines: [
      `Not applied yet: this change breaks ${broken.length === 1 ? 'one of your marked bars' : `${broken.length} of your marked bars`}.`,
      ...broken.flatMap(failureLines),
    ] })
    setMarkHold({ apply, revision: cur.revision })
    return true
  }, [say, sym, tf])

  const rb = useMemo(() => readback(state.working, state, gateCtx), [state, gateCtx])
  // ⭐ SLICE 2 — the ONE dirty authority (definition vs persisted base).
  const unsaved = isDirty(state)

  useEffect(() => {
    if (!activeKey) return
    if (!transcript.length && !state.working) return
    writeSession(activeKey, { state, transcript, savedVersion })
  }, [activeKey, state, transcript, savedVersion])
  const name = state.working && state.working.meta ? state.working.meta.name : null

  // ⭐ P3 UX — the conversation lives in this tab's memory only: a reload or a
  // closed tab would lose unsaved changes silently, so the browser asks first,
  // and the quiet reload (lib/quietReload.js) waits.
  useReloadHold(unsaved, 'an unsaved indicator')
  useEffect(() => {
    if (!unsaved || typeof window === 'undefined') return undefined
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  // A fresh ack per working definition: the member acknowledges what they see.
  useEffect(() => { setAcked(false) }, [state.working])

  /** A change the engine applied (and the marks let through, or the member applied anyway): commit and report. */
  const finishApplied = useCallback((out, extra = {}) => {
    const { result } = out
    commit(out.state)
    // ⭐ P3: a CLARIFY's reply rides beside its questions. ⛔ P3S: a CHANGE carries
    // none -- the deterministic readback of the result is the whole entry (the model
    // once claimed "Its name still says 'EMA 20'" beside a readback of EMA 50).
    const reply = typeof extra.reply === 'string' ? extra.reply.trim() : ''
    if (result.status === 'question') {
      const cards = Array.isArray(extra.cards) && extra.cards.length ? { cards: extra.cards } : {}
      say({ role: 'uct', kind: 'question', questions: out.state.questions, reply, lines: out.readback.questions, ...cards })
      return
    }
    const disclosed = (result.changes || []).map(changeLine).filter(Boolean)
    logStudioAction(out.state.lineage, 'preview', { surface: 'sheet' })
    // ⭐⭐ G5 — the door's assumptions for this change, each a one-tap change (only while this is the revision shown)
    const flips = Array.isArray(extra.flips) && extra.flips.length ? { flips: extra.flips, revision: out.state.revision } : {}
    say({ role: 'uct', kind: extra.kind || 'readback', updated: true, lines: ['Updated preview.', ...disclosed, ...out.readback.lines], ...flips })
  }, [commit, say])

  /** Run one envelope through the engine and report. */
  const applyEnvelope = useCallback((envelope, extra = {}) => {
    const cur = stateRef.current
    const out = applyTurn(cur, envelope, { gateCtx, ...(typeof extra.words === 'string' ? { doorWords: extra.words } : {}) })
    const { result } = out
    if (result.status === 'refused') {
      const ops = Array.isArray(envelope && envelope.ops) ? envelope.ops : []
      const alone = Array.isArray(result.wouldApplyAlone) ? result.wouldApplyAlone : []
      say({
        role: 'uct', kind: 'refusal',
        lines: [
          'Nothing was changed.',
          ...result.errors.map((e) => errorLine(e, ops, cur.working)),
          // ⭐ the engine's own advisory: which ops fail even on their own
          ...(alone.length && alone.length < ops.length
            ? [`Cannot apply: ${ops.map((op, i) => (alone.includes(i) ? null : `change ${i + 1} (${opWords(op)})`)).filter(Boolean).join(', ')}.`]
            : []),
        ],
        errors: result.errors,
      })
      setPartial(alone.length > 0 && alone.length < ops.length
        ? { envelope, alone, baseRevision: cur.revision }
        : null)
      return
    }
    setPartial(null)
    if (result.status !== 'question' && heldForMarks(cur, out.state.working, () => finishApplied(out, extra))) return
    finishApplied(out, extra)
  }, [gateCtx, say, heldForMarks, finishApplied])

  /** The envelope as this sheet applies it: the turn that CREATES the indicator keeps the
   *  assistant's name when the derived one is unreadable. */
  const offeredEnvelope = useCallback((turn, words) => (
    turn.outcome === OUTCOMES.CHANGE && !stateRef.current.working
      ? nameFromAssistant(stateRef.current, turn.envelope, words, gateCtx, keepAssistantName, keepAssistantLabel)
      : turn.envelope
  ), [gateCtx])

  const send = useCallback(async (text) => {
    const words = String(text || '').trim()
    if (!words || busy) return
    const before = stateRef.current
    // ⭐ P3: the assistant's own replies (answer AND change) ride along as context.
    const snippets = transcriptSnippets(transcript)
    const earlier = earlierAsks(transcript)        // (2027-01-02) what they asked before those turns
    // ⭐⭐ G1 — the picture rides with THIS turn (and its one repair) only, then the box is clear of it
    const picked = pictureRef.current
    const withPicture = picked ? { image: picked } : {}
    say({ role: 'member', text: words, ...(picked ? { picture: picked.name } : {}) })
    if (typeof onAsk === 'function') onAsk(words)
    setMessage('')
    setPicture(null)
    // ⭐ SLICE 2 PRE-FLIGHT — an explicit other-symbol / timeframe request: no call.
    const caught = preflight(words, { sym, tf })
    if (caught) {
      say({ role: 'uct', kind: 'unsupported', preflight: true, gate: caught.gate, lines: [caught.reason, 'Nothing was changed.'] })
      setPartial(null)
      return
    }
    // ⭐ (2026-12-06, diag fc76b4b class U) a typed "undo" restores the previous build here, never asks the writer
    // ⭐⭐ (2026-12-22, rig idea M009) ...and the formula a script took the place of (`benchAfterScript` below), as the dock does
    const typedUndo = originalBehind(before, transcript) && isUndoAsk(words)
      ? (({ state: s, entry }) => ({ state: s, entries: [entry] }))(undoTurn(before, gateCtx))
      : typedUndoTurn(before, words, gateCtx)
    if (typedUndo) {
      if (typedUndo.state) commit(typedUndo.state)
      setPartial(null)
      for (const e of typedUndo.entries) say(e)
      return
    }
    // ⭐⭐ VISUAL STEP 6: a plain-words look ("make it neon") is the `set_style_preset` op here, never a model call
    const look = presetTurn(before, words, gateCtx)
    if (look) {
      if (look.state) commit(look.state)
      setPartial(null)
      for (const e of look.entries) say(e)
      return
    }
    setBusy(true)
    setMarkHold(null)
    try {
      // ⭐⭐ H5 — the check is loaded before the turn lands, so the turn's marks are never "still loading"
      if (marksOf(before.working).length) await loadMarkCompute().catch(() => LOAD_FAILED)
      // ⭐⭐ (2026-12-02) the editor's script rides with the turn and its repairs while no formula is on the bench
      // ⭐ (2026-12-06, diag fc76b4b class V) ...and a companion split off beside the bench rides with it too
      // ⭐⭐ (2026-12-22, rig idea M009) ...and a script that took the formula's place goes with every later turn, so a
      // follow-up changes THAT script (the door's `replaces_bench` lane), never writes the formula again from nothing
      const tookPlace = opensScripts && originalBehind(before, transcript) ? currentScriptOf(transcript) : null
      const carried = tookPlace && scriptCarrierBlock(tookPlace) ? { script: tookPlace }
        : (!before.working || (workingScript && workingScript.companion)) && opensScripts
          && scriptCarrierBlock(workingScript) ? { script: workingScript } : {}
      if (carried.script) carried.script = withEarlier(carried.script, transcript, words)   // (2026-12-30) what it was, when some of it is asked back
      let res = await converse({ message: words, state: before, gateCtx, snippets, earlier, ...withPicture, ...carried })
      let turn = classifyTurn(res)
      // ⭐ THE ANSWER IS A SCRIPT: this window's own engine judges it. While it does not run fully the
      // engine's refusal goes back for a repair, a bounded number of times; the entry leads with the
      // ENGINE's verdict, whatever it is. The working indicator is not touched: the script is opened
      // in the script editor, never applied as a patch. (Asked for only when `opensScripts`.)
      // ⭐⭐ THE SCRIPT LANE (2026-11-29): a JavaScript indicator, run here in the sandbox on this chart, repaired with
      // the sandbox's own error, and offered to the member to add (`jsScriptAnswer.settleJs`)
      if (res && res.turn === 'js' && res.script && typeof res.script.source === 'string' && opensScripts) {
        const settled = await settleJs(res,
          (refusal) => converse({ message: words, state: before, gateCtx, snippets, earlier, ...carried, scriptRefusal: refusal }),
          { chart: chartRef.current || null, cancelled: () => !openRef.current })
        if (!openRef.current) return
        // ⭐⭐ (2026-12-22, rig idea M009) THE BENCH WRITTEN AGAIN AS A SCRIPT TAKES THE FORMULA'S PLACE HERE TOO, by the
        // dock's own rule (`authoringSession.benchAfterScript`: a `replaces_bench` script that ran, over the bench asked
        // about). ⚰️ This box drew the formula and offered the script to add beside it, under a line saying it takes its place.
        const taken = benchAfterScript(before, stateRef.current, settled)
        if (taken) commit(taken)
        say(settled.entry)
        setPartial(null)
        return
      }
      if (turn.outcome === OUTCOMES.ANSWER && res && res.script && opensScripts) {
        const settled = await settleScript(res,
          (refusal) => converse({ message: words, state: before, gateCtx, snippets, earlier, ...carried, scriptRefusal: refusal }),
          { check: (pine, script, { cancelled } = {}) => checkScript(pine, { chart: chartRef.current || null, admission: script && script.admission, cancelled }),
            // (the sheet closed mid-answer: no more waiting, no more repair calls)
            cancelled: () => !openRef.current })
        if (!openRef.current) return
        say(settled.entry)
        setPartial(null)
        return
      }
      // ⭐ 2026-11-18 — ONE REPAIR, WITH THIS ENGINE'S OWN WORDS, HERE TOO. The dock has sent its
      // engine's refusal back to the door for one repair since 2026-11-17 (`authoringSession.
      // modelTurn`). This sheet did not: it applied the door's patch itself, so a change the door
      // accepted and this engine refused went straight to "Nothing was changed". Measured live
      // (the overnight re-checks): a squeeze with dots on zero was built by the assistant and
      // refused here ("dots is a yes/no ..."), with no second try. Same rule as the dock: once per
      // request; the patch is tried against the state WITHOUT writing it (`applyTurn` is pure);
      // whatever the repair turn says is what the member reads, except the door's own refusal of
      // it (an allowance, the network), which says nothing about the request.
      if (turn.outcome === OUTCOMES.CHANGE && turn.envelope) {
        const dry = applyTurn(stateRef.current, offeredEnvelope(turn, words), { gateCtx })
        const errors = dry.result && dry.result.status === 'refused' ? (dry.result.errors || []) : []
        if (errors.length) {
          const again = await converse({ message: words, state: before, gateCtx, snippets, earlier, ...withPicture,
            browserRefusal: { envelope: turn.envelope, errors: errors.map((e) => memberError(e).detail) } })
          const second = classifyTurn(again)
          if (second.outcome !== OUTCOMES.REFUSED) { res = again; turn = second }
        }
      }
      const gaps = [
        ...distinctNotUnderstood(res).map((n) => `Not understood: "${n.clause || n.text || ''}" — ${n.reason || ''}`),
        ...((res && res.unavailable) || []).map((n) => `Not available: ${n.column || n.name || ''} — ${n.reason || ''}`),
        // ⭐⭐ H3 — data a formula cannot read, named by the door, with the public series UCT already reads and the
        // data request it filed (`definition_conversation.with_data_gap`)
        ...dataGapLines(res),
      ]
      if (turn.outcome === OUTCOMES.ANSWER) {
        say({ role: 'uct', kind: 'answer', reply: turn.reply, lines: [turn.reply, ...gaps] })
        return
      }
      if (turn.outcome === OUTCOMES.UNSUPPORTED || turn.outcome === OUTCOMES.REFUSED) {
        const failure = clientFailureOf(turn.gate)
        if (failure) logStudioAction(stateRef.current.lineage, 'turn_failed', { surface: 'sheet', failure })
        say({ role: 'uct', kind: turn.outcome === OUTCOMES.UNSUPPORTED ? 'unsupported' : 'refusal',
          lines: ['Nothing was changed.', turn.reply || memberRefusal(turn.gate, turn.reason), ...gaps], gate: turn.gate || null })
        setPartial(null)
        return
      }
      if (gaps.length) say({ role: 'uct', kind: 'gaps', lines: gaps })
      // ⭐ LEARNING LOOP P2 — a change the member made twice is now their preference: said once, here
      const learned = learnedLines(res)
      if (learned.length) say({ role: 'uct', kind: 'learned', lines: learned })
      // ⭐ 2026-11-17 — THE ASSISTANT'S NAME, HERE TOO. The turn that CREATES the indicator keeps the
      // assistant's name when the derived one is unreadable (`readableName.js`, the dock's rule): a
      // member read "EMA 10 · EMA 21 +2" on the chart for "EMA 10/21 Trend". The host shows it in its
      // name field, where the member can change it before saving.
      applyEnvelope(offeredEnvelope(turn, words), turn.outcome === OUTCOMES.CHANGE
        ? { updated: true, flips: (res && res.flips) || null, words }
        : { reply: turn.reply, cards: (res && res.choice_cards) || null, words })
    } finally {
      setBusy(false)
    }
  }, [busy, transcript, converse, gateCtx, sym, tf, say, applyEnvelope, offeredEnvelope, opensScripts, setPicture, workingScript, onAsk, commit])

  const applyValidPart = useCallback(() => {
    if (!partial) return
    const cur = stateRef.current
    if (cur.revision !== partial.baseRevision) { setPartial(null); return }
    const ops = partial.alone.map((i) => partial.envelope.ops[i])
    say({ role: 'member', text: `Apply just the valid part (${ops.length} of ${partial.envelope.ops.length} changes).` })
    setPartial(null)
    applyEnvelope({
      contract: PATCH_CONTRACT, baseRevision: cur.revision, ops,
      assumptions: Array.isArray(partial.envelope.assumptions) ? partial.envelope.assumptions : [],
    })
  }, [partial, say, applyEnvelope])

  // ⭐⭐ G5 — A PRESSED ASSUMPTION RE-ISSUES ITS TURN, AND ASKS ONLY WHEN THE TWO READINGS DRAW DIFFERENTLY.
  // The turn is re-sent against the indicator as it was BEFORE that turn (`undo` is pure: nothing is committed),
  // the answer is tried by this engine without being written (`applyTurn` is pure), and both readings are computed
  // on this chart's bars by the headless engine. The same drawing: nothing to choose, nothing changed. Different:
  // both pictures, and only the member's pick applies anything. ⛔ Never applied by the press itself.
  const [flipPick, setFlipPick] = useState(null)
  const flipTo = useCallback(async (entry, flip, choice) => {
    if (busy || saving) return
    const cur = stateRef.current
    if (!entry || cur.revision !== entry.revision || !cur.history.length) {
      say({ role: 'uct', kind: 'flip', lines: ['That was for an earlier version; nothing was changed.'] })
      return
    }
    const base = undo(cur)
    say({ role: 'member', text: `${flip.about}: ${choice.label}` })
    setFlipPick(null)
    setPartial(null)
    setBusy(true)
    try {
      const res = await converse({ message: choice.message, state: base, gateCtx, snippets: transcriptSnippets(transcript), earlier: earlierAsks(transcript),
        ...(choice.readings ? { readings: choice.readings } : {}) })
      const turn = classifyTurn(res)
      if (turn.outcome !== OUTCOMES.CHANGE || !turn.envelope) {
        say({ role: 'uct', kind: 'refusal', lines: ['Nothing was changed.', turn.reply || memberRefusal(turn.gate, turn.reason)] })
        return
      }
      // (a turn that CREATES the indicator keeps the assistant's name where the derived one is unreadable, as `send` does)
      const envelope = !base.working
        ? nameFromAssistant(base, turn.envelope, choice.message, gateCtx, keepAssistantName, keepAssistantLabel)
        : turn.envelope
      const dry = applyTurn(base, envelope, { gateCtx })
      if (!dry.result || dry.result.status !== 'applied') {
        const ops = Array.isArray(envelope.ops) ? envelope.ops : []
        say({ role: 'uct', kind: 'refusal', errors: (dry.result && dry.result.errors) || [],
          lines: ['Nothing was changed.', ...((dry.result && dry.result.errors) || []).map((e) => errorLine(e, ops, base.working))] })
        return
      }
      const compute = await loadMarkCompute().catch(() => LOAD_FAILED)
      if (stateRef.current !== cur) {
        say({ role: 'uct', kind: 'flip', lines: ['That was for an earlier version; nothing was changed.'] })
        return
      }
      const cmp = compareReadings(compute, cur.working, dry.state.working, { bars: barsRef.current, tf, symbol: sym })
      if (cmp.status === 'same') {
        say({ role: 'uct', kind: 'flip', lines: ['Both readings draw the same on this chart, so there is nothing to choose. Nothing was changed.'] })
        return
      }
      setFlipPick({ from: cur, out: dry, label: choice.label, cmp, flips: (res && res.flips) || null })
      say({ role: 'uct', kind: 'flip', lines: [cmp.status === 'differ'
        ? 'The two readings draw differently on this chart. Pick one; nothing changes until you do.'
        : `Pick one; nothing changes until you do. No pictures here: ${cmp.reason}.`] })
    } finally {
      setBusy(false)
    }
  }, [busy, saving, say, converse, gateCtx, transcript, sym, tf])
  const keepAsBuilt = useCallback(() => {
    setFlipPick(null)
    say({ role: 'uct', kind: 'flip', lines: ['Kept as built. Nothing was changed.'] })
  }, [say])
  const useFlipped = useCallback(() => {
    const pick = flipPick
    setFlipPick(null)
    if (!pick) return
    if (stateRef.current !== pick.from) {
      say({ role: 'uct', kind: 'flip', lines: ['That was for an earlier version; nothing was changed.'] })
      return
    }
    say({ role: 'member', text: pick.label })
    const apply = () => finishApplied(pick.out, { updated: true, flips: pick.flips })
    if (heldForMarks(pick.from, pick.out.state.working, apply)) return
    apply()
  }, [flipPick, say, heldForMarks, finishApplied])

  const undoLast = useCallback(() => {
    const cur = stateRef.current
    if (!cur.history.length) return
    // (2026-12-22) the dock's own Undo turn: the same sentences, and the formula a script took the place of said as what it is
    const out = undoTurn(cur, gateCtx)
    commit(out.state)
    setPartial(null)
    say(out.entry)
  }, [commit, say, gateCtx])

  // ⭐ SETTINGS (2026-11-17) — the tunable numbers of the indicator this conversation built, derived
  // from its own formula and stored nowhere (`authoring/derivedSettings.js`). One number set from
  // its field is the ordinary slot edit: no request to the assistant, one Undo step.
  const numberSettings = useMemo(() => settingsOf(state.working), [state.working])
  const setNumber = useCallback((setting, value) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false }
    const out = settingTurn(cur, setting, value, { gateCtx })
    if (!out.ok) return out
    const apply = () => {
      commit(out.state)
      setPartial(null)
      setAcked(false)
      for (const e of out.entries) say(e)
    }
    if (heldForMarks(cur, out.state.working, apply)) {
      return { ok: false, message: 'Not applied yet: it breaks a marked bar (named in the conversation).' }
    }
    apply()
    return out
  }, [busy, saving, commit, say, gateCtx, heldForMarks])

  const applyHeld = useCallback(() => {
    const hold = markHold
    setMarkHold(null)
    if (!hold) return
    if (stateRef.current.revision !== hold.revision) {
      say({ role: 'uct', kind: 'marks', lines: ['That change was for an earlier version; nothing was applied.'] })
      return
    }
    say({ role: 'member', text: 'Apply it anyway.' })
    hold.apply()
  }, [markHold, say])
  const dropHeld = useCallback(() => {
    setMarkHold(null)
    say({ role: 'uct', kind: 'marks', lines: ['Nothing was changed.'] })
  }, [say])

  const openEditing = useCallback(() => {
    if (!editing || !editing.prior) return
    const next = openAuthoringState(editing.prior, { defId: editing.defId, version: editing.version })
    storedRef.current = editing.prior
    commit(next)
    setSavedVersion(editing.version)
    setPartial(null)
    say({ role: 'uct', kind: 'opened', lines: [`Opened “${(editing.prior.meta && editing.prior.meta.name) || editing.defId}” (saved version ${editing.version}).`, ...readback(next.working, next, gateCtx).lines] })
  }, [editing, commit, say, gateCtx])

  const save = useCallback(async (hostName) => {
    let cur = stateRef.current
    if (!cur.working || saving) return
    setSaving(true)
    try {
      // ⭐ 2026-11-17 — THE NAME IN THE HOST'S FIELD IS THE NAME SAVED. It was ignored: a member who
      // typed a name into the window and saved from the conversation got the derived one. A string
      // only (a click event is not a name); an unchanged or empty field changes nothing.
      const wanted = typeof hostName === 'string' ? hostName.replace(/\s+/g, ' ').trim() : ''
      const has = (cur.working.meta && cur.working.meta.name) || ''
      if (wanted && wanted !== has) {
        const renamed = applyTurn(cur, renamePatch(cur, wanted), { gateCtx })
        if (renamed.result.status === 'applied') { commit(renamed.state); cur = renamed.state }
      }
      const stored = await storeConversation(cur, { previewAcked: acked })
      if (!stored.ok) {
        logStudioAction(cur.lineage, 'save_failed', { surface: 'sheet' })
        const m = memberSaveError(stored)
        say({ role: 'uct', kind: 'refusal', lines: ['Not saved.', m.text], errors: [{ code: m.code, message: m.detail }] })
        return
      }
      logStudioAction(cur.lineage, 'saved', { surface: 'sheet', created: !!stored.created,
        origin: cur.defId ? undefined : 'native', kinds: definitionKinds(stored.storedDoc, stored.requests) })
      const attached = attachConversation({ storedDoc: stored.storedDoc, created: stored.created, requests: stored.requests, settings })
      if (settings && onChange && attached.settings !== settings) onChange(attached.settings)
      const alerts = await armConversationAlerts({ storedDoc: stored.storedDoc, requests: stored.requests, sym, tf, instanceId: attached.instanceId })
      // ⭐ THE STORE'S ROW IS NOW THE AUTHORITY: reopen from it, same lineage.
      const next = openAuthoringState(stored.storedDoc, {
        defId: stored.storedDoc.id, version: stored.storedDoc.version, lineage: cur.lineage,
      })
      storedRef.current = stored.storedDoc
      commit(next)
      setSavedVersion(stored.storedDoc.version)
      setPartial(null)
      // ⭐ SLICE 2 — a NEW definition is now stored: its conversation continues
      // under that definition's own context; the new-formula context is free.
      if (activeKey && activeKey !== editKey(stored.storedDoc.id)) {
        clearSession(activeKey)
        setActiveKey(editKey(stored.storedDoc.id))
      }
      // tell the host sheet — its own form may now be an older version of this row
      if (typeof onSaved === 'function') onSaved(stored.storedDoc.id, stored.storedDoc.version)
      say({
        role: 'uct', kind: 'saved',
        lines: [`Saved — version ${stored.storedDoc.version}.`, ...[...attached.outcomes, ...alerts].map((o) => o.text)],
        outcomes: [...attached.outcomes, ...alerts],
      })
    } finally {
      setSaving(false)
    }
  }, [saving, acked, settings, onChange, sym, tf, commit, say, onSaved, activeKey])

  /** The preview draws the WHOLE working definition (every output, its
   *  presentation and placement) under its own transient id. */
  // ⭐⭐ (2026-12-22, rig idea M009) ...and while a script stands in the formula's place (`originalBehind`), that script: the
  // newest one that ran, under the same id, so the preview never draws the formula beside it
  const standInEntry = useMemo(() => (originalBehind(state, transcript)
    ? [...transcript].reverse().find((t) => t && t.kind === 'script-js' && t.jsScript && t.jsScript.runs && t.jsScript.definition) || null
    : null), [state, transcript])
  const previewDefinition = useMemo(() => {
    if (!state.working) return standInEntry ? { ...standInEntry.jsScript.definition, id: CONVERSE_PREVIEW_DEF_ID } : null
    return stampSemantics({ ...state.working, id: CONVERSE_PREVIEW_DEF_ID }, { prior: storedRef.current })
  }, [state.working, standInEntry])

  const lastQuestions = transcript.length && transcript[transcript.length - 1].kind === 'question'
    ? transcript[transcript.length - 1].questions : null
  // ⭐ 2026-12-07 — the door's own question comes with a short preview of each choice: shown as cards
  const lastCards = lastQuestions ? choiceCards(transcript[transcript.length - 1].cards) : []
  const canUndo = state.history.length > 0 && !busy && !saving
  const needsAck = rb.needsAck || []
  const canSave = !!state.working && unsaved && !busy && !saving && !disabled && (!needsAck.length || acked)
  // ⭐ P3 UX — the engine's own first-turn guards, run BEFORE the member types:
  // a definition the conversation cannot edit is said so up front.
  const editability = useMemo(() => (editing && editing.prior ? conversationEditability(editing.prior) : null), [editing])
  const notEditable = !!(editability && !editability.editable && state.defId !== editing.defId)
  // ⛔ (review of #3762, M3) never for a saved SCRIPT: "Continue" would put it on this formula bench, and "Save changes"
  // would write a formula over the script. The Ask tab changes the script itself (`workingScript`).
  const offerOpen = editing && editing.prior && state.defId !== editing.defId && !notEditable && !(editability && editability.script)
  const saveLabel = state.defId ? 'Save changes' : 'Save and add to chart'
  /** What the conversation's indicator is called now (the host shows it in its name field). */
  const workingName = (state.working && state.working.meta && typeof state.working.meta.name === 'string') ? state.working.meta.name : ''

  // ⭐ SLICE 2 — HOSTED: the sheet footer is the ONE primary save. It shows this
  // conversation's commit while the conversation has unsaved changes.
  const hosted = typeof onCommitState === 'function'
  useLayoutEffect(() => { if (commitRef) commitRef.current = { save, setNumber } })
  useEffect(() => {
    // `numbers`: the indicator's own settings, so the host's Inputs tab counts and shows them
    if (hosted) onCommitState({ dirty: unsaved, canSave, saving, label: saveLabel, name: workingName, numbers: numberSettings })
  }, [hosted, onCommitState, unsaved, canSave, saving, saveLabel, workingName, numberSettings])
  useEffect(() => () => { if (hosted) onCommitState(null) }, [hosted, onCommitState])

  return (
    <section style={S.box} aria-label="Build it by conversation" data-guide="builder.conversation" data-testid="converse">
      <div style={startWell && !state.working ? { ...S.identity, display: 'none' } : S.identity} data-testid="converse-identity" hidden={startWell && !state.working}
        data-def-id={state.defId || ''} data-lineage={state.lineage} data-revision={state.revision}
        data-saved={unsaved ? 'unsaved' : (state.defId ? 'saved' : 'none')}>
        <strong>{name || 'No indicator yet'}</strong>
        {state.defId && savedVersion !== null && <span style={S.muted}>saved version {savedVersion}</span>}
        {state.working && <span style={S.muted}>{unsaved ? 'Unsaved changes' : 'Saved'}</span>}
      </div>

      {notEditable && (
        <div style={S.muted} role="note" data-testid="converse-not-editable" data-code={editability.code}>
          {withoutGuardIds(editability.text)} Anything you describe here starts a new indicator.
        </div>
      )}

      {offerOpen && (
        <button type="button" style={S.button} data-testid="converse-open-editing" onClick={openEditing} disabled={busy || saving}>
          Continue “{(editing.prior.meta && editing.prior.meta.name) || editing.defId}” in this conversation
        </button>
      )}

      <ol style={S.transcript} data-testid="converse-transcript" aria-live="polite">
        {transcript.map((t) => (
          <li key={t.id} data-role={t.role} data-kind={t.kind || 'member'}
            style={t.role === 'member' ? S.member : (t.kind === 'refusal' ? S.refusal : S.uct)}>
            {t.role === 'member' ? (
              <>
                {t.text}
                {t.picture ? <span style={{ ...S.muted, display: 'block' }} data-testid="converse-member-picture">Picture attached: {t.picture}</span> : null}
              </>
            ) : (
              <>
                <ul style={S.list}>{(t.lines || []).map((l, i) => <li key={i} style={t.kind === 'marks' ? { whiteSpace: 'pre-wrap' } : undefined}>{l}</li>)}</ul>
                {t.reply && t.kind !== 'answer' && (
                  <p style={S.assistantReply} data-testid="converse-assistant-reply">UCT Agent: {t.reply}</p>
                )}
                {/* ⭐⭐ G5 — what was assumed for this change, each one tap from its other reading */}
                {Array.isArray(t.flips) && t.flips.length > 0 && t.revision === state.revision && !(flipPick && flipPick.from === state) && (
                  <div style={S.flips} data-testid="converse-flips">
                    <span style={S.muted}>Assumed for you. Tap to change one:</span>
                    {t.flips.map((f) => (
                      <div key={f.id} style={S.row} data-flip={f.id}>
                        <span style={S.muted}>{f.about}</span>
                        {f.choices.map((c, i) => (
                          <button key={i} type="button" style={dim(S.button, busy || saving)} data-testid="converse-flip"
                            disabled={busy || saving} onClick={() => flipTo(t, f, c)}>{c.label}</button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
                {/* ⭐ A SCRIPT ANSWER: the lines above are the ENGINE's verdict. The script opens in the
                    script editor, where it is checked again, previewed and saved like any pasted script. */}
                {t.jsScript && (
                  <div style={S.script} data-testid="converse-js" data-runs={t.jsScript.runs ? 'true' : 'false'}>
                    {t.said ? <p style={S.assistantReply} data-testid="converse-js-said">UCT Agent: {t.said}</p> : null}
                    {t === standInEntry && <p style={S.muted} data-testid="converse-js-took-place">{TOOK_PLACE_NOTE}</p>}
                    {t.jsScript.runs && typeof onAttachScript === 'function' && (
                      <button type="button" style={S.button} data-testid="converse-js-add" disabled={busy || saving}
                        onClick={async () => {
                          const r = await onAttachScript(t.jsScript.definition)
                          say(r && r.ok === false
                            ? { role: 'uct', kind: 'refusal', lines: ['Not added.', r.error || 'The chart refused it.'] }
                            : { role: 'uct', kind: 'answer', lines: ['Added to the chart and saved to your indicators.'] })
                        }}>
                        Add to chart
                      </button>
                    )}
                    {t === standInEntry && (
                      <button type="button" style={dim(S.button, !canUndo)} data-testid="converse-keep-original"
                        disabled={!canUndo} onClick={undoLast}>
                        Keep the original
                      </button>
                    )}
                    <details style={S.muted} data-testid="converse-js-text">
                      <summary>The JavaScript the assistant wrote</summary>
                      <pre style={S.pre}>{t.jsScript.source}</pre>
                    </details>
                  </div>
                )}
                {t.script && typeof t.script.pine === 'string' && (
                  <div style={S.script} data-testid="converse-script" data-runs={t.script.runs ? 'true' : 'false'}>
                    {t.said ? <p style={S.assistantReply} data-testid="converse-script-said">UCT Agent: {t.said}</p> : null}
                    {typeof onOpenScript === 'function' && (
                      <button type="button" style={S.button} data-testid="converse-open-script" disabled={busy || saving}
                        onClick={() => onOpenScript({ pine: t.script.pine, name: t.script.name })}>
                        {scriptNeedsFixing(t.script) ? 'Open this script in the editor to fix it' : 'Open this script in the editor'}
                      </button>
                    )}
                    {/* (2026-12-06, Deepvue h2h round 2 item 1) the chart check's verdict, said, and a one-click fix turn */}
                    <p style={S.muted} data-testid="converse-script-check">{scriptCheckLine(t.script)}</p>
                    {scriptNeedsFixing(t.script) && (
                      <button type="button" style={S.button} data-testid="converse-fix-script" disabled={busy || saving}
                        onClick={() => send(fixRequest(t.script))}>
                        Ask the assistant to fix it
                      </button>
                    )}
                    <details style={S.muted} data-testid="converse-script-text">
                      <summary>The script the assistant wrote</summary>
                      <pre style={S.pre}>{t.script.pine}</pre>
                    </details>
                  </div>
                )}
              </>
            )}
            {t.role !== 'member' && Array.isArray(t.errors) && t.errors.length > 0 && (
              <details style={S.muted} data-testid="converse-error-detail">
                <summary>Details for support</summary>
                {t.errors.map((e, i) => <div key={i}>{memberError(e).detail}</div>)}
              </details>
            )}
          </li>
        ))}
      </ol>

      {lastCards.length > 0 && (
        <div style={S.row} data-testid="converse-choice-cards">
          {lastCards.map((c) => (
            <button key={c.label} type="button" style={S.card} disabled={busy} onClick={() => send(c.label)}
              data-testid="converse-choice-card">
              <strong>{c.label}</strong>
              {c.preview && <span style={S.cardPreview}>{c.preview}</span>}
            </button>
          ))}
        </div>
      )}

      {!lastCards.length && lastQuestions && lastQuestions.some((q) => Array.isArray(q.choices) && q.choices.length) && (
        <div style={S.row} data-testid="converse-choices">
          {lastQuestions.flatMap((q) => (q.choices || []).map((c) => (
            <button key={`${q.id}:${c}`} type="button" style={S.choice} disabled={busy} onClick={() => send(c)}>{c}</button>
          )))}
        </div>
      )}

      {flipPick && flipPick.from === state && (
        <div style={S.flips} role="group" aria-label="Pick a reading" data-testid="converse-flip-pick" data-status={flipPick.cmp.status}>
          {flipPick.cmp.status === 'differ' && (
            <div style={S.row}>
              <FlipPicture caption="As built" outputs={flipPick.cmp.a} testId="converse-flip-picture-built" />
              <FlipPicture caption={flipPick.label} outputs={flipPick.cmp.b} testId="converse-flip-picture-other" />
            </div>
          )}
          <details style={S.muted} data-testid="converse-flip-words">
            <summary>What the other reading builds</summary>
            <ul style={S.list}>{readback(flipPick.out.state.working, flipPick.out.state, gateCtx).lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          </details>
          <div style={S.row}>
            <button type="button" style={S.button} data-testid="converse-flip-keep" onClick={keepAsBuilt}>Keep as built</button>
            <button type="button" style={S.button} data-testid="converse-flip-use" onClick={useFlipped}>{flipPick.label}</button>
          </div>
        </div>
      )}

      {markHold && (
        <div style={S.row} role="alertdialog" data-testid="converse-marks-hold">
          <button type="button" style={S.button} data-testid="converse-marks-keep" onClick={dropHeld}>Keep it as it was</button>
          <button type="button" style={S.button} data-testid="converse-marks-apply" onClick={applyHeld}>Apply anyway</button>
        </div>
      )}

      {partial && (
        <div style={S.row}>
          <button type="button" style={S.button} data-testid="converse-apply-valid" onClick={applyValidPart} disabled={busy}>
            Apply just the valid part ({partial.alone.length} of {partial.envelope.ops.length} changes)
          </button>
        </div>
      )}

      <label style={S.head} htmlFor="converse-input">{state.working ? 'Change it' : 'Describe it'}</label>
      {/* ⭐ SLICE 2 — NOT disabled while a turn runs (only Send is): a disabled
          field drops focus, and the member's next keystrokes then fall through
          to whatever is underneath (measured: the drill board's list moved).
          `send` already refuses a second turn while one is in flight. */}
      <div style={S.well}>
        <textarea id="converse-input" ref={inputRef} style={S.input} value={message} disabled={disabled} rows={2}
          placeholder={state.working ? 'e.g. make it 80 · paint the candles gold · alert me when it becomes true' : 'e.g. RSI under 30 while price is above its 200-day average'}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(message) } }} />
        <MessageLength message={message} testId="converse-length" />
        {/* ⭐⭐ G1 / G3 — a picture of a chart for this turn, and the request spoken instead of typed */}
        <div style={S.row} data-testid="converse-extras">
          <input ref={fileRef} type="file" accept={PICTURE_ACCEPT} hidden data-testid="converse-picture-input" onChange={pick} />
          <button type="button" style={dim(S.button, busy || disabled)} data-testid="converse-attach-picture"
            disabled={busy || disabled} onClick={() => fileRef.current && fileRef.current.click()}>
            {picture ? 'Change the picture' : 'Attach a chart picture'}
          </button>
          {picture && (
            <span style={S.hint} data-testid="converse-picture">
              {picture.name}
              <button type="button" style={S.button} data-testid="converse-picture-remove" onClick={() => setPicture(null)}>Remove</button>
            </span>
          )}
          {pictureNote && <span style={S.muted} role="status" data-testid="converse-picture-note">{pictureNote}</span>}
          <VoiceInputButton onTranscript={heard} disabled={busy || disabled} />
        </div>
        {picture && (
          <span style={S.muted} data-testid="converse-picture-says">
            Every number read from the picture is listed as an assumption, so you can change it.
          </span>
        )}
        <div style={S.wellRow}>
          <span style={S.hint}><span style={S.spark} aria-hidden="true">✦</span>The UCT Agent writes it — you check the plain-English read-back</span>
          <span style={S.row}>
            <button type="button" style={dim(S.button, !canUndo)} data-testid="converse-undo" data-guide="builder.undo" disabled={!canUndo} onClick={undoLast}>
              Undo last change
            </button>
            <button type="button" style={dim(S.primary, busy || !message.trim())} data-testid="converse-send"
              disabled={busy || disabled || !message.trim()} onClick={() => send(message)}>
              {busy ? 'Working…' : (state.working ? 'Send' : 'Write it')}
            </button>
          </span>
        </div>
      </div>

      {state.working && (
        <div data-testid="converse-readback" data-status={rb.status}>
          <div style={S.head}>What will run (from the definition itself)</div>
          <ul style={S.list}>{rb.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      )}

      {/* ⭐ 2026-11-18: a checked library indicator says what it is in one phrase (`readback.js`).
          Its formula in words is one tap away, here; the formula itself is in the Formula tab. */}
      {state.working && rb.outputs.some((o) => o.formulaWords) && (
        <details data-testid="converse-formula-words" style={{ fontSize: 12, color: '#a9a59b' }}>
          <summary style={{ cursor: 'pointer' }}>The full formula, in words</summary>
          <ul style={S.list}>
            {rb.outputs.filter((o) => o.formulaWords).map((o) => <li key={o.key}>{o.name}: {o.formulaWords}</li>)}
          </ul>
        </details>
      )}

      {/* ⭐ every length, level and multiple of what was built, as a field (the preview below follows) */}
      {state.working && (
        <SettingsFields settings={numberSettings} onSet={setNumber} disabled={busy || saving} label="Numbers in this indicator" />
      )}

      {(state.working || standInEntry) && (
        <PreviewPane sym={sym} tf={tf} settings={settings} definition={previewDefinition} previewId={CONVERSE_PREVIEW_DEF_ID} />
      )}

      {state.working && needsAck.length > 0 && (
        <label style={S.muted}>
          <input type="checkbox" data-testid="converse-ack" checked={acked} onChange={(e) => setAcked(e.target.checked)} />
          {/* ⭐ S6 — the measured window, the same items the readback line states */}
          {' '}{ackCheckboxText(rb.ack)}
        </label>
      )}

      {state.working && !hosted && (
        <div style={S.row}>
          <button type="button" style={dim(S.primary, !canSave)} data-testid="converse-save" disabled={!canSave} onClick={save}>
            {saving ? 'Saving…' : saveLabel}
          </button>
        </div>
      )}
    </section>
  )
}
