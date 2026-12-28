// app/src/components/chart/engine/scriptDataNames.js
//
// ⭐ (2026-12-28) WHICH NAMES A PROGRAM MAY LIST IN `data: [ ]`, AND WHAT TO SAY OF ONE THAT IS NOT ONE.
//
// ⚰️ Seen in a real browser: a program listing `SCR:RS_RATING` (no such read: the vocabulary holds `SCR:RS_RATING_1M`,
// `_3M`, `_6M`, `_9M`) passed the Code tab's check ("No errors"), was applied ("It is drawn on your chart now"), and drew
// NOTHING: `otherSymbols.scriptDataReadsOf` drops a name the vocabulary does not hold, so the chart's run met
// `bar.data` of a name it was never handed. The member learned of it only at Add to chart, from the server
// (`script_definitions.py`: "is not a UCT data read"). The browser's own registry check (`dataRegistry.checkDeclaration`)
// was called by no code a member reaches.
//
// ONE predicate (`isScriptDataRead`): the chart keeps the names it passes (`scriptDataReadsOf`), and the check
// (`builder/authoring/jsScriptAnswer.js::checkJs`) refuses the rest by name, with the nearest names the vocabulary does
// hold. So the assistant's programs and a member's own typing are told the same thing, before anything is drawn.
// ⛔ NOT under `jsLane/`: that folder and everything it imports are sources of the SERVER script lane
// (`tools/ci_server_lane_rails.py`), and this reads the formula vocabulary (`ast/parse.js`), which is not one.
import { FORMULA_DATA_READS, formulaDataReadOf, OWN_DATA_READ_TICKER } from './ast/parse.js'

export const UNKNOWN_DATA_GUARD = 'script:data-unknown'

const norm = (t) => String(t == null ? '' : t).trim().toUpperCase()

/** Is `id` a UCT data read a program may list in `data: [ ]` (the chart supplies it)? */
export function isScriptDataRead(id) {
  const t = norm(id)
  return formulaDataReadOf(t) !== null || OWN_DATA_READ_TICKER.test(t)
}

/** The listed names the vocabulary does not hold, as typed (trimmed), each once, in order. */
export function unknownDataReads(ids) {
  const out = []
  for (const raw of Array.isArray(ids) ? ids : []) {
    if (typeof raw !== 'string') continue
    const t = raw.trim()
    if (t && !isScriptDataRead(t) && !out.includes(t)) out.push(t)
  }
  return out
}

const NAMES = Object.keys(FORMULA_DATA_READS)
const partsOf = (t) => t.split(/[:_.@-]+/).filter(Boolean)

/** The vocabulary's names nearest to `id` (at most `limit`): the same family first (the part before the colon), then a
 *  name that begins as it does, then the words they share. [] when nothing is near. */
export function nearDataReads(id, limit = 4) {
  const t = norm(id)
  if (!t) return []
  const family = t.includes(':') ? t.slice(0, t.indexOf(':') + 1) : ''
  const words = partsOf(family ? t.slice(family.length) : t)
  const scored = []
  for (const name of NAMES) {
    const sameFamily = !!family && name.startsWith(family)
    const rest = partsOf(sameFamily ? name.slice(family.length) : name)
    const shared = words.filter((w) => rest.includes(w)).length
    const begins = name.startsWith(t) || t.startsWith(name)
    if (!begins && !shared) continue
    if (family && !sameFamily && !begins) continue        // a typed family is never answered with another family's names
    scored.push({ name, score: (begins ? 100 : 0) + (sameFamily ? 10 : 0) + shared * 5 - Math.abs(rest.length - words.length) })
  }
  scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length || (a.name < b.name ? -1 : 1))
  return scored.slice(0, Math.max(0, limit)).map((s) => s.name)
}

/** The refusal's sentence for names the vocabulary does not hold. */
export function unknownDataSentence(unknown) {
  const said = unknown.slice(0, 3).map((id) => {
    const near = nearDataReads(id)
    return `\`${id}\` is not a UCT data read${near.length ? ` (the nearest ${near.length === 1 ? 'is' : 'are'} ${near.join(', ')})` : ''}`
  })
  const more = unknown.length > 3 ? `, and ${unknown.length - 3} more` : ''
  return `${said.join('; ')}${more}. Every read a program can list in data is under “What a program can use”`
}
