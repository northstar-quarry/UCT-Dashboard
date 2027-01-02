// app/src/components/chart/engine/ast/paramMarks.js
//
// WHAT A LENGTH WAS WORKED OUT FROM, carried on the number itself while a script becomes a formula: the setting, or the
// arithmetic over settings (`len / 2`), as marks that are never part of the tree that is saved. `paramDerived.js` reads
// them off a finished formula and keeps them on the document.
//
// ⛔ PURE, AND IT IMPORTS NOTHING: the formula parser reaches this through `callExpansions.js` (`sentence.test.js` scans it).

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
// (+ 0: never a negative zero)
const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v + 0 : null)
const flag = (v) => (v ? 1 : 0)

const OPS = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '>': (a, b) => flag(a > b),
  '<': (a, b) => flag(a < b),
  '>=': (a, b) => flag(a >= b),
  '<=': (a, b) => flag(a <= b),
  '==': (a, b) => flag(a === b),
  '!=': (a, b) => flag(a !== b),
}
/** The engine's own rounding (`interpret.js`): a half goes away from zero. */
const CALLS = {
  abs: [1, (x) => Math.abs(x)],
  sign: [1, (x) => (x > 0 ? 1 : (x < 0 ? -1 : 0))],
  round: [1, (x) => Math.sign(x) * Math.floor(Math.abs(x) + 0.5)],
  floor: [1, (x) => Math.floor(x)],
  ceil: [1, (x) => Math.ceil(x)],
  sqrt: [1, (x) => (x < 0 ? NaN : Math.sqrt(x))],
  max: [2, (x, y) => Math.max(x, y)],
  min: [2, (x, y) => Math.min(x, y)],
  mod: [2, (x, y) => (y !== 0 ? x % y : NaN)],
  idiv: [2, (x, y) => (y !== 0 ? Math.trunc(x / y) : NaN)],
}
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
export const MAX_EXPR_NODES = 200

/** One expression's number with each parameter's value from `valueOf(id)`, or null where it is not one. */
export function evalDerived(expr, valueOf, budget = { left: MAX_EXPR_NODES }) {
  if (!isObj(expr) || budget.left <= 0) return null
  budget.left -= 1
  if (expr.type === 'num') return fin(expr.value)
  if (expr.type === 'series') return fin(valueOf(expr.name))
  const args = Array.isArray(expr.args) ? expr.args : []
  const at = (i) => evalDerived(args[i], valueOf, budget)
  if (expr.type === 'op') {
    if (expr.name === '?:' && args.length === 3) {
      const test = at(0)
      return test === null ? null : at(test !== 0 ? 1 : 2)
    }
    if (expr.name === 'u-' && args.length === 1) {
      const v = at(0)
      return v === null ? null : 0 - v
    }
    if (args.length !== 2 || !own(OPS, expr.name)) return null
    const a = at(0)
    const b = a === null ? null : at(1)
    return b === null ? null : fin(OPS[expr.name](a, b))
  }
  if (expr.type !== 'call' || !own(CALLS, expr.name) || args.length !== CALLS[expr.name][0]) return null
  const vals = args.map((_, i) => at(i))
  return vals.includes(null) ? null : fin(CALLS[expr.name][1](...vals))
}

// ── what the translator writes: non-enumerable marks on a folded literal, exactly as `__uctParamId` is ──

let carried = true
/** Settings read only where they stand bare, as before engine 163 (`savedDocumentRoundTrip.test.js` proves the difference is that alone). */
export function __carriedSettingsForTests(on) { carried = on !== false }

const mark = (node, key, value) => Object.defineProperty(node, key, { value, enumerable: false, configurable: true })

/** Every parameter a resolved tree holds, bare or already worked out. */
export function paramIdsOf(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out
  if (node.__uctParamId !== undefined) out.add(String(node.__uctParamId))
  if (node.__uctParamFrom !== undefined) namesIn(node.__uctParamFrom, out)
  for (const id of node.__uctParamLost || []) out.add(id)
  for (const a of (Array.isArray(node.args) ? node.args : [])) paramIdsOf(a, out)
  return out
}

/** The parameters an expression reads. */
export function namesIn(expr, out = new Set()) {
  if (!isObj(expr)) return out
  if (expr.type === 'series') out.add(expr.name)
  for (const a of (Array.isArray(expr.args) ? expr.args : [])) namesIn(a, out)
  return out
}

/** A resolved tree as an expression over its parameters, or null where a part of it is not arithmetic on them. */
function exprOf(node, budget = { left: MAX_EXPR_NODES }) {
  if (!isObj(node) || budget.left <= 0) return null
  budget.left -= 1
  if (node.type === 'num') {
    if (node.__uctParamFrom !== undefined) return node.__uctParamFrom
    if (node.__uctParamLost !== undefined) return null
    return node.__uctParamId !== undefined ? { type: 'series', name: String(node.__uctParamId) } : { type: 'num', value: node.value }
  }
  const arity = node.type === 'op' ? (node.name === '?:' ? 3 : node.name === 'u-' ? 1 : own(OPS, node.name) ? 2 : 0)
    : node.type === 'call' && own(CALLS, node.name) ? CALLS[node.name][0] : 0
  if (!arity || !Array.isArray(node.args) || node.args.length !== arity) return null
  const args = node.args.map((a) => exprOf(a, budget))
  if (args.includes(null)) return null
  // `0 * q` is 0 whatever `q` is (`close[k * q]` at `k = 0`): no setting decides it
  const at = (v) => args.findIndex((a) => a.type === 'num' && a.value === v)
  if (node.name === '*' && at(0) >= 0) return { type: 'num', value: 0 }
  if (node.name === '*' && at(1) >= 0) return args[1 - at(1)]
  if (node.name === '+' && at(0) >= 0) return args[1 - at(0)]
  return { type: node.type, name: node.name, args }
}

/** The value each parameter under `node` holds in it (they are literals there). */
function valuesIn(node, out = new Map()) {
  if (!node || typeof node !== 'object') return out
  if (node.__uctParamId !== undefined && typeof node.value === 'number') out.set(String(node.__uctParamId), node.value)
  for (const [k, v] of node.__uctParamValues || []) out.set(k, v)
  for (const a of (Array.isArray(node.args) ? node.args : [])) valuesIn(a, out)
  return out
}

/** Say on `node` that these parameters decided something in it no address can reach (a loop's count, a written-out window). */
export function markLost(node, ids) {
  if (!carried || !node || typeof node !== 'object' || !ids || !ids.size || !Object.isExtensible(node)) return node
  return mark(node, '__uctParamLost', [...new Set([...(node.__uctParamLost || []), ...ids])])
}

/**
 * `out` (a folded literal, or the `offset` node that holds one) was worked out from `from`: it carries the parameter when
 * `from` is its bare value, the arithmetic when it is worked out, and the parameter's name as LOST when the arithmetic is
 * not one this can write down, so a caller never offers a setting that would move part of a line.
 * `cut`: the value is the whole part of `from` (Pine's `len / 2` in an `int` slot).
 */
export function carryParam(out, from, cut = false) {
  if (!carried || !isObj(out) || !isObj(from) || out === from) return out
  const ids = paramIdsOf(from)
  if (!ids.size) return out
  if (from.type === 'num' && from.__uctParamId !== undefined && !cut) {
    delete out.__uctParamFrom
    return mark(out, '__uctParamId', from.__uctParamId)
  }
  const whole = exprOf(from)
  const expr = whole && cut ? { type: 'call', name: 'idiv', args: [whole, { type: 'num', value: 1 }] } : whole
  const values = valuesIn(from)
  const v = expr ? evalDerived(expr, (id) => values.get(id)) : null
  delete out.__uctParamId
  if (v === null || v !== Number(out.value)) return markLost(out, ids)
  if (!namesIn(expr).size) return out
  if (expr.type === 'series') return mark(out, '__uctParamId', expr.name)
  mark(out, '__uctParamFrom', expr)
  return mark(out, '__uctParamValues', [...values])
}

/** `carryParam` at the two places that carried a bare setting before engine 163 (a folded window, a sum of two shifts). */
export function keepParam(out, from) {
  if (carried) return carryParam(out, from)
  return isObj(out) && isObj(from) && from.__uctParamId !== undefined ? mark(out, '__uctParamId', from.__uctParamId) : out
}

/** `outer` bars back of something already `inner` bars back is one shift: the sum of the two, each with what it came from. */
export function shiftNode(value, arg, parts) {
  const node = { type: 'offset', value, args: [arg] }
  const held = parts.filter(Boolean)
  if (!held.some((p) => paramIdsOf(p).size)) return node
  return carryParam(node, held.length === 1 ? held[0] : { type: 'op', name: '+', args: held })
}

/** A tree path as a place keeps it: the argument at each step, `v` for an offset's own count (`0.1.0`, `0.v`). A document names
 *  hundreds of them, so they are short. null for a path that is anything else. */
export function packPath(path) {
  const out = []
  for (let i = 0; i < path.length; i += 1) {
    if (path[i] === 'value' && i === path.length - 1) out.push('v')
    else if (path[i] === 'args' && Number.isInteger(path[i + 1])) { out.push(path[i + 1]); i += 1 } else return null
  }
  return out.join('.')
}
export const unpackPath = (at) => (typeof at !== 'string' || at === '' ? []
  : at.split('.').flatMap((s) => (s === 'v' ? ['value'] : ['args', Number(s)])))

/** An offset node's own count as a literal carrying the same marks (the child `args` are not its count). */
export function countOf(offset) {
  const n = { type: 'num', value: offset.value }
  for (const k of ['__uctParamId', '__uctParamFrom', '__uctParamValues', '__uctParamLost']) {
    if (offset[k] !== undefined) mark(n, k, offset[k])
  }
  return n
}
