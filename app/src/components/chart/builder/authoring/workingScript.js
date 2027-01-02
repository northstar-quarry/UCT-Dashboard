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
import { rememberCorner } from './tablePlace'
import { settingsBackWords } from './settingsBack'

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

const clean = (lane, source, name) => (typeof source === 'string' && source.trim()
  ? { lane, source, name: typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '' }
  : null)

/** The script a SAVED definition is, or null: a Pine script drawn bar by bar, or a JavaScript indicator. */
export function scriptOfDefinition(def) {
  const compute = def && def.compute
  if (!compute || typeof compute !== 'object') return null
  const name = (def.meta && def.meta.name) || ''
  if (compute.kind === 'runtime') return clean(SCRIPT_LANES.PINE, compute.source, name)
  if (compute.kind === 'script') { rememberCorner(compute.source, def.meta); return clean(SCRIPT_LANES.JS, compute.source, name) }
  return null
}

/** The script one transcript entry holds, or null. */
export function scriptOfEntry(entry) {
  if (!entry || typeof entry !== 'object' || entry.role !== 'uct') return null
  if (entry.kind === 'script' && entry.script) {
    const s = clean(SCRIPT_LANES.PINE, entry.script.pine, entry.script.name)
    // ⭐ (2026-12-06, diag fc76b4b class V) a companion split off beside the bench is carried with the bench
    return s && entry.script.companion === true ? { ...s, companion: true } : s
  }
  if (entry.kind === 'script-js' && entry.jsScript) {
    const s = clean(SCRIPT_LANES.JS, entry.jsScript.source, entry.jsScript.name)
    // ⭐⭐ (2026-12-04) the bench written again as this script: it is carried over the formula on the bench
    if (s && entry.jsScript.replacesBench === true) return { ...s, replacesBench: true }
    return s && entry.jsScript.companion === true ? { ...s, companion: true } : s
  }
  if (entry.kind === 'opened' && entry.carried) return clean(entry.carried.lane, entry.carried.source, entry.carried.name)
  return null
}

/** Where the version entry `i` holds was first drawn: an undo's entry stands for the one it went back to. */
const beganAt = (list, i) => (Number.isInteger(list[i].backOf) && list[i].backOf < i ? list[i].backOf : i)

/** The index of the entry holding the working script, or -1. */
function carrierIndex(list) {
  let companion = -1
  let formula = false
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i]
    const s = scriptOfEntry(e)
    // ⭐⭐ (2026-12-12) A COMPANION RIDES WITH THE FORMULA THROUGH EVERY LATER EDIT OF IT. A formula edit or an Undo after
    // it ended this search, so the indicator drawn beside the bench was forgotten: "make the slope orange" could not
    // reach it. Past the newest formula entry only a companion is looked for, back to where this indicator began.
    if (formula) {
      if (s && s.companion) return i
      if (e && (e.kind === 'created' || e.kind === NEW_INDICATOR_KIND)) return -1
      continue
    }
    // ⭐⭐ (2026-12-07 diag Set H 4f75960, 5) A COMPANION NEVER DISPLACES THE MEMBER'S SCRIPT: an "add X in its own pane"
    // follow-up on a JavaScript script was answered with an indicator of its own, and it became the working script, so
    // a later recolour went to it instead of the original. The original stays primary; a companion is the working
    // script only when no script was carried before it (a formula on the bench: diag fc76b4b class V).
    if (s && s.companion) { if (companion < 0) companion = i; continue }
    if (s) return i
    if (endsTheScript(e)) {
      if (companion >= 0 || e.kind === 'created' || e.kind === NEW_INDICATOR_KIND) return companion
      formula = true
    }
  }
  return companion
}

/** ⭐ THE WORKING SCRIPT of a conversation: `{lane, source, name}` or null (see the note above). */
export function currentScriptOf(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  const i = carrierIndex(list)
  return i < 0 ? null : scriptOfEntry(list[i])
}

/**
 * ⭐⭐ (2026-12-08 maint1, 1) A COMPANION RIDES BESIDE THE BENCH: true once any entry of this conversation carried a
 * companion script. Held for the whole conversation, NOT read from the latest script (`currentScriptOf`): after one
 * refused Undo the latest entries are the undo/noop answers, the latest script is no longer the companion, and the
 * second press used to empty the preview the first press had refused to empty.
 */
export function companionBesideBench(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  return list.some((e) => { const s = scriptOfEntry(e); return !!(s && s.companion) })
}

/** The working script as it goes on the wire (`body.script`), or null. Never shortened: the server's caps refuse a
 *  script over them by name (`definition_conversation.carried_script`). */
export function scriptCarrierBlock(script) {
  if (!script || typeof script !== 'object') return null
  if (script.lane !== SCRIPT_LANES.PINE && script.lane !== SCRIPT_LANES.JS) return null
  const block = clean(script.lane, script.source, script.name)
  if (block && Array.isArray(script.before) && script.before.length) block.before = script.before
  if (block && Array.isArray(script.asked) && script.asked.length) block.asked = script.asked
  if (block && script.replacesBench === true) return { ...block, replaces_bench: true }
  return block && script.companion === true ? { ...block, companion: true } : block
}

// ⭐⭐ (2026-12-30) "REVERT TO THE PREVIOUS COLOURS" NEEDS THE PREVIOUS COLOURS. "Undo" is answered here with no call; asking
// for a PART back is a change only the writer can make, and it was never shown what the script had been: it wrote old
// values from memory. For such words the versions before ride with the working script. A market's own "previous day" or
// "first hour" asks for nothing back.
const OF_THE_MARKET = /\b(?:the\s+)?(?:previous|prior|last|first|old|earlier|original|before)\s+(?:[\w-]+\s+)?(?:days?|weeks?|months?|quarters?|years?|sessions?|bars?|candles?|closes?|highs?|lows?|opens?|hours?|minutes?|swings?|pivots?|earnings|report)\b/gi
const ASKS_BACK = /\b(?:revert|restore|undo)\b|\b(?:put|bring|go|change|switch|set|turn|roll|get|give|want|use|make|return|like[ds]?|prefer(?:red)?|keep)\b[^.?!]{0,60}\b(?:back|previous|original|earlier|old|before|first|initial)\b|\b(?:like|as|than|from)\s+before\b|\bthe\s+way\s+it\s+was\b|\b(?:previous|original|earlier|old|first)\s+(?:[\w-]+\s+)?(?:was|were|looked|one|ones|version)\b/i
export const asksForSomethingBack = (words) => typeof words === 'string' && ASKS_BACK.test(words.replace(OF_THE_MARKET, ' '))

/** Bounds on what rides beside the working script (`definition_conversation.carried_before` / `carried_asked`, the same). */
export const EARLIER_LIMITS = Object.freeze({ versions: 8, chars: 60000, asks: 16, askChars: 300, recent: 6 })
const askOf = (e) => (e && e.role === 'member' && typeof e.text === 'string' ? e.text.replace(/\s+/g, ' ').trim().slice(0, EARLIER_LIMITS.askChars) : '')

/** What the working script was: `[{which: 'previous'|'between'|'first', source, asked?}]`, newest first, no text twice. `asked`: the
 *  member's words that version answered. ⭐⭐ (2027-01-01) Every version, not two of them: a line added at the third message and
 *  taken off at the fourth was in neither the one before nor the first, and "put it back" at the sixth was a guess. */
export function earlierVersions(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  const i = carrierIndex(list)
  if (i < 0) return []
  const now = scriptOfEntry(list[i])
  const had = []
  for (let j = beganAt(list, i) - 1; j >= 0 && !endsTheScript(list[j]); j -= 1) {
    const s = scriptOfEntry(list[j])
    if (!s || s.lane !== now.lane || s.source === now.source || had.some((h) => h.source === s.source)) continue
    let k = j - 1
    while (k >= 0 && list[k].role !== 'member') k -= 1
    const asked = k >= 0 ? askOf(list[k]) : ''
    had.push({ which: had.length ? 'between' : 'previous', source: s.source, ...(asked ? { asked } : {}) })
  }
  if (had.length < 2) return had
  const first = { ...had.pop(), which: 'first' }
  let room = EARLIER_LIMITS.chars - first.source.length
  const kept = had.slice(0, EARLIER_LIMITS.versions - 1).filter((h) => (room -= h.source.length) >= 0)
  return [...kept, first]
}

/** ⭐⭐ (2027-01-01) The member's own requests about this indicator that are older than the recent turns, oldest first: after the third
 *  exchange the writer no longer knew what had been asked for at the start. */
export function earlierAsks(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  const i = carrierIndex(list)
  if (i < 0) return []
  let from = i
  while (from > 0 && !endsTheScript(list[from - 1])) from -= 1
  return list.slice(from, Math.max(from, list.length - EARLIER_LIMITS.recent)).map(askOf).filter(Boolean).slice(-EARLIER_LIMITS.asks)
}

/** The working script for this message: with what was asked before the recent turns, and with what it was when the message asks
 *  for some of it back. */
export function withEarlier(script, transcript, words) {
  if (!script) return script
  const before = asksForSomethingBack(words) ? earlierVersions(transcript) : []
  const asked = earlierAsks(transcript)
  return before.length || asked.length ? { ...script, ...(before.length ? { before } : {}), ...(asked.length ? { asked } : {}) } : script
}

/** A message that only asks to go back a change (`definition_conversation._UNDO_ASK`, the same words). */
const UNDO_ASK = /^\s*(?:please\s+)?(?:undo|revert|go\s+back|roll\s*back|put\s+(?:it|that)\s+back|change\s+(?:it|that)\s+back)(?:\s+(?:it|(?:that|this|my|the)(?:\s+(?:last|previous|latest|most\s+recent))?(?:\s+(?:change|edit|one|step))?|to\s+(?:the\s+)?(?:previous|last|earlier|old|original)(?:\s+(?:one|version|script))?))?\s*(?:please)?\s*[.!]?\s*$/i
// ⭐⭐ (2026-12-11, slice 9e23a7 edit_followup-007) "UNDO THE LAST TWO CHANGES" IS AN UNDO OF TWO: the count went to the
// writer, which said "there's no undo step here" and changed nothing. A counted undo goes back that many versions here,
// with no call (`definition_conversation._UNDO_COUNTED`, the same words).
const UNDO_COUNT = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }
const UNDO_COUNTED = /^\s*(?:please\s+)?(?:undo|revert|go\s+back|roll\s*back)(?:\s+(?:the\s+)?(?:last|previous))?\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:changes?|edits?|steps?|versions?)(?:\s+back)?\s*(?:please)?\s*[.!]?\s*$/i
/** How many versions a message that only asks to go back asks for (1 for a plain "undo"), or 0 when it is no undo. */
export function undoStepsOf(words) {
  if (typeof words !== 'string' || words.length > 80) return 0
  if (UNDO_ASK.test(words)) return 1
  const m = UNDO_COUNTED.exec(words)
  if (!m) return 0
  const k = m[1].toLowerCase()
  const n = /^\d+$/.test(k) ? Number(k) : UNDO_COUNT[k]
  return Number.isInteger(n) && n >= 1 ? n : 0
}
export const isUndoAsk = (words) => undoStepsOf(words) > 0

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
  const from = beganAt(list, i)
  for (let j = from - 1; j >= 0; j -= 1) {
    const e = list[j]
    if (endsTheScript(e)) break
    const s = scriptOfEntry(e)
    if (!s || s.lane !== now.lane || s.source === now.source) continue
    // (a went-back entry found here stands for the version it repeated: the chain goes on from THAT version)
    const backOf = e.wentBack && Number.isInteger(e.backOf) && e.backOf < j ? e.backOf : j
    const { id, offer, ...rest } = e        // eslint-disable-line no-unused-vars -- a new entry: the caller numbers it
    // ⭐ (2026-12-24) and says, by their labels, which settings came back, went away or had their default put back
    // (`settingsBack.js`); with nothing to read or nothing different, the line is as it always was
    const what = settingsBackWords(now, s)
    const line = what ? `${WENT_BACK_LINE} ${what}` : WENT_BACK_LINE
    if (e.kind === 'opened') return { role: 'uct', kind: 'opened', carried: e.carried, wentBack: true, backOf, lines: [line] }
    return { ...rest, said: line, wentBack: true, backOf }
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
