// app/src/components/chart/builder/authoring/authoringSession.js
//
// ─── ⭐ M3 S1 — THE ONE CONVERSATIONAL AUTHORING PIPELINE, OUT OF REACT ────────────
//
// The Create Indicator conversation's turn, Undo, Save and restore steps, moved VERBATIM
// out of `studio/useIndicatorConversation.js` so the dock and UCT Agent (through
// `builder/agentAuthoring.js`) run the SAME code (AGENT-M3-CONTRACT §1.2, §3.1, D1).
// It owns nothing mathematical — every step is Track A's seams, unchanged:
//
//   preflight → (a name-only message: renamePatch) → converseTurn → classifyTurn →
//   withMemberName → applyTurn → readback → storeConversation / attachConversation /
//   armConversationAlerts
//
// ⛔ NO REACT, NO STATE OF ITS OWN. Each function takes the conversation it works on and
// returns what happened: the next authoring state (or null — untouched), the transcript
// entries to append (without ids; the caller numbers them) and whether the change resets
// the preview acknowledgement. The hook keeps its React state; the Agent keeps nothing
// but the session the store already holds.

import { newAuthoringState, applyTurn, undo as undoState, undoTo as undoToState, readback, isDirty } from './index'
import { openAuthoringState, HISTORY_MAX, scriptTakesBench, steppedAside } from './authoringState'
import { PATCH_CONTRACT, PATCH_LIMITS } from './patchValidate'
import { parseFormula, withoutGuardIds } from '../../engine/ast/parse'
import { converseTurn, STOPPED_GATE, distinctNotUnderstood } from './converseClient'
import { classifyTurn, OUTCOMES } from './turnOutcome'
import { liveOffer, withoutOffer } from './builtInOffer'
import { settleScript, checkScript as defaultCheckScript } from './scriptAnswer'
import { preflight } from './preflight'
import { readSession, clearSession } from './conversationSessions'
import { storeConversation, attachConversation, armConversationAlerts } from '../conversationSave'
import { stampSemantics } from '../../engine/definitionSemantics'
import { OUTPUT_TYPES } from '../../engine/outputType'
import { STUDIO_PREVIEW_DEF_ID } from '../studio/chartPreview'
import { memberError, memberSaveError, memberRefusal, chartRefusalWords } from './memberWords'
import { readingPatch } from './readings'
import { logStudioAction, definitionKinds, clientFailureOf } from './studioTelemetry'
import { outputNamer, slotWords } from './readback'
import { soleCueName, memberCueNames, derivedRowName } from './derivedName'
import { settingPatch, settingRefusal } from './derivedSettings'
import { renamePatch, withMemberName } from './memberNamePatch'
import PATCH_SCHEMA from './patchSchema.json'
import { validateUserDefinitions } from '../../engine/nativeRegistry'
import { saveReceipt } from '../studio/saveOutcomeReceipt'
import { scriptOfDefinition, isUndoAsk, undoStepsOf, scriptUndoEntry, currentScriptOf } from './workingScript'
import { presetAskOf } from './stylePresets'
import { saidOfTables } from './tablePlace'

/** The member-facing type word for an output, keyed by the P1 type authority's own values. */
const TYPE_WORDS = Object.freeze({
  [OUTPUT_TYPES.SERIES]: 'Line', [OUTPUT_TYPES.CONDITION]: 'Condition',
  [OUTPUT_TYPES.EVENTS]: 'Events', [OUTPUT_TYPES.SCALAR]: 'Value',
})
export const typeWord = (t) => TYPE_WORDS[t] || 'Output'

/** The engine's own disclosures, in member words. Deterministic. */
function changeWords(c) {
  switch (c.kind) {
    case 'type-changed': return `${c.output} is now a ${typeWord(c.to).toLowerCase()} (was ${typeWord(c.from).toLowerCase()}).`
    case 'refused-on-chart': return `${c.output} can't be drawn here: ${chartRefusalWords(c.guard, c.text) || c.text}`
    case 'requests-cleared': return `Requests on ${c.output} were cancelled with it.`
    case 'intent-cleared': return `The signal choice on ${c.output} was cleared with it.`
    case 'paint-removed': return c.text ? `${c.output}: ${c.text}` : null
    case 'scan-moved': return `Running this over a list now reads ${c.output}: the line it read (${c.from}) was removed.`
    default: return null
  }
}

/** A refused engine error, without engine jargon (P3 UX: the ONE mapping,
 *  `memberError`). The code and the engine's message stay on the entry. */
const errorWords = (e, working = null) => memberError(e, { nameOf: working ? outputNamer(working) : null }).text

/**
 * The deterministic lines a UCT reply carries after a successful turn: what each
 * output now computes, then anything assumed THIS turn.
 */
export function replyLines(rb, state, changes = []) {
  const lines = []
  for (const c of changes) { const w = changeWords(c); if (w) lines.push(w) }
  for (const o of rb.outputs || []) {
    if (o.phrase) lines.push(`${o.name || o.label} — ${o.phrase}`)
    else if (o.sentence) lines.push(o.sentence)
  }
  for (const a of state.assumptions || []) {
    if (a.revision !== state.revision) continue
    if (a.label !== undefined) lines.push(`Using ${slotWords(a.label)} ${a.value}.`)
    else if (a.source === 'engine') lines.push(`Default: ${a.text}.`)
  }
  return lines
}

/**
 * ⭐ 2026-11-21 — THE NOTES AN ANSWER CARRIES, for the dock to show with it.
 *
 * THE GAP (found by reading a live round against the dock): `replyLines` prints what was assumed about a
 * SETTING ("Using RSI period 14.") and the engine's defaults. An assumption written as a sentence was printed
 * by `readback().lines` only, which the "Describe it" box shows and the dock does not. So the door's own
 * notes about a build ("The count stops at 500 ...", "recomputed from 960 bars back ...") and the
 * assistant's stated assumptions reached no member in the dock: only the assistant's paragraph did.
 *
 * Two lists, never mixed, because they are two voices: `uct` is what the system itself says about what it
 * built (`by: 'uct'` on the wire), `assumed` is what the assistant says it took for granted. THIS turn's
 * only, like `replyLines`: an entry is the record of its own turn. An output is named only when the
 * indicator has more than one. ⛔ Data, not lines: `readback().lines` is what an Agent approval is sealed
 * on, and these do not belong in it twice.
 * @returns {{uct: string[], assumed: string[]} | null}  null when the turn carries neither
 */
export function notesOf(rb, state) {
  const outputs = (rb && Array.isArray(rb.outputs)) ? rb.outputs : []
  const on = (key) => {
    if (!key || outputs.length < 2) return ''
    const o = outputs.find((x) => x && x.key === key)
    const name = o && (o.name || o.label)
    return name ? ` (on ${name})` : ''
  }
  const uct = []
  const assumed = []
  for (const a of (state && state.assumptions) || []) {
    if (!a || a.revision !== state.revision) continue
    if (a.source === 'engine') continue                                // said by `replyLines`, in its own words
    // ⭐ an assumption about a SETTING keeps its sentence too: `replyLines` says the value ("Using period
    // 500."), and the sentence is what it MEANS ("The count stops at 500 ..."), which was shown nowhere
    const text = typeof a.text === 'string' ? a.text.replace(/\s+/g, ' ').trim() : ''
    if (!text) continue
    ;(a.source === 'uct' ? uct : assumed).push(`${text}${on(a.output)}`)
  }
  return uct.length || assumed.length ? { uct, assumed } : null
}

/** The noun a first build is counted in: its own type word when every output shares one, else "output". */
const BUILT_NOUNS = Object.freeze({ Line: ['line', 'lines'], Condition: ['condition', 'conditions'], Value: ['value', 'values'] })

/**
 * ⭐ 2026-11-20 (owner's choice, "names only") — THE FIRST ANSWER NAMES WHAT WAS BUILT AND POINTS AT THE CARD.
 *
 * THE GAP (seen in a live run's screenshots): on the first build the conversation and the summary card
 * directly under it said the same engine sentences twice ("Williams %R (9) — a number on every bar: ..."),
 * and on a laptop-height window that pushed the card's settings below the fold.
 *
 * The first answer now carries ONE line for the outputs: how many, and their names. The card keeps the
 * engine's full description of each (it is the same read-back, of the same definition, one glance down).
 * ⛔ ONLY THE DESCRIPTIONS MOVE. Everything else a reply carries stays in the conversation, in the order
 * `replyLines` gives it: what the engine disclosed about this change (an output that cannot be drawn on
 * this chart, a request that was cancelled) and what was assumed this turn.
 * ⛔ A LATER CHANGE IS UNTOUCHED (P3S): it shows the engine's read-back of the result in full, because by
 * then the conversation is the record of what each turn did.
 * A build with nothing to name says what `replyLines` says: there is nothing to point at.
 */
export function createdLines(rb, state, changes = []) {
  const read = rb && Array.isArray(rb.outputs) ? rb : { outputs: [] }
  const outputs = read.outputs
  const full = replyLines(read, state || {}, changes)
  const names = outputs.map((o) => o && (o.name || o.label || o.key)).filter((n) => typeof n === 'string' && n.trim())
  if (names.length === 0 || names.length !== outputs.length) return full
  const described = new Set(outputs.map((o) => (o.phrase ? `${o.name || o.label} — ${o.phrase}` : o.sentence)).filter(Boolean))
  const rest = full.filter((line) => !described.has(line))
  const words = new Set(outputs.map((o) => typeWord(o.type)))
  const [one, many] = (words.size === 1 && BUILT_NOUNS[[...words][0]]) || ['output', 'outputs']
  return [`Built ${names.length} ${names.length === 1 ? one : many}: ${names.join(', ')}. Details below.`, ...rest]
}

export const NOTHING_CHANGED = 'Nothing on the chart changed.'
/** What the dock says after the member pressed Stop. The request left the browser, so the
 *  server may still have worked on it: said plainly, because it can count toward the day. */
export const STOPPED_LINE = 'Stopped. A request that was already sent can still count toward today\'s allowance.'

/** ⭐ PHASE 4 — the first line of an opened definition's conversation. */
export function openedEntry(open) {
  const def = open.def
  const name = (def && def.meta && def.meta.name) || open.defId
  // ⭐⭐ (2026-12-02) A SAVED SCRIPT INDICATOR OPENS AS THE WORKING SCRIPT (`workingScript.js`): the entry carries it, so
  // every turn changes it (the door's script lane, as an edit), and it is kept with the conversation like any entry
  const carried = scriptOfDefinition(def)
  if (carried) {
    return { id: 0, role: 'uct', kind: 'opened', carried,
      lines: [`Opened “${name}” (saved version ${open.version}), a ${carried.lane === 'js' ? 'JavaScript' : 'Pine'} script. `
        + 'Describe a change and the assistant changes its script. Nothing is saved until you save the new version.'] }
  }
  const st = openAuthoringState(def, { defId: open.defId, version: open.version })
  const rb = readback(st.working, st, {})
  return {
    id: 0, role: 'uct', kind: 'opened',
    lines: [`Opened “${name}” (saved version ${open.version}). Describe a change — nothing is saved until you choose Save.`,
      ...(rb.outputs || []).map((o) => (o.phrase ? `${o.name || o.label} — ${o.phrase}` : o.sentence)).filter(Boolean)],
  }
}

/**
 * The conversation kept under `sessionKey`, as it may be reopened.
 * ⭐ PHASE 4 — an EDIT's draft is restored only while it was opened from the version that
 * is STILL the stored one; a draft of an older version is stale and is dropped.
 * ⭐⭐ BATCH 1 — a draft kept across a reload (`recovered`) must still pass the registry's
 * own validation. Otherwise it is dropped — never opened over a newer saved definition.
 * @returns {{initial: object|null, dropped: {reason, from?, now?}|null}}
 */
export function restoreConversation(sessionKey, open = null) {
  const kept = readSession(sessionKey)
  if (!kept) return { initial: null, dropped: null }
  const st = kept.state
  if (open && !(st && st.defId === open.defId && st.baseVersion === open.version)) {
    clearSession(sessionKey)
    return { initial: null, dropped: kept.recovered || (st && isDirty(st))
      ? { reason: 'stale', from: st && st.baseVersion, now: open.version } : null }
  }
  if (kept.recovered && st && st.working && validateUserDefinitions([st.working]).errors.length) {
    clearSession(sessionKey)
    return { initial: null, dropped: { reason: 'invalid' } }
  }
  return { initial: kept, dropped: null }
}

/** The authoring state a conversation starts from (restored, opened, or new). */
export function initialConversationState(initial, open = null) {
  if (initial && initial.state) return initial.state
  if (!(open && open.def)) return newAuthoringState()
  // ⭐⭐ (2026-12-02) a saved SCRIPT indicator is no formula: nothing is on the bench (the view is empty, so the door's
  // script lane answers), and the opened entry carries the script. The ids say which saved indicator this is.
  if (scriptOfDefinition(open.def)) {
    return Object.freeze({ ...newAuthoringState(), defId: open.defId, baseVersion: Number.isInteger(open.version) ? open.version : null })
  }
  return openAuthoringState(open.def, { defId: open.defId, version: open.version })
}

/** The transcript a conversation starts from. */
export function initialTranscript(initial, open = null) {
  // ⭐ A RESTORED CONVERSATION OFFERS NOTHING: an offer was for the chart as it stood when the
  // answer arrived (`builtInOffer.js`, rule 3). The words stay; the button does not come back.
  if (initial && initial.transcript) return initial.transcript.map(withoutOffer)   // a script entry keeps its text: opening it re-checks it
  return open && open.def ? [openedEntry(open)] : []
}

/** Is there anything to keep? A fresh, untouched conversation — or an opened, untouched
 *  definition — is not stored, so opening and closing an empty dock leaves no session. */
export function hasSomethingToKeep({ state, transcript, open = null }) {
  if (!transcript.length && !state.working) return false
  if (open && !isDirty(state) && transcript.length <= 1) return false
  return true
}

/**
 * THE LOCAL HALF OF A TURN — no request leaves the browser.
 *  · SLICE 2 PRE-FLIGHT: an explicit other-symbol / other-timeframe request is answered
 *    here (no model call, no cost; the server runs the same rules on every turn).
 *  · BATCH 1: a message that only NAMES it ("Call it Swing Line", any turn) is the
 *    ordinary `rename_definition` op: deterministic, same lineage, one revision, one undo step.
 * @returns null when the model must be asked, else
 *          `{ok, entries, state: next|null, changed}` (see `modelTurn`).
 */
export function localTurn(before, words, { sym = null, tf = null, gateCtx = {}, transcript = null } = {}) {
  const caught = preflight(words, { sym, tf })
  if (caught) {
    return { ok: false, state: null, changed: false,
      entries: [{ role: 'uct', kind: 'unsupported', preflight: true, gate: caught.gate, lines: [caught.reason, NOTHING_CHANGED] }] }
  }
  // ⭐⭐ (2026-12-02) "undo" ABOUT THE WORKING SCRIPT goes back to the version before it, here, with no call (a writer
  // asked to undo would rewrite from memory); with no earlier version, that is said and nothing changes
  if (!before.working && transcript && isUndoAsk(words)) {
    // ⭐ (2026-12-11) a counted undo walks the same stack that many times: each went-back entry stands for its version
    const steps = undoStepsOf(words)
    let back = null
    let went = 0
    let list = transcript
    let spent = false                              // asked to go back further than this script has versions
    for (let k = 0; k < steps; k += 1) {
      const e = scriptUndoEntry(list)
      if (!e) break
      if (!e.wentBack) { spent = true; if (!back) back = e; break }
      back = e
      went += 1
      list = [...list, e]
    }
    // ⭐⭐ (2026-12-22) THE VERSION BEFORE A SCRIPT THAT TOOK THE FORMULA'S PLACE IS THE FORMULA (`modelTurn`,
    // `authoringState.scriptTakesBench`): a typed "undo" with no earlier script to go back to puts it back on the bench,
    // as the Undo button does. ⚰️ Without this it was answered "there is no earlier version of this script".
    if (spent && originalBehind(before, transcript)) {
      const out = undoTurn(before, gateCtx)
      return { ok: true, state: out.state, changed: true, entries: [out.entry] }
    }
    if (back && back.wentBack && steps > 1) {
      const line = went < steps ? `Went back ${went} change${went === 1 ? '' : 's'}; there is no earlier version of this script.`
        : `Went back ${went} changes.`
      // (2027-01-01, edit_followup-007) a script entry can hold both, and the dock reads `said`: with `lines` alone changed
      // an undo of two was told as an undo of one
      back = { ...back, ...(back.lines ? { lines: [line] } : {}), ...(back.said || !back.lines ? { said: line } : {}) }
    }
    if (back) return { ok: !!back.wentBack, state: null, changed: false, entries: [back], script: true }
  }
  const typedUndo = typedUndoTurn(before, words, gateCtx)
  if (typedUndo) {
    // ⭐ learning loop P1: a TYPED undo is the same trouble signal as the Undo press (`useIndicatorConversation.undo`)
    if (typedUndo.ok) logStudioAction(before.lineage, 'undone', { surface: 'studio' })
    return typedUndo
  }
  // ⭐⭐ VISUAL STEP 6: "make it neon", "minimal look" restyle the bench here, with no call: the ordinary
  // `set_style_preset` op, so the same words give the same look on every lane, whatever the model would have said
  const look = presetTurn(before, words, gateCtx)
  if (look) return look
  const soleName = before.working ? soleCueName(words) : null
  if (!soleName) return null
  return renameTurn(before, soleName, { gateCtx, memberWords: words })
}

/** Is the working script one that took a formula's place on the bench, with that formula one Undo away? Read off the
 *  bench (`steppedAside`), not the script's mark: an edit of the rewrite is an ordinary script answer. */
export function originalBehind(state, transcript) {
  return !!(currentScriptOf(transcript) && steppedAside(state))
}

/** Said when an Undo puts back the formula a script had taken the place of. */
export const ORIGINAL_BACK_LINE = 'Undid the last change: your original indicator is back on the chart, and the script that took its place is no longer drawn.'
/** What takes the bench when a script the door wrote in the formula's place ran here (`scriptTakesBench`), else null:
 *  only a `replaces_bench` script that RAN (a definition came of it), over a formula that is still the one asked about. */
export function benchAfterScript(before, now, settled) {
  const js = settled && settled.entry && settled.entry.jsScript
  if (!settled || !settled.definition || !js || js.replacesBench !== true || js.runs !== true) return null
  if (!now || !now.working || !before || now.revision !== before.revision) return null
  return scriptTakesBench(now)
}

/** Said when a look was applied (the preset's own name, as the member would say it). */
export const LOOK_WORDS = Object.freeze({ minimal: 'minimal', neon: 'neon', terminal: 'terminal', print: 'print-friendly',
  colourblind: 'colour-blind safe' })

/**
 * ⭐⭐ VISUAL STEP 6 (2026-12-08) — A PLAIN-WORDS LOOK, DETERMINISTIC. A sentence that only asks for a look
 * (`stylePresets.presetAskOf`) is the ordinary `set_style_preset` op through the engine door: one revision, one Undo
 * step, no model call. Shared by every door (`localTurn`: the studio and the agent; `ConverseBox`).
 * @returns null when the words ask for no look or nothing is on the bench, else a `localTurn` result.
 */
export function presetTurn(before, words, gateCtx = {}) {
  if (!before || !before.working) return null
  const preset = presetAskOf(words)
  if (!preset) return null
  const patch = { contract: PATCH_CONTRACT, baseRevision: before.revision, disposition: 'change',
    ops: [{ op: 'set_style_preset', preset }], assumptions: [] }
  const out = applyTurn(before, patch, { gateCtx, memberWords: words })
  if (out.result.status !== 'applied') {
    const errors = out.result.errors || []
    return { ok: false, state: null, changed: false, errors, preset,
      entries: [{ role: 'uct', kind: 'refusal', codes: errors.map((e) => e.code),
        lines: [...errors.map((e) => errorWords(e, before.working)), NOTHING_CHANGED] }] }
  }
  return { ok: true, state: out.state, changed: true, preset, changes: (out.result.changes || []).map((c) => ({ ...c })),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true,
      lines: [`Changed to the ${LOOK_WORDS[preset] || preset} look.`] }] }
}

/** Said when a typed "undo" finds no earlier build to go back to (the indicator on the bench stays). */
export const NO_EARLIER_BUILD = 'There is no earlier version of this indicator to go back to.'

/**
 * ⭐ (2026-12-06, diag fc76b4b class U) A TYPED "undo" ABOUT THE INDICATOR ON THE BENCH restores the build before
 * the last change, here, with no call: the writer was asked before, rewrote from memory and the preview was cleared.
 * ⛔ Never back to an EMPTY bench: with no earlier build, that is said and the indicator on the bench stays.
 * @returns null when the words are no undo or nothing is on the bench, else a `localTurn` result.
 */
export function typedUndoTurn(before, words, gateCtx = {}) {
  const steps = before && before.working ? undoStepsOf(words) : 0
  if (!steps) return null
  const prev = before.history.length ? before.history[before.history.length - 1] : null
  if (!prev || !prev.working) {
    return { ok: false, state: null, changed: false,
      entries: [{ role: 'uct', kind: 'undo', lines: [NO_EARLIER_BUILD, NOTHING_CHANGED] }] }
  }
  if (steps === 1) {
    const back = undoTurn(before, gateCtx)
    return { ok: true, state: back.state, changed: true, entries: [back.entry] }
  }
  // ⭐⭐ (2026-12-11, edit_followup-007) "undo the last two changes": back that many versions in ONE step, never to an
  // empty bench (the earliest version with a build is as far as it goes, and that is said)
  let index = Math.max(0, before.history.length - steps)
  while (index < before.history.length && !before.history[index].working) index += 1
  const out = goBackToTurn(before, index, gateCtx)
  if (!out) return null
  const short = out.steps < steps ? [`There ${out.steps === 1 ? 'was' : 'were'} only ${out.steps} earlier version${out.steps === 1 ? '' : 's'} with a build to go back to.`] : []
  return { ok: true, state: out.state, changed: true, entries: [{ ...out.entry, lines: [...out.entry.lines, ...short] }] }
}

/**
 * ⭐ THE ONE NAME-ONLY RENAME — the ordinary `rename_definition` op, applied by the engine with
 * no model call (same lineage, one revision, one undo step). `localTurn` runs it for a message
 * that only names the indicator; ⭐ M3 `agentAuthoring.renameDraft` runs it directly.
 * RENAME-ONLY BY CONSTRUCTION: the patch carries that one op, which changes only the name (and
 * the labels derived from it) — `renameOnly: true` marks exactly this path.
 * @returns `{ok, state: next|null, changed, entries, changes?, rename?: {from, to}, renameOnly?}`
 */
export function renameTurn(before, name, { gateCtx = {}, memberWords = null } = {}) {
  const out = applyTurn(before, renamePatch(before, name), { gateCtx, memberWords: memberWords ?? name })
  if (out.result.status === 'refused') {
    return { ok: false, state: null, changed: false, errors: out.result.errors || [],
      entries: [{ role: 'uct', kind: 'refusal', codes: (out.result.errors || []).map((e) => e.code),
        lines: [...(out.result.errors || []).map((e) => errorWords(e, before.working)), NOTHING_CHANGED] }] }
  }
  const changes = (out.result.changes || []).map((c) => ({ ...c }))
  const renamed = changes.find((c) => c.kind === 'renamed')
  return { ok: true, state: out.state, changed: true, changes, renameOnly: true,
    ...(renamed ? { rename: { from: renamed.from ?? null, to: renamed.to } } : {}),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true,
      lines: [`Renamed to “${out.readback.name || name}”.`] }] }
}

/**
 * ⭐ ONE SETTING CHANGED BY HAND (2026-11-17, `derivedSettings.js`) — a number of the working
 * indicator set from its own field, with no model call. The ordinary `set_slot` op through the
 * same engine door as a conversation turn: one revision, one Undo step, the name follows the
 * maths, the preview redraws.
 * @returns `{ok, state: next|null, changed, entries, stale?: true, errors?}` — `stale` when the
 *   setting no longer matches the working indicator (the caller re-derives and shows the new list)
 */
export function settingTurn(before, setting, value, { gateCtx = {} } = {}) {
  const refusal = settingRefusal(setting, value)
  if (refusal) {
    return { ok: false, state: null, changed: false, entries: [], message: refusal }
  }
  const patch = settingPatch(before, setting, value)
  if (!patch) return { ok: false, state: null, changed: false, entries: [], stale: true }
  const out = applyTurn(before, patch, { gateCtx })
  if (out.result.status !== 'applied') {
    const errors = out.result.errors || []
    return { ok: false, state: null, changed: false, entries: [], errors,
      // a `schema:` refusal's sentence is about the assistant's patch; this one was typed by hand
      message: errors.length && !String(errors[0].code || '').startsWith('schema:')
        ? errorWords(errors[0], before.working) : 'That value could not be applied.' }
  }
  return { ok: true, state: out.state, changed: true, changes: (out.result.changes || []).map((c) => ({ ...c })),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true, bySetting: true,
      lines: [`Set ${setting.caption} ${setting.role} from ${setting.value} to ${value}.`] }] }
}

/**
 * ⭐ DESIGN A (2026-12-05) — A "HOW I READ YOUR ASK" CHIP CHANGED BY A PRESS. The reading's sibling shape
 * (`readings.js`) as one compare-and-set `set_output_tree` through the same engine door as every turn:
 * one revision, one Undo step, NO model call. A choice that needs judgement (a `message`) is not a
 * reading turn: the caller sends it as a flip. The engine refusing the sibling changes nothing.
 * @returns `{ok, state: next|null, changed, entries, stale?: true, message?}`
 */
export function readingTurn(before, reading, choiceKey, { gateCtx = {} } = {}) {
  const choice = reading && (reading.choices || []).find((c) => c.key === choiceKey)
  if (!choice || !choice.tree) return { ok: false, state: null, changed: false, entries: [], message: 'That reading needs a message turn.' }
  const patch = readingPatch(before, reading, choice)
  if (!patch) return { ok: false, state: null, changed: false, entries: [], stale: true }
  const out = applyTurn(before, patch, { gateCtx })
  if (out.result.status !== 'applied') {
    return { ok: false, state: null, changed: false, entries: [], errors: out.result.errors || [],
      message: "I couldn't build that reading, so nothing changed." }
  }
  return { ok: true, state: out.state, changed: true, changes: (out.result.changes || []).map((c) => ({ ...c })),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true, bySetting: true, byReading: reading.id,
      lines: [`Changed: ${reading.topic || 'the reading'} is now ${choice.label}.`] }] }
}

/**
 * ⭐ G9 — TWO SETTINGS CHANGED TOGETHER (a walk-forward combination kept): the same compare-and-set
 * `settingPatch` per setting, joined into ONE patch through the same engine door, so the pair is one
 * revision and one Undo step and can never land half. A change to a value the setting already has is
 * dropped; one change left is `settingTurn` itself.
 * @param {{setting: object, value: number}[]} changes
 */
export function settingsTurn(before, changes, { gateCtx = {} } = {}) {
  const list = (Array.isArray(changes) ? changes : []).filter((c) => c && c.setting && c.value !== c.setting.value)
  if (list.length === 1) return settingTurn(before, list[0].setting, list[0].value, { gateCtx })
  if (!list.length) return { ok: false, state: null, changed: false, entries: [], message: 'That is the indicator as it is now.' }
  for (const c of list) {
    const refusal = settingRefusal(c.setting, c.value)
    if (refusal) return { ok: false, state: null, changed: false, entries: [], message: `${c.setting.caption}: ${refusal}` }
  }
  const patches = list.map((c) => settingPatch(before, c.setting, c.value))
  if (patches.some((p) => !p)) return { ok: false, state: null, changed: false, entries: [], stale: true }
  const patch = { ...patches[0], ops: patches.flatMap((p) => p.ops) }
  const out = applyTurn(before, patch, { gateCtx })
  if (out.result.status !== 'applied') {
    const errors = out.result.errors || []
    return { ok: false, state: null, changed: false, entries: [], errors,
      message: errors.length && !String(errors[0].code || '').startsWith('schema:')
        ? errorWords(errors[0], before.working) : 'Those values could not be applied together.' }
  }
  return { ok: true, state: out.state, changed: true, changes: (out.result.changes || []).map((c) => ({ ...c })),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true, bySetting: true,
      lines: list.map((c) => `Set ${c.setting.caption} ${c.setting.role} from ${c.setting.value} to ${c.value}.`) }] }
}

/**
 * ⭐ (2026-12-02) ONE OUTPUT'S LOOK CHANGED BY HAND (the settings window's Style rows): the ordinary `set_style` op
 * through the same engine door as a turn, so it is one revision and one Undo step and the preview redraws. `change`
 * is any of `{hidden, style, color, lineStyle, width}` (the patch schema's own words); nothing else is sent.
 * @returns `{ok, state|null, changed, entries, message?}`
 */
export function styleTurn(before, output, change, { gateCtx = {} } = {}) {
  return looksTurn(before, [{ output, change }], { gateCtx })
}

/** The ops for one output's look. A MARKS output keeps its marks: its colour is its marker's (`set_marker`), and its
 *  visibility the ordinary `set_style hidden`; a line, histogram or area output takes `set_style` whole. */
function lookOps(def, output, change) {
  const allowed = ['hidden', 'style', 'color', 'lineStyle', 'width']
  const picked = Object.fromEntries(Object.entries(change || {}).filter(([k, v]) => allowed.includes(k) && v !== undefined))
  if (typeof output !== 'string' || !Object.keys(picked).length) return []
  const plot = ((def && def.plots) || []).find((p) => p && p.key === output)
  if (plot && plot.style === 'markers' && plot.marker) {
    const ops = []
    if (picked.color) {
      const m = plot.marker
      ops.push({ op: 'set_marker', output, shape: m.shape || 'circle', ...(m.position ? { position: m.position } : {}),
        ...(typeof m.text === 'string' && m.text ? { text: m.text } : {}), color: picked.color })
    }
    if (picked.hidden !== undefined) ops.push({ op: 'set_style', output, hidden: picked.hidden })
    return ops
  }
  return [{ op: 'set_style', output, ...picked }]
}

/**
 * ⭐ (2026-12-02) SEVERAL OUTPUTS' LOOKS AT ONCE (the settings window's Defaults menu: reset, load my defaults), as ONE
 * patch: one revision, one Undo step.
 * @param {{output: string, change: object}[]} changes
 */
export function looksTurn(before, changes, { gateCtx = {} } = {}) {
  if (!before || !before.working) return { ok: false, state: null, changed: false, entries: [], message: 'Nothing to change.' }
  const ops = (Array.isArray(changes) ? changes : []).flatMap((c) => lookOps(before.working, c && c.output, c && c.change))
  if (!ops.length) return { ok: false, state: null, changed: false, entries: [], message: 'Nothing to change.' }
  const patch = { contract: PATCH_CONTRACT, baseRevision: before.revision, disposition: 'change', ops, assumptions: [] }
  const out = applyTurn(before, patch, { gateCtx })
  if (out.result.status !== 'applied') {
    const errors = out.result.errors || []
    return { ok: false, state: null, changed: false, entries: [], errors,
      message: errors.length && !String(errors[0].code || '').startsWith('schema:') ? errorWords(errors[0], before.working) : 'That look could not be applied.' }
  }
  return { ok: true, state: out.state, changed: true, changes: (out.result.changes || []).map((c) => ({ ...c })),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true, bySetting: true, lines: ['Changed how it looks.'] }] }
}

/**
 * ⭐ (2026-12-02) THE CODE TAB: an output's formula typed by hand. Each changed line is parsed by the engine's own
 * parser (`parseFormula`) and sent as the ordinary `set_output_tree` op through the same door as a turn, every line as
 * ONE patch (one revision, one Undo step). `dryRun` checks without committing: the live status line under the code.
 * @param {Record<string, string>} sources  output key -> formula text (only the outputs that changed)
 * @returns `{ok, state|null, changed, entries, message?, unchanged?: true}`
 */
export function codeTurn(before, sources, { gateCtx = {}, dryRun = false } = {}) {
  const keys = Object.keys(sources || {})
  if (!before || !before.working) return { ok: false, state: null, changed: false, entries: [], message: 'There is no indicator to change yet.' }
  if (!keys.length) return { ok: true, state: null, changed: false, entries: [], unchanged: true }
  const ops = []
  for (const key of keys) {
    const parsed = parseFormula(String(sources[key] || ''))
    if (!parsed.ok) {
      const name = outputNamer(before.working)(key) || key
      return { ok: false, state: null, changed: false, entries: [], output: key,
        message: `${name}: this line could not be read (${withoutGuardIds(String(parsed.error || 'it is not a formula'))}).` }
    }
    ops.push({ op: 'set_output_tree', output: key, tree: parsed.ast })
  }
  const patch = { contract: PATCH_CONTRACT, baseRevision: before.revision, disposition: 'change', ops, assumptions: [] }
  const out = applyTurn(before, patch, { gateCtx })
  if (out.result.status !== 'applied') {
    const errors = out.result.errors || []
    return { ok: false, state: null, changed: false, entries: [], errors,
      message: errors.length ? errorWords(errors[0], before.working) : 'That formula could not be applied.' }
  }
  if (dryRun) return { ok: true, state: null, changed: false, entries: [] }
  return { ok: true, state: out.state, changed: true, changes: (out.result.changes || []).map((c) => ({ ...c })),
    entries: [{ role: 'uct', kind: 'patched', revision: out.state.revision, updated: true, bySetting: true,
      lines: [keys.length === 1 ? 'Changed the formula by hand.' : `Changed ${keys.length} formulas by hand.`] }] }
}

/**
 * ⭐ (2026-12-02) A PICKED FLIP IS ONE STEP ON TOP OF THE READING IT REPLACED. The flip's turn is re-issued against the
 * indicator as it was before the build (so the door patches what it built), but the step it lands as keeps the
 * reading it replaced on the stack: Undo after a chip pick goes back to the previous reading, not to before the build.
 * `next` is the state the flip's turn produced, `prev` the state the member was looking at when they picked.
 */
export function stackFlipOn(next, prev) {
  if (!next || !prev || !Array.isArray(prev.history)) return next
  const snapshot = Object.freeze({
    revision: prev.revision, working: prev.working, intent: prev.intent, requests: prev.requests,
    assumptions: prev.assumptions, questions: prev.questions,
  })
  return Object.freeze({ ...next, history: [...prev.history, snapshot].slice(-HISTORY_MAX) })
}

/** ⭐⭐ (2026-12-12, canary BASE + BATCH: 122 of 148 formula replies were shown cut mid-sentence) THE MEMBER READS THE WHOLE
 *  REPLY. The limit was 400 characters (2026-11-16, when replies were one sentence); a formula's reply is 500 to 600 now, so
 *  its end (what can be changed, the next step, UCT's own check) was never seen, while a script's reply was shown whole. The
 *  limit is the contract's own, which the door already keeps: nothing it sends is cut here. */
export const SAID_MAX = PATCH_SCHEMA.properties.reply.maxLength

/** The assistant's description of a change, as plain bounded text; '' when there is none. */
export function saidOf(reply) {
  // the line breaks stay: a short list reads as one (2026-12-12)
  const t = typeof reply === 'string' ? reply.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : ''
  if (t.length <= SAID_MAX) return t
  const head = t.slice(0, SAID_MAX)
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '))
  return end > 0 ? head.slice(0, end + 1) : `${head.slice(0, SAID_MAX - 1).trimEnd()}…`       // at a sentence, never inside one
}

/**
 * ⭐⭐ (2026-12-02, variety set V149) HOW MANY OPS THE DOCK MAY STILL ADD TO THE DOOR'S PATCH. The renames added here
 * (`withCreateName`, `withCreateLabels`) are validated WITH the door's own ops, against the same contract cap the door
 * answered under (`PATCH_LIMITS.maxOps`). A 9-op answer with a name and labels added came to 15 and the whole build was
 * refused as "patch.ops: at most 12", a count the door never saw. A kept name or label is a nicety: it only fills the
 * room the door's patch leaves, and never pushes a valid patch over the cap.
 */
export function opsRoom(envelope) {
  const max = (PATCH_LIMITS && PATCH_LIMITS.maxOps) || 12
  return Math.max(0, max - ((envelope && Array.isArray(envelope.ops)) ? envelope.ops.length : 0))
}

/** PACKAGE 3: `envelope` with its `create` name kept as a custom name (see modelTurn), else the SAME envelope. */
function withCreateName(envelope, words, accept) {
  if (!envelope || !Array.isArray(envelope.ops)) return envelope
  if (opsRoom(envelope) < 1) return envelope
  if (soleCueName(words) || memberCueNames(words).length) return envelope
  if (envelope.ops.some((o) => o && o.op === 'rename_definition')) return envelope
  const created = envelope.ops.find((o) => o && o.op === 'create')
  const name = created && typeof created.name === 'string' ? created.name.replace(/\s+/g, ' ').trim() : ''
  let ok = false
  try { ok = !!name && accept(name) === true } catch { ok = false }
  return ok ? { ...envelope, ops: [...envelope.ops, { op: 'rename_definition', name }] } : envelope
}

/** `envelope` with the assistant's label kept, as a CUSTOM label, for each line of its `create` that
 *  `accept(label, key)` takes; else the SAME envelope. A line the patch already renames, or whose
 *  label the member gave in their own words, is the engine's to settle (derivedName.js). */
function withCreateLabels(envelope, words, accept) {
  if (!envelope || !Array.isArray(envelope.ops)) return envelope
  const created = envelope.ops.find((o) => o && o.op === 'create')
  if (!created || !Array.isArray(created.outputs)) return envelope
  const given = new Set(memberCueNames(words).map((t) => t.toLowerCase()))
  const renamed = new Set(envelope.ops.filter((o) => o && o.op === 'rename_output').map((o) => o.output))
  const extra = []
  created.outputs.forEach((o, j) => {
    const key = o && (o.key || (j === 0 ? 'value' : null))
    const label = o && typeof o.label === 'string' ? o.label.replace(/\s+/g, ' ').trim().replace(/[.]+$/, '') : ''
    if (!key || !label || renamed.has(key) || given.has(label.toLowerCase())) return
    let ok = false
    try { ok = accept(label, key) === true } catch { ok = false }
    if (ok) extra.push({ op: 'rename_output', output: key, label })
  })
  const kept = extra.slice(0, opsRoom(envelope))           // only the room the door's patch leaves (V149)
  return kept.length ? { ...envelope, ops: [...envelope.ops, ...kept] } : envelope
}

/**
 * The envelope a NEW indicator is applied with, once the question "whose name?" is answered.
 * `keep(name, { derivedName })` is asked with the name the engine WOULD derive (a dry run of the same
 * patch against the same state; `applyTurn` writes nothing). Used by the dock (`modelTurn`) and by the
 * New formula window's Describe box (`ConverseBox`), so the two cannot answer differently.
 * ⛔ The caller decides WHETHER this turn creates the indicator; this only decides the name.
 */
export function nameFromAssistant(state, envelope, words, gateCtx, keep, keepLabel = null) {
  // ⭐ 2026-11-17 — `keepLabel(label, { derivedLabel })` asks the same of each LINE's label, with
  // the label the engine would derive for that line in the same dry run. A patch the engine would
  // refuse derives nothing, and then no label is kept: the refusal is the turn's answer.
  const wantsName = typeof keep === 'function'
  const wantsLabels = typeof keepLabel === 'function'
  if (!wantsName && !wantsLabels) return envelope
  let ctx = { derivedName: null }
  let derivedLabels = null
  try {
    const dry = applyTurn(state, envelope, { gateCtx, memberWords: words })
    const w = dry && dry.state && dry.state.working
    ctx = { derivedName: (w && w.meta && typeof w.meta.name === 'string') ? w.meta.name : null }
    if (w && Array.isArray(w.plots)) {
      derivedLabels = new Map(w.plots.map((p) => [p.key, typeof p.label === 'string' ? p.label : null]))
      // ⚠️ THE FIRST LINE IS ASKED DIFFERENTLY. Its stored label is empty, which means "follow the
      // indicator's name" (derivedName.js), so what the document shows for it is the NAME, not
      // this line's own maths. Of ONE line that is right, and its label is left alone: the
      // indicator's name is the line's name. Of SEVERAL, "Stochastic Oscillator" beside "%D" is
      // the wrong pair, so the first line is asked against its own formula's label.
      const first = w.plots[0]
      if (first) {
        const compute = w.compute || {}
        const ast = (compute.trees && compute.trees[first.key]) || compute.ast || null   // one line stores `ast` alone
        if (w.plots.length > 1 && ast) derivedLabels.set(first.key, derivedRowName({ key: first.key, ast }))
        else derivedLabels.delete(first.key)
      }
    }
  } catch { ctx = { derivedName: null }; derivedLabels = null }
  const named = wantsName ? withCreateName(envelope, words, (n) => keep(n, ctx)) : envelope
  if (!wantsLabels || !derivedLabels) return named
  return withCreateLabels(named, words, (label, key) => derivedLabels.has(key) && keepLabel(label, { derivedLabel: derivedLabels.get(key) }))
}

/** The H15 capability's answer to "what does my saved <indicator> say on <TICKER>" (`definition.valueOn`), loaded
 *  when first asked (the Compass's module: ONE answer path for both doors). */
async function defaultAnswerSavedValue({ indicator, ticker }) {
  const { answerValue } = await import('../../../../agent/capabilities/definitionValue')
  return answerValue({ indicator, ticker })
}
/** Said when that answer could not be produced at all (its own refusals are said by it, by name). */
export const SAVED_VALUE_UNREAD = 'I couldn’t read your saved indicator’s value just now, so no value is stated. Try again in a moment.'

/** The door's whole-turn ceiling (`definition_conversation.TURN_CEILING_S`) and the margin a repair keeps, in ms. */
export const TURN_CEILING_MS = 90_000
export const TURN_MARGIN_MS = 5_000
/** ⭐⭐ (2026-12-12) How long a formula repair takes, measured on the thinking door: three in four end within this, text or
 *  picture (`definition_conversation.CALL_SECONDS`). It used to be taken for as long as the first call, so a build this
 *  engine refused after 43 s was never repaired. */
export const REPAIR_MS = 23_000

/**
 * (2026-12-07 diag 262168a) Does a browser-refusal repair fit the turn: the first call took `firstMs`, and a repair of
 * its own measured length (`REPAIR_MS`) ends inside `TURN_CEILING_MS` less `TURN_MARGIN_MS`?
 * @param {number} firstMs
 */
export function repairFitsTurn(firstMs) {
  const first = Number.isFinite(firstMs) && firstMs > 0 ? firstMs : 0
  return first + REPAIR_MS + TURN_MARGIN_MS <= TURN_CEILING_MS
}

/**
 * (2026-12-07 diag 614fe0d) The ONE concrete next step after this engine refused a change and no repair was made: read
 * off the refusal's own codes, never the model's words.
 * @param {Array<{code?: string}>} errors
 */
export function refusalNextStep(errors) {
  const codes = (errors || []).map((e) => String((e && e.code) || ''))
  if (codes.includes('budget:series')) {
    return 'Next step: ask for fewer separate symbols or data series in one indicator (or split it into two indicators), and it can be built.'
  }
  if (codes.some((c) => c.startsWith('calc-tf:'))) {
    return 'Next step: ask for it on the chart’s own timeframe, or switch the chart to the timeframe you want and ask again.'
  }
  if (codes.includes('budget:lookback')) return 'Next step: ask for a shorter look-back (fewer bars), and it can be built.'
  if (codes.includes('budget:nodes')) return 'Next step: ask for a simpler version, one part at a time, and it can be built.'
  return 'Next step: ask again for one part of the change at a time, and it can be built.'
}

/**
 * The refusal's reply: what this engine refused, in its own words, then `refusalNextStep`. Deterministic.
 * @param {Array<object>} errors
 * @param {object|null} [working]
 */
export function refusalReply(errors, working = null) {
  const words = (errors || []).map((e) => errorWords(e, working)).filter(Boolean)
  return [...(words.length ? words : ['That change could not be applied.']), refusalNextStep(errors)].join(' ')
}

/** The refusal entry with `refusalNextStep` before its notes and `refusalReply` as the turn's reply. */
function refusalWithNextStep(refusal, errors, working, gaps) {
  const entry = refusal.entries[0]
  const lines = [...entry.lines.slice(0, entry.lines.length - gaps.length - 1), refusalNextStep(errors), ...gaps, NOTHING_CHANGED]
  const reply = refusalReply(errors, working)
  return { ...refusal, reply, entries: [{ ...entry, reply, lines }] }
}

/**
 * THE MODEL HALF OF A TURN — one `/converse` call; the server declares what the turn is
 * (`classifyTurn`). ANSWER / UNSUPPORTED / REFUSED are the assistant's words and nothing
 * else (the state is not touched); CLARIFY records its questions; only a CHANGE reaches
 * the engine, which refuses a stale or invalid patch atomically.
 * @param {object} before       the state the request was built from
 * @param {Function} current    returns the state NOW (applied against after the await)
 * @returns `{ok, entries, state: next|null, changed}` — `changed`: a new revision of the
 *          definition (the preview acknowledgement resets, the "updated" cue fires).
 */
/** ⭐⭐ (2026-12-10, picture round 2) a script answer's one planned follow-up (`converseClient.nextStepOf`), on its entry */
function plannedStep(res, image = null) {
  return { ...(res && res.nextStep ? { nextStep: res.nextStep } : {}), 
    // (the words of a turn with a picture say nothing without it, and a press sends the words alone: no such way out there)
    ...(res && res.couldBeNew === true && !image ? { couldBeNew: true } : {}) }
}

export async function modelTurn(before, current, words, { snippets = [], gateCtx = {}, converse = converseTurn, keepCreateName = null, keepCreateLabel = null, signal = null, browserRefusal = null, checkScript = undefined, chartOf = undefined, answerSavedValue = null, readings = null, script = null, image = null, asNew = false, onEvent = null } = {}) {
  // ⭐ (2026-12-01) `readings`: a pressed flip's own readings (`assumptionFlips.flipsOf`), sent with its message as G5 does
  // ⭐⭐ (2026-12-02) `script`: the WORKING SCRIPT (`workingScript.currentScriptOf`), sent with the turn and with every
  // repair of it, so the door's script lane changes that script instead of writing a new one from these words alone
  // ⭐⭐ (2026-12-10) `image`: a picture of a chart for THIS turn (`picturePick.js`), sent with the turn and with every
  // repair of it (a script the sandbox refused, a patch this engine refused), as ConverseBox sends it
  // ⭐⭐ (2026-12-12) `asNew`: the words are settled as a new indicator (`useIndicatorConversation.makeSeparate`), repairs included
  const carried = { ...(script ? { script } : {}), ...(image ? { image } : {}), ...(asNew ? { asNew: true } : {}) }
  const askedAt = Date.now()
  // (2026-12-25) `onEvent`: this turn said as it goes (`converseClient.CONVERSE_STREAM_ENDPOINT`), the first request only:
  // a repair below is asked the plain way
  const res = await converse({ message: words, state: before, gateCtx, snippets, signal, ...carried, ...(browserRefusal ? { browserRefusal } : {}), ...(readings ? { readings } : {}), ...(typeof onEvent === 'function' ? { onEvent } : {}) })
  // ⭐ STOP (2026-11-16) — the member stopped waiting. Whatever came back (or did not) is
  // NOT read: no reply, no patch, no refusal. Checked on the signal as well as the gate,
  // so an answer that landed in the same instant as the press is dropped too.
  if ((signal && signal.aborted) || (res && res.gate === STOPPED_GATE)) {
    return { ok: false, state: null, changed: false, outcome: 'stopped', stopped: true,
      entries: [{ role: 'uct', kind: 'stopped', lines: [STOPPED_LINE, NOTHING_CHANGED] }] }
  }
  const unclear = distinctNotUnderstood(res).map((n) => `I didn't understand "${n.clause || n.text || ''}"${n.reason ? ` — ${n.reason}` : ''}.`)
  const gaps = [...unclear, ...unavailableLines(res)]
  const turn = classifyTurn(res)
  const said = (ok, entry, extra = {}) => ({ ok, state: null, changed: false, entries: [entry], outcome: turn.outcome, ...extra })
  if (res && res.turn === 'js' && res.script && typeof res.script.source === 'string') {
    // ⭐⭐ (2026-12-01) THE SCRIPT LANE'S STAND-IN: a UCT JavaScript indicator, run in the sandbox ON THIS CHART
    // (`jsScriptAnswer.settleJs`, the Builder's own path), repaired with the sandbox's own error, and offered to the member
    // to draw and add. The verdict is the sandbox's. The working indicator is not touched.
    const { settleJs } = await import('./jsScriptAnswer')
    const settled = await settleJs(res,
      (refusal) => converse({ message: words, state: before, gateCtx, snippets, signal, ...carried, scriptRefusal: refusal }),
      { chart: typeof chartOf === 'function' ? chartOf() : null, cancelled: () => !!(signal && signal.aborted), words, prior: script ? script.source : null })
    if (signal && signal.aborted) {
      return { ok: false, state: null, changed: false, outcome: 'stopped', stopped: true,
        entries: [{ role: 'uct', kind: 'stopped', lines: [STOPPED_LINE, NOTHING_CHANGED] }] }
    }
    // ⭐⭐ (2026-12-22, rig idea M009) THE BENCH WRITTEN AGAIN AS A SCRIPT TAKES THE FORMULA'S PLACE (`replaces_bench`,
    // `definition_conversation._bench_rewrite_answer`). ⚰️ The flag only chose what later follow-ups edit, so the formula
    // went on drawing beside the script written to replace it: the old stop beside the new one. A script that ran here
    // is now the one indicator on the bench (one Undo step; the formula is the step before). One the sandbox refused
    // changes nothing: the formula stays and is still drawn.
    const taken = benchAfterScript(before, current(), settled)
    return said(!!settled.definition, { ...settled.entry, lines: [...settled.entry.lines, ...gaps], ...plannedStep(res, image) },
      { script: true, ...(taken ? { state: taken, changed: true, tookBench: true } : {}) })
  }
  if (turn.outcome === OUTCOMES.ANSWER && res && res.script && typeof res.script.pine === 'string') {
    // ⭐ THE ANSWER IS A SCRIPT (`scriptAnswer.js`): this window's own engine judges it. While it
    // does not run fully the engine's refusal goes back for a repair, a bounded number of times;
    // the entry leads with the ENGINE's verdict, whatever it is. The working indicator is not
    // touched: a script is opened in the script editor, never applied as a patch.
    // ⭐ `chartOf()` is the chart's bars and compute context NOW (asked per check: a repair is checked
    // on the bars of that moment), so the verdict is a real run on this chart (`scriptAnswer.checkScript`)
    const onChart = typeof chartOf === 'function'
      ? (pine, script, { cancelled } = {}) => (checkScript || defaultCheckScript)(pine, { chart: chartOf(), admission: script && script.admission, cancelled })
      : checkScript
    const settled = await settleScript(res,
      (refusal) => converse({ message: words, state: before, gateCtx, snippets, signal, ...carried, scriptRefusal: refusal }),
      { ...(onChart ? { check: onChart } : {}), cancelled: () => !!(signal && signal.aborted) })
    if (signal && signal.aborted) {
      return { ok: false, state: null, changed: false, outcome: 'stopped', stopped: true,
        entries: [{ role: 'uct', kind: 'stopped', lines: [STOPPED_LINE, NOTHING_CHANGED] }] }
    }
    return said(settled.verdict.runs, { ...settled.entry, lines: [...settled.entry.lines, ...gaps], ...plannedStep(res, image) }, { script: true, rounds: settled.rounds })
  }
  if (turn.outcome === OUTCOMES.ANSWER && res && res.savedValue) {
    // ⭐ 2026-11-30 — "what does my saved indicator ATR Extension say on NVDA": the door recognised the question and
    // handed back its two words. The answer is the H15 capability's own (`definitionValue.answerValue`: G11's server
    // cells for that indicator on that ticker, its refusals by name, its proof line), never a second computation and
    // never the door's placeholder sentence. Nothing about the working indicator changes.
    let text
    try {
      const out = await (answerSavedValue || defaultAnswerSavedValue)(res.savedValue)
      text = typeof out === 'string' ? out : String((out && out.text) || '')
    } catch {
      text = ''
    }
    if (signal && signal.aborted) {
      return { ok: false, state: null, changed: false, outcome: 'stopped', stopped: true,
        entries: [{ role: 'uct', kind: 'stopped', lines: [STOPPED_LINE, NOTHING_CHANGED] }] }
    }
    const lines = text.trim() ? text.split('\n').filter((l) => l.trim()) : [SAVED_VALUE_UNREAD]
    return said(true, { role: 'uct', kind: 'answer', reply: lines.join('\n'), lines: [...lines, ...gaps], savedValue: true })
  }
  if (turn.outcome === OUTCOMES.ANSWER) {
    // ⭐ an answer may OFFER one action (add one of UCT's own built-in indicators): kept on the
    // entry only when it names a built-in this window shipped with
    const offer = liveOffer(res && res.offer)
    return said(true, { role: 'uct', kind: 'answer', reply: turn.reply, lines: [turn.reply, ...gaps], ...(offer ? { offer } : {}) })
  }
  if (turn.outcome === OUTCOMES.UNSUPPORTED) {
    // ⭐ (2026-12-01, audit problem 8) ONE REPLY: a note naming a phrase the reply already explains is dropped. "UCT does
    // not serve price bars for ES futures" was followed by "“ES futures” is in UCT's screener data", which contradicted it.
    const reply = turn.reply || memberRefusal(turn.gate, turn.reason)
    const told = String(reply || '').toLowerCase()
    // (only where the reply is the door's own "no price bars for X": a reply that merely mentions the phrase keeps the note)
    const barsReply = turn.gate === 'unsupported:market-data'
    const notes = barsReply ? gaps.filter((g) => { const q = (g.match(/[“"]([^”"]+)[”"]/) || [])[1]; return !(q && told.includes(q.toLowerCase())) }) : gaps
    return said(false, { role: 'uct', kind: 'unsupported', preflight: !!turn.preflight, gate: turn.gate || null, reason: turn.reason || null,
      lines: [reply, ...notes, NOTHING_CHANGED] })
  }
  if (turn.outcome === OUTCOMES.REFUSED) {
    const failure = clientFailureOf(turn.gate)
    if (failure) logStudioAction(before.lineage, 'turn_failed', { surface: 'studio', failure })
    return said(false, { role: 'uct', kind: 'refusal', gate: turn.gate,
      reason: turn.reason || null,
      lines: [memberRefusal(turn.gate, turn.reason, { retryAfterS: res && res.retryAfterS }), ...gaps, NOTHING_CHANGED] }, { gate: turn.gate, reason: turn.reason })
  }
  // ⭐ BATCH 1 — a name the member gave in the same message rides in this envelope.
  const named = turn.outcome === OUTCOMES.CHANGE ? withMemberName(turn.envelope, words) : turn.envelope
  // ⭐ PACKAGE 3 seam (Agent, 2026-11-04 — AGENT-M3-CONTRACT §17): a caller that asks for it (`keepCreateName`, a
  // predicate — only UCT Agent passes one) keeps the model's `create` name as the definition's CUSTOM name, in the SAME
  // patch (an appended `rename_definition`: one revision, one Undo step). Only for the turn that CREATES the definition,
  // only when the member named nothing, and only for a name the predicate accepts. The dock never passes it: there,
  // `create` still takes the derived name (derivedName.js).
  // ⭐ 2026-11-16 — the predicate is also told the name the engine WOULD derive (a dry run of
  // the same patch against the same state; `applyTurn` writes nothing), so a caller can keep
  // the assistant's name only where the derived one is unreadable (`readableName.js`, the dock).
  // ⭐ 2026-11-17 — `keepCreateLabel` is the same seam for each line's label (`readableName.js`).
  const wantsName = (typeof keepCreateName === 'function' || typeof keepCreateLabel === 'function') && !before.working
  const envelope = wantsName ? nameFromAssistant(current(), named, words, gateCtx, keepCreateName, keepCreateLabel) : named
  const now = current()
  const out = applyTurn(now, envelope, { gateCtx, memberWords: words, doorWords: words })
  const { result } = out
  if (result.status === 'refused') {
    const refusal = said(false, { role: 'uct', kind: 'refusal', codes: (result.errors || []).map((e) => e.code),
      details: (result.errors || []).map((e) => memberError(e).detail),
      lines: [...(result.errors || []).map((e) => errorWords(e, now.working)), ...gaps, NOTHING_CHANGED] }, { errors: result.errors || [] })
    // ⭐⭐ (2026-12-07 diag 614fe0d) A REFUSAL NO REPAIR FOLLOWS SAYS WHAT WAS REFUSED AND ONE CONCRETE NEXT STEP, and
    // the turn's reply is that deterministic sentence: the model's "I built ..." never stands as the reply of a turn
    // that changed nothing (`refusalReply`)
    const final = refusalWithNextStep(refusal, result.errors || [], now.working, gaps)
    // ⭐ 2026-11-17 — ONE REPAIR, WITH THIS ENGINE'S OWN WORDS. The door offered a change and this
    // engine refused it: before the member reads "Nothing was changed" for a request the assistant
    // built, the same turn goes back once with the refused patch and why (`converseClient.
    // browserRefusalBlock`). Once: a turn that is already that repair is never repaired again, so a
    // request costs at most one extra round trip. Whatever the repair turn says is what the member
    // reads, except the door's own refusal of it (an allowance, the network): that says nothing
    // about the request, so the member reads this engine's refusal instead.
    // ⭐⭐ (2026-12-07 diag 262168a) NO STACKED SECOND NEAR-BOUND CALL: the repair is asked only when the turn so far
    // plus a repair of its measured length still ends inside the door's turn ceiling with a margin
    // (`repairFitsTurn`); otherwise this engine's own refusal is the answer, said now
    const repairable = turn.outcome === OUTCOMES.CHANGE && !browserRefusal && !(signal && signal.aborted)
      && turn.envelope && (result.errors || []).length > 0 && repairFitsTurn(Date.now() - askedAt)
    if (!repairable) return final
    const again = await modelTurn(before, current, words, { snippets, gateCtx, converse, keepCreateName, keepCreateLabel, signal, image,
      browserRefusal: { envelope: turn.envelope, errors: (result.errors || []).map((e) => memberError(e).detail) } })
    if (again.stopped) return again
    return again.outcome === OUTCOMES.REFUSED ? final : { ...again, repairedAfterRefusal: true }
  }
  if (result.status === 'question') {
    return { ok: true, state: out.state, changed: false, outcome: turn.outcome,
      entries: [{ role: 'uct', kind: 'question', questions: out.state.questions, reply: turn.reply || '',
        // the door's short line about each choice (`choice_cards`): it helps a member decide, and only the older window drew it
        ...(Array.isArray(res && res.choice_cards) && res.choice_cards.length ? { cards: res.choice_cards } : {}),
        lines: [...(turn.reply ? [turn.reply] : []), ...gaps, ...out.state.questions.map((q) => q.text)] }] }
  }
  logStudioAction(out.state.lineage, 'preview', { surface: 'studio' })
  // a detail dropped so that it never cost the build: counted, by its kind only
  for (const k of new Set((result.mended || []).map((c) => (c.startsWith('assumption:') ? 'mended_note' : 'mended_style')))) logStudioAction(out.state.lineage, k, { surface: 'studio' })
  // ⭐⭐ (2026-12-03, review of #3851) A SECOND INDICATOR BESIDE THE CHANGE: the part of the request that draws in the other
  // place, written by the door as a Pine script of its own (`converseClient.secondIndicatorOf`). Checked and repaired
  // on THIS chart like any script answer, after the change is applied, and offered on its own entry ("Draw it on my
  // chart"); its repair is asked against the changed indicator and is written from the script's own request.
  const second = res && res.secondIndicator && !(signal && signal.aborted) ? res.secondIndicator : null
  let secondEntry = null
  if (second) {
    const onChart = typeof chartOf === 'function'
      ? (pine, script, { cancelled } = {}) => (checkScript || defaultCheckScript)(pine, { chart: chartOf(), admission: script && script.admission, cancelled })
      : checkScript
    const resend = (refusal) => converse({ message: words, state: out.state, gateCtx, snippets, signal, ...(image ? { image } : {}), scriptRefusal: refusal })
    // ⭐⭐ (2026-12-07 diag Set H 4f75960, 2) a JavaScript companion is run and repaired in the sandbox, and its entry
    // carries the companion mark, so the next turn sends it back (`workingScript.scriptOfEntry`)
    const settled = second.turn === 'js'
      ? await (await import('./jsScriptAnswer')).settleJs(second, resend, { chart: typeof chartOf === 'function' ? chartOf() : undefined, cancelled: () => !!(signal && signal.aborted), words, prior: script ? script.source : null })
      : await settleScript(second, resend,
        { ...(onChart ? { check: onChart } : {}), cancelled: () => !!(signal && signal.aborted) })
    if (!(signal && signal.aborted)) secondEntry = settled.entry
  }
  // ⛔ P3S: a CHANGE shows the deterministic readback of the RESULT and nothing the model wrote.
  return { ok: true, state: out.state, changed: true, outcome: turn.outcome, changes: result.changes || [],
    entries: [{ role: 'uct', kind: before.working ? 'patched' : 'created', revision: out.state.revision, updated: true,
      // ⭐ 2026-11-20: the FIRST build names its outputs and points at the card (`createdLines`); a later
      // change keeps the engine's full read-back of the result.
      lines: [...(before.working ? replyLines : createdLines)(out.readback, out.state, result.changes), ...unclear],
      // ⭐ 2026-11-16 (Studio plan, section 5) — WHAT THE ASSISTANT SAYS IT BUILT, kept apart from
      // the engine's words above and labelled as the assistant's by the dock. The engine's lines
      // stay the authority; this is the plain sentence a member checks their request against
      // (a read-back like "1 when (the 10-bar exponential average ...) and 0 otherwise" is true
      // and hard to read). ⛔ Its own field, NOT `reply`: `snippetOf` reads `reply`, and what is
      // sent back to the model as context must not change.
      // (2026-12-22) less a corner the table did not get (`tablePlace.saidOfTables`)
      ...(saidOf(turn.reply) ? { said: saidOf(saidOfTables(turn.reply, result.changes)) } : {}),
      // ⭐ 2026-11-21: the door's own notes and the assistant's stated assumptions, each under its own label
      ...(notesOf(out.readback, out.state) ? { notes: notesOf(out.readback, out.state) } : {}),
      // ⭐ G5 (2026-12-01, into the dock): each choice the door made for the member, as the request that changes it
      ...(res && Array.isArray(res.flips) && res.flips.length ? { flips: res.flips } : {}) },
    ...(secondEntry ? [secondEntry] : [])] }
}

/**
 * ⭐ 2026-11-01 — the planner's `unavailable` notes, in member words, and ONLY beside a turn
 * that built nothing. They name a SCREENER column the formula grammar cannot read (a text
 * label: `candle_matches`, `bar_character`, `sector`). On a chart the model often builds the
 * idea from bars instead ("mark a doji", "every inside day"), and the old line then sat
 * under a working indicator saying "candle_matches isn't available yet — TEXT -- the
 * Candle Matches column…": an internal column name, manifest prose, and false. The model
 * is never told these notes (`definition_conversation._language_notes`), so a change it
 * made is its own answer; the read-back above describes exactly what was built.
 */
export function unavailableLines(res) {
  const seen = new Set()
  const out = []
  for (const n of (res && res.unavailable) || []) {
    const phrase = String((n && (n.phrase || n.column || n.name)) || '').trim()
    if (!phrase || seen.has(phrase.toLowerCase())) continue
    seen.add(phrase.toLowerCase())
    // ⛔ NOT "a text label": most excluded columns are numbers (enterprise value, EPS), live-only or
    // dates. And never the manifest's `reason`, which is internal prose ("TEXT -- ...").
    out.push(`“${phrase}” is in UCT's screener data, which a chart formula can't read.`)
  }
  return out
}

/** Everything about one line of a definition that an undo can bring back: its plot, its formula and the settings it names. */
function lineFacts(def) {
  const compute = (def && def.compute) || {}
  const inputs = new Map(((def && def.inputs) || []).map((x) => [x && x.key, x]))
  return new Map(((def && def.plots) || []).map((p, i) => {
    // (a first line with no label of its own wears the indicator's name: that is the name's change, not the line's)
    const look = JSON.stringify(i === 0 ? { ...p, label: undefined } : p)
    const read = (look.match(/\$[A-Za-z_]\w*/g) || []).map((r) => inputs.get(r.slice(1)))
    return [p.key, JSON.stringify([look, (compute.trees && compute.trees[p.key]) || (i === 0 ? compute.ast : null) || null, read])]
  }))
}

const UNDO_NAMES_MAX = 4
const listed = (names) => {
  const shown = names.slice(0, UNDO_NAMES_MAX)
  if (names.length > shown.length) return `${shown.join(', ')} and ${names.length - shown.length} more`
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0]
}

/**
 * ⭐⭐ (2026-12-12, canary edit_followup-001: "a run-on machine description of each output") AN UNDO SAYS IN ONE SENTENCE WHAT
 * CAME BACK: the lines that differ between the two versions, by name. Read off the two definitions, so it is exact.
 * @param {string} head  "Undid the last change" / "Went back 3 changes"
 * @param {object} was  the state undone, @param {object} now  the state restored (it has a build)
 */
export function undoneSentence(head, was, now, gateCtx = {}) {
  const [a, b] = [lineFacts(was && was.working), lineFacts(now.working)]
  const named = (state, keys) => {
    const hidden = new Set((state.working.plots || []).filter((p) => p.hidden === true).map((p) => p.key))
    const outs = (readback(state.working, state, gateCtx).outputs || []).filter((o) => !hidden.has(o.key))
    return outs.filter((o) => keys.has(o.key)).map((o) => o.name || o.label).filter(Boolean)
  }
  const back = named(now, new Set([...b.keys()].filter((k) => a.get(k) !== b.get(k))))
  const gone = was && was.working ? named(was, new Set([...a.keys()].filter((k) => !b.has(k)))) : []
  const name = (s) => (s && s.working && s.working.meta && s.working.meta.name) || null
  const renamed = name(was) && name(now) && name(was) !== name(now)
  const said = [
    ...(back.length ? [`${listed(back)} ${back.length > 1 ? 'are back as they were, colours and settings included' : 'is back as it was, colour and settings included'}`] : []),
    ...(gone.length ? [`${listed(gone)} ${gone.length > 1 ? 'are' : 'is'} gone again`] : []),
    ...(renamed && !back.length && !gone.length ? [`the name “${name(now)}” is back`] : []),
  ]
  return said.length ? `${head}: ${said.join(', and ')}.` : `${head}: the indicator is back as it was before.`
}

/** Undo the last applied change. @returns null (nothing to undo) | `{state, entry}`. */
export function undoTurn(cur, gateCtx = {}, { keepFirstBuild = false } = {}) {
  if (!cur.history.length) return null
  const next = undoState(cur)
  // ⭐⭐ (2026-12-07 diag Set H 4f75960, 3) UNDO NEVER EMPTIES A BUILD WITH A COMPANION. A formula with a JavaScript
  // companion beside it: two Undo presses stepped back past the formula's own creation and the preview went EMPTY.
  // With `keepFirstBuild` the step that would leave nothing on the bench is not taken; the member is told why.
  // Asked for by the dock while a COMPANION rides beside the bench (`useIndicatorConversation.undo`): the build is the
  // formula AND its companion, and Undo must never leave the preview empty under it. Without one, the second Undo
  // after a first build still goes back to before the build, as the dock always did.
  if (keepFirstBuild && cur.working && !next.working) {
    return { state: cur, unchanged: true, entry: { role: 'uct', kind: 'undo', lines: [NO_EARLIER_BUILD, NOTHING_CHANGED] } }
  }
  // (2026-12-22) a formula back after a script had taken its place (`scriptTakesBench`): said as what it is
  if (!cur.working && next.working) return { state: next, entry: { role: 'uct', kind: 'undo', lines: [ORIGINAL_BACK_LINE] } }
  return { state: next, entry: { role: 'uct', kind: 'undo', lines: next.working
    ? [undoneSentence('Undid the last change', cur, next, gateCtx)]
    : ['Undid the last change. The chart preview is cleared.'] } }
}

/** One line per output, as the read-back says it. */
const outputLinesOf = (rb) => (rb.outputs || [])
  .map((o) => (o.phrase ? `${o.name || o.label} — ${o.phrase}` : o.sentence)).filter(Boolean)

/**
 * ⭐ V1 (2026-11-16) — THE EARLIER STEPS OF THIS DRAFT, oldest first: what the indicator
 * WAS before each applied change, said by the same read-back the card uses (never model
 * prose, never the member's words). `index` is the place in `state.history` that
 * `goBackToTurn` takes. A step with no indicator yet (before the first build) is `empty`.
 * @returns {{index: number, step: number, empty: boolean, name: string|null, lines: string[]}[]}
 */
export function historySteps(cur, gateCtx = {}) {
  return ((cur && cur.history) || []).map((snap, index) => {
    if (!snap.working) return { index, step: index + 1, empty: true, name: null, lines: [] }
    const rb = readback(snap.working, snap, gateCtx)
    return { index, step: index + 1, empty: false, name: rb.name || null, lines: outputLinesOf(rb) }
  })
}

/** Go back to an earlier step. @returns null (no such step) | `{state, entry, steps}` where
 *  `steps` is how many applied changes were taken back. */
export function goBackToTurn(cur, index, gateCtx = {}) {
  if (!cur || !Number.isInteger(index) || index < 0 || index >= cur.history.length) return null
  const steps = cur.history.length - index
  const next = undoToState(cur, index)
  const head = steps === 1 ? 'Undid the last change' : `Went back ${steps} changes`
  return { state: next, steps, entry: { role: 'uct', kind: 'undo', lines: next.working
    ? [undoneSentence(head, cur, next, gateCtx)]
    : [`${head}. The chart preview is cleared.`] } }
}

/**
 * Save through the EXISTING doors. `settings` must be the STORED blob (never the preview
 * read view), `onChange` the chart's own settings writer (or null: no chart is attached),
 * `beforeAttach` runs after the server accepted the definition and before the chart gains
 * the durable instance. `arm` false skips arming requested alerts (each is reported).
 * @returns `{ok:false, error, entry, stored}` | `{ok:true, entry, stored, storedDoc, instanceId, outcomes, receipt}`
 */
export async function saveConversation(cur, { acked = false, settings = null, onChange = null, beforeAttach = null,
  sym = null, tf = null, arm = true, store = storeConversation } = {}) {
  const stored = await store(cur, { previewAcked: acked })
  if (!stored.ok) {
    logStudioAction(cur.lineage, 'save_failed', { surface: 'studio' })
    const m = memberSaveError(stored)
    return { ok: false, error: stored.error, stored, entry: { role: 'uct', kind: 'refusal', codes: [m.code], details: [m.detail], lines: ['Not saved.', m.text] } }
  }
  // ⭐ L7: the stored definition's own id (its strict shape, never a name), so the owner report
  // can ask a week later whether it is still kept
  const savedId = stored.row && typeof stored.row.def_id === 'string' && /^u_[0-9a-f]{12}$/.test(stored.row.def_id)
    ? stored.row.def_id : undefined
  logStudioAction(cur.lineage, 'saved', { surface: 'studio', created: !!stored.created, origin: 'native',
    kinds: definitionKinds(stored.storedDoc, stored.requests), def_id: savedId })
  // ⛔ BATCH 1 — FROM HERE THE DEFINITION IS SAVED, WHATEVER FOLLOWS.
  if (typeof beforeAttach === 'function') { try { beforeAttach() } catch { /* the preview teardown */ } }
  let attached
  try {
    attached = attachConversation({ storedDoc: stored.storedDoc, created: stored.created, requests: stored.requests, settings, base: cur.base })
    if (settings && onChange && attached.settings !== settings) onChange(attached.settings)
  } catch {
    attached = { settings, instanceId: null, installed: false,
      outcomes: [{ kind: 'chart', ok: false, text: 'Saved, but it could not be added to the chart. Add it from Indicators.' }] }
  }
  let alerts = []
  if (arm) {
    try {
      alerts = await armConversationAlerts({ storedDoc: stored.storedDoc, requests: stored.requests, sym, tf, instanceId: attached.instanceId })
    } catch {
      alerts = ((stored.requests && stored.requests.alerts) || []).map((a) => ({ kind: 'alert', plotKey: a.plotKey, ok: false,
        text: 'Alert: not created — the alert service could not be reached. Create it from the chart’s alert menu.' }))
    }
  } else {
    alerts = ((stored.requests && stored.requests.alerts) || []).map((a) => ({ kind: 'alert', plotKey: a.plotKey, ok: false,
      text: 'Alert: not created here — create it from the chart’s alert menu.' }))
  }
  const outcomes = [...attached.outcomes, ...alerts]
  const receipt = saveReceipt({ storedDoc: stored.storedDoc, created: stored.created, outcomes })
  return { ok: true, stored, storedDoc: stored.storedDoc, instanceId: attached.instanceId, outcomes, receipt,
    entry: { role: 'uct', kind: 'saved', lines: [receipt.title, ...receipt.items.map((o) => o.text)], outcomes, receipt } }
}

/** Telemetry for a deliberate discard. */
export function noteDiscarded(state) {
  if (state && state.working) logStudioAction(state.lineage, 'discarded', { surface: 'studio' })
}

/** The working definition under the studio's preview id, semantics-stamped the way every
 *  Builder preview is (⭐ PHASE 4 — an edit under the store's rule for an EDIT, prior = the
 *  stored definition). Re-installing under the same id after a patch replaces the copy
 *  (the registry's install key includes `compute.fn`). */
export function previewDefinitionOf(state) {
  if (!state || !state.working) return null
  return stampSemantics({ ...state.working, id: STUDIO_PREVIEW_DEF_ID }, { prior: state.base || null })
}
