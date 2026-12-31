// app/src/components/chart/builder/authoring/handEdit.js
//
// ─── A JAVASCRIPT INDICATOR CHANGED BY HAND (2026-12-27) ────────────────────────────────────────────
//
// THE GAP. A JavaScript indicator could be changed only by asking: its program was shown read-only under "View code",
// and the one way to move a number in it was a message to the UCT Agent and a wait for a rewrite. A builder who can
// read the program wants to type in it.
//
// WHAT THIS IS. The Code tab's two steps for a program the member typed, with NO model call and nothing sent anywhere:
//
//   · `quickCheckJs`  while they type: the sandbox runs the program over the chart's newest bars and says what it said;
//   · `applyHandEdit` on Apply: the same check every answer gets (`jsScriptAnswer.checkJs`, every bar the chart holds),
//                     then the same stored definition and the same transcript entry an answer leaves, so the dock draws
//                     it, saves it, undoes it and edits it by asking exactly as it does a program the Agent wrote.
//
// ⛔ THE VERDICT IS THE SANDBOX'S: a program that does not run is never applied, and its error is the sandbox's words.
// ⛔ NOTHING IS SAVED HERE: an applied edit is drawn on the chart and waits for the member's Save, like any answer.
import { cornerMetaOf, rememberCorner } from './tablePlace'
import { RUNS_EDITED, checkJs, definitionFromScript, storedInputOf } from './jsScriptAnswer'
import { OUTPUT_TYPES, SETTING_TYPES } from './scriptTypes'
import { nearest } from '../editor/nearestName'
import { SCRIPT_LANES, scriptOfEntry } from './workingScript'
import { scriptUsesOf, markOfUse } from '../../engine/jsLane/scriptUses.js'

/** How many of the chart's newest bars the look-while-typing runs over. Apply runs all of them. */
export const QUICK_BARS = 400
/** The member's side of the transcript for an applied edit, and what is said back. */
export const HAND_EDIT_MEMBER_LINE = 'I edited the code by hand.'
export const HAND_EDIT_SAID = 'Your edit is applied.'
export const NOTHING_CHANGED = 'The code is the same as before, so nothing changed.'

const DATA_LIST = /\bdata\s*:\s*\[([^\]]*)\]/
const USES_DECLARED = /\buses\s*:/
const QUOTED = /['"]([^'"]+)['"]/g

/** The ids a program declares in `data: [...]`, in order, without repeats: the list a stored script indicator is saved
 *  with (the door's answers carry the same reading, `script_js_conversation.declared_data`). */
export function declaredDataOf(source) {
  const m = DATA_LIST.exec(typeof source === 'string' ? source : '')
  if (!m) return []
  const out = []
  for (const q of m[1].matchAll(QUOTED)) if (!out.includes(q[1])) out.push(q[1])
  return out
}

// (2026-12-29) any guard's code, not only the script lane's own: a read the chart refuses came through as
// "other-symbol:fan-out: This indicator reads 13 other symbols ...", code first, in the Code tab's status
const GUARD = /^[a-z][a-z-]*:[a-z][a-z-]*:\s*/
const AT_LINE = /,\s*line\s+(\d+)\s*$/

/** A check's error as the member reads it: `{message, line}`. The guard's code is dropped, and the line the sandbox
 *  named (`jsRun.js`: ", line 12") is kept apart so the editor can mark it. */
export function readError(error) {
  const text = String(error || '').replace(GUARD, '')
  const at = AT_LINE.exec(text)
  return { message: text, line: at ? Number(at[1]) : null }
}

/**
 * ⭐ WHAT RUNS BUT IS NOT WHAT THE MEMBER WROTE. The sandbox takes two slips without a word: an output whose `type` it does
 * not know is drawn as a plain line, and a setting the panel cannot hold (an unknown `type`, a choice whose default is
 * not one of its options, a colour that is not hex) is left out of the panel, so nobody can change it. Read off the
 * sandbox's own reading of the declaration (`meta`), never the text: each is said in a sentence, by the member's key.
 * @returns {string[]}
 */
export function declarationNotes(meta) {
  const notes = []
  for (const [key, o] of Object.entries((meta && meta.outputs) || {})) {
    if (o && !OUTPUT_TYPES.includes(o.type)) {
      notes.push(`Output “${key}”: '${String(o.type)}' is not an output type, so it is drawn as a plain line. The types are ${OUTPUT_TYPES.join(', ')}.`)
    }
  }
  for (const [key, s] of Object.entries((meta && meta.inputs) || {})) {
    if (storedInputOf(key, s)) continue
    const type = s && typeof s.type === 'string' ? s.type : ''
    notes.push(SETTING_TYPES.includes(type)
      ? `Setting “${key}” will not appear in the settings panel: its default is not a value a '${type}' setting can hold.`
      : `Setting “${key}” will not appear in the settings panel: '${type}' is not a setting type. The types are ${SETTING_TYPES.join(', ')}.`)
  }
  notes.push(...saidNotes(meta))
  // ⭐⭐ (2026-12-29) the saved indicators it uses are COPIED when it is checked (`usedIndicators.js`): said, with the
  // version copied, so a member knows a later change to one does not reach this program by itself
  for (const u of (meta && Array.isArray(meta.usesResolved) ? meta.usesResolved : [])) notes.push(usedNote(u))
  return notes
}

/** (2026-12-30) What the run answered that nothing draws, and the choices it named that do not exist (`meta.said`, the
 *  sandbox's own record): each in a sentence, with what to write instead. */
export function saidNotes(meta) {
  const said = (meta && meta.said) || {}
  const outputs = Object.keys((meta && meta.outputs) || {})
  const inOutput = (m) => (m.of ? `Output “${m.of}”: ` : '')
  const CHOICES = {
    pane: "a pane is 'price' (on the candles) or 'own' (below them)",
    position: "a marker's position is 'above', 'below', 'top', 'bottom' or 'value'",
    shape: "a marker's shape is circle, square, arrowUp, arrowDown, triangleUp, triangleDown, diamond, cross, xcross, flag, labelUp or labelDown",
  }
  return [
    ...(said.stray || []).map((k) => {
      const near = nearest(k, outputs)
      return `compute returns “${k}”, which is not one of its outputs, so it is not drawn. ${near ? `Did you mean “${near}”?` : `Add it to outputs: ${k}: { type: 'line' }.`}`
    }),
    ...(said.text || []).map((k) => `Output “${k}” is returned as text, so it draws nothing. Return a number.`),
    ...(said.misnamed || []).map((m) => (m.what === 'overlay'
      ? `overlay is not used here: write ${m.given === 'true' ? "pane: 'price' to draw on the candles" : "pane: 'own' to draw below them"}.`
      : `${inOutput(m)}'${m.given}' is not a ${m.what} there is, so another is used: ${CHOICES[m.what]}.`)),
  ]
}

/** What the member reads of one saved indicator a program uses. */
export function usedNote(use) {
  const name = (use && (use.name || use.alias)) || ''
  return `Uses “${name}” as it is now (version ${use && use.version}). A later change to it does not change this indicator; press Apply again to copy its newest version.`
}

/** Are the copies a check resolved the ones a definition already holds (by name and maths)? */
export function sameCopies(resolved, definition) {
  const held = scriptUsesOf(definition).map((u) => `${u.alias}=${markOfUse(u)}`).sort()
  const now = (Array.isArray(resolved) ? resolved : []).map((u) => `${u.alias}=${markOfUse(u)}`).sort()
  return held.length === now.length && held.every((h, i) => h === now[i])
}

/** The look while the member types: `{ok: true, notes}` or `{ok: false, error}`. Never throws. */
export async function quickCheckJs(source, chart) {
  const r = await checkJs(source, chart, { maxBars: QUICK_BARS, panes: false })
  return r.ok ? { ok: true, notes: declarationNotes(r.meta) } : { ok: false, error: r.error }
}

/**
 * Where the working script stands in the conversation: `{definition, runs}`. `definition` is what it was drawn from
 * (the answer's own, or the saved indicator it was opened from, `openDef`), null when it never ran.
 */
export function carrierOf(transcript, script, openDef = null) {
  const list = Array.isArray(transcript) ? transcript : []
  if (!script || script.lane !== SCRIPT_LANES.JS) return { definition: null, runs: false }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i]
    const s = scriptOfEntry(e)
    if (!s || s.lane !== script.lane || s.source !== script.source) continue
    if (e.kind === 'script-js') return e.jsScript.runs && e.jsScript.definition ? { definition: e.jsScript.definition, runs: true } : { definition: null, runs: false }
    if (e.kind === 'opened') return { definition: openDef || null, runs: true }
  }
  return { definition: null, runs: false }
}

/** What the program calls itself: its own `name`, unless it declares none (the sandbox then answers "Indicator"). */
function nameOf(meta, prior) {
  const declared = meta && typeof meta.name === 'string' ? meta.name.trim() : ''
  if (declared && declared !== 'Indicator') return declared
  return (prior && typeof prior.name === 'string' && prior.name) || declared
}

/**
 * Apply a hand-typed program in place of the working script.
 * `prior`: the working script (`{source, name, replacesBench?}`); `priorDefinition`: the definition it was drawn from.
 * @returns {Promise<{ok: true, changed: boolean, notes?: string[], definition?: object, entry?: object} | {ok: false, error: string}>}
 */
export async function applyHandEdit(source, { chart, prior = null, priorDefinition = null } = {}) {
  if (typeof source !== 'string' || !source.trim()) return { ok: false, error: 'There is no code to apply.' }
  const same = !!prior && prior.source === source
  // (2026-12-29) the same code is still a change when a saved indicator it uses has moved on: Apply copies it afresh
  if (same && !USES_DECLARED.test(source)) return { ok: true, changed: false }
  const check = await checkJs(source, chart)
  if (!check.ok) return { ok: false, error: check.error }
  if (same && sameCopies(check.meta.usesResolved, priorDefinition)) return { ok: true, changed: false }
  const priorMeta = (priorDefinition && priorDefinition.meta) || {}
  const name = nameOf(check.meta, prior)
  const built = definitionFromScript({ source, data: declaredDataOf(source), name, reply: priorMeta.description || '' }, check.meta)
  // a table the chart was free to place stays free; one the member's own code places is drawn where it says
  const corner = priorMeta.tableCorner ? cornerMetaOf(source, { words: '', prior: prior ? prior.source : null }) : {}
  const definition = { ...built, meta: { ...built.meta, ...corner } }
  rememberCorner(source, definition.meta)
  return { ok: true, changed: true, notes: declarationNotes(check.meta), definition, entry: { role: 'uct', kind: 'script-js', said: HAND_EDIT_SAID, handEdit: true,
    lines: [RUNS_EDITED],
    jsScript: { source, name, runs: true, definition, ...(prior && prior.replacesBench ? { replacesBench: true } : {}) } } }
}
