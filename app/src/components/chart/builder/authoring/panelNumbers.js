// app/src/components/chart/builder/authoring/panelNumbers.js
//
// ─── ⭐⭐ (2026-12-12, fix lane U) THE CHART PANEL'S LIST OF A FORMULA'S NUMBERS ─────────────────────────────────
//
// ONE SOURCE WITH CREATE INDICATOR: which numbers are settings, and which places move together, is `derivedSettings`'
// answer, the list the Create Indicator window edits. This module only names them for a panel that shows no formula and
// says what a change writes on one chart (`engine/numberSettings.js`). Loaded with the settings panel, never by the chart.
//
// ⛔ WHAT IT WRITES IS THE TREE CREATE INDICATOR WOULD WRITE. A function stored as its arithmetic (a linear regression
// repeats its length, and holds numbers made from it) is changed in its short form and expanded again, and every literal
// that differs is one entry. A change that would alter the formula's SHAPE cannot be one, so that number is not offered
// here. `panelNumbers.test.js` holds both, number by number.
import { settingsOf, settingRefusal } from './derivedSettings'
import { nameOfTree, STUDY_WORDS } from './derivedName'
import { outputTrees, nodeAt, replaceAt, parseSlotId } from './slots'
import { collapseExpansions, expandCalls } from '../../engine/ast/callExpansions'
import { TABLE } from '../../engine/ast/parse'
import { isChipCut } from '../../engine/labelText'
import { isPineImport } from '../../engine/definitionSemantics'
import { wholeRange } from './houseLines'
import { numberKey, levelKey, literalAt } from '../../engine/numberSettings'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const declared = (name) => Object.prototype.hasOwnProperty.call(TABLE.functions || {}, name)
const sameTree = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** A line's own label; none for a column UCT made to colour something, nor for a cut of the indicator's name ("RSI with"). */
const shownLabel = (def, p) => (p && typeof p.label === 'string' && p.label && !/ colour rule$/.test(p.label)
  && !isChipCut(def.meta && def.meta.name, p.label) ? p.label : '')
const num = (value) => ({ type: 'num', value })

/** Every literal that differs between two trees of one shape, as `[{path, from, to}]`; null when the shapes differ. */
function literalDiff(a, b, path = [], out = []) {
  if (!isObj(a) || !isObj(b) || a.type !== b.type || a.name !== b.name) return null
  if (a.type === 'num') { if (a.value !== b.value) out.push({ path, from: a.value, to: b.value }); return out }
  if (a.value !== b.value) {
    if (a.type !== 'offset' || typeof a.value !== 'number' || typeof b.value !== 'number') return null
    out.push({ path: [...path, 'n'], from: a.value, to: b.value })
  }
  const x = Array.isArray(a.args) ? a.args : []
  const y = Array.isArray(b.args) ? b.args : []
  if (x.length !== y.length) return null
  for (let i = 0; i < x.length; i += 1) if (literalDiff(x[i], y[i], [...path, i], out) === null) return null
  return out
}

/** The places `setting` writes when set to `value`: `[{output, path, from, to}]`, or null when it cannot be said so. */
function placesAt(trees, setting, value) {
  const by = new Map()
  for (const id of setting.slots) {
    const at = parseSlotId(id)
    if (!at || !trees.has(at.output)) return null
    by.set(at.output, [...(by.get(at.output) || []), at.segs])
  }
  const out = []
  try {
    for (const [output, list] of by) {
      const stored = trees.get(output)
      let short = collapseExpansions(stored)
      for (const segs of list) short = replaceAt(short, segs, segs[segs.length - 1] === 'n' ? Math.abs(value) : num(Math.abs(value)))
      const diff = literalDiff(stored, expandCalls(short, declared))
      if (!diff || !diff.length) return null
      out.push(...diff.map((d) => ({ output, ...d })))
    }
  } catch { return null }
  return out
}

const ROLE = Object.freeze({ period: 'length', window: 'length', length: 'length', windowPeriod: 'window', warmupPeriod: 'warm-up',
  fastPeriod: 'fast length', slowPeriod: 'slow length', leftPeriod: 'bars before', rightPeriod: 'bars after', mult: 'multiple', multiplier: 'multiple',
  percentage: 'percentile', tenkanPeriod: 'conversion length', kijunPeriod: 'base length', senkouBPeriod: 'span B length', occurrence: 'times back' })
/** The three lines of one band are one study, so a length or a multiple they share is one number ("Bollinger length"). */
const BAND = Object.freeze({ Bollinger: 1, Keltner: 1, 'ATR band': 1, Chandelier: 1 })
const SIMPLE = 30
const said = (tree) => nameOfTree(tree).replace(/ \(TradingView\)/g, '')
/** ⭐ (2026-12-20) What a setting is "of", in its own words without its numbers: each number is a setting of its own row, and
 *  a list of the prices a study always reads says nothing. ⚰️ "Lowest length of ATR 14 (High, Low)". */
const PRICES_ONLY = /\s*\((?:Open|High|Low|Close)(?:,\s*(?:Open|High|Low|Close))*\)$/
const bare = (words) => words.replace(PRICES_ONLY, '').replace(/\s\d[\d.,]*(?=\s|$)/g, '').trim() || words
/** Functions whose number only says how far back to look: their setting is a lookback. */
const LOOKS_BACK = new Set(['highest', 'lowest', 'sum', 'percentrank', 'highestbars', 'lowestbars', 'percentile', 'median'])
const REL = Object.freeze({ '>': 'above', '>=': 'at or above', '<': 'below', '<=': 'at or below' })
const FLIP = Object.freeze({ '>': '<', '>=': '<=', '<': '>', '<=': '>=' })

function placeOf(trees, id) {
  const at = parseSlotId(id)
  const tree = collapseExpansions(trees.get(at.output))
  const offset = at.segs[at.segs.length - 1] === 'n'
  let segs = offset ? at.segs.slice(0, -1) : at.segs
  const node = nodeAt(tree, segs)
  let parent = segs.length ? nodeAt(tree, segs.slice(0, -1)) : null
  if (!offset && isObj(parent) && parent.type === 'op' && parent.name === 'u-') { segs = segs.slice(0, -1); parent = segs.length ? nodeAt(tree, segs.slice(0, -1)) : null }
  return { output: at.output, tree, offset, node, parent, index: segs[segs.length - 1] }
}

const readsSelf = (n) => isObj(n) && ((n.type === 'series' && n.name === 'self') || (Array.isArray(n.args) && n.args.some(readsSelf)))
/** A number that belongs to how the formula is written, not to what it measures: a zero line, a state's code, a root. */
function plumbing(setting, at) {
  if (setting.library) return false
  if (setting.value === 0) return true
  const p = at.parent
  if (!isObj(p) || at.offset) return false
  if (p.type === 'op' && (p.name === '==' || p.name === '!=' || (p.name === '?:' && Math.abs(setting.value) <= 9 && Number.isInteger(setting.value)))) return true
  if (p.type === 'op' && p.args.some((a, i) => i !== at.index && readsSelf(a))) return true
  // ⭐ (2026-12-20) the width of a bounded reading's range, added to it or taken from it, moves the scale ("Williams %R + 100"
  // reads 0 to 100; "100 - RSI" turns it over): changing it breaks the reading. ⚰️ "Williams %R 14 (0-100) number", set to 100.
  if (p.type === 'op' && (p.name === '+' || p.name === '-') && p.args.length === 2) {
    const range = wholeRange([p.args[1 - at.index]])
    if (range && Math.abs(setting.value) === range.max - range.min) return true
  }
  // how a formula packs two numbers into one, and how far back it may search: never a number the member asked for
  if (p.type === 'op' && (p.name === '*' || p.name === '/') && setting.value >= 1000 && /^10+$/.test(String(setting.value))) return true
  if (p.type === 'call' && (p.name === 'valuewhen' || (p.name === 'barssince' && setting.value >= 200))) return true
  return p.type === 'call' && ['sqrt', 'pow', 'mod', 'accum', 'accum2', 'accum3', 'accum4', 'min', 'max', 'nz', 'cumsince'].includes(String(p.name).toLowerCase())
}

/** ⭐⭐ (2026-12-31, alerts-004: "EMA length 1", "EMA length 2") TWO OR THREE LENGTHS OF ONE STUDY ARE TOLD APART BY WHAT THEY
 *  ARE, as a trader says them: the shorter is the fast one. Read off the indicator's own values, so a name never moves when
 *  a member changes a number. Null for any other group (equal values, more than three, not a length). */
const PACE = { 2: ['Fast', 'Slow'], 3: ['Fast', 'Middle', 'Slow'] }
function paceNames(group) {
  const words = PACE[group.length]
  if (!words || !group.every((x) => x.whole && /^[A-Z]{2,6} length$/.test(x.name))) return null
  const sorted = [...group].sort((a, b) => a.value - b.value)
  if (new Set(sorted.map((x) => x.value)).size !== group.length) return null
  return new Map(sorted.map((x, i) => [x.id, `${words[i]} ${x.name}`]))
}

/** Numbers that turn one unit into another (days in a week, a month, a quarter, a year): beside a member's own setting
 *  ("5 * HoldWeeks") they are arithmetic, never a setting. */
const UNITS = new Set([5, 7, 12, 21, 52, 60, 63, 100, 252])

/** What to call one number, without repeating its value: "RSI length", "MACD fast length", "RSI 14 crosses above". */
function nameFor(setting, at, labelOf) {
  if (setting.joined === 'lookback') return 'Lookback'
  if (setting.joined === 'slope') return 'Slope over (bars)'
  if (setting.library) return setting.library.label && !/: /.test(setting.caption) ? setting.library.label : setting.caption
  const { parent, index, output } = at
  const brief = (t) => { const w = said(t); return w.length <= SIMPLE ? w : labelOf(t) }
  const here = labelOf(null, output)
  if (at.offset) return `${brief(at.node.args[0]) || here}, bars back`
  if (!isObj(parent)) return here
  const others = parent.args.filter((_a, j) => j !== index)
  if (setting.joined === 'level') return `${brief(others[0]) || here} ${setting.cross ? 'crosses' : 'level'}`
  if (parent.type === 'call') {
    if (parent.name === 'crossOver' || parent.name === 'crossUnder') {
      const up = (parent.name === 'crossOver') === (index === 1)
      return `${brief(others[0]) || here} crosses ${up ? 'above' : 'below'}`
    }
    const spec = (TABLE.functions || {})[parent.name] || {}
    const role = STUDY_WORDS[parent.name] && BAND[STUDY_WORDS[parent.name]] ? (setting.whole ? 'length' : 'multiple')
      : ROLE[(spec.argRoles || [])[index]] || (setting.whole ? 'length' : 'multiple')
    // the whole line is this one function and wears a name of its own: the number is the line's ("Signal length")
    const line = labelOf(parent)
    if (line && line.length <= SIMPLE && !/\d/.test(line)) return line.toLowerCase().endsWith(role) ? line : `${line} ${role}`
    const fn = STUDY_WORDS[parent.name] || said({ ...parent, args: [] })
    // (2026-12-31, alerts-022: "Bars since length of Up 20% from buy point") how far back it looks for the event
    if (String(parent.name).toLowerCase() === 'barssince') return `Bars to look back for ${brief(others[0]) || 'it'}`
    const src = parent.args.find((a) => isObj(a) && a.type !== 'num' && !(a.type === 'series' && ['close', 'high', 'low'].includes(a.name)))
    // ⚰️ (2027-01-01, lane_specific-010) an average of a long unnamed expression has no words for what it is of: `bare(null)`
    // threw, the panel caught it, and the indicator showed no number at all though its reply promised them
    const words = src && !BAND[fn] ? brief(src) : null
    const of = words ? bare(words) : null
    if (setting.whole && LOOKS_BACK.has(String(parent.name).toLowerCase())) {
      return of ? `Lookback for ${fn.toLowerCase()} ${of}` : `${fn} lookback`
    }
    return `${of === 'Volume' ? `Volume ${fn}` : fn} ${role}${of && of !== 'Volume' ? ` of ${of}` : ''}`
  }
  const rel = REL[index === 1 ? parent.name : FLIP[parent.name]]
  if (rel) return `${brief(others[0]) || here} ${rel}`
  if (parent.name === '*') {
    const w = (others[0].type !== 'num' && brief(others[0])) || here
    return `Multiple of ${w}`
  }
  if (parent.name === '/' && index === 1) return `${brief(others[0]) || here} divided by`
  // ⭐ (2026-12-21, set N N086 x6: "the entry buffer is named 'Entry number'"; a line with no label of its own read "Value
  // number") a number added to a reading, or taken from it, is named for the reading it moves. Only when that reading is
  // said without a number of its own (one would go stale when its row changes); `25 - close` keeps the name below.
  if ((parent.name === '+' || (parent.name === '-' && index === 1)) && isObj(others[0]) && others[0].type !== 'num') {
    const moved = bare(brief(others[0]) || '')
    if (moved && !/\d/.test(moved)) return `${parent.name === '+' ? 'Added to' : 'Subtracted from'} ${moved}`
  }
  return `${here} number`
}

function isUnit(setting, at, def) {
  const p = at.parent
  if (!isObj(p) || at.offset || p.type !== 'op' || p.name !== '*' || !UNITS.has(setting.value)) return false
  const keys = new Set((Array.isArray(def.inputs) ? def.inputs : []).map((x) => x && x.key))
  return p.args.some((a, i) => i !== at.index && isObj(a) && a.type === 'series' && keys.has(a.name))
}

/**
 * The numbers of `def` this panel can change on one chart, in the order Create Indicator lists them.
 * @returns {Array<{id, name, hint, value, whole, min, refusal: (v) => string|null, write: (v) => object|null, read: (numbers) => number}>}
 *   `write(v)` is the `numbers` entries that set it (`{}` back to the indicator's own value), null for a value it cannot take.
 */
export function panelNumbers(def) {
  if (!isObj(def) || !isObj(def.compute) || def.compute.kind !== 'ast' || isPineImport(def) || isObj(def.compute.runtimeObjects)) return []
  const trees = new Map(outputTrees(def).map((o) => [o.key, o.tree]))
  // a colour scale's own ends are its arithmetic ("(x - 30) / 40"), not two numbers a member would know
  const ramps = new Set(def.plots.filter((p) => p && p.colorGradient && String(p.colorMode).startsWith('column:')).map((p) => p.colorMode.slice(7)))
  const out = []
  const claimed = new Set()
  const labels = new Map(def.plots.map((p) => [p.key, shownLabel(def, p)]))
  const labelOf = (tree, key) => {
    const hit = key || [...trees].find(([k, t]) => labels.get(k) && sameTree(collapseExpansions(t), tree))?.[0]
    return hit ? labels.get(hit) || 'Value' : null
  }
  const list = []
  const bands = new Map()
  for (const s of settingsOf(def)) {
    if (s.slots.every((id) => ramps.has(parseSlotId(id).output))) continue
    const at = placeOf(trees, s.slots[0])
    if (plumbing(s, at) || isUnit(s, at, def)) continue
    const name = nameFor(s, at, labelOf)
    // the lines of one band share their numbers
    // ...and one function of one series, read twice (now, and a bar ago), is one length
    const call = !s.library && !at.offset && isObj(at.parent) && at.parent.type === 'call' ? at.parent : null
    const band = !call ? null : BAND[STUDY_WORDS[call.name]] ? `${name}|${s.value}`
      : `${call.name}|${at.index}|${s.value}|${JSON.stringify(call.args.filter((a) => a.type !== 'num'))}`
    if (band && bands.has(band)) { const b = bands.get(band); b.slots = [...b.slots, ...s.slots]; continue }
    const isLevel = !at.offset && isObj(at.parent) && ['>', '>=', '<', '<=', 'crossOver', 'crossUnder'].includes(at.parent.name)
    const row = { ...s, slots: s.slots.slice(), name, output: at.output, isLevel }
    if (band) bands.set(band, row)
    list.push(row)
  }
  for (const s of list) {
    const probe = Math.abs(s.value) + (s.whole || Number.isInteger(s.value) ? 1 : 0.5)
    const places = placesAt(trees, s, s.negated ? -probe : probe)
    const own = places && places.find((p) => p.to === probe)
    if (!own) continue
    const keyOf = (p) => numberKey(p.output, p.path, p.from)
    if (places.some((p) => claimed.has(keyOf(p)) || literalAt(trees.get(p.output), p.path) !== p.from)) continue
    places.forEach((p) => claimed.add(keyOf(p)))
    const sign = s.negated ? -1 : 1
    const all = places.map(keyOf)
    out.push({
      id: s.id, slots: s.slots, level: s.isLevel === true, name: s.name.charAt(0).toUpperCase() + s.name.slice(1), output: s.output, hint: s.captionFull, value: s.value, whole: s.whole, min: s.min, keys: all,
      refusal: (v) => settingRefusal(s, v),
      write: (v) => {
        if (settingRefusal(s, v)) return null
        if (v === s.value) return {}
        const at = placesAt(trees, s, v)
        return at && at.every((p) => all.includes(keyOf(p))) ? Object.fromEntries(at.map((p) => [keyOf(p), p.to])) : null
      },
      read: (numbers) => (isObj(numbers) && Number.isFinite(numbers[keyOf(own)]) ? sign * numbers[keyOf(own)] : s.value),
    })
  }
  for (const p of def.plots) {
    if (!p || p.style !== 'hlines' || !Array.isArray(p.levels) || p.levelTree || (p.$refs && p.$refs.levels)) continue
    const shown = p.levels.map((v, i) => [v, i]).filter(([v]) => typeof v === 'number' && Number.isFinite(v) && v !== 0)
    shown.forEach(([v, i], n) => {
      const key = levelKey(p.key, i, v)
      // the line drawn at a level the formula tests moves with that level; the line's own box moves the line alone
      const tested = out.find((r) => r.level && r.value === v && !r.guide)
      if (tested) {
        const { write } = tested
        Object.assign(tested, { guide: key, keys: [...tested.keys, key], write: (x) => { const w = write(x); return w && x !== v ? { ...w, [key]: x } : w } })
      }
      out.push({ id: key, drawnLevel: true, name: shown.length > 1 ? `Guide level ${n + 1}` : 'Guide level', hint: 'A line drawn across the pane', value: v, whole: false, min: null, keys: [key],
        refusal: (x) => (Number.isFinite(x) ? null : 'Enter a number.'), write: (x) => (!Number.isFinite(x) ? null : x === v ? {} : { [key]: x }),
        read: (numbers) => (isObj(numbers) && Number.isFinite(numbers[key]) ? numbers[key] : v) })
    })
  }
  // two numbers that earn one name are told apart by the line each is in, else by their order
  const same = new Map()
  out.forEach((x) => same.set(x.name, [...(same.get(x.name) || []), x]))
  return out.map((x) => {
    const g = same.get(x.name)
    if (g.length < 2) return x
    const lines = g.map((y) => labels.get(y.output))
    const own = labels.get(x.output)
    const pace = paceNames(g)
    if (pace) return { ...x, name: pace.get(x.id) }
    return { ...x, name: own && own.length <= SIMPLE && new Set(lines).size === g.length ? `${x.name} (${own})` : `${x.name} ${g.indexOf(x) + 1}` }
  })
}
