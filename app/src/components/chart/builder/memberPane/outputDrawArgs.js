// app/src/components/chart/builder/memberPane/outputDrawArgs.js
//
// ─── THE ARGUMENTS OF A PLOT THAT CHANGE WHERE OR HOW MUCH OF IT IS DRAWN ─────
//
// (2026-12-21) A row of a document drawn bar by bar takes its presentation from
// the host translation's output record: title, colour, style, width, base,
// marker, line style, a leftward offset, display. Two arguments the host
// translation NAMES as not carried (`pine.js`, `pine:chart-only`) are in no
// record, so the per-bar lane drew the plot as if they were not written, and
// said nothing:
//
//   show_last    only the last N bars are drawn           → CARRIED when the window is read, else the row is WITHHELD by name
//   trackprice   a price line is added across the scale   → the row is drawn, the line NAMED
//
// (engine 125) A `show_last` the host translation folds to a whole number is on the
// output record (`showLast`, `pine.js::outputShowLast`) and the row is drawn on its
// last N bars, as on the host lane. One it cannot fold (a window computed per bar)
// is on no record: `show_last` changes WHAT IS ON THE PANE (a full-width line where
// TradingView draws one bar), so nothing is drawn for that row rather than the wrong picture.
// `trackprice` leaves the plot as TradingView draws it and misses an addition,
// which the member is told.
//
// ⛔ NOT HERE, ON PURPOSE: `textcolor`, `join` and `force_overlay` on a plot are
// read by NEITHER lane and named by neither (`runtimeOutputArguments.test.js`
// pins that, as `unread-both`). Naming them on this lane alone would be a second
// answer about one script; they are one change for both lanes.
//
// This is a reader of the SOURCE, not of a translation: a script the host lane
// refuses (and the per-bar lane then draws) has no host note to lean on. It reads
// top-level calls only, which is where Pine allows a plot, and named arguments
// only, which is all the host translation reads of these too (a positional
// `show_last` is the eleventh argument of `plot`).
//
// `runtimeOutputArguments.test.js` holds the whole table: every argument of every
// output call, as carried, named, withheld, harmless with its reason, or unread
// by both lanes.

/** The calls whose rows this reader speaks for. A candle / bar has its own reader
 *  (`runtimeCandlePresentation`), a paint its own record (`t.presentation.paints`). */
export const DRAW_ARG_CALLS = Object.freeze(['plot', 'plotshape', 'plotchar'])

/** argument → what the per-bar lane does about it. */
export const DRAW_ARGS = Object.freeze({
  show_last: Object.freeze({
    effect: 'withheld',
    why: 'its `show_last` draws it on the last bars only on TradingView, and the window is not a number this pane can read',
    /** the window the host translation read is on the record: the row is drawn on its last bars, nothing is withheld */
    carried: (o) => Number.isInteger(o.showLast) && o.showLast >= 0,
  }),
  trackprice: Object.freeze({
    effect: 'named',
    note: 'its `trackprice` adds a price line across the scale on TradingView; this pane draws the plot without that line',
  }),
})

/** An argument written as the literal that switches it off does nothing on TradingView either. */
const OFF_WHEN_FALSE = new Set(['trackprice'])

const IDENT_START = /[A-Za-z_]/
const IDENT_PART = /[A-Za-z0-9_.]/

/**
 * Every `DRAW_ARGS` argument written by name on a top-level `plot` / `plotshape` / `plotchar` call.
 *
 * @param {string} source
 * @returns {Array<{call: string, arg: string, value: string, line: number, column: number, callLine: number, callColumn: number}>}
 *   `line` / `column` are the argument's own (1-based); `callLine` / `callColumn` the call name's.
 */
export function outputDrawArgsOf(source) {
  const out = []
  if (typeof source !== 'string' || !source) return out
  const n = source.length
  let line = 1
  let lineStart = 0
  let depth = 0
  /** the open top-level output call, or null */
  let ctx = null
  /** the last character that is not white space, inside the call */
  let prev = ''
  let i = 0
  while (i < n) {
    const ch = source[i]
    if (ch === '\n') { line += 1; lineStart = i + 1; i += 1; continue }
    if (ch === '/' && source[i + 1] === '/') { while (i < n && source[i] !== '\n') i += 1; continue }
    if (ch === '"' || ch === "'") {
      const quote = source.startsWith(ch + ch + ch, i) ? ch + ch + ch : ch // triple quotes: Pine v6
      let j = i + quote.length
      while (j < n && !source.startsWith(quote, j)) {
        if (source[j] === '\\') j += 1
        else if (source[j] === '\n') { line += 1; lineStart = j + 1 }
        j += 1
      }
      i = j + quote.length
      prev = ch
      continue
    }
    if (ch === '(' || ch === '[') { depth += 1; prev = ch; i += 1; continue }
    if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1)
      if (ctx && depth === 0) ctx = null
      prev = ch
      i += 1
      continue
    }
    if (IDENT_START.test(ch)) {
      let j = i + 1
      while (j < n && IDENT_PART.test(source[j])) j += 1
      const word = source.slice(i, j)
      let k = j
      while (k < n && (source[k] === ' ' || source[k] === '\t')) k += 1
      if (depth === 0 && !ctx && DRAW_ARG_CALLS.includes(word) && source[k] === '(') {
        ctx = { call: word, line, column: i - lineStart + 1 }
      } else if (ctx && depth === 1 && Object.hasOwn(DRAW_ARGS, word) && (prev === '(' || prev === ',')
          && source[k] === '=' && source[k + 1] !== '=') {
        // the value: up to the next `,` or the call's `)` at this depth
        let v = k + 1
        let d = 0
        let q = ''
        while (v < n) {
          const c = source[v]
          if (q) { if (c === '\\') v += 1; else if (c === q) q = '' } else if (c === '"' || c === "'") q = c
          else if (c === '(' || c === '[') d += 1
          else if (c === ')' || c === ']') { if (d === 0) break; d -= 1 } else if (c === ',' && d === 0) break
          v += 1
        }
        const value = source.slice(k + 1, v).trim()
        if (!(OFF_WHEN_FALSE.has(word) && value === 'false')) {
          out.push({ call: ctx.call, arg: word, value, line, column: i - lineStart + 1, callLine: ctx.line, callColumn: ctx.column })
        }
      }
      prev = 'a'
      i = j
      continue
    }
    if (ch !== ' ' && ch !== '\t' && ch !== '\r') prev = ch
    i += 1
  }
  return out
}

/** Is `o` (a host output record with its `line` / `column`) the output the call at `rec` made?
 *  The record sits on the call's own name, or on the name the call is assigned to (`p = plot(…)`), on the call's line. */
function ownsCall(o, rec, lineText) {
  if (!o || !Number.isInteger(o.line) || o.line !== rec.callLine) return false
  if (!Number.isInteger(o.column)) return false
  if (o.column === rec.callColumn) return true
  if (o.column > rec.callColumn) return false
  return /^[A-Za-z_][A-Za-z0-9_]*\s*=\s*$/.test(lineText.slice(o.column - 1, rec.callColumn - 1))
}

/**
 * What the per-bar lane does about the draw arguments of a script's plots.
 *
 * @param {string} source
 * @param {Array<object>} outputs  the host translation's output records (`t.outputs`)
 * @returns {{withheld: Map<object, string>, named: Map<object, string[]>, unplaced: Array<{call: string, arg: string, line: number, withholds: boolean, sentence: string}>}}
 *   `withheld`: output → why its row is not drawn. `named`: output → what its row is drawn without.
 *   `unplaced`: an argument whose call matches no output record, said for the document as a whole.
 */
export function outputDrawArgPlan(source, outputs) {
  const withheld = new Map()
  const named = new Map()
  const unplaced = []
  const recs = outputDrawArgsOf(source)
  if (!recs.length) return { withheld, named, unplaced }
  const lines = source.split('\n')
  const rows = (outputs || []).filter((o) => o && DRAW_ARG_CALLS.includes(o.kind))
  for (const rec of recs) {
    const spec = DRAW_ARGS[rec.arg]
    const lineText = lines[rec.callLine - 1] || ''
    const owners = rows.filter((o) => ownsCall(o, rec, lineText))
    if (owners.length !== 1) {
      unplaced.push({ call: rec.call, arg: rec.arg, line: rec.line, withholds: spec.effect === 'withheld', sentence: spec.effect === 'withheld' ? spec.why : spec.note })
      continue
    }
    const o = owners[0]
    if (spec.effect === 'withheld') {
      if (spec.carried && spec.carried(o)) continue
      if (!withheld.has(o)) withheld.set(o, spec.why)
    } else {
      named.set(o, [...(named.get(o) || []), spec.note])
    }
  }
  return { withheld, named, unplaced }
}
