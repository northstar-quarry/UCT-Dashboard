// app/src/components/chart/builder/studio/useIndicatorConversation.js
//
// ─── ⭐⭐ P2 TRACK B — ONE CONVERSATION OVER ONE WORKING DEFINITION ──────────
//
// The Create Indicator experience's state machine. It owns NOTHING mathematical:
// every turn goes through Track A's seams, unchanged —
//
//   converseTurn (the ONE client call to POST /converse — returns a patch, never
//   applies it)  →  applyTurn (the deterministic engine; atomic; a refused patch
//   returns the SAME state)  →  readback (computed from the RESULTING definition,
//   never from model prose)  →  storeConversation / attachConversation /
//   armConversationAlerts (the existing save doors; there is no private AI save).
//
// ⭐⭐ SLICE 2 — A TURN IS NOT "CHANGE MY INDICATOR". The server declares what each
// turn is (`classifyTurn`): an ANSWER or an UNSUPPORTED reply is the assistant's
// words and nothing else happens; a CLARIFY records its questions; only a CHANGE
// reaches the engine. What CHANGED is still never the model's prose: the lines
// under a change are built here from the engine's result — the output sentences
// (`sentence.js`), the engine's own disclosures (`result.changes`), assumptions
// recorded against a slot. The model `note` is not read.
//
// ⭐ SLICE 2 — THE CONVERSATION OUTLIVES THE DOCK. Given a `sessionKey` (the
// toolbar's opaque create context), the state, transcript and ack are kept in
// the in-memory session store on every change and restored on the next open.
// Discard and a completed Add to Chart end the session.
//
// ⚠️ `ConverseBox` (Track A's function-first panel inside BuilderSheet) runs the
// same orchestration inline. This hook is the shape it should converge on; it is
// a new file so Track A's files stay untouched while that track is live.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readback, isDirty } from '../authoring'
import { scriptTakesBench, steppedAside } from '../authoring/authoringState'
import { converseTurn, earlierAsks, transcriptSnippets } from '../authoring/converseClient'
import { companionBesideBench, currentScriptOf, withEarlier, scriptOfEntry, NEW_INDICATOR_KIND, NEW_INDICATOR_LINE } from '../authoring/workingScript'
import { withoutOffer } from '../authoring/builtInOffer'
import { writeSession, clearSession, holdInDock, releaseDock } from '../authoring/conversationSessions'
import { logStudioAction, logReadingFlip } from '../authoring/studioTelemetry'
import { keepAssistantName, keepAssistantLabel } from '../authoring/readableName'
import { withWhatChanged, priorProgram } from './whatChanged'
import { HAND_EDIT_MEMBER_LINE, applyHandEdit, carrierOf, quickCheckJs } from '../authoring/handEdit'
import { START_CODE_MEMBER_LINE, START_CODE_SAID, START_CODE_TAKEN } from './starterScript'
import { lookInside, readNotesOf } from '../inspect/jsInspection'
import { noteGivenUp, withStillFinishing } from './stoppedTurn'
import { drawsEarly, earlyDefinition } from './earlyDraw'
import { stageWords } from './turnStages'
import { PUT_BACK_LINE, runLook, seeChart } from './chartLook'
// ⭐ M3 S1 — the turn / Undo / Save / restore steps live in `authoring/authoringSession.js`
// (moved verbatim) so the dock and UCT Agent run ONE pipeline. This hook is the React
// wrapper: it holds the state, numbers the transcript entries and keeps the session.
import {
  restoreConversation, initialConversationState, initialTranscript, hasSomethingToKeep,
  localTurn, modelTurn, undoTurn, saveConversation, noteDiscarded, previewDefinitionOf,
  historySteps, goBackToTurn, styleTurn, looksTurn, codeTurn, stackFlipOn,
} from '../authoring/authoringSession'

// Re-exported for existing importers (the functions moved with the pipeline).
export { typeWord, replyLines } from '../authoring/authoringSession'
import { settingTurn, settingsTurn, readingTurn } from '../authoring/authoringSession'
import { settingsOf } from '../authoring/derivedSettings'
import { savedVersionRows, restoreTurn } from '../authoring/restoreVersion'
import { turnStepAction } from '../authoring/turnSteps'
// ⭐⭐ H12 — branch and compare: the winner of a side-by-side comparison is kept through the same `settingTurn`.
import { keepCheck, keptLine } from '../../proof/variants'
import { fetchDefinitionHistory, saveVersionLabel } from '../../../../hooks/useUserDefinitions'
import { useReloadHold } from '../../../../lib/useReloadHold'

/**
 * @param {object} p
 * @param {string|null} p.sym / p.tf   the chart the studio was opened over
 * @param {Function} [p.converse]      injectable client (tests / harness)
 * @param {string|null} [p.sessionKey] the opaque authoring context to keep the
 *                                     conversation under while the dock is closed
 * @param {{def: object, defId: string, version: number}|null} [p.open] ⭐ PHASE 4 —
 *   an EXISTING user definition to edit (the store's row). The studio opens it as
 *   its working snapshot: OPEN != MUTATE — nothing is written until Save, and an
 *   opened, untouched definition is clean.
 */
export default function useIndicatorConversation({ sym = null, tf = null, converse = converseTurn, sessionKey = null, open = null,
  readHistory = fetchDefinitionHistory, writeVersionLabel = saveVersionLabel, builtIns = null, chartOf = null, anchorOf = null, see = seeChart, ask = undefined } = {}) {
  // ⭐ Restored once, at mount — the same key reopened is the same conversation.
  // ⭐ PHASE 4 — an EDIT's draft is restored only while it was opened from the
  // version that is STILL the stored one; a draft of an older version is stale
  // and the studio reopens the definition as it is now.
  // ⭐⭐ BATCH 1 — …AND A DRAFT KEPT ACROSS A RELOAD (`recovered`) IS CHECKED BEFORE IT
  // OPENS: its working definition must still pass the registry's own validation, and
  // an edit's base version must still be the stored one. Otherwise it is dropped —
  // never opened over a newer saved definition — and the member is told why.
  const [{ initial, dropped }] = useState(() => restoreConversation(sessionKey, open))
  const [state, setState] = useState(() => initialConversationState(initial, open))
  const stateRef = useRef(state)
  const commit = useCallback((next) => { stateRef.current = next; setState(next) }, [])
  const [transcript, setTranscript] = useState(() => initialTranscript(initial, open))
  const transcriptRef = useRef(transcript)
  const [busy, setBusy] = useState(false)
  /** ⭐ F1 — the share of today's allowance left, from the last answer that carried one. */
  const [allowanceLeft, setAllowanceLeft] = useState(null)
  /** (2027-01-02) the last answer the server asks a picture of: its program, until the turn that gave it is taken. */
  const lookWanted = useRef(null)
  /** (2027-01-02) what the member asked before the recent turns, sent with every call of a turn. */
  const earlierRef = useRef([])
  const converseTracked = useCallback(async (args) => {
    const r = await converse(earlierRef.current.length ? { ...args, earlier: earlierRef.current } : args)
    lookWanted.current = r && r.ok && r.look === true && r.turn === 'js' && r.script ? r.script.source : null
    if (r && typeof r.allowanceLeft === 'number') setAllowanceLeft(r.allowanceLeft)
    else if (r && r.gate === 'cost:user') setAllowanceLeft(0)
    return r
  }, [converse])
  /** ⭐ STOP — the in-flight turn's abort handle (null between turns). */
  const abortRef = useRef(null)
  // (2026-12-25, speed census) WHAT THE DOOR SAYS WHILE IT WORKS (`converseClient.CONVERSE_STREAM_ENDPOINT`): the stage it
  // is in, and the program it will answer with drawn ahead of its words (`earlyDraw.js`). Both belong to ONE turn
  // (`turnRef`) and both go when it ends, whatever it ended with: nothing of them is kept, applied or saved.
  const [turnStage, setTurnStage] = useState(null)
  const [provisional, setProvisional] = useState(null)
  const turnRef = useRef(0)
  const endHeard = useCallback(() => { setTurnStage(null); setProvisional(null) }, [])
  const [saving, setSaving] = useState(false)
  const [acked, setAcked] = useState(() => !!(initial && initial.acked))
  /** Bumped on every applied change — the "Updated preview" cue keys off it. */
  const [changeSeq, setChangeSeq] = useState(0)
  const restored = !!(initial && ((initial.transcript && initial.transcript.length) || (initial.state && initial.state.working)))
  /** ⭐ BATCH 1 — restored from before a page reload (not just a closed dock). */
  const recovered = restored && !!initial.recovered
  /** ⭐ PHASE 4 — true while this studio edits a stored definition. */
  const editing = !!(state.defId && Number.isInteger(state.baseVersion))
  // ⭐ `builtIns`: the built-in indicator ids this window can add to the chart right now, told to
  // the door on every turn (`builtInOffer.offerableBuiltIns`). Keyed on its text, so a new array
  // holding the same ids is the same context.
  const builtInsKey = Array.isArray(builtIns) ? builtIns.join(',') : ''
  // ⭐ `showsScripts`: THIS window checks a script answer with its own engine and shows it and its
  // verdict (`authoringSession.modelTurn` -> `scriptAnswer.checkScript`, the script entry of the panel),
  // so it is the one sender that tells the door it accepts one (`converseClient.ACCEPTS_SCRIPT`).
  // ⭐ `answersSavedValues` (2026-11-30): "what does my saved <indicator> say on <TICKER>" typed here is answered with
  // the H15 capability's own answer (`authoringSession.modelTurn` -> `definitionValue.answerValue`), so this window
  // tells the door it accepts the hand-off (`converseClient.ACCEPTS_SAVED_VALUE`).
  const gateCtx = useMemo(() => ({ tf, symbol: sym, showsScripts: true, answersSavedValues: true, ...(builtInsKey ? { builtIns: builtInsKey.split(',') } : {}) }),
    [tf, sym, builtInsKey])

  // Keep the session current. Nothing to keep (a fresh, untouched dock) is not
  // stored, so opening and closing an empty dock leaves no session behind.
  // ⭐ PHASE 4 — an opened, untouched definition is "nothing to keep" too.
  const ended = useRef(false)
  useEffect(() => {
    if (!sessionKey || ended.current) return
    if (!hasSomethingToKeep({ state, transcript, open })) return
    // ⭐ BATCH 1 — mirrored into this tab's sessionStorage, so a reload keeps it too
    // (an answer-only conversation included).
    writeSession(sessionKey, { state, transcript, acked }, { persist: true })
  }, [sessionKey, state, transcript, acked, open])

  // ⭐ M3 (D6) — while this dock is open on `sessionKey` it OWNS that draft: UCT Agent's
  // writes on the same draft are refused until it closes.
  useEffect(() => {
    if (!sessionKey) return undefined
    holdInDock(sessionKey)
    return () => releaseDock(sessionKey)
  }, [sessionKey])

  const say = useCallback((entry) => {
    // (written to the ref at once: the look reads the list right after it says something)
    const t = transcriptRef.current
    const next = [...t, { id: t.length, ...entry }]
    transcriptRef.current = next
    setTranscript(next)
  }, [])

  /** ⭐⭐ (review of #3762, H1) START A NEW INDICATOR: the script this conversation was changing stops being what the
   *  next message changes (`workingScript.ENDS_THE_SCRIPT`); it stays in the transcript. */
  const startNew = useCallback(() => {
    if (!currentScriptOf(transcriptRef.current)) return
    say({ role: 'uct', kind: NEW_INDICATOR_KIND, lines: [NEW_INDICATOR_LINE] })
  }, [say])

  /** ⭐ AN OFFER SETTLED — taken, or found to be no longer possible. The entry stops offering
   *  (one tap, one outcome) and what happened is said on a line of its own. */
  const settleOffer = useCallback((entryId, line) => {
    const kept = transcriptRef.current.map((e) => (e && e.id === entryId ? withoutOffer(e) : e))
    const next = line ? [...kept, { id: kept.length, role: 'uct', kind: 'offer', lines: [String(line)] }] : kept
    transcriptRef.current = next
    setTranscript(next)
  }, [])

  // ⭐ ROLLOUT FUNNEL — the dock was opened on this conversation (once; de-duplicated
  // server-side per lineage).
  useEffect(() => { logStudioAction(stateRef.current.lineage, 'opened', { surface: 'studio' }) }, [])

  const rb = useMemo(() => readback(state.working, state, gateCtx), [state, gateCtx])

  /** One outcome of the shared pipeline, applied to this hook's React state. */
  const take = useCallback((out) => {
    if (out.state) commit(out.state)
    if (out.changed) { setAcked(false); setChangeSeq((n) => n + 1) }
    for (const e of out.entries) say(e)
    return out.ok
  }, [commit, say])

  // ─── (2027-01-02) THE LOOK (`chartLook.js`): the answer is on the chart; it is looked at once, and the member never waits for it ───
  const [lookStage, setLookStage] = useState(null)
  const lookRef = useRef(null)
  const endLook = useCallback(() => { if (lookRef.current) { lookRef.current.abort(); lookRef.current = null; setLookStage(null) } }, [])
  useEffect(() => endLook, [endLook])
  const startLook = useCallback((wanted, { words, before, snippets, script, asNew }) => {
    endLook()
    const list = transcriptRef.current
    const at = list.length - 1 - [...list].reverse().findIndex((e) => e && e.kind === 'script-js' && e.jsScript && e.jsScript.source === wanted)
    const first = list[at]
    if (!wanted || at >= list.length || !first || !first.jsScript.runs || first.jsScript.companion || typeof chartOf !== 'function' || typeof AbortController !== 'function') return
    const ctl = new AbortController()
    lookRef.current = ctl
    let seen = list                              // anything said that is not this look's own ends it
    const live = () => !ctl.signal.aborted && transcriptRef.current === seen
    const mine = (change) => { change(); seen = transcriptRef.current }
    const resend = (refusal) => converseTracked({ message: words, state: before, gateCtx, snippets, signal: ctl.signal,
      ...(script ? { script } : {}), ...(asNew ? { asNew: true } : {}), scriptRefusal: refusal })
    runLook({ source: wanted, reply: first.said, message: words, turns: snippets, chart: sym ? { sym, tf } : null, followUp: !!script }, {
      live,
      ...(ask ? { ask } : {}),
      stage: (line) => { if (lookRef.current === ctl) setLookStage(line) },
      see: (source) => see({ source, signal: ctl.signal, chartOf, anchorOf: () => (typeof anchorOf === 'function' ? anchorOf() : null),
        readNotes: (src) => readNotesOf(src, chartOf(), { defId: open && open.defId ? open.defId : null }) }),
      mend: async (faults) => {
        const res = await resend({ lane: 'js', round: 1, source: wanted, errors: faults.map((f) => String(f.picture || f.kind)), look: faults })
        if (!res || !res.ok || res.turn !== 'js' || !res.script || ctl.signal.aborted) return null
        const { settleJs } = await import('../authoring/jsScriptAnswer')
        const settled = await settleJs(res, resend, { chart: chartOf(), cancelled: () => ctl.signal.aborted, words, prior: script ? script.source : null })
        return settled.definition ? { source: settled.entry.jsScript.source, entry: { ...settled.entry, fixOf: at } } : null
      },
      show: (entry) => mine(() => { say(entry); setChangeSeq((n) => n + 1) }),
      correct: (source, reply) => mine(() => {
        const now = transcriptRef.current
        const next = now.map((e) => (e && e.kind === 'script-js' && e.jsScript && e.jsScript.source === source ? { ...e, said: reply } : e))
        transcriptRef.current = next
        setTranscript(next)
      }),
      putBack: () => mine(() => {
        const act = turnStepAction(transcriptRef.current, at, stateRef.current)
        if (act && act.kind === 'script') { say({ ...act.entry, said: PUT_BACK_LINE }); setChangeSeq((n) => n + 1) }
      }),
    }).catch(() => { /* a look that failed changed nothing */ }).finally(() => { if (lookRef.current === ctl) lookRef.current = null })
  }, [ask, see, anchorOf, chartOf, converseTracked, endLook, gateCtx, open, say, sym, tf])

  // ⭐⭐ (2026-12-10) `picture`: a picture of a chart for THIS turn (`picturePick.readPicture`), read by the door in the
  // same call as the words, so the dock reaches every lane a picture does (the formula lane and both script lanes)
  const send = useCallback(async (text, { picture = null, asNew = false } = {}) => {
    const words = String(text || '').trim()
    if (!words || busy) return false
    endLook()
    const before = stateRef.current
    // ⭐ P3: the assistant's own replies (answer AND change) ride along as context.
    const snippets = asNew ? [] : transcriptSnippets(transcriptRef.current)
    earlierRef.current = asNew ? [] : earlierAsks(transcriptRef.current)
    // ⭐⭐ (2026-12-02) the WORKING SCRIPT this follow-up changes, while no formula is on the bench (`workingScript.js`)
    // ⭐ (2026-12-06, diag fc76b4b class V) ...or a COMPANION split off beside the bench, whatever the bench holds
    const working = currentScriptOf(transcriptRef.current)
    const script = asNew ? null : !before.working || (working && working.companion) ? withEarlier(working, transcriptRef.current, words) : null
    const prior = transcriptRef.current
    say({ role: 'member', text: words, ...(picture ? { picture: picture.name || 'picture' } : {}) })
    // the local half (pre-flight, a name-only message, "undo" about a script) — no request leaves the browser
    const local = picture || asNew ? null : localTurn(before, words, { sym, tf, gateCtx, transcript: prior })
    if (local) return take(local)
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = ctl
    setBusy(true)
    const mine = ++turnRef.current
    const early = drawsEarly({ before, script, picture, asNew, chartOf })
    let over = false                     // the turn has ended: nothing it says after that is heard
    const live = () => !over && turnRef.current === mine && !(ctl && ctl.signal.aborted)
    const onEvent = (e) => {
      if (!e || !live()) return
      if (e.event === 'stage') { if (stageWords(e.stage)) setTurnStage(e.stage); return }
      if (e.event === 'reset') { endHeard(); return }
      if (e.event !== 'program_ready') return
      setTurnStage(null)                 // the stage that came before it is over; the next one is said by the server
      if (!early || e.turn !== 'js' || !e.script) return
      earlyDefinition(e.script, chartOf()).then((definition) => {
        if (definition && live()) setProvisional({ source: e.script.source, definition })
      }, () => {})
    }
    try {
      const out = await modelTurn(before, () => stateRef.current, words,
        // ⭐ a new indicator keeps the assistant's name only where the derived one is unreadable
        { snippets, gateCtx, converse: converseTracked, signal: ctl ? ctl.signal : null, keepCreateName: keepAssistantName, keepCreateLabel: keepAssistantLabel,
          onEvent,
          ...(script ? { script } : {}),
          ...(asNew ? { asNew: true } : {}),
          ...(picture ? { image: picture } : {}),
          // ⭐ a script answer is run on THIS chart before the dock says it runs (`runsHere.js`)
          ...(typeof chartOf === 'function' ? { chartOf } : {}) })
      // (2026-12-21) what this follow-up changed, read off the indicator before and after it (`whatChanged.js`)
      // (2026-12-22) a `rate:busy` answer just after a Stop says the stopped request is still finishing (`stoppedTurn.js`)
      const took = take(withStillFinishing(withWhatChanged(out, { before: before.working, priorJs: priorProgram(prior, script, open && open.def), tf })))
      // (a picture turn is held against the member's own picture by the door; its repair would go out without it)
      if (took && out && out.script && !picture) startLook(lookWanted.current, { words, before, snippets, script, asNew })
      return took
    } finally {
      over = true
      if (abortRef.current === ctl) abortRef.current = null
      if (turnRef.current === mine) endHeard()   // the provisional drawing goes with the turn; the answer draws its own
      setBusy(false)
    }
  }, [busy, converseTracked, gateCtx, sym, tf, say, take, chartOf, open, endHeard, endLook, startLook])

  /**
   * ⭐⭐ G5 IN THE DOCK (2026-12-01, ruling C) — A CHOICE THE TOOL MADE, CHANGED BY ONE TAP. The flip's request
   * re-issues the turn that made the choice against the indicator as it was BEFORE that turn (`undoTurn` is pure:
   * nothing is committed by it), through the same `modelTurn` every turn takes, so the engine still decides what is
   * applied and the read-back still says what was built. ⭐ (2026-12-02) It lands as ONE step ON TOP OF the reading it
   * replaced (`stackFlipOn`): Undo after a pick goes back to the previous reading, never to before the build.
   * ⛔ Only for the newest build: a flip of an earlier version says so and changes nothing.
   */
  const flipTo = useCallback(async (entry, flip, choice, { working = null } = {}) => {
    const cur = stateRef.current
    if (busy || saving || !entry || !flip || !choice || typeof choice.message !== 'string') return false
    // the build is current at its own revision, or (after an Undo back to it) by its very definition object
    const current = cur.revision === entry.revision || (!!working && working === cur.working)
    if (!current || !cur.history.length) {
      say({ role: 'uct', kind: 'flip', lines: ['That choice was for an earlier version, so nothing changed.'] })
      return false
    }
    const base = undoTurn(cur, gateCtx).state
    const snippets = transcriptSnippets(transcriptRef.current)
    earlierRef.current = earlierAsks(transcriptRef.current)
    say({ role: 'member', text: choice.label, flip: true })
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = ctl
    setBusy(true)
    try {
      const out = await modelTurn(base, () => (stateRef.current === cur ? base : stateRef.current), choice.message,
        { snippets, gateCtx, converse: converseTracked, signal: ctl ? ctl.signal : null, keepCreateName: keepAssistantName,
          keepCreateLabel: keepAssistantLabel, ...(choice.readings ? { readings: choice.readings } : {}),
          ...(typeof chartOf === 'function' ? { chartOf } : {}) })
      return take(withStillFinishing(out && out.changed && out.state && stateRef.current === cur ? { ...out, state: stackFlipOn(out.state, cur) } : out))
    } finally {
      if (abortRef.current === ctl) abortRef.current = null
      setBusy(false)
    }
  }, [busy, saving, gateCtx, say, take, converseTracked, chartOf])

  /** ⭐ STOP — give up waiting for the turn in flight. The answer, if one still comes, is
   *  not read (`modelTurn`); the working indicator and the preview are untouched. */
  const stop = useCallback(() => {
    const ctl = abortRef.current
    if (!ctl || ctl.signal.aborted) return false
    ctl.abort()
    endHeard()                                      // a drawing ahead of the answer goes with the wait
    noteGivenUp()                                   // the door goes on with it: the next answer may be "busy" (`stoppedTurn.js`)
    return true
  }, [endHeard])
  // A dock closed mid-turn gives the request up too: nothing is left to apply it to.
  useEffect(() => () => { if (abortRef.current) { abortRef.current.abort(); noteGivenUp() } }, [])

  const undo = useCallback(() => {
    const cur = stateRef.current
    if (!cur.history.length || busy || saving) return false
    // ⭐⭐ (2026-12-07 diag Set H 4f75960, 3) a companion beside the bench: Undo never empties the preview under it
    // ⭐⭐ (2026-12-08 maint1, 1) held from the conversation (bench state), never re-read per press from the latest script
    const out = undoTurn(cur, gateCtx, { keepFirstBuild: companionBesideBench(transcriptRef.current) })
    commit(out.state)
    // Shape only, once per conversation: a preview drew and was taken back.
    logStudioAction(cur.lineage, 'undone', { surface: 'studio' })
    setAcked(false)
    setChangeSeq((n) => n + 1)
    say(out.entry)
    return true
  }, [busy, saving, commit, gateCtx, say])

  /** ⭐ V1 — back to an EARLIER step in one press (the History list). The same effects
   *  as Undo, which is its last-step case. */
  const goBackTo = useCallback((index) => {
    const cur = stateRef.current
    if (busy || saving) return false
    const out = goBackToTurn(cur, index, gateCtx)
    if (!out) return false
    commit(out.state)
    logStudioAction(cur.lineage, 'undone', { surface: 'studio' })
    setAcked(false)
    setChangeSeq((n) => n + 1)
    say(out.entry)
    return true
  }, [busy, saving, commit, gateCtx, say])

  /** ⭐ SETTINGS (2026-11-17) — the tunable numbers of the working indicator, re-derived from its
   *  own formula on every change and stored nowhere (`authoring/derivedSettings.js`). */
  const settings = useMemo(() => settingsOf(state.working), [state.working])
  /** One number set from its field: the ordinary slot edit, no model call, one Undo step. */
  const setNumber = useCallback((setting, value) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false }
    const out = settingTurn(cur, setting, value, { gateCtx })
    if (out.ok) take(out)
    return out
  }, [busy, saving, gateCtx, take])

  /** ⭐ Design A: a reading chip's sibling, applied with no model call (`readingTurn`): one Undo step. */
  const readingTo = useCallback((reading, choiceKey) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false, message: 'Wait for the current step to finish.' }
    const out = readingTurn(cur, reading, choiceKey, { gateCtx })
    if (out.ok) { take(out); logReadingFlip(cur.lineage, reading.id, choiceKey) }
    return out
  }, [busy, saving, gateCtx, take])

  /** ⭐ (2026-12-02) One output's look (the settings window's Style rows): `set_style`, one Undo step, no model call. */
  const setStyle = useCallback((output, change) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false, message: 'Wait for the current step to finish.' }
    const out = styleTurn(cur, output, change, { gateCtx })
    if (out.ok) take(out)
    return out
  }, [busy, saving, gateCtx, take])
  /** ⭐ (2026-12-02) Several outputs' looks as ONE step (the settings window's Defaults menu). */
  const setLooks = useCallback((changes) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false, message: 'Wait for the current step to finish.' }
    const out = looksTurn(cur, changes, { gateCtx })
    if (out.ok) take(out)
    return out
  }, [busy, saving, gateCtx, take])
  /** ⭐ (2026-12-02) The Code tab: check (`dryRun`) or apply hand-typed formulas, one Undo step, no model call. */
  const checkCode = useCallback((sources) => codeTurn(stateRef.current, sources, { gateCtx, dryRun: true }), [gateCtx])
  const applyCode = useCallback((sources) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false, message: 'Wait for the current step to finish.' }
    const out = codeTurn(cur, sources, { gateCtx })
    if (out.ok && out.changed) take(out)
    return out
  }, [busy, saving, gateCtx, take])

  /** ⭐⭐ (2026-12-27) The Code tab of a JAVASCRIPT indicator (`ScriptCodeView.jsx`): look at hand-typed code, or apply it
   *  in place of the working script. No model call: the chart's sandbox is the whole check (`authoring/handEdit.js`).
   *  An applied edit stands in the transcript as an answer does, so it is drawn, saved, undone and changed by asking the
   *  same way; a refused one leaves the conversation as it was. */
  const checkScript = useCallback((source) => quickCheckJs(source, typeof chartOf === 'function' ? chartOf() : null), [chartOf])
  /** (2026-12-27) ...and look inside a run of it: every output, `bar.set` series and `bar.log` note, bar by bar
   *  (`inspect/jsInspection.js`; the Code tab's "Look inside a bar"). No model call, nothing applied. */
  const lookScript = useCallback((source) => lookInside(source, typeof chartOf === 'function' ? chartOf() : null,
    { defId: open && open.defId ? open.defId : null }), [chartOf, open])
  /** (2026-12-28) ...and what the chart could not hand the program it draws (a read with no data, and why): `readNotesOf`. */
  const scriptReadNotes = useCallback((source) => readNotesOf(source, typeof chartOf === 'function' ? chartOf() : null,
    { defId: open && open.defId ? open.defId : null }), [chartOf, open])
  const applyingScript = useRef(false)
  const applyScript = useCallback(async (source) => {
    if (busy || saving || applyingScript.current) return { ok: false, notRun: true, error: 'Wait for the current step to finish, then apply again.' }
    const list = transcriptRef.current
    const script = stateRef.current.working ? null : currentScriptOf(list)
    if (!script || script.lane !== 'js') return { ok: false, notRun: true, error: 'There is no JavaScript indicator here to change.' }
    applyingScript.current = true
    try {
      const out = await applyHandEdit(source, { chart: typeof chartOf === 'function' ? chartOf() : null, prior: script,
        priorDefinition: carrierOf(list, script, open && open.def).definition })
      // (the conversation moved on while it ran: a turn was sent, or the script was undone. The edit is not applied.)
      if (out.ok && out.changed && transcriptRef.current !== list) return { ok: false, notRun: true, error: 'The conversation changed while this ran. Apply it again.' }
      if (out.ok && out.changed) { say({ role: 'member', text: HAND_EDIT_MEMBER_LINE, handEdit: true }); say(out.entry) }
      return out
    } finally {
      applyingScript.current = false
    }
  }, [busy, saving, chartOf, open, say])

  /** ⭐⭐ (2026-12-28) "Write the code myself": a JavaScript indicator STARTED by hand, where there is none yet. The
   *  same step as an applied hand edit with nothing before it (the sandbox's check, the same stored definition, the
   *  same kind of transcript entry), so it is drawn, saved, undone and changed by asking as any answer is. No model
   *  call. Refused, by name, where the conversation already holds an indicator. */
  const startScript = useCallback(async (source) => {
    if (busy || saving || applyingScript.current) return { ok: false, notRun: true, error: 'Wait for the current step to finish, then start again.' }
    const list = transcriptRef.current
    if (stateRef.current.working || currentScriptOf(list)) return { ok: false, notRun: true, error: START_CODE_TAKEN }
    applyingScript.current = true
    try {
      const out = await applyHandEdit(source, { chart: typeof chartOf === 'function' ? chartOf() : null })
      if (out.ok && transcriptRef.current !== list) return { ok: false, notRun: true, error: 'The conversation changed while this ran. Start again.' }
      if (out.ok && out.changed) { say({ role: 'member', text: START_CODE_MEMBER_LINE, handEdit: true }); say({ ...out.entry, said: START_CODE_SAID }) }
      return out
    } finally {
      applyingScript.current = false
    }
  }, [busy, saving, chartOf, say])

  /** ⭐⭐ H12 — KEEP THE WINNER of a side-by-side comparison (`proof/variants.js`): the compared variant's one
   *  number set through the ordinary slot edit, as ONE step (Undo takes it back). Refused unless the draft is still
   *  the revision the variants were made from. The version before stays in this draft's history and, once saved, in
   *  the store's saved versions: nothing else is stored. */
  const keepVariant = useCallback((row, compared) => {
    const cur = stateRef.current
    if (busy || saving || !cur.working) return { ok: false, message: 'Wait for the current step to finish.' }
    const why = keepCheck(cur, row)
    if (why) return { ok: false, message: why }
    // G9: a walk-forward combination carries `changes` (one or two settings), kept as ONE step
    const out = Array.isArray(row.changes) ? settingsTurn(cur, row.changes, { gateCtx }) : settingTurn(cur, row.setting, row.value, { gateCtx })
    if (!out.ok) return { ok: false, message: out.stale ? 'The indicator changed after these were compared. Compare again before keeping one.' : out.message }
    const line = keptLine(row, Array.isArray(compared) && compared.length ? compared : [row.value],
      { saved: !!cur.defId && Number.isInteger(cur.baseVersion) })
    take({ ...out, entries: out.entries.map((e, i) => (i === 0 ? { ...e, byVariant: true, lines: [...(e.lines || []), line] } : e)) })
    return { ok: true, message: line }
  }, [busy, saving, gateCtx, take])

  /** ⭐ SAVED VERSIONS (Indicators backlog 30) — the stored versions of the indicator being edited,
   *  read when the member opens History (never on open), each either one press from being the
   *  draft again or saying why not (`authoring/restoreVersion.js` holds the rules). */
  const [versionList, setVersionList] = useState(null)       // null: not read · array · { error }
  const versionsFor = useRef(null)
  const loadVersions = useCallback(async () => {
    const id = stateRef.current.defId
    if (!id || versionsFor.current === id) return
    versionsFor.current = id
    const r = await readHistory(id)
    if (stateRef.current.defId !== id) return
    if (r && r.ok) setVersionList(Array.isArray(r.versions) ? r.versions : [])
    else { versionsFor.current = null; setVersionList({ error: (r && r.error) || 'The saved versions could not be read.' }) }
  }, [readHistory])
  const savedVersions = useMemo(() => (Array.isArray(versionList)
    ? savedVersionRows(versionList, { currentDef: state.base, currentVersion: state.baseVersion, workingDef: state.working })
    : null), [versionList, state.base, state.baseVersion, state.working])
  const savedVersionsError = versionList && !Array.isArray(versionList) ? versionList.error : null
  /** Bring a saved version back as ONE step of the draft: no model call, nothing saved. */
  const restoreVersion = useCallback((version) => {
    const cur = stateRef.current
    if (busy || saving || !Array.isArray(versionList)) return { ok: false }
    const row = savedVersionRows(versionList, { currentDef: cur.base, currentVersion: cur.baseVersion, workingDef: cur.working })
      .find((r) => r.version === version)
    const out = restoreTurn(cur, row)
    if (out.ok) take(out)
    return out
  }, [busy, saving, versionList, take])

  /** ⭐ E4 — name one saved version (the member's own words, at most 60 characters; blank clears it). Nothing about the
   *  draft changes; the list shows the name as the store cleaned it. */
  const labelVersion = useCallback(async (version, label) => {
    const id = stateRef.current.defId
    if (!id || !Number.isInteger(version)) return { ok: false, error: 'There is no saved version to name.' }
    const r = await writeVersionLabel(id, version, label)
    if (r && r.ok && stateRef.current.defId === id) {
      setVersionList((list) => (Array.isArray(list)
        ? list.map((v) => (v && v.version === version ? { ...v, label: r.label } : v)) : list))
    }
    return r || { ok: false, error: 'The name could not be saved.' }
  }, [writeVersionLabel])

  /** ⭐⭐ (2026-12-06, ruling (a)) "Go back to this" on a transcript card: a formula turn goes back to the step it left
   *  (`goBackTo`), a script turn is said again as the working script (`turnSteps.turnStepAction`). Stored nowhere. */
  const stepActionOf = useCallback((index) => turnStepAction(transcriptRef.current, index, stateRef.current), [])
  const goBackToEntry = useCallback((index) => {
    if (busy || saving) return false
    const act = turnStepAction(transcriptRef.current, index, stateRef.current)
    if (!act) return false
    if (act.kind === 'formula') return goBackTo(act.historyIndex)
    // (2026-12-22) a script that took the formula's place, gone back to after an Undo: it takes that place again, as one
    // step (`authoringState.scriptTakesBench`), so the chart never draws the formula beside the script written to replace it
    const js = act.entry && act.entry.kind === 'script-js' ? act.entry.jsScript : null
    if (js && js.replacesBench === true && js.runs && js.definition && stateRef.current.working) {
      commit(scriptTakesBench(stateRef.current))
      setAcked(false)
    }
    say(act.entry)
    setChangeSeq((n) => n + 1)
    return true
  }, [busy, saving, goBackTo, say, commit])
  /** ⭐⭐ (2026-12-12) "MAKE THIS A SEPARATE INDICATOR INSTEAD": the door took the member's words as a change of their script, and
   *  they could have meant a new one (`entry.couldBeNew`). The script from before the change is the working one again, and the
   *  same words go back with nothing carried: what comes is a companion, drawn and added beside it. The old script is put back
   *  FIRST, so nothing is lost whatever the answer is. */
  const makeSeparate = useCallback(async (index) => {
    const list = transcriptRef.current
    const entry = list[index]
    if (busy || saving || !entry || entry.couldBeNew !== true) return false
    const asked = [...list.slice(0, index)].reverse().find((e) => e && e.role === 'member' && !e.flip)
    let was = index - 1
    while (was >= 0 && !(scriptOfEntry(list[was]) && !scriptOfEntry(list[was]).companion)) was -= 1
    const act = was < 0 ? null : turnStepAction(list, was, stateRef.current)
    if (!asked || !act || act.kind !== 'script') return false
    say(act.entry)
    setChangeSeq((n) => n + 1)
    return send(asked.text, { asNew: true })
  }, [busy, saving, say, send])
  /** The earlier steps, oldest first (`historySteps`). */
  const steps = useMemo(() => historySteps(state, gateCtx), [state, gateCtx])

  /**
   * Commit through the EXISTING doors. `settings` must be the STORED blob (never
   * the preview read view) and `onChange` the chart's own settings writer.
   * `beforeAttach` runs after the server accepted the definition and before the
   * chart gains the durable instance — the moment the preview must go, so the
   * chart never draws the preview and the saved indicator together.
   */
  const save = useCallback(async ({ settings = null, onChange = null, beforeAttach = null, asNew = false } = {}) => {
    const held = stateRef.current
    // ⭐ (2026-12-02) SAVE AS NEW: the indicator being edited is left as it is; this one is stored as a new indicator
    const cur = asNew && held.defId ? { ...held, defId: null, baseVersion: null, base: null } : held
    if (!cur.working || saving || busy) return { ok: false }
    setSaving(true)
    try {
      const out = await saveConversation(cur, { acked, settings, onChange, beforeAttach, sym, tf })
      say(out.entry)
      if (!out.ok) return { ok: false, error: out.error }
      // Creation is complete (the dock closes on it): this context's session ends,
      // so the next Create Indicator starts a new definition. ⭐ PHASE 4 — an edit
      // ends the same way: the store's row is the authority again.
      ended.current = true
      clearSession(sessionKey)
      return { ok: true, storedDoc: out.storedDoc, instanceId: out.instanceId, outcomes: out.outcomes, receipt: out.receipt }
    } finally {
      setSaving(false)
    }
  }, [saving, busy, acked, sym, tf, say, sessionKey])

  /** Discard: the member threw this draft away on purpose. */
  const discard = useCallback(() => {
    noteDiscarded(stateRef.current)
    ended.current = true
    clearSession(sessionKey)
  }, [sessionKey])

  /** The working definition, under the studio's preview id, semantics-stamped the
   *  way every Builder preview is (no prior: this is a new indicator).
   *  ⭐ Re-installing it under the same id after a patch DOES replace the copy:
   *  the registry's install key includes `compute.fn`, the tree's sha256
   *  (pinned in `chartPreview.test.js`). */
  const previewDefinition = useMemo(() => previewDefinitionOf({ working: state.working, base: state.base }), [state.working, state.base])

  // ⭐ BATCH 1 — the OPEN questions are the state's (`applyTurn` clears them when a
  // change lands; undo restores them), not the last transcript entry's: a question
  // answered with "what does that mean?" keeps its choice buttons.
  const questions = state.questions || []
  const needsAck = rb.needsAck || []
  const dirty = isDirty(state)
  const unsaved = dirty || transcript.some((t) => t && t.role === 'member')

  // ⭐ P3 UX — ✕ keeps the draft by design, and BATCH 1 keeps it across a reload of
  // this tab (sessionStorage). Closing the TAB still ends it, so ask first — for an
  // answer-only conversation too, which would otherwise vanish without a word.
  // The quiet reload (lib/quietReload.js) waits as well.
  useReloadHold(unsaved, 'an indicator conversation')
  useEffect(() => {
    if (!unsaved || typeof window === 'undefined') return undefined
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  return {
    state, transcript, rb, busy, saving, acked, setAcked, needsAck, questions, changeSeq,
    // (2026-12-25) the stage the door says it is in, and the program drawn ahead of its words (`earlyDraw.js`), or null
    turnStage, provisional,
    // (2027-01-02) what the look at the finished chart is doing, in a line, or null
    lookStage,
    previewDefinition, send, flipTo, readingTo, stop, undo, goBackTo, goBackToEntry, makeSeparate, stepActionOf, steps, save, discard, dirty, restored, recovered, dropped, editing,
    setStyle, setLooks, checkCode, applyCode, checkScript, applyScript, lookScript, scriptReadNotes, startScript,
    settleOffer, startNew,
    workingScript: state.working ? null : currentScriptOf(transcript),
    // (2026-12-27) where that script stands: the definition it was drawn from, and whether it ran (`handEdit.carrierOf`)
    scriptCarrier: state.working ? null : carrierOf(transcript, currentScriptOf(transcript), open && open.def),
    // (2026-12-22) the formula a script took the place of, one Undo away (`authoringState.steppedAside`), else null
    originalAside: steppedAside(state),
    allowanceLeft, settings, setNumber, keepVariant, savedVersions, savedVersionsError, loadVersions, restoreVersion, labelVersion,
    canUndo: state.history.length > 0 && !busy && !saving,
    canSave: dirty && !busy && !saving && (!needsAck.length || acked),
    canSaveAsNew: editing && !!state.working && !busy && !saving && (!needsAck.length || acked),
  }
}
