// app/src/components/chart/builder/editor/jsCompletions.js
//
// ─── COMPLETION FOR A UCT JAVASCRIPT INDICATOR (2026-12-27) ─────────────────────────────────────────
//
// What the editor offers while a member types a script indicator's program: after `bar.ta.` the helpers, after
// `bar.trade.` the backtest calls, after `bar.` everything on `bar`. The rows are `jsApi.js`'s (the engine's own table
// plus the base list a test holds equal to the runtime), so a name offered here is a name the sandbox has.
//
// Inside the quotes of `bar.data('` the ids of UCT's data are offered (`jsReference.dataGroups`, the served vocabulary).
//
// ⛔ NOTHING IS OFFERED ANYWHERE ELSE. Plain JavaScript words are the member's own; guessing at them puts a popup over
// every identifier. The formula dialect's source (`completions.js`) is a different vocabulary and is never mixed in.
import { barMembers, taHelpers, tradeCalls } from './jsApi'
import { dataGroups } from './jsReference'

const optionOf = (r) => ({
  label: r.name,
  type: r.call ? 'function' : 'property',
  detail: r.call ? `${r.call.slice(r.name.length)}${r.returns ? `  →  ${r.returns}` : ''}` : r.returns,
  ...(r.note ? { info: r.note } : {}),
})

/** Where the caret stands, most specific first: `[pattern, rows]`. Each pattern ends at the caret. */
const PLACES = [
  [/\bbar\s*\.\s*ta\s*\.\s*[A-Za-z_]\w*$|\bbar\s*\.\s*ta\s*\.\s*$/, taHelpers],
  [/\bbar\s*\.\s*trade\s*\.\s*[A-Za-z_]\w*$|\bbar\s*\.\s*trade\s*\.\s*$/, tradeCalls],
  [/\bbar\s*\.\s*[A-Za-z_]\w*$|\bbar\s*\.\s*$/, barMembers],
]
const WORD_AT_END = /[A-Za-z_]\w*$/
// (2026-12-27) inside the quotes of `bar.data('`: the ids of UCT's data, each with what it is
const DATA_ID = /\bbar\s*\.\s*data\s*\(\s*['"]([^'"]*)$/

/** A CodeMirror completion source for the `js` dialect. */
export function jsCompletionSource() {
  const options = new Map()
  const optionsOf = (rows) => {
    if (!options.has(rows)) options.set(rows, rows().map(optionOf))
    return options.get(rows)
  }
  let dataOptions = null
  return (context) => {
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const id = DATA_ID.exec(before)
    if (id) {
      if (!dataOptions) dataOptions = dataGroups().flatMap((g) => g.rows.map((r) => ({ label: r.name, type: 'constant', detail: g.title, info: r.note })))
      return { from: context.pos - id[1].length, options: dataOptions, validFor: /^[^'"]*$/ }
    }
    for (const [pattern, rows] of PLACES) {
      if (!pattern.test(before)) continue
      const word = WORD_AT_END.exec(before)
      const from = word && !/\.\s*$/.test(before) ? context.pos - word[0].length : context.pos
      return { from, options: optionsOf(rows), validFor: /^\w*$/ }
    }
    return null
  }
}
