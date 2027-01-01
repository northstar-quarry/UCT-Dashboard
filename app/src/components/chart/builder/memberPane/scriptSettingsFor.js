// app/src/components/chart/builder/memberPane/scriptSettingsFor.js
//
// ⭐⭐ (2027-01-01) THE SETTINGS OF A SCRIPT ITS FORMULAS COULD NOT CARRY → `meta.scriptSettings` (`engine/scriptSettings.js`
// says what a chart does with them). Made by the member door, which has the script and the document it became in hand.
//
// ⛔ A setting is listed only when it can really be applied: its default is written once, as a plain value
// (`withInputDefault` can put another there), and so is every number the formulas do carry, because the two are written
// into the script together. ⛔ And only when the script reads it: a declared name nothing uses changes nothing.
import { runtimeSourceHash } from '../../engine/runtimeKill.js'
import { withInputDefault } from '../../engine/ordinaryForm.js'
import { projectMemberDocument } from '../../engine/memberDocumentProjection.js'
import { runtimeInputSpecsOf } from '../../engine/runtime/runtimeInputs.js'

/** The most one document lists. */
export const SCRIPT_SETTINGS_MAX = 80
const TYPES = new Set(['int', 'float', 'bool', 'enum', 'string'])

const bare = (source) => source.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*/g, ' ')
/** Another value the setting takes, to ask the writer with. */
function otherValue(spec) {
  if (spec.type === 'bool') return !spec.default
  if (spec.type === 'enum') {
    const o = (spec.options || []).map((x) => (Array.isArray(x) ? x[0] : x)).find((x) => x !== spec.default)
    return o === undefined ? null : o
  }
  if (spec.min === 0 && spec.max === 1) return 1 - spec.default      // a switch the formulas keep as a number
  if (spec.type === 'string') return spec.default === 'a' ? 'b' : 'a'
  return typeof spec.max === 'number' && spec.default + 1 > spec.max ? spec.default - 1 : spec.default + 1
}

/** Every name a document's formulas and drawings read. ⛔ A setting one of them reads by NAME is not listed: declaring it would
 *  change what that formula is worth here and not on the server, which reads the stored document without this list
 *  (btc-charlie-trader: a hidden colour's formula reads its `maTypeChoice`). */
function namesReadBy(def) {
  const names = new Set(), seen = new Set(), todo = [def.compute.ast, def.compute.trees, def.objects]
  while (todo.length) {
    const node = todo.pop()
    if (!node || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    if (node.type === 'series' && typeof node.name === 'string') names.add(node.name)
    for (const child of Object.values(node)) if (child && typeof child === 'object') todo.push(child)
  }
  return names
}

/** `{script, settings}` for a formula document made from `source`, or null when the formulas carry them all. */
export function scriptSettingsFor(source, def) {
  if (!def || !def.compute || def.compute.kind !== 'ast') return null
  const { specs } = runtimeInputSpecsOf(source)
  if (!specs.length) return null
  const offered = namesReadBy(def)
  const numbers = []
  const manifest = def.compute.paramManifest || {}
  const worked = (def.compute.paramDerived && def.compute.paramDerived.params) || {}
  for (const i of projectMemberDocument(def).inputs || []) {
    if (!i) continue
    offered.add(i.key)
    const entry = i.fromParam && (manifest[i.fromParam] || worked[i.fromParam])
    if (entry && typeof entry.sourceName === 'string') { offered.add(entry.sourceName); numbers.push(entry) }
  }
  const text = bare(source)
  // (every name in the text once, a member after a dot not counted; no lookbehind, which Safari before 16.4 cannot read)
  const times = new Map()
  for (const m of text.matchAll(/(\.?)([A-Za-z_]\w*)/g)) if (!m[1]) times.set(m[2], (times.get(m[2]) || 0) + 1)
  const read = (name) => (times.get(name) || 0) > 1
  const writes = (key, was, now) => now !== null && withInputDefault(source, key, was, now) !== null
  const settings = specs.filter((s) => TYPES.has(s.type) && !s.pick && !s.symbol && !s.locked && s.default !== undefined
    && !offered.has(s.key) && read(s.key) && writes(s.key, s.default, otherValue(s)))
  if (!settings.length || settings.length > SCRIPT_SETTINGS_MAX) return null
  if (!numbers.every((e) => writes(e.sourceName, e.default, otherValue(e)) || writes(e.sourceName, e.default, 1 - e.default))) return null
  return { script: runtimeSourceHash(source), settings }
}
