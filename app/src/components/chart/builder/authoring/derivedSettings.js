// app/src/components/chart/builder/authoring/derivedSettings.js
//
// ─── ⭐ THE NUMBERS OF A BUILT INDICATOR, AS SETTINGS (Studio track, 2026-11-17) ───────────
//
// ⚰️ THE GAP (seen in the owner's own browser): an indicator built from a description showed
// "Inputs 0". Its "25 sessions" or "1.5 times" could be changed only by another turn of the
// conversation or by editing the formula. Declared inputs cannot close it: a declared input
// works as a threshold or a multiplier and is REFUSED as a length (`resolve:window`, "a window
// must be a whole-number literal"), so the assistant declaring inputs would give a knob for 70
// and none for 14.
//
// THE RULE (the engine owner's, 2026-11-17): STORE NOTHING. The settings are a pure function of
// the tree being shown, derived at read time from its own parameter slots (`slots.js`). A change
// is an ORDINARY TREE EDIT, the existing `set_slot` op through `applyPatch`: the literal is
// replaced, the formula re-printed and round-tripped, the window validators run, the name follows
// the maths, and Undo holds the step. No parameter identity is minted, so `param_manifest.py` and
// its rule that a saved manifest never changes are not involved.
//
// ⛔ A SETTING IS VALID ONLY FOR THE TREE IT WAS DERIVED FROM. `settingPatch` re-derives and
// refuses unless the setting still names the same slots at the value the control displayed
// (compare-and-set); the caller re-derives after every change.
//
// ⛔ NOT EVERY LITERAL IS A SETTING. A member tunes a length, a threshold, a multiple. They do not
// tune the 100 that makes a ratio a percent, the 1 and 0 a yes/no is counted with, the 1 / 2 / 3
// that pick a colour state, the two zeros that spell "no value", or "the bar before" and "two bars
// before" of a pattern over neighbouring bars (`[1]`, `[2]`). Those stay in the formula, where
// the formula editor shows them. (Checked against the fourteen house indicators, 2026-11-17: these
// rules leave their lengths, levels and multiples and nothing else.)

import { slotsOfTree, outputTrees, nodeAt, parsePath } from './slots'
import { nameOfTree } from './derivedName'
import { PATCH_CONTRACT, PATCH_LIMITS } from './patchValidate'
import { collapseExpansions } from '../../engine/ast/callExpansions'
import { MULTI_STATES } from '../../engine/ast/parse'
import { libraryParts, ribbonContext } from './checkedLibrary'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const isOp = (n, name) => isObj(n) && n.type === 'op' && n.name === name
const isNum = (n, v) => isObj(n) && n.type === 'num' && n.value === v

/** The member's word for what a number does in its place. */
const ROLE_WORDS = Object.freeze({
  threshold: 'level', multiplier: 'multiple', length: 'length', period: 'length', window: 'length',
  'bars-ago': 'bars back', constant: 'number',
})
const CONSTANT_ROLE = Object.freeze({ '*': 'multiple', '/': 'divisor', '+': 'amount', '-': 'amount' })

/** Is this literal structure rather than something a member tunes? */
function structural(slot, node, parent) {
  if (slot.role === 'bars-ago') return slot.value <= 2                        // neighbouring bars
  if (!isObj(parent)) return false
  // an arm of a choice that is a small whole number: a 1 / 0 count, or a colour state's index
  if (isOp(parent, '?:')) return parent.args.indexOf(node) > 0 && Number.isInteger(node.value) && node.value >= 0 && node.value <= 9
  if ((isOp(parent, '*') || isOp(parent, '/')) && node.value === 100) return true   // a percent
  if ((isOp(parent, '-') || isOp(parent, '+')) && node.value === 1) return true     // ratio - 1
  return false
}

const COMPARISONS = new Set(['>', '>=', '<', '<=', '==', '!='])
const LOGIC = new Set(['&&', '||', '!'])
const isNoValue = (n) => isOp(n, '/') && Array.isArray(n.args) && n.args.length === 2 && n.args.every((a) => isNum(a, 0))

/**
 * ⭐ (2026-12-01) IS THE NUMBER AT `segs` A ZERO THAT SPELLS OR GUARDS "NO VALUE"? `'no-value'`, `'sign-guard'`, or null.
 * (`segs`: the `args` indices from the formula's root.)
 *  - `'no-value'`: either zero of `0 / 0`, which is how `na` is written.
 *  - `'sign-guard'`: a zero compared (`>`, `>=`, `<`, `<=`, `==`, `!=`, either side) in the CONDITION of a choice one of
 *    whose arms is "no value", directly or through `and` / `or` / `not`: `sym('EV-FED-QB4', close) > 0 ? growth : na`
 *    (a year-ago figure of zero or a loss shows no value). Such a zero is a sign test, not a level a member tunes: moving
 *    it would show a growth rate against a loss. Measured before this rule: EPS and Sales Growth (4Q) showed eight
 *    "Close above 0" settings and nothing else.
 * ⛔ ONLY A ZERO. `rsi(close, 14) > 50 ? close : na` keeps its 50: a level is a setting as ever.
 * The door holds the same rule for what a reply may call adjustable (`definition_conversation.fixed_zero`);
 * `tests/fixtures/authoring/fixed_zeros.json` holds the two equal, case by case.
 */
export function fixedZero(tree, segs) {
  const chain = [tree]
  let node = tree
  for (const seg of segs) {
    if (!isObj(node) || !Array.isArray(node.args) || !Number.isInteger(seg) || seg < 0 || seg >= node.args.length) return null
    node = node.args[seg]
    chain.push(node)
  }
  if (!isNum(node, 0) || chain.length < 2) return null
  let i = chain.length - 2
  if (isNoValue(chain[i])) return 'no-value'
  if (!(isObj(chain[i]) && chain[i].type === 'op' && COMPARISONS.has(chain[i].name))) return null
  let cond = chain[i]
  i -= 1
  while (i >= 0 && isObj(chain[i]) && chain[i].type === 'op' && LOGIC.has(chain[i].name)) { cond = chain[i]; i -= 1 }
  const choice = i >= 0 ? chain[i] : null
  return isOp(choice, '?:') && Array.isArray(choice.args) && choice.args[0] === cond && choice.args.slice(1).some(isNoValue)
    ? 'sign-guard' : null
}

function roleWord(slot, parent) {
  if (slot.window && slot.role !== 'bars-ago') return 'length'
  if (isObj(parent) && parent.type === 'op' && CONSTANT_ROLE[parent.name]) return CONSTANT_ROLE[parent.name]
  return ROLE_WORDS[slot.role] || 'number'
}

/** The longest caption shown whole; a longer one keeps its start and its end. */
export const CAPTION_MAX = 72
const clipMiddle = (s) => (s.length <= CAPTION_MAX ? s : `${s.slice(0, 38).trimEnd()} … ${s.slice(-28).trimStart()}`)

/** The plain words of the smallest expression a number sits in ("SMA 50 (Volume)", "Williams %R 9 (High, Low)").
 *  ⭐ 2026-11-20: in the settings row's own wording (`derivedName.CAPTION_CALL_WORDS`), which a NAME never uses. */
function captionOf(parent, node) {
  try {
    const words = nameOfTree(isObj(parent) ? parent : node)
    return typeof words === 'string' && words.trim() ? words.trim() : null
  } catch { return null }
}

// ⭐⭐ (2026-12-12) ONE LENGTH IS ONE SETTING, ONE LEVEL IS ONE SETTING. "The 52-week range" was two settings of 252, a
// table over the last five years five settings of 120: a member who changed one broke the rest (set A: ten ideas).
// · LOOKBACK: the functions that only say how far back to look, and "N bars ago", share one window at one value. An average
//   or an oscillator keeps its own length (an EMA 20 beside a 20-day high is a choice of its own).
// · LEVEL: one expression held against one number, whichever way ("crosses above 50", "crosses below 50", "above 50").
// · SLOPE: a regression line's end less its value a bar before is its slope; its length, written twice, and the same number
//   multiplied in ("per 9 bars") are the bars the slope is taken over.
const LOOKS_BACK = new Set(['highest', 'lowest', 'sum', 'percentrank', 'highestbars', 'lowestbars', 'percentile', 'median'])
/** Below this a step back is a pattern ("two bars ago"), not a window. */
const LOOKBACK_MIN = 5
const COMPARES = new Set(['>', '>=', '<', '<=', 'crossOver', 'crossUnder'])

const isLinreg = (n) => isObj(n) && n.type === 'call' && n.name === 'linreg' && Array.isArray(n.args) && isObj(n.args[1]) && n.args[1].type === 'num'
/** `{source, length}` of a regression line's slope (its end less its value one step back), else null. */
function slopeOf(n) {
  if (!isOp(n, '-') || !Array.isArray(n.args) || n.args.length !== 2 || !n.args.every(isLinreg)) return null
  const [a, b] = n.args
  return a.args[1].value === b.args[1].value && JSON.stringify(a.args[0]) === JSON.stringify(b.args[0]) && JSON.stringify(a.args[2]) !== JSON.stringify(b.args[2])
    ? { source: JSON.stringify(a.args[0]), length: a.args[1].value } : null
}

const slopeSign = (slope) => `slope|${slope.length}|${slope.source}`
/** The slopes of `tree` that are multiplied by their own length, by sign. */
function scaledSlopes(tree, out = new Set()) {
  if (!isObj(tree) || !Array.isArray(tree.args)) return out
  if (isOp(tree, '*')) tree.args.forEach((a, i) => { const s = slopeOf(a); if (s && isNum(tree.args[1 - i], s.length)) out.add(slopeSign(s)) })
  tree.args.forEach((a) => scaledSlopes(a, out))
  return out
}

/** The setting a number shares with others elsewhere in the formula: `{kind, sign, other}`, or null when it stands alone. */
function sharedPlace(slot, parent, index, offset, whole, tree, at) {
  const slope = offset || !isObj(parent) ? null
    : isLinreg(parent) && index === 1 && at.length >= 2 ? slopeOf(nodeAt(tree, at.slice(0, -2)))
      : isOp(parent, '*') && index >= 0 ? slopeOf(parent.args[1 - index]) : null
  if (slope && slope.length === slot.value && !slot.negated) return { kind: 'slope', sign: slopeSign(slope), words: 'Slope over (bars)' }
  if (whole && slot.value >= LOOKBACK_MIN && (offset || (isObj(parent) && parent.type === 'call' && LOOKS_BACK.has(String(parent.name).toLowerCase())))) {
    return { kind: 'lookback', sign: `lookback|${slot.value}`, words: 'Lookback' }
  }
  if (!offset && isObj(parent) && COMPARES.has(parent.name) && parent.args.length === 2 && index >= 0) {
    const other = parent.args[1 - index]
    return { kind: 'level', sign: `level|${slot.negated ? '-' : ''}${slot.value}|${JSON.stringify(other)}`, other, cross: parent.type === 'call' }
  }
  return null
}

/**
 * Every tunable number of `def`, in plot order.
 * Numbers that are THE SAME NUMBER IN THE SAME PLACE (an identical enclosing expression, which is
 * how one condition comes to sit in two outputs: the count and its marker) are ONE setting, so a
 * change moves them together.
 * @returns {Array<{id, caption, role, value, whole, min, slots: string[]}>}
 */
export function settingsOf(def) {
  if (!isObj(def)) return []
  return settingsOfTrees(outputTrees(def), { inputs: (Array.isArray(def.inputs) ? def.inputs : []).map((x) => x && x.key) })
}

// ⭐ 2026-11-18 — A CHECKED LIBRARY INDICATOR'S SETTINGS ARE THE ENTRY'S OWN (`checkedLibrary.js`).
// Where a formula holds a library output, the numbers inside it are not read one by one. Each
// DECLARED setting of the entry is one setting here, holding every place it sits, in every output
// of that indicator that has the same value: KAMA's efficiency length is one field for its two
// places, and the Directional Movement Index's length moves +DI, -DI and ADX together. A change is
// one patch with one edit per place, applied whole or not at all, so one place can never move
// alone. A number of the formula that is NOT a declared setting (the 2 in 2 / (n + 1), the 0 in
// 0 - volume) is not a setting: changing it would make a different indicator.
const pathKey = (segs) => segs.join('.')

/** `{slot path → {part, param}}` for every setting place, and the paths of the parts themselves. */
function libraryPlaces(tree, inputs, ctx) {
  const sites = new Map()
  const roots = []
  for (const part of libraryParts(tree, inputs, ctx)) {
    roots.push(pathKey(part.at))
    const params = new Map(part.entry.params.map((p) => [p.key, p]))
    for (const place of part.places) {
      sites.set(pathKey(place.offset ? [...place.path, 'n'] : place.path), { part, param: params.get(place.key) })
    }
  }
  const inside = (segs) => roots.some((r) => r === '' || pathKey(segs) === r || pathKey(segs).startsWith(`${r}.`))
  return { sites, inside }
}

const isSelf = (n) => isObj(n) && n.type === 'series' && n.name === 'self'
function readsSelf(n) {
  const stack = [n]
  while (stack.length) {
    const x = stack.pop()
    if (isSelf(x)) return true
    if (isObj(x) && Array.isArray(x.args)) stack.push(...x.args)
  }
  return false
}
const twoArgs = (n, name) => (isOp(n, name) && Array.isArray(n.args) && n.args.length === 2 ? n.args : null)

/** Where the gain `k` sits when a one-value update has the shape `self + k * (x - self)` with a
 *  plain-number k (either order of the sum and of the product): its two `args` indices from the
 *  update, or null. The door's `_settled_gain_path`, ported. */
function settledGainPath(update) {
  const plus = twoArgs(update, '+')
  if (!plus) return null
  for (const i of [0, 1]) {
    const times = twoArgs(plus[1 - i], '*')
    if (!isSelf(plus[i]) || !times) continue
    for (const j of [0, 1]) {
      const k = times[j]
      const minus = twoArgs(times[1 - j], '-')
      if (isObj(k) && k.type === 'num' && typeof k.value === 'number' && minus && isSelf(minus[1]) && !readsSelf(minus[0])) return [1 - i, j]
    }
  }
  return null
}

/**
 * IS THE NUMBER AT `segs` ONE OF A RUNNING VALUE'S OWN? The name of the function that owns it, or
 * null. (`segs`: the `args` indices from the formula's root.)
 *
 * ⛔ THOSE NUMBERS ARE THE FORMULA'S OWN, NOT SETTINGS.
 *  - EVERY number inside several linked running values (`accum2`..`accum4`). Create Indicator
 *    accepts such a formula only after checking, from its coefficients, that its starting values
 *    stop mattering inside its window, and tells the member after how many bars. One coefficient
 *    changed alone would be a different filter that nothing checked (and may never settle), under
 *    a sentence that still says it does. A value that needs another on the same bar also repeats
 *    that value's update, so one length sits in several places that must move together. Measured
 *    before this rule: a two-pole smoother showed 10 inputs and a stretched range position 14, each
 *    captioned with the whole formula.
 *  - Of a one-value running value (`accum`): its warm-up, and its gain `k` when the update is the
 *    shape that can settle. The sentence about where the value starts is written from exactly
 *    those two. Any other number inside it (the length of an average it reads, the multiple of a
 *    stop) is a setting as ever.
 * The member changes one by asking for it in words, which goes back through the check.
 * The door holds the same rule (`definition_conversation.running_value_owns`);
 * `tests/fixtures/authoring/running_value_own_numbers.json` holds the two equal, case by case.
 */
export function runningValueOwns(tree, segs) {
  let node = tree
  for (let i = 0; i < segs.length; i += 1) {
    const args = isObj(node) && Array.isArray(node.args) ? node.args : null
    if (isObj(node) && node.type === 'call') {
      if (Object.prototype.hasOwnProperty.call(MULTI_STATES, node.name)) return node.name
      if (node.name === 'accum' && args && args.length === 3) {
        const rest = segs.slice(i).join('.')
        const gain = settledGainPath(args[1])
        if (rest === '2' || (gain && rest === `1.${gain[0]}.${gain[1]}`)) return 'accum'
      }
    }
    if (!args || !Number.isInteger(segs[i]) || segs[i] >= args.length) return null
    node = args[segs[i]]
  }
  return null
}

// ─── ⭐⭐ (2026-12-11, dev set A, fix lane U) AN ENGINE SEARCH BOUND IS NOT A SETTING ────────────────────────────
// session_seasonal-023's only setting read "Value when length 300", and event_memory-006's "Value when 500": the window
// `valuewhen` takes is a bound this engine needs (Pine's `ta.valuewhen` has none: "the most recent time X" searches
// as far back as it must), never something the member asked for or would tune. It stays in the formula.
// ⛔ `barssince`'s window is NOT here: "within the last 20 bars" is the member's own number (`barssince(c, 20) < 20`).
export const SEARCH_BOUNDS = Object.freeze({ valuewhen: 2 })

/** Is the number at `segs` the search bound of the call that holds it (`SEARCH_BOUNDS`)? */
export function searchBound(tree, segs) {
  if (!Array.isArray(segs) || !segs.length) return false
  const parent = nodeAt(tree, segs.slice(0, -1))
  const at = segs[segs.length - 1]
  return isObj(parent) && parent.type === 'call' && Object.prototype.hasOwnProperty.call(SEARCH_BOUNDS, parent.name)
    && SEARCH_BOUNDS[parent.name] === at
}

// ─── ⭐⭐ (2027-01-01, alerts-027 of a fresh run) THE CLOCK'S OWN ARITHMETIC IS NOT A SETTING ─────────────────────────────
// "The first 15 minutes" is written `hour * 60 + minute - 570 < 15`, and the settings read "Multiple of Hour 60" and "Up 1 ATR
// from open number 570" beside the one number a member would move, the 15. The 60 is the minutes in an hour and the 570 the
// 9:30 open; what they are compared with is a time, and is captioned as one.
const isSeries = (n, name) => isObj(n) && n.type === 'series' && n.name === name
const eitherWay = (n, op, a, b) => isOp(n, op) && Array.isArray(n.args) && n.args.length === 2
  && ((a(n.args[0]) && b(n.args[1])) || (op !== '-' && a(n.args[1]) && b(n.args[0])))
const isHourMinutes = (n) => eitherWay(n, '*', (x) => isSeries(x, 'hour'), (x) => isNum(x, 60))
const isMinuteOfDay = (n) => eitherWay(n, '+', isHourMinutes, (x) => isSeries(x, 'minute'))
const OPEN_MINUTE = 570
const isSinceOpen = (n) => eitherWay(n, '-', isMinuteOfDay, (x) => isNum(x, OPEN_MINUTE))

/** Is the number at `segs` the clock's own (`'hour'`: the minutes in an hour; `'open'`: the 9:30 open)? The door holds the same
 *  (`definition_conversation.clock_number`), case by case in `tests/fixtures/authoring/fixed_zeros.json`. */
export function clockNumber(tree, segs) {
  if (!Array.isArray(segs) || !segs.length) return null
  const parent = nodeAt(tree, segs.slice(0, -1))
  const node = nodeAt(tree, segs)
  if (isNum(node, 60) && isHourMinutes(parent)) return 'hour'
  if (isNum(node, OPEN_MINUTE) && isSinceOpen(parent)) return 'open'
  return null
}

const clockWords = (m) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`
/** The caption of a number compared with a time of day, or null. */
function clockCaption(parent, node) {
  if (!isObj(parent) || parent.type !== 'op' || !COMPARISONS.has(parent.name) || !Array.isArray(parent.args)) return null
  const other = parent.args.find((a) => a !== node)
  if (isSinceOpen(other)) return 'Minutes after the open'
  if (isMinuteOfDay(other) && node.value >= 0 && node.value < 1440) return `Time of day in minutes (${clockWords(node.value)})`
  return null
}

/** Why `value` is outside what a library setting can be, in a member's words; null when it can. */
function libraryRefusal(setting, value) {
  const { min, max, integer } = setting.library
  if (integer && !Number.isInteger(value)) return `This is a count of bars: a whole number from ${min} to ${max}.`
  if (value < min || value > max) {
    return integer
      ? `This is a count of bars: a whole number from ${min} to ${max} (a chart holds ${max} bars, so a longer one could never have a value).`
      : `Enter a number from ${min} to ${max}.`
  }
  return null
}

/**
 * The same, over bare trees: `[{key, tree}]` in plot order. The New formula window's form holds
 * formulas, not a definition, and derives its Inputs from them with this.
 */
export function settingsOfTrees(list, { inputs = [] } = {}) {
  const outputs = (Array.isArray(list) ? list : []).filter((o) => o && typeof o.key === 'string' && isObj(o.tree))
  const trees = new Map(outputs.map((o) => [o.key, collapseExpansions(o.tree)]))
  // (lane L1 part 3) one context across the lines, in order: lines of one shape (Guppy's twelve EMAs) are read as
  // the ribbon only when it is whole, and bound by their order (`ribbonContext`)
  // (review of #3817, F3) and lines keyed for an entry's lines of one shape (the Alligator's jaw, teeth, lips) by name
  const ctx = ribbonContext([...trees.values()], inputs, outputs.map((o) => ({ key: o.key, label: o.label })))
  const library = new Map([...trees].map(([key, tree]) => [key, libraryPlaces(tree, inputs, ctx)]))
  const scaled = new Set([...trees.values()].flatMap((t) => [...scaledSlopes(t)]))
  const groups = new Map()
  for (const slot of outputs.flatMap((o) => slotsOfTree(o.key, o.tree))) {
    if (slot.kind !== 'number' || typeof slot.value !== 'number' || !Number.isFinite(slot.value)) continue
    const tree = trees.get(slot.output)
    const segs = parsePath(slot.path)
    if (!tree || !segs) continue
    const lib = library.get(slot.output)
    const offset = segs[segs.length - 1] === 'n'
    const at = offset ? segs.slice(0, -1) : segs
    const node = nodeAt(tree, at)
    const parent = offset ? node : (at.length ? nodeAt(tree, at.slice(0, -1)) : null)
    const whole = !!slot.window || slot.role === 'bars-ago'
    const index = !offset && isObj(parent) && Array.isArray(parent.args) ? parent.args.indexOf(node) : -1
    const shared = isObj(node) ? sharedPlace(slot, parent, index, offset, whole, tree, at) : null
    // (the library's own slope has one length too; multiplied by that length, the two are one setting here)
    const ownSlope = !!shared && shared.kind === 'slope' && scaled.has(shared.sign)
    const site = ownSlope ? null : lib.sites.get(slot.path)
    if (site) {
      // one setting per declared parameter of the entry, at one value, across its outputs
      const { part, param } = site
      const sign = `library|${part.entry.id}|${param.key}|${slot.value}`
      const had = groups.get(sign)
      if (had) { had.slots.push(slot.id); continue }
      groups.set(sign, {
        caption: param.label, captionFull: param.label, role: param.integer ? 'length' : 'multiple',
        value: slot.value, whole: !!param.integer, min: param.min, negated: false, slots: [slot.id],
        library: { id: part.entry.id, name: part.entry.name, param: param.key, label: param.label,
          min: param.min, max: param.max, integer: !!param.integer },
      })
      continue
    }
    if (!ownSlope && lib.inside(segs.filter((x) => x !== 'n'))) continue                // the formula's own number, not a setting
    if (runningValueOwns(tree, segs)) continue                             // a running value's own number: checked with it
    if (searchBound(tree, segs)) continue                                  // an engine search bound (valuewhen's window)
    if (clockNumber(tree, segs)) continue                                  // the minutes in an hour, the 9:30 open
    if (fixedZero(tree, segs)) continue                                    // a zero that spells or guards "no value"
    if (!isObj(node) || structural(slot, node, parent)) continue
    const role = roleWord(slot, parent)
    const sign = shared ? shared.sign : `${role}|${slot.negated ? '-' : ''}${slot.value}|${index}|${JSON.stringify(isObj(parent) ? parent : node)}`
    const had = groups.get(sign)
    const full = clockCaption(parent, node) || captionOf(parent, node) || slot.label
    if (had) {
      had.slots.push(slot.id)
      // said of several places, it is named for what they share
      if (shared) had.cross = had.cross && shared.cross
      if (shared && (had.joined || had.captionFull !== full)) {
        const words = shared.words || `${captionOf(shared.other, shared.other) || had.said} ${had.cross ? 'crosses' : 'level'}`
        Object.assign(had, { joined: shared.kind, caption: clipMiddle(words), captionFull: words })
      }
      continue
    }
    groups.set(sign, {
      // a number written negative ("down 3% or more": `<= -3`) is shown negative; the tree holds
      // its size under a minus sign, and that is what an edit writes
      caption: clipMiddle(full), captionFull: full, role, value: slot.negated ? -slot.value : slot.value, whole,
      // (a slope has a length of at least 2 bars, and any multiplier joined to it is that same count)
      min: shared && shared.kind === 'slope' ? 2 : whole ? 1 : null, negated: !!slot.negated, slots: [slot.id],
      ...(shared ? { cross: shared.cross === true, said: full, ...(shared.kind === 'slope' ? { whole: true, joined: 'slope', caption: shared.words, captionFull: shared.words } : {}) } : {}),
    })
  }
  const all = [...groups.values()]
  // The bare label ("Efficiency length") when every setting belongs to ONE library indicator. The
  // indicator's name goes in front when the caption has to tell settings apart: two library
  // indicators, or a library setting beside a number of the member's own formula.
  const held = new Set(all.filter((g) => g.library).map((g) => g.library.id))
  const prefix = held.size > 1 || (held.size === 1 && all.some((g) => !g.library))
  return all.map((g) => {
    const caption = g.library && prefix ? `${g.library.name}: ${g.library.label}` : g.caption
    return { ...g, caption: g.library ? caption : g.caption, captionFull: g.library ? caption : g.captionFull, id: g.slots.join('|') }
  })
}

/** How many tunable numbers `def` has (the Inputs count). */
export const settingsCount = (def) => settingsOf(def).length

/** Why `value` cannot be this setting's value, in a member's words; null when it can. */
export function settingRefusal(setting, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter a number.'
  if (setting.library) return libraryRefusal(setting, value)
  if (setting.whole && (!Number.isInteger(value) || value < (setting.min || 1))) return `This is a count of bars: a whole number of at least ${setting.min || 1}.`
  // ⛔ A NUMBER KEEPS ITS SIGN HERE. Crossing zero changes the formula's shape (a minus sign appears
  // or goes), which is a change to describe, not a value to type.
  if (!setting.whole && setting.negated && value > 0) return 'This number is negative in the formula. Keep it at or below zero, or describe the change instead.'
  if (!setting.whole && !setting.negated && value < 0) return 'This number cannot go below zero here. Describe the change instead.'
  return null
}

/**
 * The patch that sets `setting` to `value` on `state.working`: one `set_slot` per place the number
 * sits. ⛔ COMPARE-AND-SET: null unless the working indicator still derives this exact setting (the
 * same places, at the value the control displayed). The caller re-derives and tries again.
 */
export function settingPatch(state, setting, value) {
  if (!state || !isObj(state.working) || !setting || settingRefusal(setting, value)) return null
  const now = settingsOf(state.working).find((s) => s.id === setting.id)
  if (!now || now.value !== setting.value || now.slots.length > PATCH_LIMITS.maxOpsPerPatch) return null
  if (now.value === value) return null
  return {
    contract: PATCH_CONTRACT, baseRevision: state.revision, disposition: 'change',
    ops: now.slots.map((slot) => ({ op: 'set_slot', slot, value: now.negated ? Math.abs(value) : value })), assumptions: [],
  }
}
