// app/src/components/chart/builder/memberPane/decisiveReason.js
//
// ⭐⭐ ENGINE 130 — WHICH LANE'S REASON A MEMBER READS WHEN BOTH LANES REFUSED THE SCRIPT.
//
// A script the formula lane refuses is offered to the bar-by-bar lane (`memberPaneDefinition.js::runtimeLaneDocument`).
// When that lane declines too, the member read the FORMULA lane's sentence, always. For most of those sentences that
// is the wrong wall: "a name that is reassigned later cannot be folded into one expression", "an array is outside the
// expression grammar" are limits of one formula per line, and the bar-by-bar lane has none of them. ⚰️ A correlation
// board that stopped on `ta.correlation` told its author that `upper.avg`, an array's average the bar-by-bar lane
// computes, "is a user-defined type"; removing it would have changed nothing.
//
// THE RULE:
//   * both lanes stopped at the same thing (the same code after the lane's name, or the same construct quoted): the
//     formula lane's sentence, as before; it is the longer explanation;
//   * the formula lane's reason is only that a formula cannot hold it (`FORMULA_LIMITS`, `THROUGH_A_PARAMETER`): the bar-by-bar lane's reason
//     is the one that would have to change, so it is the sentence;
//   * the formula lane named something either lane needs (an unknown built-in, a cycle, an undefined name): both, that
//     one first, then where the bar-by-bar lane stopped;
//   * the script was held before it was tried, for a part of Pine not yet compared with TradingView: that part, by name;
//   * the bar-by-bar lane declined for a reason that is not in the script (a kill list, an allowlist, a failed build):
//     the formula lane's sentence, as before; and so it does where a failed comparison holds the script (`HELD`).
// ⛔ IT CHOOSES WORDS, NEVER A VERDICT: the refusal, its `guard` and `runtimeDeclined` are what they were.

/** Formula-lane refusals that say one formula per line cannot hold the construct: the bar-by-bar lane runs it. */
export const FORMULA_LIMITS = Object.freeze(new Set([
  'pine:reassign', 'pine:state', 'pine:block', 'pine:collection', 'pine:type', 'pine:member', 'pine:function-def',
  'pine:tuple', 'pine:statement', 'pine:drawing', 'pine:text-value', 'pine:colour-value', 'pine:na', 'pine:history-ref',
  'pine:offset-literal', 'pine:window', 'pine:roundtrip', 'pine:budget', 'pine:no-output', 'pine:objects-only',
  'pine:presentation-only', 'pine:constant-only', 'pine:hidden-only', 'pine:fn-history-in-block',
]))

/** Formula-lane refusals that are the whole answer: the script is held by a comparison with TradingView it failed. */
const HELD = Object.freeze(new Set(['pine:known-divergence']))

/** Declines that are not about anything the member wrote. */
const NOT_THE_SCRIPT = Object.freeze(new Set([
  'runtime', 'runtime:killed', 'runtime:not-yet-graded', 'runtime:repaint-unstated', 'runtime:build', 'runtime:lower',
  'runtime:document', 'runtime:no-output', 'runtime:nothing-drawn', 'runtime:withheld-all', 'runtime:object-door',
  'runtime:object-op', 'runtime:object-position',
]))

/** Where the bar-by-bar lane's own sentence speaks of its insides, what it means for the script. */
const PLAIN = Object.freeze({
  'runtime:call-undeclared-builtin-state': 'it feeds a value it works out bar by bar to a TradingView built-in UCT does not compute there yet',
  'runtime:call-windowed-state': 'it feeds a value it works out bar by bar to a TradingView built-in UCT does not compute there yet',
  'runtime:call-pointwise-state': 'it feeds a value it works out bar by bar to a TradingView built-in UCT does not compute there yet',
  'runtime:call-text-state': 'it feeds a value it works out bar by bar to a TradingView text built-in UCT does not compute there yet',
  'runtime:call-conversion-state': 'it converts a value it works out bar by bar in a way UCT does not compute there yet',
  'runtime:array': 'it uses an array, matrix or map operation UCT does not compute yet',
  'runtime:loop': 'it has a loop UCT does not run yet',
  // ENGINE 135 (#6128): a request of a value the script builds up runs the lines that build it on the requested bars
  // (`pineRuntimeFrontend.js` "A REQUEST OF A VALUE THE SCRIPT BUILDS UP", `requestBuiltUp.test.js`); the code is
  // left only where those lines cannot be run there, so the sentence names that, not the request itself
  'runtime:request-with-state': 'it asks for another symbol’s or timeframe’s data with a value it works out bar by bar, in a way UCT cannot yet work out on those bars',
})

/** The formula lane's clause for a request whose symbol or timeframe came in through a function's parameter
 *  (`pine.js::requestArgUnfixedWhy`): true of that lane only. The bar-by-bar lane reads it at each call. */
const THROUGH_A_PARAMETER = /not through a function's parameter/

/** The admission gate's ids (`api/services/pine_capabilities.py`) in a member's words; any other id is not named. */
const PARTS = Object.freeze({
  'collections:map': 'maps', 'collections:matrix': 'matrices', varip: '`varip`', polyline: 'polylines', 'obj:polyline': 'polylines',
  import: 'an imported library', 'request-breadth': 'market breadth data',
})

/** ⭐ The gate held the script before it was tried: it uses a part of Pine no comparison with TradingView admits yet
 *  (`runtimeKill.js`, the server's `missing`). The formula lane's sentence would name a wall that is not this one. */
function waitingFor(missing) {
  const named = [...new Set(missing.map((id) => (Object.prototype.hasOwnProperty.call(PARTS, id) ? PARTS[id] : null)))]
  const known = named.filter(Boolean)
  if (named.includes(null)) known.push(known.length ? 'other parts of Pine' : 'a part of Pine')
  const what = known.length > 1 ? `${known.slice(0, -1).join(', ')} and ${known[known.length - 1]}` : known[0]
  return `This script can only be drawn bar by bar, and it uses ${what}, which UCT has not yet compared with TradingView's `
    + 'own charts for scripts drawn that way. Until that is done it is not drawn. Nothing in the script is wrong'
}

const tail = (s) => { const at = s.lastIndexOf(' — '); return at < 0 ? s : s.slice(at + 3) }
const quoted = (s) => new Set([...String(s).matchAll(/`([^`]+)`/g)].map((m) => m[1]))
const suffixOf = (guard) => String(guard || '').replace(/^[^:]*:/, '')

/** The bar-by-bar lane's reason in a member's words: no code, no work-note reference, no name for the lane. */
function sentenceOf(code, why) {
  let s = String(why || '')
  const fromTable = s.startsWith(`${code} — `)
  while (s.startsWith(`${code} — `)) s = s.slice(code.length + 3)
  if (fromTable && Object.prototype.hasOwnProperty.call(PLAIN, code)) {
    // the table's sentence first, then the detail (`RuntimeRefusal`: `<sentence> — <detail>`)
    const at = s.search(/ — [^—]*`/)
    s = at < 0 ? PLAIN[code] : `${PLAIN[code]} — ${s.slice(at + 3)}`
  }
  return s.replace(/\s*\((?:[^()]*\b(?:W\d+|Q|DY|S|H|G|IMP)-?[A-Z]*\d+[^()]*)\)/g, '')
    .replace(/; the host lane's drawing of this script lost [^;]*$/, '')
    .replace(/\bthis (?:lane|front end|runtime)\b/g, 'this chart').trim()
}

/**
 * @param {{hostGuard: string|null, hostReason: string, code: string, why: string, line?: number|null, missing?: string[]}} a
 * @returns {{reason: string, guard: string, line: number|null, replaces: boolean}|null} null = the host's sentence stands
 */
export function decisiveReasonOf({ hostGuard, hostReason, code, why, line = null, missing = [] }) {
  const limit = FORMULA_LIMITS.has(hostGuard) || (hostGuard === 'pine:request' && THROUGH_A_PARAMETER.test(hostReason || ''))
  if (code === 'runtime:not-yet-graded' && hostReason && limit && missing && missing.length) {
    return { guard: code, line: null, replaces: true, reason: waitingFor(missing) }
  }
  if (!hostReason || !hostGuard || !why || !/^(?:runtime|pine):/.test(String(code)) || NOT_THE_SCRIPT.has(code)) return null
  if (HELD.has(hostGuard)) return null
  const throughParam = hostGuard === 'pine:request' && THROUGH_A_PARAMETER.test(hostReason)
  if (!throughParam) {
    if (suffixOf(code) === suffixOf(hostGuard)) return null
    const mine = quoted(tail(String(why)))
    for (const q of quoted(tail(String(hostReason)))) if (mine.has(q)) return null
  }
  const said = sentenceOf(code, why)
  if (!said) return null
  const at = Number.isInteger(line) && !/\bline \d+\b/.test(said) ? ` (line ${line})` : ''
  const replaces = throughParam || FORMULA_LIMITS.has(hostGuard)
  return {
    guard: code, line: Number.isInteger(line) ? line : null, replaces,
    reason: replaces ? `UCT runs this script bar by bar, and what stops it there is this: ${said}${at}`
      : `${String(hostReason).replace(/[.\s]+$/, '')}. Run bar by bar, it also stops here: ${said}${at}`,
  }
}
