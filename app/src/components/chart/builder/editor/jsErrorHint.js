// app/src/components/chart/builder/editor/jsErrorHint.js
//
// ─── "NOT A FUNCTION" NAMES NOTHING, SO THE CODE TAB NAMES IT (2026-12-27) ──────────────────────────
//
// The sandbox's engine says `TypeError: not a function, line 6` for a call to a helper the lane does not have
// (`bar.ta.smma(...)`). The line is known and so is everything `bar` and `bar.ta` hold (`jsApi.js`), so the call on that
// line that is not one of them is named, with the nearest name the lane does have.
//
// ⛔ A HINT, NEVER A VERDICT: it is added only to an error the sandbox raised, and only when exactly that kind of call is
// on the line it named. With nothing found, the sandbox's words stand alone.
import { barMembers, taHelpers, tradeCalls } from './jsApi'

const NOT_A_FUNCTION = /not a function/i
const CALL = /\bbar\s*\.\s*(?:(ta|trade)\s*\.\s*)?([A-Za-z_]\w*)\s*\(/g

/** Edits between two short names (insert, delete, replace), stopping early past `max`. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = row
  }
  return prev[b.length]
}

function nearest(name, names) {
  const low = name.toLowerCase()
  let best = null
  let bestD = 3
  for (const n of names) {
    const d = distance(low, n.toLowerCase(), 2)
    if (d < bestD) { best = n; bestD = d }
  }
  return best
}

/**
 * A sentence naming the call the lane does not have on `line` (1-based) of `source`, or '' when the error is not that.
 * @param {{message: string, line: number|null}} error  `handEdit.readError`'s reading
 */
export function unknownCallHint(error, source) {
  if (!error || !NOT_A_FUNCTION.test(String(error.message || '')) || !Number.isInteger(error.line)) return ''
  const text = String(source || '').split('\n')[error.line - 1]
  if (typeof text !== 'string') return ''
  const groups = { ta: taHelpers, trade: tradeCalls, '': barMembers }
  for (const m of text.matchAll(CALL)) {
    const group = m[1] || ''
    const rows = groups[group]()
    const callable = rows.filter((r) => r.call).map((r) => r.name)
    if (callable.includes(m[2])) continue
    const path = group ? `bar.${group}.${m[2]}` : `bar.${m[2]}`
    const near = nearest(m[2], callable)
    const prefix = group ? `bar.${group}.` : 'bar.'
    return near ? `${path} is not something a program can call. Did you mean ${prefix}${near}?`
      : `${path} is not something a program can call. Type ${prefix} to see what it can.`
  }
  return ''
}
