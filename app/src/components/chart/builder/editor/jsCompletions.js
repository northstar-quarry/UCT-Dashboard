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
// ⭐⭐ (2026-12-29) Inside the quotes of `bar.use('` the member's own saved indicators are offered: first the names this
// program already declares in `uses`, then every saved indicator a program can use (the server's own list,
// `usedIndicators.heldUsableIndicators`). Choosing one that is not declared yet ALSO lists it in `uses`
// (`jsReference.declareUse`, the change the reference panel makes), so the line a member has just typed reads something.
// Inside the quotes of an entry of `uses: [ ]` the same saved indicators are offered, without the ones already there.
// One a program cannot use is never offered (the reference panel says why, name by name), and neither is the saved
// indicator this program is itself (the one of its own `name:`): the store refuses an indicator that uses itself.
//
// ⛔ NOTHING IS OFFERED ANYWHERE ELSE. Plain JavaScript words are the member's own; guessing at them puts a popup over
// every identifier. The formula dialect's source (`completions.js`) is a different vocabulary and is never mixed in.
import { barMembers, taHelpers, tradeCalls } from './jsApi'
import { dataGroups, savedGroup, declareUse, declaredUses, declaredName } from './jsReference'
import { heldUsableIndicators } from '../authoring/usedIndicators.js'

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

// (2026-12-29) inside the quotes of `bar.use('`, and of an entry of `uses: [ ]`: the quote, then what is typed so far
const USE_NAME = /\bbar\s*\.\s*use\s*\(\s*(['"])([^'"]*)$/
const USES_ENTRY = /\buses\s*:\s*\[(?:[^\]'"]|'[^']*'|"[^"]*")*(['"])([^'"]*)$/
/** `name` as it is written between two `quote`s. */
const inQuotes = (name, quote) => String(name).replace(/\\/g, '\\\\').split(quote).join(`\\${quote}`)

/**
 * The saved indicators offered inside the quotes at the caret. `declared`: the names the program reads its saved
 * indicators by (offered first, as they are; `bar.use(` only). `rows`: the usable rows of `jsReference.savedGroup`.
 * `declare`: also list a chosen saved indicator in `uses` (the `bar.use(` place; an entry of `uses` is its own listing).
 */
function savedOptions({ declared, rows, quote, declare }) {
  const out = declared.map((name) => ({ label: name, type: 'variable', detail: 'in uses', apply: inQuotes(name, quote) }))
  for (const r of rows) {
    if (declared.includes(r.name)) continue
    const text = inQuotes(r.name, quote)
    out.push({ label: r.name, type: 'variable', detail: `saved indicator, ${r.detail}`, info: r.note,
      apply: !declare ? text : (view, _completion, from, to) => {
        const also = declareUse(view.state.doc.toString(), r.name)
        const changes = view.state.changes([{ from, to, insert: text }, ...(also ? [{ from: also.at, insert: also.insert }] : [])])
        view.dispatch({ changes, selection: { anchor: changes.mapPos(to, 1) }, userEvent: 'input.complete' })
      } })
  }
  return out
}

/**
 * A CodeMirror completion source for the `js` dialect. `saved`: the member's saved indicators (a list or a promise of
 * one, `usedIndicators.heldUsableIndicators` by default); the answer inside `bar.use('` and `uses: ['` is a promise.
 */
export function jsCompletionSource({ saved = heldUsableIndicators } = {}) {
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
    const use = USE_NAME.exec(before) || USES_ENTRY.exec(before)
    if (use) {
      const inUse = USE_NAME.test(before)
      const text = context.state.doc.toString()
      const from = context.pos - use[2].length
      return Promise.resolve().then(() => saved()).catch(() => []).then((list) => {
        const own = declaredName(text).toLowerCase()
        const rows = savedGroup(list).rows.filter((r) => !r.disabled && r.name.trim().toLowerCase() !== own)
        const declared = declaredUses(text)
        const options = savedOptions({ declared: inUse ? declared : [], quote: use[1], declare: inUse,
          rows: inUse ? rows : rows.filter((r) => !declared.includes(r.name)) })
        return options.length ? { from, options, validFor: /^[^'"]*$/ } : null
      })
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
