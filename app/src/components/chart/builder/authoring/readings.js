// app/src/components/chart/builder/authoring/readings.js
//
// ─── ⭐ DESIGN A: "HOW I READ YOUR ASK", DERIVED FROM THE BUILT DEFINITION (2026-12-05) ──────
//
// Every reading the tool chose ("gap = open vs prior close", "average volume = 50-bar SMA") is a
// structured fact RECOGNISED FROM THE FORMULA, never model text: the paragraph a model writes can
// contradict its code, a reading derived from the code cannot. Recognition is the same technique as
// `checkedLibrary.js`: a closed catalogue of sub-tree shapes (`readings.catalogue.json`), matched
// against every node of every output. Each catalogue entry is a family of SIBLING shapes; the other
// siblings of the matched one are the reading's choices, each a deterministic patch (one
// `set_output_tree`, no model call) or, where the sibling needs judgement, a `message` (a flip).
//
// ⛔ STORE NOTHING. Readings are recognised again each time the definition is read.
// ⛔ The request text is read ONLY to tell a default (a number the member did not say) from a
//    number they did; the assistant's reply is never an input.

import CATALOGUE from './readings.catalogue.json'
import { outputTreeOf } from '../../engine/outputType'
import { collapseExpansions } from '../../engine/ast/callExpansions'
import { scalarsIn } from '../../engine/ast/freshness'
import { nodeAt, replaceAt } from './slots'
import { settingsOf } from './derivedSettings'
import { PATCH_CONTRACT } from './patchValidate'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const OPS = new Set(['+', '-', '*', '/', '>', '<', '>=', '<=', '==', '!=', '&&', '||'])

export const READINGS_CATALOGUE = Object.freeze(CATALOGUE.entries)

/** s-expression -> pattern node (a tree whose holes are `{hole: 'X'}` / `{numHole: 'n'}`). */
export function patternOf(sx) {
  if (!Array.isArray(sx)) throw new Error(`readings: bad shape ${JSON.stringify(sx)}`)
  const [head, ...rest] = sx
  if (typeof head === 'string' && head.startsWith('?') && !rest.length) return { hole: head.slice(1) }
  if (typeof head === 'string' && head.startsWith('#') && !rest.length) return { numHole: head.slice(1) }
  if (head === 's') return { type: 'series', name: rest[0] }
  if (head === 'n') return { type: 'num', value: rest[0] }
  if (head === 'off') {
    const k = rest[0]
    return { type: 'offset', ...(typeof k === 'string' ? { valueHole: k.slice(1) } : { value: k }), args: [patternOf(rest[1])] }
  }
  if (head === 'call') {
    const name = rest[0]
    return { type: 'call', ...(name.startsWith('?') ? { nameHole: name.slice(1) } : { name }), args: rest.slice(1).map(patternOf) }
  }
  if (OPS.has(head)) return { type: 'op', name: head, args: rest.map(patternOf) }
  throw new Error(`readings: unknown shape head ${head}`)
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function bindOnce(binds, key, val) {
  if (key in binds) return same(binds[key], val)
  binds[key] = val
  return true
}

/** ⭐ Does `node` have the shape `pat`? Fills `binds`; one hole is ONE value everywhere. */
export function matchShape(node, pat, binds = {}) {
  if (pat.hole) return isObj(node) && bindOnce(binds, pat.hole, node)
  if (pat.numHole) return isObj(node) && node.type === 'num' && typeof node.value === 'number' && bindOnce(binds, pat.numHole, node.value)
  if (!isObj(node) || node.type !== pat.type) return false
  if (pat.type === 'series') return node.name === pat.name
  if (pat.type === 'num') return node.value === pat.value
  if (pat.type === 'offset') {
    if (pat.valueHole) { if (!(typeof node.value === 'number' && bindOnce(binds, pat.valueHole, node.value))) return false }
    else if (node.value !== pat.value) return false
  } else if (pat.nameHole) {
    if (!bindOnce(binds, pat.nameHole, node.name)) return false
  } else if (node.name !== pat.name) return false
  const a = Array.isArray(node.args) ? node.args : []
  return a.length === pat.args.length && a.every((x, i) => matchShape(x, pat.args[i], binds))
}

/** A pattern with its holes filled: the sibling's tree. null when a hole is unbound. */
export function fillShape(pat, binds) {
  if (pat.hole) return pat.hole in binds ? binds[pat.hole] : null
  if (pat.numHole) return pat.numHole in binds ? { type: 'num', value: binds[pat.numHole] } : null
  const out = { type: pat.type }
  if (pat.type === 'series') return { ...out, name: pat.name }
  if (pat.type === 'num') return { ...out, value: pat.value }
  if (pat.type === 'offset') {
    const v = pat.valueHole ? binds[pat.valueHole] : pat.value
    if (typeof v !== 'number') return null
    out.value = v
  } else {
    const name = pat.nameHole ? binds[pat.nameHole] : pat.name
    if (typeof name !== 'string') return null
    out.name = name
  }
  const args = pat.args.map((p) => fillShape(p, binds))
  if (args.some((x) => x == null)) return null
  return { ...out, args }
}

const VARIANTS = READINGS_CATALOGUE.flatMap((entry) => entry.variants
  .filter((v) => v.shape)
  .map((v) => ({ entry, variant: v, pat: patternOf(v.shape) })))

function words(node) {
  if (!isObj(node)) return ''
  if (node.type === 'series') return node.name
  if (node.type === 'num') return String(node.value)
  if (node.type === 'offset') return `${words(node.args && node.args[0])} ${node.value} bars ago`
  return ''
}

/** ⭐ The words of a reading: the catalogue template with the node's own values. */
export function sayReading(template, binds = {}) {
  return String(template || '').replace(/\{(\w+)\}/g, (m, k) => {
    const v = binds[k]
    if (v == null) return m
    if (typeof v === 'number') return String(v)
    const w = words(v)
    return w || 'it'
  }).replace(/\s+/g, ' ').trim()
}

function walk(tree, path, visit) {
  if (!isObj(tree)) return
  visit(tree, path)
  const args = Array.isArray(tree.args) ? tree.args : []
  args.forEach((a, i) => walk(a, [...path, i], visit))
}

function dataKeys(def) {
  return ((def && def.plots) || []).filter((p) => p && typeof p.key === 'string' && p.style !== 'hlines').map((p) => p.key)
}

/** Numbers the member said ("3%", "50 day"), as `own_number` reads them. */
export function numbersSaid(request) {
  return new Set((String(request || '').match(/\d+(?:\.\d+)?/g) || []).map(Number))
}

/**
 * ⭐ Every reading of `def`.
 * @param {object} def        the working definition
 * @param {object} [o]
 * @param {string} [o.request] the member's own words (ONLY to tell a default from a number they said)
 * @param {string} [o.tf]
 * @returns {Reading[]} `{id, kind, site: {output, path}, shape, says, source, topic, current, choices: [{key, label, tree?, message?}]}`
 */
export function readingsOf(def, { request = '', tf = 'D' } = {}) {
  if (!isObj(def)) return []
  const out = []
  const seen = new Set()
  for (const key of dataKeys(def)) {
    let tree
    try { tree = outputTreeOf(def, key) } catch { tree = undefined }
    if (!isObj(tree)) continue
    const view = collapseExpansions(tree)
    walk(view, [], (node, path) => {
      for (const { entry, variant, pat } of VARIANTS) {
        const binds = {}
        if (!matchShape(node, pat, binds)) continue
        const id = `${entry.id}@${key}#${path.join('.')}`
        if (seen.has(id)) continue
        seen.add(id)
        const choices = entry.variants
          .filter((s) => s.form === variant.form && s.key !== variant.key)
          .map((s) => {
            const label = sayReading(s.label, binds)
            if (!s.shape) return { key: s.key, label, message: sayReading(s.message, binds) }
            const t = fillShape(patternOf(s.shape), binds)
            return t ? { key: s.key, label, tree: t, ...(s.memory ? { memory: { ...s.memory } } : {}) } : null
          })
          .filter(Boolean)
        out.push({ id: entry.id, uid: id, kind: entry.kind, topic: entry.topic, site: { output: key, path },
          shape: node, says: sayReading(variant.says, binds), source: 'built',
          current: { key: variant.key, label: sayReading(variant.label, binds) }, choices })
      }
    })
    // limits: a data read with no bar history is read as its current value on every bar
    try {
      const sc = [...(scalarsIn(tree) || [])]
      if (sc.length && !seen.has(`limit:current@${key}`)) {
        seen.add(`limit:current@${key}`)
        out.push({ id: 'current_only', uid: `limit:current@${key}`, kind: 'limit', site: { output: key, path: [] },
          says: `${sc.slice(0, 2).join(', ')}: today's value only, past bars not read`, source: 'built', choices: [] })
      }
    } catch { /* no limit read */ }
  }
  // ⭐ one reading per question: where a whole shape is read (the gap AND its % base), the same reading of a part of it
  // (the gap's difference alone) is not offered too, or flipping the part would leave the base behind
  const inner = (r) => r.site && out.some((o) => o !== r && o.id === r.id && o.site && o.site.output === r.site.output
    && o.site.path.length < r.site.path.length && o.site.path.every((s, i) => r.site.path[i] === s))
  for (let i = out.length - 1; i >= 0; i -= 1) if (inner(out[i])) out.splice(i, 1)
  // defaults: a setting's number the member did not say
  const said = numbersSaid(request)
  let settings = []
  try { settings = settingsOf(def) } catch { settings = [] }
  for (const s of settings) {
    if (said.has(s.value)) continue
    out.push({ id: 'default_setting', uid: `default:${s.id}`, kind: 'default', site: null,
      says: `${s.caption}: ${s.value}`, source: 'house', setting: s, choices: [] })
  }
  // a gap read on daily bars cannot see a gap inside the day
  if (String(tf).toUpperCase() === 'D' && out.some((r) => r.id === 'gap_reference')) {
    out.push({ id: 'daily_bars', uid: 'limit:daily', kind: 'limit', site: null, says: 'daily bars only; intraday gaps not read', source: 'built', choices: [] })
  }
  return out
}

/**
 * ⭐ The patch for a reading's choice: one `set_output_tree`, compare-and-set. null when the node at
 * the reading's site is no longer the node it was read from (the chip is stale and re-derives).
 */
export function readingPatch(state, reading, choice) {
  if (!state || !isObj(state.working) || !reading || !reading.site || !choice || !isObj(choice.tree)) return null
  let tree
  try { tree = outputTreeOf(state.working, reading.site.output) } catch { return null }
  if (!isObj(tree)) return null
  const view = collapseExpansions(tree)
  const now = nodeAt(view, reading.site.path)
  if (!same(now, reading.shape)) return null
  let next
  try { next = replaceAt(view, reading.site.path, choice.tree) } catch { return null }
  return { contract: PATCH_CONTRACT, baseRevision: state.revision, disposition: 'change',
    ops: [{ op: 'set_output_tree', output: reading.site.output, tree: next }], assumptions: [] }
}
