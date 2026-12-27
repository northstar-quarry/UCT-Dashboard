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
//   * ⭐ (engine 153) the formula lane read NOTHING to draw (`saysNothing`) and the bar-by-bar lane named what stops the drawing: that one.
//     ⚰️ A script of sixteen boxes was told it "declares nothing a chart can draw", one that needs 1-minute bars that it "offers no plot";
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
  // ⭐⭐ ENGINE 157 — a drawing's style, place or colour worked out by lines, drawings removed as the script runs, a strategy's orders, and how long one
  // formula or its history may be: the bar-by-bar lane has none of these walls. ⚰️ A table of futures was told first that its position "is a value
  // this door cannot read", and only then that the script reads an exchange UCT does not hold: fifteen scripts of 1,321, and 27 like them.
  'pine:enum-unreadable', 'pine:prop-unreadable', 'pine:object-removal-lost', 'pine:strategy-call', 'pine:timeout', 'pine:install',
  'budget:lookback', 'budget:nodes',
]))

/** Formula-lane refusals that are the whole answer: the script is held by a comparison with TradingView it failed. */
const HELD = Object.freeze(new Set(['pine:known-divergence']))

/** The chart door's sentence for a script it found no drawing in (its one refusal with no guard). */
export const NOTHING_TO_DRAW = 'this script declares nothing a chart can draw'

/** Did the formula lane only say it found nothing to draw? True of that lane's reading, never of a script the other lane found a drawing in. */
const saysNothing = (guard, reason) => guard === 'pine:no-output' || (!guard && reason === NOTHING_TO_DRAW)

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
  // ENGINE 153
  'runtime:object-op': 'it draws with an operation UCT does not run yet',
  'pine:type': 'it uses a field or method of a type of its own that UCT does not read yet',
  'pine:strategy-call': 'it uses a strategy order or value UCT does not simulate yet',
  'runtime:strategy-value': 'it reads a strategy value UCT does not work out yet',
  'runtime:history-expression': 'it reads the past of a value it works out on the spot, where UCT keeps no past for it yet',
  'runtime:history-dynamic-offset': 'it uses a length that changes from bar to bar where UCT needs a fixed one',
  // ENGINE 135 (#6128): a request of a value the script builds up runs the lines that build it on the requested bars
  // (`pineRuntimeFrontend.js` "A REQUEST OF A VALUE THE SCRIPT BUILDS UP", `requestBuiltUp.test.js`); the code is
  // left only where those lines cannot be run there, so the sentence names that, not the request itself
  'runtime:request-with-state': 'it asks for another symbol’s or timeframe’s data with a value it works out bar by bar, in a way UCT cannot yet work out on those bars',
})

/** How the bar-by-bar lane's own sentence for a code ends, where that sentence holds a dash of its own. */
const TABLE_ENDS = Object.freeze({
  'runtime:history-expression': 'only right when nothing inside carries state',
  'runtime:history-dynamic-offset': 'would answer `na` where Pine answers a number',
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

/** ⭐ ENGINE 153 — a read of bars smaller than the chart's own, by its code (`lowerTf.js::LOWER_TF_REFUSAL`), in a member's words.
 *  ⚰️ The door's sentence named our capture files and a check of our own store, neither of which a member can act on. */
const SMALLER_BARS = Object.freeze({
  'lower-tf:lookahead': (tf) => `it reads ${tf} with look-ahead on, which gives a bar the first price inside it before that bar is over, and UCT does not read that`,
  'lower-tf:session': (tf) => `it chooses a trading session for ${tf}, and which of them that covers is not settled yet, so UCT does not read them`,
  'lower-tf:volume-definition': (tf) => `it reads the volume of ${tf}: UCT's volume includes odd lots and TradingView's leaves them out, so the numbers would differ`,
  'lower-tf:other-symbols': (tf) => `it reads ${tf} of more other symbols than one chart loads at once`,
  'lower-tf:other-symbol': (tf) => `it reads ${tf} of another symbol, and which one is not a symbol UCT can read there`,
})
/** (engine 155) What the formula lane cannot read of them and the bar-by-bar one can: what stops the script there is the run's own reason. */
const THE_RUN_READS = new Set(['lower-tf:other-symbol', 'lower-tf:session', 'lower-tf:lookahead', 'lower-tf:intrabar-array', 'lower-tf:runtime-lane'])
const smallerBars = (code, text) => {
  const m = /`"?(\d+)([SDWM]?)"?`/.exec(text)
  const tf = !m || m[2] ? 'bars smaller than the chart\'s own' : m[1] === '1' ? '1-minute bars inside each bar of the chart'
    : `${m[1]}-minute bars inside each bar of the chart`
  const say = Object.prototype.hasOwnProperty.call(SMALLER_BARS, code) ? SMALLER_BARS[code] : null
  // (engine 155: these say what stops the script in words of their own)
  const own = /^lower-tf:(?:expression|list-argument|not-served|above-chart)$/.test(code) ? String(text).replace(/^(?:lower-tf:[a-z-]+(?: — |: ))+/, '') : ''
  if (own) return `it reads ${tf}, and ${own}`
  return say ? say(tf) : `it reads ${tf}. UCT is still checking its intraday bars against TradingView's, so it does not read them yet`
}
/** A sentence with a request's refusal in it, the refusal in a member's words: the codes and our own files' names are not theirs. */
export function requestInPlainWords(reason) {
  const s = String(reason || '')
  const at = s.search(/\blower-tf:[a-z-]+: /)
  if (at >= 0) {
    const code = /^lower-tf:[a-z-]+/.exec(s.slice(at))[0]
    return smallerBars(code, s.slice(at)).replace(/^it/, 'this script')
  }
  const beside = /reads this chart's own symbol at the `([^`]+)` timeframe, in a form the host lane does not read/.exec(s)
  if (beside) return `this script asks for its own symbol's \`${beside[1]}\` bars in a way UCT does not read yet`
  return s.replace(/\bother-symbol:[a-z-]+ — /g, '')
}

/** The bar-by-bar lane's reason in a member's words: no code, no work-note reference, no name for the lane. */
function sentenceOf(code, why) {
  let s = String(why || '')
  const fromTable = s.startsWith(`${code} — `)
  while (s.startsWith(`${code} — `)) s = s.slice(code.length + 3)
  if (/^lower-tf:/.test(code)) return smallerBars(code, s)
  s = requestInPlainWords(s)
  if (fromTable && Object.prototype.hasOwnProperty.call(PLAIN, code)) {
    // the table's sentence first, then the detail (`RuntimeRefusal`: `<sentence> — <detail>`)
    // (engine 153: the table's own sentence can hold a dash; what follows its last clause is the detail)
    const own = TABLE_ENDS[code] ? s.indexOf(TABLE_ENDS[code]) : -1
    const detail = own >= 0 ? s.slice(own + TABLE_ENDS[code].length).replace(/^ — /, '') : null
    const at = s.search(/ — [^—]*`/)
    s = detail === '' || (detail === null && at < 0) ? PLAIN[code] : `${PLAIN[code]} — ${detail === null ? s.slice(at + 3) : detail}`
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
  const lower = (/\blower-tf:[a-z-]+/.exec(hostReason || '') || [hostGuard])[0]
  const nothing = saysNothing(hostGuard, hostReason) || (THE_RUN_READS.has(lower) && code !== lower)
  if (!hostReason || (!hostGuard && !nothing) || !why || !(nothing ? /^[a-z-]+:/ : /^(?:runtime|pine):/).test(String(code)) 
    || (NOT_THE_SCRIPT.has(code) && !(nothing && code === 'runtime:object-op'))) return null
  if (HELD.has(hostGuard)) return null
  const throughParam = hostGuard === 'pine:request' && THROUGH_A_PARAMETER.test(hostReason)
  if (!throughParam && !nothing) {
    if (suffixOf(code) === suffixOf(hostGuard)) return null
    const mine = quoted(tail(String(why)))
    for (const q of quoted(tail(String(hostReason)))) if (mine.has(q)) return null
  }
  const said = sentenceOf(code, why)
  if (!said) return null
  const at = Number.isInteger(line) && !/\bline \d+\b/.test(said) ? ` (line ${line})` : ''
  const replaces = nothing || throughParam || FORMULA_LIMITS.has(hostGuard)
  return {
    guard: code, line: Number.isInteger(line) ? line : null, replaces,
    reason: replaces ? `UCT runs this script bar by bar, and what stops it there is this: ${said}${at}`
      : `${requestInPlainWords(hostReason).replace(/[.\s]+$/, '')}. Run bar by bar, it also stops here: ${said}${at}`,
  }
}
