// app/src/components/chart/builder/authoring/workingScript.js
//
// ─── ⭐⭐ THE WORKING SCRIPT: WHAT A FOLLOW-UP CHANGES WHEN THE INDICATOR IS A SCRIPT (2026-12-02) ───
//
// THE GAP (audit at 36ca97db57). A script answer (Pine, `scriptAnswer.scriptEntry`; JavaScript,
// `jsScriptAnswer.settleJs`) leaves the working FORMULA as it was, so the next turn's view was empty and the request
// went out as its own words: "change it to 8%" after a zigzag script reached the writer as those four words. And a
// SAVED script indicator (a Pine script drawn bar by bar, `compute.kind: 'runtime'`, or a JavaScript one,
// `compute.kind: 'script'`) could not be opened in the conversation at all.
//
// THE CARRIER. The script a conversation is about is read off its own transcript (`currentScriptOf`): the newest
// entry that holds a script (a script answer, or the opened entry of a saved script indicator), unless a formula was
// built or undone after it. It goes to the door with every turn (`converseClient.converseBody`, `script`), and the door
// sends the turn to that script's lane as an EDIT. Kept in the transcript, it is restored and kept with the conversation
// like every entry, with no second store.

/** The transcript kinds that end a script's turn as the working artifact: a formula was built, changed, undone or
 *  asked about (a question, a reading flipped, a setting set), a built-in was offered or added, or the member started
 *  a new indicator (`NEW_INDICATOR_KIND`). (review of #3762, H1: the carrier ended on too few, so every later turn
 *  became a paid edit of the old script.) */
export const NEW_INDICATOR_KIND = 'new-indicator'
export const ENDS_THE_SCRIPT = Object.freeze(['created', 'patched', 'undo', 'question', 'flip', 'setting', 'offer', NEW_INDICATOR_KIND])
/** Said when the member starts a new indicator while a script was the working artifact. */
export const NEW_INDICATOR_LINE = 'Starting a new indicator. The script above stays in this conversation; your next message no longer changes it.'
/** Does this entry end the script as the working artifact? (an answer that OFFERED a built-in is one too) */
export const endsTheScript = (e) => !!(e && e.role === 'uct' && (ENDS_THE_SCRIPT.includes(e.kind) || (e.kind === 'answer' && e.offer)))
/** The two lanes a script is written in (`definition_conversation.CARRIED_PINE` / `CARRIED_JS`). */
export const SCRIPT_LANES = Object.freeze({ PINE: 'pine', JS: 'js' })
const NAME_MAX = 60

const clean = (lane, source, name, overBench = false) => (typeof source === 'string' && source.trim()
  ? { lane, source, name: typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '',
    ...(overBench ? { overBench: true } : {}) }
  : null)

/** The script a SAVED definition is, or null: a Pine script drawn bar by bar, or a JavaScript indicator. */
export function scriptOfDefinition(def) {
  const compute = def && def.compute
  if (!compute || typeof compute !== 'object') return null
  const name = (def.meta && def.meta.name) || ''
  if (compute.kind === 'runtime') return clean(SCRIPT_LANES.PINE, compute.source, name)
  if (compute.kind === 'script') return clean(SCRIPT_LANES.JS, compute.source, name)
  return null
}

/** The script one transcript entry holds, or null. */
export function scriptOfEntry(entry) {
  if (!entry || typeof entry !== 'object' || entry.role !== 'uct') return null
  if (entry.kind === 'script' && entry.script) return clean(SCRIPT_LANES.PINE, entry.script.pine, entry.script.name)
  if (entry.kind === 'script-js' && entry.jsScript) return clean(SCRIPT_LANES.JS, entry.jsScript.source, entry.jsScript.name, entry.jsScript.overBench === true)
  if (entry.kind === 'opened' && entry.carried) return clean(entry.carried.lane, entry.carried.source, entry.carried.name)
  return null
}

/** The index of the entry holding the working script, or -1. */
function carrierIndex(list) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i]
    if (scriptOfEntry(e)) return i
    if (endsTheScript(e)) return -1
  }
  return -1
}

/** ⭐ THE WORKING SCRIPT of a conversation: `{lane, source, name}` or null (see the note above). */
export function currentScriptOf(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  const i = carrierIndex(list)
  return i < 0 ? null : scriptOfEntry(list[i])
}

/**
 * ⭐⭐ (2026-12-05, capability matrix sealed half: 4; dev HD023, HD033, HD038, HD040) THE SCRIPT A FOLLOW-UP CHANGES, WITH
 * A FORMULA ON THE BENCH. "add a 50-bar simple moving average of it" on a release read was written by the door as the
 * bench's indicator again, WITH the average, as a JavaScript indicator of its own (`definition_conversation.
 * BENCH_REWRITTEN_LINE`); "make the average 60 bars" next went to the formula on the bench, which holds no average, and
 * was refused. A script the door wrote OVER the bench (`overBench`) is what the next follow-up changes, until a formula is
 * built or changed after it (`currentScriptOf`); any other script stays out while a formula is on the bench.
 */
export function carriedScriptOf(transcript, working) {
  const s = currentScriptOf(transcript)
  if (!working) return s
  return s && s.overBench === true ? s : null
}

/** The working script as it goes on the wire (`body.script`), or null. Never shortened: the server's caps refuse a
 *  script over them by name (`definition_conversation.carried_script`). */
export function scriptCarrierBlock(script) {
  if (!script || typeof script !== 'object') return null
  if (script.lane !== SCRIPT_LANES.PINE && script.lane !== SCRIPT_LANES.JS) return null
  const out = clean(script.lane, script.source, script.name)
  return out && script.overBench === true && script.lane === SCRIPT_LANES.JS ? { ...out, over_bench: true } : out
}

/** A message that only asks to go back a change (`definition_conversation._UNDO_ASK`, the same words). */
const UNDO_ASK = /^\s*(?:please\s+)?(?:undo|revert|go\s+back|roll\s*back|put\s+(?:it|that)\s+back|change\s+(?:it|that)\s+back)(?:\s+(?:it|that|this|the\s+(?:last|previous)\s+(?:change|edit|one)|to\s+(?:the\s+)?(?:previous|last|earlier|old|original)(?:\s+(?:one|version|script))?))?\s*(?:please)?\s*[.!]?\s*$/i
export const isUndoAsk = (words) => typeof words === 'string' && words.length <= 80 && UNDO_ASK.test(words)

export const WENT_BACK_LINE = 'Went back to the script before the last change.'
export const NO_EARLIER_SCRIPT_LINE = 'There is no earlier version of this script in this conversation, so nothing changed.'

/**
 * ⭐ "UNDO" ABOUT A SCRIPT, ANSWERED HERE WITH NO CALL. The version before the working script is the newest earlier
 * script entry of the same lane with a different text; it is said again as the newest entry, so it is the working
 * script from now on (the verdict it was given on this chart comes with it). With none, nothing changes and that is
 * said. null when there is no working script (an ordinary turn).
 * ⭐ (review of #3762, L4) A STACK, NOT A TOGGLE. The entry said again carries `backOf`, the index of the version it
 * repeats, and the next "undo" searches on from BEFORE that version: A, B, C then "undo" three times reaches A (and
 * then says there is nothing earlier), never B, C, B. A change made after going back is undone to the version it
 * changed (the went-back entry stands for it).
 * @returns {object|null} the entry to append
 */
export function scriptUndoEntry(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  const i = carrierIndex(list)
  if (i < 0) return null
  const now = scriptOfEntry(list[i])
  const from = Number.isInteger(list[i].backOf) && list[i].backOf < i ? list[i].backOf : i
  for (let j = from - 1; j >= 0; j -= 1) {
    const e = list[j]
    if (endsTheScript(e)) break
    const s = scriptOfEntry(e)
    if (!s || s.lane !== now.lane || s.source === now.source) continue
    // (a went-back entry found here stands for the version it repeated: the chain goes on from THAT version)
    const backOf = e.wentBack && Number.isInteger(e.backOf) && e.backOf < j ? e.backOf : j
    const { id, offer, ...rest } = e        // eslint-disable-line no-unused-vars -- a new entry: the caller numbers it
    if (e.kind === 'opened') return { role: 'uct', kind: 'opened', carried: e.carried, wentBack: true, backOf, lines: [WENT_BACK_LINE] }
    return { ...rest, said: WENT_BACK_LINE, wentBack: true, backOf }
  }
  return { role: 'uct', kind: 'answer', reply: NO_EARLIER_SCRIPT_LINE, lines: [NO_EARLIER_SCRIPT_LINE] }
}

/** ⭐ (review of #3762, L10) Does a script written in this studio open in the editor as the next version of the saved
 *  indicator being changed? Only a saved PINE script (`compute.kind: 'runtime'`): the editor edits Pine, and refuses a
 *  JavaScript row, so Pine written beside one opens as a new script (never lost to that refusal). */
export function editsSavedPine(open, editRow) {
  const compute = open && open.def && open.def.compute
  return !!(editRow && compute && compute.kind === 'runtime')
}

/** ⭐⭐ The program a member changed by asking, as the NEXT VERSION of the saved indicator it was opened
 *  from (`{defId, version}`): its id, the version after it, and the compute key of that id. */
export function asVersionOf(definition, { defId, version }) {
  if (!definition || typeof defId !== 'string' || !defId) return definition
  return { ...definition, id: defId, version: (Number.isInteger(version) ? version : 1) + 1,
    compute: { ...definition.compute, fn: `script:${defId}` } }
}
