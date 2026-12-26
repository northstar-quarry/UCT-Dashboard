// app/src/components/chart/engine/levelTree.js
//
// ─── ⭐⭐ ENGINE 153 — A LEVEL WORKED OUT FROM THE MEMBER'S SETTINGS ───────────────────────────────────────────────
//
// `hline(100 - upper)`, `hline(-threshold)`, `hline(50 + band * 2)`: TradingView's `hline` takes a price made of settings and
// numbers. A level could name ONE setting (`levels: ['$upper']`), so every other one was "not drawn" (18 of 974 public scripts).
// The guide row carries the sum itself, `plots[].levelTree`, beside `levels: [<its value at the defaults>]`, and the one place an
// instance's plot is resolved (`pool.resolvePlotForInstance`) works it out from that instance's settings.
//
// The grammar: `{type:'num', value}`, `{type:'series', name}` (a declared number setting), `{type:'op', name, args}` with `+`, `-`,
// `*`, `/`, `idiv` (a whole-number division, its fraction dropped), `max`, `min` of two and `u-` of one; at most 64 nodes. A `num` may carry `param`, the id of a formula parameter
// (`compute.paramManifest`): its value is what that setting (`paramInputs.js`, `param<N>`) holds on the instance, else the number.
// ⛔ A level that is not a finite number for an instance is not drawn there, as TradingView draws none at `na`.
// Mirrored by `api/services/presentation_schema.py::level_tree_problem`.

import { paramInputKey } from './paramInputs.js'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const ARITY = Object.freeze({ '+': 2, '-': 2, '*': 2, '/': 2, idiv: 2, max: 2, min: 2, 'u-': 1 })
export const LEVEL_TREE_MAX_NODES = 64

/** The first problem with a level's tree as a sentence, or null. `numberKeys`: the declared number settings, when known. */
export function levelTreeProblem(tree, numberKeys = null) {
  let nodes = 0
  const walk = (n, depth) => {
    if (depth > 16) return 'is nested too deeply'
    if (!isObj(n)) return 'expected a sum of settings and numbers (a tree)'
    nodes += 1
    if (nodes > LEVEL_TREE_MAX_NODES) return `holds more than ${LEVEL_TREE_MAX_NODES} nodes`
    if (n.type === 'series') {
      if (typeof n.name !== 'string' || !n.name) return 'a setting needs its `name`'
      return numberKeys && !numberKeys.has(n.name) ? `\`${n.name}\` is not a declared number setting` : null
    }
    if (n.type === 'num') {
      if (!(typeof n.value === 'number' && Number.isFinite(n.value))) return 'a number needs a finite `value`'
      return n.param === undefined || (typeof n.param === 'string' && n.param) ? null : '`param` is the id of a parameter'
    }
    const arity = n.type === 'op' && Object.prototype.hasOwnProperty.call(ARITY, n.name) ? ARITY[n.name] : null
    if (arity === null || !Array.isArray(n.args)) return `\`${n.type === 'op' ? n.name : n.type}\` is not part of a level`
    if (n.args.length !== arity) return `\`${n.name}\` takes ${arity} argument${arity === 1 ? '' : 's'}`
    for (const a of n.args) {
      const w = walk(a, depth + 1)
      if (w) return w
    }
    return null
  }
  return walk(tree, 0)
}

/** The level for these settings (`valueOf(name)` a setting's number, `paramOf(id)` a parameter's or undefined); NaN when it has none. */
function valueAt(n, valueOf, paramOf) {
  if (n.type === 'num') {
    const v = n.param ? paramOf(n.param) : undefined
    return Number.isFinite(v) ? v : n.value
  }
  if (n.type === 'series') return valueOf(n.name)
  const a = valueAt(n.args[0], valueOf, paramOf)
  if (n.name === 'u-') return -a
  const b = valueAt(n.args[1], valueOf, paramOf)
  switch (n.name) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case 'max': return Math.max(a, b)
    case 'min': return Math.min(a, b)
    case 'idiv': return Math.trunc(a / b) + 0
    default: return a / b
  }
}
export const levelValueAt = (tree, inputs) => {
  const at = isObj(inputs) ? inputs : {}
  return valueAt(tree, (k) => (typeof at[k] === 'number' ? at[k] : NaN), (id) => at[paramInputKey(id)])
}

/** A guide with its level at this instance's settings; the same plot when it carries no tree. */
export function withLevelTree(plot, inputs) {
  if (!plot || !plot.levelTree || !isObj(inputs)) return plot
  const v = levelValueAt(plot.levelTree, inputs)
  if (!Number.isFinite(v)) return { ...plot, levels: [] }
  return plot.levels && plot.levels.length === 1 && plot.levels[0] === v ? plot : { ...plot, levels: [v] }
}

/** The tree with every leaf rewritten by `leaf(node)`; the same tree when none changed. */
export function mapLevelLeaves(tree, leaf) {
  if (!isObj(tree)) return tree
  if (tree.type !== 'op') return leaf(tree)
  let moved = false
  const args = tree.args.map((a) => { const b = mapLevelLeaves(a, leaf); if (b !== a) moved = true; return b })
  return moved ? { ...tree, args } : tree
}

/** The tree as a formula's own (`idiv`, `max` and `min` are functions there, and a number below zero is `-` of one): a band's edge. */
export function levelFormula(tree) {
  if (tree.type === 'num') return tree.value < 0 ? { type: 'op', name: 'u-', args: [{ type: 'num', value: -tree.value }] } : { type: 'num', value: tree.value }
  if (tree.type !== 'op') return { type: 'series', name: tree.name }
  const args = tree.args.map(levelFormula)
  return ['idiv', 'max', 'min'].includes(tree.name) ? { type: 'call', name: tree.name, args } : { type: 'op', name: tree.name, args }
}

/** Every number of the tree a formula parameter stands for: `[[param id, path to it]]` (a `paramManifest` locator's path). */
export function levelParamPaths(tree) {
  const out = []
  const walk = (n, path) => {
    if (n.type === 'num' && n.param) out.push([n.param, path])
    if (n.type === 'op') n.args.forEach((a, i) => walk(a, [...path, 'args', i]))
  }
  walk(tree, [])
  return out
}

/** The guides of a definition whose parameter `paramId` now reads `value` (`paramEdit.js`): the numbers in the trees, and the level
 *  drawn at the settings' defaults. The same list when no level reads it. */
export function guidesAtParam(plots, inputs, paramId, value) {
  if (!Array.isArray(plots) || !plots.some((p) => p && p.levelTree)) return plots
  const defaults = Object.fromEntries((inputs || []).filter((i) => i && !i.fromParam).map((i) => [i.key, i.default]))
  let moved = false
  const next = plots.map((p) => {
    if (!p || !p.levelTree) return p
    const levelTree = mapLevelLeaves(p.levelTree, (n) => (n.type === 'num' && n.param === paramId && n.value !== value ? { ...n, value } : n))
    if (levelTree === p.levelTree) return p
    moved = true
    const v = levelValueAt(levelTree, defaults)
    return { ...p, levelTree, ...(Number.isFinite(v) ? { levels: [v] } : {}) }
  })
  return moved ? next : plots
}
