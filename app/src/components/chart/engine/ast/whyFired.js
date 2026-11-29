// app/src/components/chart/engine/ast/whyFired.js
//
// ⭐⭐ H6 (2026-11-29) — WHY DID IT FIRE HERE: one bar of a formula indicator, explained clause by clause.
//
// A member pins a bar and asks "why is this true here" (or "why not"). For a canonical tree (`parse.js::canonicalise`)
// this answers with every clause of the condition — each named in the read-back's own words (`sentence.js`), its value
// on that bar, and whether it held — so "close above the 50-day average AND RSI below 30" comes back as two lines, the
// second of which says "RSI(14) was 41.2, not below 30".
//
// ⛔ THE WHOLE TREE'S OWN VALUE IS THE AUTHORITY. Each clause is evaluated by the same interpreter on the same bars, but
// a subtree evaluated alone is not guaranteed to be the subtree evaluated inside its parent (a mask the parent applies,
// a withheld bar). So the answer leads with the whole tree's value on the bar, and when the clauses do not combine to
// it, it says so by name (`consistent: false`) rather than presenting an explanation that does not explain the value.
// ⛔ A bar on which a value is not known is NOT a "no": it is `held: null`, said as "not known on this bar".
import { interpret } from './interpret.js'
import { sentenceFor } from './sentence.js'

const LOGIC = new Set(['&&', '||'])
const COMPARE = Object.freeze({ '>': 'above', '<': 'below', '>=': 'at or above', '<=': 'at or below', '==': 'equal to', '!=': 'not equal to' })

const at = (col, i) => {
  const v = col && i >= 0 && i < col.length ? col[i] : NaN
  return Number.isFinite(v) ? v : null
}

function wordsOf(node, inputs) {
  try {
    return sentenceFor(node, inputs)
  } catch {
    return null                                  // the read-back has no English for it: the clause is shown by value only
  }
}

/** Tri-state truth of a column's value: true / false / null (not known on this bar). */
const truth = (v) => (v === null ? null : v !== 0)

/**
 * Explain bar `index` of `ast` on `bars`.
 * @returns {{value: number|null, held: boolean|null, clauses: object[], consistent: boolean}}
 *   clauses: `{words, held, value, left?, right?, compare?, depth}` in reading order (an `and` / `or` is a clause
 *   too, carrying the clauses under it at depth + 1).
 */
export function explainBar(ast, bars, index, { inputs = {}, opts = undefined } = {}) {
  const run = (node) => interpret(node, bars, inputs, undefined, undefined, opts)
  const whole = at(run(ast), index)
  const clauses = []
  const walk = (node, depth) => {
    if (node && node.type === 'op' && LOGIC.has(node.name)) {
      const entry = { words: node.name === '&&' ? 'all of' : 'any of', depth, held: null, value: null }
      clauses.push(entry)
      const kids = node.args.map((a) => walk(a, depth + 1))
      entry.held = combine(node.name, kids)
      entry.value = entry.held === null ? null : (entry.held ? 1 : 0)
      return entry.held
    }
    if (node && node.type === 'op' && node.name === '!') {
      const entry = { words: 'not', depth, held: null, value: null }
      clauses.push(entry)
      const kid = walk(node.args[0], depth + 1)
      entry.held = kid === null ? null : !kid
      entry.value = entry.held === null ? null : (entry.held ? 1 : 0)
      return entry.held
    }
    const value = at(run(node), index)
    const entry = { words: wordsOf(node, inputs), depth, value, held: truth(value) }
    if (node && node.type === 'op' && Object.prototype.hasOwnProperty.call(COMPARE, node.name)) {
      entry.compare = COMPARE[node.name]
      entry.left = { words: wordsOf(node.args[0], inputs), value: at(run(node.args[0]), index) }
      entry.right = { words: wordsOf(node.args[1], inputs), value: at(run(node.args[1]), index) }
    }
    clauses.push(entry)
    return entry.held
  }
  const derived = walk(ast, 0)
  const held = truth(whole)
  return { value: whole, held, clauses, consistent: derived === held }
}

function combine(name, kids) {
  if (name === '&&') {
    if (kids.some((k) => k === false)) return false
    return kids.every((k) => k === true) ? true : null
  }
  if (kids.some((k) => k === true)) return true
  return kids.every((k) => k === false) ? false : null
}

const num = (v) => (v === null ? 'not known on this bar' : String(Math.round(v * 100) / 100))

/** The explanation as plain lines, for the panel and the assistant: one line per clause, indented by depth. */
export function explainLines(result) {
  const lines = []
  lines.push(result.held === null ? 'Not known on this bar.'
    : result.held ? 'It holds on this bar.' : 'It does not hold on this bar.')
  for (const c of result.clauses) {
    const pad = '  '.repeat(c.depth)
    const mark = c.held === null ? '?' : c.held ? 'yes' : 'no'
    if (c.compare) {
      lines.push(`${pad}${mark}: ${c.left.words || 'the left side'} was ${num(c.left.value)}; it needed to be ${c.compare} `
        + `${c.right.words || 'the right side'} (${num(c.right.value)})`)
    } else {
      lines.push(`${pad}${mark}: ${c.words || 'this part'}${c.value !== null && !['all of', 'any of', 'not'].includes(c.words) ? ` (${num(c.value)})` : ''}`)
    }
  }
  if (!result.consistent) {
    lines.push('Note: the parts above do not combine to the indicator\'s own value on this bar (a bar it withholds, or '
      + 'a value it reads from another timeframe); the indicator\'s own value is the one shown at the top.')
  }
  return lines
}
