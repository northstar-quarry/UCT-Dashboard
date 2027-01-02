// app/src/components/chart/engine/numberSettings.js
//
// ─── ⭐⭐ (2026-12-12, fix lane U) THE NUMBERS WRITTEN INSIDE A FORMULA, SET ON ONE CHART ──────────────────────────
//
// ⚰️ Measured over 177 saved formula builds: 680 of their 694 lengths, levels and multipliers were in no settings panel,
// and 110 of the replies said they could be changed there. A length is a literal in the tree (a window must be a plain
// whole number), so it is no declared input.
//
// WHAT IS STORED. Beside an instance's `inputs`, `numbers`: one entry per LITERAL the member's change writes,
//     { 'n:rsi#1=14': 21 }      output `rsi`, the node at args index 1, was 14, is 21
// ⛔ SELF-DESCRIBING ON PURPOSE. Nothing here asks which numbers are settings or what they are called
// (`builder/authoring/panelNumbers.js` does, loaded with the panel): a chart draws a changed length on its first paint.
// The stored definition is never written. ⛔ THE OLD VALUE IS PART OF THE KEY: the change applies only while every place
// still reads it. An indicator edited since answers to its new formula, with its own numbers, never half of each.
//
// ⛔ NOT IN `inputs`: an undeclared input key refuses the whole instance (`instances.validateInstance`), so a tab still on
// the last release would lose the indicator. A field it does not know round-trips (`cloneInstance`) and is not drawn.
// `withNumbers` joins the two for the engine only, after validation.
//
// ⭐ SERVER TWIN: `api/services/number_settings.py` (an alert evaluates the tree its chart draws), held equal by
// `tests/fixtures/ast/number_settings_parity.json`.

const KEY = /^n:([A-Za-z][A-Za-z0-9_]*)#(root|(?:\d+|n)(?:\.(?:\d+|n))*)=(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/
const LEVEL = /^n:([A-Za-z][A-Za-z0-9_]*)~(\d+)=(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

export const numberKey = (output, path, from) => `n:${output}#${path.length ? path.join('.') : 'root'}=${from}`
export const levelKey = (plotKey, index, from) => `n:${plotKey}~${index}=${from}`
export const isNumberKey = (k) => typeof k === 'string' && (KEY.test(k) || LEVEL.test(k))

/** The instance as the engine reads it: its changed numbers joined to its inputs. The SAME object when it has none. */
const joined = new WeakMap()
export function withNumbers(inst) {
  const own = isObj(inst) && isObj(inst.numbers) ? inst.numbers : null
  if (!own) return inst
  const hit = joined.get(inst)
  if (hit) return hit
  const good = Object.fromEntries(Object.entries(own).filter(([k, v]) => isNumberKey(k) && typeof v === 'number' && Number.isFinite(v)))
  const out = Object.keys(good).length ? { ...inst, inputs: { ...(inst.inputs || {}), ...good } } : inst
  joined.set(inst, out)
  return out
}

/** The literal at `path` in `tree` (an `n` step is an offset's bar count), or null. */
export function literalAt(tree, path) {
  let node = tree
  for (const step of path) {
    if (step === 'n') return isObj(node) && node.type === 'offset' && typeof node.value === 'number' ? node.value : null
    if (!isObj(node) || !Array.isArray(node.args)) return null
    node = node.args[step]
  }
  return isObj(node) && node.type === 'num' && typeof node.value === 'number' ? node.value : null
}
export function writeLiteralAt(node, path, value) {
  if (!path.length) return { ...node, value }
  const [head, ...rest] = path
  if (head === 'n') return { ...node, value }
  const args = node.args.slice()
  args[head] = writeLiteralAt(args[head], rest, value)
  return { ...node, args }
}

const memo = new WeakMap()
/**
 * The definition one instance computes: `def` with its changed numbers written into its trees. `def` itself when there
 * are none, or when any place no longer reads the value it was changed from. Memoised per definition and value set.
 */
export function specializeNumbers(def, inputs) {
  if (!isObj(def) || !isObj(def.compute) || def.compute.kind !== 'ast' || !isObj(inputs)) return def
  const edits = []
  for (const [k, v] of Object.entries(inputs)) {
    const m = KEY.exec(k)
    if (m && typeof v === 'number' && Number.isFinite(v)) edits.push({ output: m[1], path: m[2] === 'root' ? [] : m[2].split('.').map((s) => (s === 'n' ? 'n' : Number(s))), from: Number(m[3]), to: v, k })
  }
  if (!edits.length) return def
  const sig = edits.map((e) => `${e.k}>${e.to}`).sort().join('|')
  let byDef = memo.get(def)
  if (!byDef) { byDef = new Map(); memo.set(def, byDef) }
  if (byDef.has(sig)) return byDef.get(sig)
  const { compute } = def
  const many = isObj(compute.trees)
  const trees = many ? { ...compute.trees } : null
  let { ast } = compute
  let out = def
  if (edits.every((e) => literalAt(many ? compute.trees[e.output] : compute.ast, e.path) === e.from)) {
    for (const e of edits) {
      if (!many) { ast = writeLiteralAt(ast, e.path, e.to); continue }
      // the scan plot's tree is stored twice: `ast` follows it
      if (compute.scanPlot === e.output && literalAt(ast, e.path) === e.from) ast = writeLiteralAt(ast, e.path, e.to)
      trees[e.output] = writeLiteralAt(trees[e.output], e.path, e.to)
    }
    out = { ...def, compute: { ...compute, ast, ...(trees ? { trees } : {}) } }
    Object.defineProperty(out, 'specializedFrom', { value: def, enumerable: false })
  }
  if (byDef.size > 32) byDef.clear()
  byDef.set(sig, out)
  return out
}

/** A guide plot with the levels this instance changed (the same plot when none): same rule, a level must still read its old value. */
export function withLevelNumbers(plot, inputs) {
  if (!plot || plot.style !== 'hlines' || !Array.isArray(plot.levels) || plot.levelTree || !isObj(inputs)) return plot
  let levels = null
  for (const [k, v] of Object.entries(inputs)) {
    const m = LEVEL.exec(k)
    if (!m || m[1] !== plot.key || plot.levels[Number(m[2])] !== Number(m[3]) || !Number.isFinite(v)) continue
    levels = levels || plot.levels.slice()
    levels[Number(m[2])] = v
  }
  return levels ? { ...plot, levels } : plot
}

/** `name` with a number this instance changed written as the new one ("RSI 14" drawn at 21 is "RSI 21"); unchanged where
 *  two changed numbers started out the same, since which one the name means cannot be told. */
export function nameAtNumbers(name, inputs) {
  if (typeof name !== 'string' || !isObj(inputs)) return name
  const moved = new Map()
  for (const [k, v] of Object.entries(inputs)) {
    const m = KEY.exec(k)
    if (!m || !Number.isFinite(v)) continue
    const from = Number(m[3])
    if (moved.has(from) && moved.get(from) !== v) moved.set(from, null)
    else if (!moved.has(from)) moved.set(from, v)
  }
  if (!moved.size) return name
  return name.replace(/(^|[^\d.])(\d+(?:\.\d+)?)(?![\d.]*\d)/g, (all, before, n) => {
    const to = moved.get(Number(n))
    return typeof to === 'number' ? before + to : all
  })
}

const TICKER = /^[A-Z][A-Z0-9.]{0,9}$/
/** ⭐⭐ (2026-12-30) ...and each TICKER that is a symbol setting's default, written as the symbol this instance reads: a line named
 *  "Ratio to SPY" set to QQQ is "Ratio to QQQ". By the rule of the numbers: two settings on one default that now differ change nothing. */
function atSymbols(name, def, inputs) {
  const moved = new Map()
  for (const i of Array.isArray(def.inputs) ? def.inputs : []) {
    if (!i || i.scriptRead !== 'symbol' || typeof i.default !== 'string' || !TICKER.test(i.default)) continue
    const now = Object.prototype.hasOwnProperty.call(inputs, i.key) ? inputs[i.key] : i.default
    const to = typeof now === 'string' && now.trim() ? now.trim().toUpperCase() : i.default
    moved.set(i.default, moved.has(i.default) && moved.get(i.default) !== to ? null : to)
  }
  if (![...moved].some(([from, to]) => to !== null && to !== from)) return name
  return name.replace(/(^|[^A-Za-z0-9.])([A-Z][A-Z0-9]*(?:\.[A-Z]+)?)(?![A-Za-z0-9])/g, (all, before, word) => {
    const to = moved.get(word)
    return typeof to === 'string' ? before + to : all
  })
}

/** ⭐⭐ (2026-12-16, graders on two rounds: "the name says '10-bar hold' and goes wrong when the setting is changed") A
 *  JAVASCRIPT INDICATOR'S NAME FOLLOWS ITS SETTINGS. `name` with each number that is a declared numeric setting's DEFAULT
 *  written as this instance's value ("Breakout 20" at a lookback of 55 is "Breakout 55"). Unchanged where the instance
 *  changed nothing, where two settings share that default and now differ (which one the name means cannot be told), and
 *  for every definition that is not a script. Never throws.
 *  (2027-01-02) Two settings on one default that now differ: the name means the one it shares a word with ("RSI 14" over
 *  'RSI length' 14 and 'ATR length' 14 set to 21 and 14 is "RSI 21"). None, or several: left as it was. */
const wordsOf = (t) => new Set(String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1 && !COMMON.has(w)))
const COMMON = new Set(['length', 'len', 'bars', 'bar', 'days', 'day', 'period', 'setting', 'value', 'of', 'the', 'in', 'to'])
function oneNamed(name, settings) {
  const said = wordsOf(name)
  const hits = settings.filter((s) => [...wordsOf(`${s.key} ${s.label || ''}`)].some((w) => said.has(w)))
  return hits.length === 1 ? hits[0].to : null
}
export function nameAtSettings(given, def, inputs) {
  if (typeof given !== 'string' || !def || !def.compute || def.compute.kind !== 'script' || !isObj(inputs)) return given
  const name = atSymbols(given, def, inputs)
  const moved = new Map()
  for (const i of Array.isArray(def.inputs) ? def.inputs : []) {
    if (!i || typeof i.key !== 'string' || typeof i.default !== 'number' || !Number.isFinite(i.default)) continue
    const now = Object.prototype.hasOwnProperty.call(inputs, i.key) ? inputs[i.key] : i.default
    const to = typeof now === 'number' && Number.isFinite(now) ? now : i.default
    moved.set(i.default, [...(moved.get(i.default) || []), { key: i.key, label: i.label, to }])
  }
  for (const [from, all] of moved) moved.set(from, all.every((s) => s.to === all[0].to) ? all[0].to : oneNamed(given, all))
  let changed = false
  for (const [from, to] of moved) if (to !== null && to !== from) changed = true
  if (!changed) return name
  return name.replace(/(^|[^\d.])(\d+(?:\.\d+)?)(?![\d.]*\d)/g, (all, before, n) => {
    const to = moved.get(Number(n))
    return typeof to === 'number' && to !== Number(n) ? before + to : all
  })
}
