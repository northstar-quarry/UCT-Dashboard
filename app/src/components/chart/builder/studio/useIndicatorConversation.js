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
import { converseTurn, transcriptSnippets } from '../authoring/converseClient'
import { companionBesideBench, currentScriptOf, NEW_INDICATOR_KIND, NEW_INDICATOR_LINE } from '../authoring/workingScript'
import { withoutOffer } from '../authoring/builtInOffer'
import { writeSession, clearSession, holdInDock, releaseDock } from '../authoring/conversationSessions'
import { logStudioAction, logReadingFlip } from '../authoring/studioTelemetry'
import { keepAssistantName, keepAssistantLabel } from '../authoring/readableName'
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
import { fetchDefinitionHistory } from '../../../../hooks/useUserDefinitions'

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
/** The door's stages, in the order a turn passes them (`definition_conversation.PROGRESS_STAGES`). */
export const DOOR_STAGES = Object.freeze(['reading', 'matching', 'writing', 'improving', 'checking'])

/** The dock's view of the turn after one progress event: the furthest stage reached (never backwards), the lane being
 *  written and how much has been written. Pure. */
export function stageOf(prev, ev) {
  const at = ev && DOOR_STAGES.indexOf(ev.stage)
  if (!ev || at < 0) return prev || null
  const before = prev ? DOOR_STAGES.indexOf(prev.stage) : -1
  const next = { ...(prev || {}), ...(at >= before ? { stage: ev.stage } : {}) }
  if (typeof ev.lane === 'string') next.lane = ev.lane
  if (typeof ev.written === 'number') next.written = ev.written
  if (ev.stage === 'improving') next.improving = true
  return next
}

/** ⭐⭐ (2026-12-09, plan D2) BIG IDEAS BUILT IN PARTS, AUTO-CONTINUED. A script build that left buildable parts for the
 *  next turn for size (`converseClient.deferredOf`) is followed by ONE edit turn asking for them (`restMessageOf`),
 *  through the same `send` path (the working script is carried, the engine checks it), at most `MAX_AUTO_CONTINUES`
 *  times per member message; past that the dock offers "Add the rest" as one tap. */
export const MAX_AUTO_CONTINUES = 2

/** The follow-up a deferred list asks for: "Also add: a; b." */
export function restMessageOf(parts) {
  return `Also add: ${(parts || []).join('; ')}.`
}

const partsKey = (parts) => (Array.isArray(parts) ? parts.map((p) => String(p).trim().toLowerCase()).join('\u0001') : '')

/** What follows a finished turn (pure): `{kind: 'auto', parts}` (ask for the rest now), `{kind: 'offer', parts}` (the
 *  auto budget is spent: offer one tap) or null. Null when the member pressed Stop, when the turn was not a script that
 *  built (a refusal, an error, a formula turn), when the door named no deferred part, and when it named the very parts
 *  the last follow-up already asked for (no loop). */
export function continuationOf({ out = null, res = null, autoCount = 0, lastAsked = null, max = MAX_AUTO_CONTINUES } = {}) {
  if (!out || out.stopped || out.ok !== true || out.script !== true) return null
  if (!res || res.ok !== true || (res.turn !== 'script' && res.turn !== 'js')) return null
  const parts = Array.isArray(res.deferred) ? res.deferred.filter((p) => typeof p === 'string' && p.trim()) : []
  if (!parts.length) return null
  if (lastAsked && partsKey(lastAsked) === partsKey(parts)) return null
  return autoCount >= max ? { kind: 'offer', parts } : { kind: 'auto', parts }
}

export default function useIndicatorConversation({ sym = null, tf = null, converse = converseTurn, sessionKey = null, open = null,
  readHistory = fetchDefinitionHistory, builtIns = null, chartOf = null } = {}) {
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
  /** (plan D2) busy as of NOW: the auto-continue runs inside one `send`, past the render its closure saw */
  const busyRef = useRef(false)
  const setBusyNow = useCallback((v) => { busyRef.current = v; setBusy(v) }, [])
  /** (plan D2) the parts being added by an automatic follow-up (null otherwise), and the parts offered as one tap */
  const [continuing, setContinuing] = useState(null)
  const [rest, setRest] = useState(null)
  /** (plan D2) per member message: automatic follow-ups sent, and the parts the last one asked for. (Stop needs no flag
   *  here: a stopped turn comes back `stopped` from `modelTurn`, which reads the abort signal, and is never continued.) */
  const autoRef = useRef({ count: 0, lastAsked: null })
  /** ⭐ F1 — the share of today's allowance left, from the last answer that carried one. */
  const [allowanceLeft, setAllowanceLeft] = useState(null)
  /** ⭐⭐ (2026-12-09, plan D1) what the door is REALLY doing in this turn (`stageOf`), null between turns or when the
   *  door sends no progress (the steps then run on their timers). */
  const [stage, setStage] = useState(null)
  const converseTracked = useCallback(async (args) => {
    setStage(null)
    let r
    try {
      r = await converse({ ...args, onStage: (ev) => setStage((prev) => stageOf(prev, ev)) })
    } finally {
      setStage(null)
    }
    if (r && typeof r.allowanceLeft === 'number') setAllowanceLeft(r.allowanceLeft)
    else if (r && r.gate === 'cost:user') setAllowanceLeft(0)
    return r
  }, [converse])
  /** ⭐ STOP — the in-flight turn's abort handle (null between turns). */
  const abortRef = useRef(null)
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

  // ⭐ (plan D2) the ref is written AT ONCE, never inside a lazy updater: an automatic follow-up reads the working script
  // off it in the same tick the build was said, before React has rendered
  const say = useCallback((entry) => {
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

  /** ONE turn of `send` (the member's words, or a follow-up asking for the deferred parts): `{ok, out, res}`, where
   *  `res` is the door's last answer this turn (a repair's included). */
  const runTurn = useCallback(async (words, { auto = false } = {}) => {
    const before = stateRef.current
    // ⭐ P3: the assistant's own replies (answer AND change) ride along as context.
    const snippets = transcriptSnippets(transcriptRef.current)
    // ⭐⭐ (2026-12-02) the WORKING SCRIPT this follow-up changes, while no formula is on the bench (`workingScript.js`)
    // ⭐ (2026-12-06, diag fc76b4b class V) ...or a COMPANION split off beside the bench, whatever the bench holds
    const working = currentScriptOf(transcriptRef.current)
    const script = !before.working || (working && working.companion) ? working : null
    const prior = transcriptRef.current
    say({ role: 'member', text: words, ...(auto ? { auto: true } : {}) })
    // the local half (pre-flight, a name-only message, "undo" about a script) — no request leaves the browser
    const local = auto ? null : localTurn(before, words, { sym, tf, gateCtx, transcript: prior })
    if (local) return { ok: take(local), out: null, res: null }
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = ctl
    let res = null
    // (plan D2) the door's answer, read for its deferred parts (the last one: a repair answers for the turn)
    const heard = async (args) => { const r = await converseTracked(args); res = r; return r }
    try {
      const out = await modelTurn(before, () => stateRef.current, words,
        // ⭐ a new indicator keeps the assistant's name only where the derived one is unreadable
        { snippets, gateCtx, converse: heard, signal: ctl ? ctl.signal : null, keepCreateName: keepAssistantName, keepCreateLabel: keepAssistantLabel,
          ...(script ? { script } : {}),
          // ⭐ a script answer is run on THIS chart before the dock says it runs (`runsHere.js`)
          ...(typeof chartOf === 'function' ? { chartOf } : {}) })
      return { ok: take(out), out, res }
    } finally {
      if (abortRef.current === ctl) abortRef.current = null
    }
  }, [converseTracked, gateCtx, sym, tf, say, take, chartOf])

  /** The turn and, while `continuationOf` says so, its automatic follow-ups for the deferred parts. Busy throughout. */
  const runWithRest = useCallback(async (words) => {
    setBusyNow(true)
    try {
      const first = await runTurn(words)
      let last = first
      for (;;) {
        const a = autoRef.current
        const next = continuationOf({ out: last.out, res: last.res, autoCount: a.count, lastAsked: a.lastAsked })
        if (!next) break
        if (next.kind === 'offer') { setRest(next.parts); break }
        a.count += 1
        a.lastAsked = next.parts
        setContinuing(next.parts)
        try {
          last = await runTurn(restMessageOf(next.parts), { auto: true })
        } finally {
          setContinuing(null)
        }
      }
      return first.ok
    } finally {
      setBusyNow(false)
    }
  }, [runTurn, setBusyNow])

  const send = useCallback(async (text) => {
    const words = String(text || '').trim()
    if (!words || busy || busyRef.current) return false
    // (plan D2) the member's own message: the automatic follow-ups are counted afresh, and an offer still open goes
    autoRef.current = { count: 0, lastAsked: null }
    setRest(null)
    return runWithRest(words)
  }, [busy, runWithRest])

  /** ⭐⭐ (plan D2) "Add the rest": the one tap offered once the automatic follow-ups are spent. The same follow-up
   *  turn; it does not reset the count (whatever it defers again is offered again, never sent by itself). */
  const addRest = useCallback(async () => {
    const parts = rest
    if (!parts || !parts.length || busy || busyRef.current || saving) return false
    setRest(null)
    autoRef.current = { ...autoRef.current, lastAsked: parts }
    return runWithRest(restMessageOf(parts))
  }, [rest, busy, saving, runWithRest])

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
    say({ role: 'member', text: choice.label, flip: true })
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = ctl
    setBusyNow(true)
    try {
      const out = await modelTurn(base, () => (stateRef.current === cur ? base : stateRef.current), choice.message,
        { snippets, gateCtx, converse: converseTracked, signal: ctl ? ctl.signal : null, keepCreateName: keepAssistantName,
          keepCreateLabel: keepAssistantLabel, ...(choice.readings ? { readings: choice.readings } : {}),
          ...(typeof chartOf === 'function' ? { chartOf } : {}) })
      return take(out && out.changed && out.state && stateRef.current === cur ? { ...out, state: stackFlipOn(out.state, cur) } : out)
    } finally {
      if (abortRef.current === ctl) abortRef.current = null
      setBusyNow(false)
    }
  }, [busy, saving, gateCtx, say, take, converseTracked, chartOf, setBusyNow])

  /** ⭐ STOP — give up waiting for the turn in flight. The answer, if one still comes, is
   *  not read (`modelTurn`); the working indicator and the preview are untouched. */
  const stop = useCallback(() => {
    const ctl = abortRef.current
    if (!ctl || ctl.signal.aborted) return false
    ctl.abort()
    return true
  }, [])
  // A dock closed mid-turn gives the request up too: nothing is left to apply it to.
  useEffect(() => () => { if (abortRef.current) abortRef.current.abort() }, [])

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

  /** ⭐⭐ (2026-12-06, ruling (a)) "Go back to this" on a transcript card: a formula turn goes back to the step it left
   *  (`goBackTo`), a script turn is said again as the working script (`turnSteps.turnStepAction`). Stored nowhere. */
  const stepActionOf = useCallback((index) => turnStepAction(transcriptRef.current, index, stateRef.current), [])
  const goBackToEntry = useCallback((index) => {
    if (busy || saving) return false
    const act = turnStepAction(transcriptRef.current, index, stateRef.current)
    if (!act) return false
    if (act.kind === 'formula') return goBackTo(act.historyIndex)
    say(act.entry)
    setChangeSeq((n) => n + 1)
    return true
  }, [busy, saving, goBackTo, say])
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
  useEffect(() => {
    if (!unsaved || typeof window === 'undefined') return undefined
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  return {
    state, transcript, rb, busy, saving, acked, setAcked, needsAck, questions, changeSeq,
    previewDefinition, send, flipTo, readingTo, stop, undo, goBackTo, goBackToEntry, stepActionOf, steps, save, discard, dirty, restored, recovered, dropped, editing,
    setStyle, setLooks, checkCode, applyCode,
    settleOffer, startNew,
    continuing, rest, addRest,
    workingScript: state.working ? null : currentScriptOf(transcript),
    stage, allowanceLeft, settings, setNumber, keepVariant, savedVersions, savedVersionsError, loadVersions, restoreVersion,
    canUndo: state.history.length > 0 && !busy && !saving,
    canSave: dirty && !busy && !saving && (!needsAck.length || acked),
    canSaveAsNew: editing && !!state.working && !busy && !saving && (!needsAck.length || acked),
  }
}
