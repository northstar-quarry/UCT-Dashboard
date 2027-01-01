// app/src/components/chart/engine/scriptSettings.js
//
// ─── ⭐⭐ (2027-01-01) A SETTING THE FORMULAS COULD NOT CARRY IS STILL A SETTING ──────────────────────────────────
//
// A pasted script becomes formulas, and a formula holds a setting only where its value stands in the tree: a length, a
// switch or a menu the translator keeps as a knob. Every other one was read once, at the author's value, and was gone: a
// switch that picks the timeframe, a menu of colours, a number that decides how a formula is built. ⚰️ Of the real scripts
// drawn as formulas, one in five lost a setting that changes what it draws, and the panel did not say so.
//
// The member door now lists them (`meta.scriptSettings`: the script's hash and one spec a setting, `scriptSettingsFor`).
// Here they are declared on load (`fromScript`; never stored: `paramInputs.stripParamInputs`), and an instance that moved
// one is drawn from the script read again with the value written where its default stands (`ordinaryForm.js`, the same
// writer and the same builder a chart without the listing already uses). ⛔ At the defaults nothing is asked and nothing
// changes. ⛔ A value that cannot be written, or a script that cannot be read, is said by name on every line: the chart
// never draws the author's value under the member's.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

/** The guard a setting that cannot be applied is refused under. */
export const SCRIPT_SETTING_GUARD = 'script-setting'

/** The recorded settings of a document, or []. ⛔ None of a copy edited by hand: its script is not what it draws any more, and
 *  reading it again would drop the member's edit. */
export function scriptSettingEntries(def) {
  const rec = def && def.meta && def.meta.scriptSettings
  if (def.meta && def.meta.scriptEdited === true) return []
  if (!isObj(rec) || typeof rec.script !== 'string' || !Array.isArray(rec.settings)) return []
  return rec.settings.filter((s) => isObj(s) && typeof s.key === 'string' && s.key && s.default !== undefined)
}

/** The document with them declared (idempotent; a key already declared is left alone). */
export function withScriptSettings(def) {
  const rows = scriptSettingEntries(def)
  if (!rows.length) return def
  const have = Array.isArray(def.inputs) ? def.inputs : []
  const taken = new Set(have.map((i) => i && i.key))
  const add = rows.filter((s) => !taken.has(s.key)).map((s) => ({ ...s, fromScript: s.key }))
  return add.length ? { ...def, inputs: [...have, ...add] } : def
}

/** Is this a value the setting takes? */
export function scriptSettingAccepts(spec, v) {
  if (spec.type === 'bool') return typeof v === 'boolean'
  if (spec.type === 'int' || spec.type === 'float') {
    return typeof v === 'number' && Number.isFinite(v) && (spec.type !== 'int' || Number.isInteger(v))
      && !(typeof spec.min === 'number' && v < spec.min) && !(typeof spec.max === 'number' && v > spec.max)
  }
  if (spec.type === 'enum') return (spec.options || []).some((o) => (Array.isArray(o) ? o[0] : o) === v)
  return spec.type === 'string' && typeof v === 'string'
}

/** The settings this instance moved: `{key: {was, now}}`, or null when none is. */
export function movedScriptSettings(def, inputs) {
  if (!isObj(inputs)) return null
  let out = null
  for (const s of scriptSettingEntries(def)) {
    if (!own(inputs, s.key)) continue
    const now = inputs[s.key]
    if (now === undefined || now === null || now === s.default || !scriptSettingAccepts(s, now)) continue
    out = out || {}
    out[s.key] = { was: s.default, now }
  }
  return out
}

/** ⛔ The numbers the formulas DO carry are addressed by their place among the parameters, and a script read again may number
 *  them otherwise: each one that stands at another value than the script's, moved by this instance or edited in the saved
 *  copy, is written into the script too, by its own name. `{name: {was, now}}`. */
export function movedParams(def, inputs) {
  const out = {}
  const compute = (def && def.compute) || {}
  const manifest = isObj(compute.paramManifest) ? compute.paramManifest : {}
  const worked = (isObj(compute.paramDerived) && compute.paramDerived.params) || {}
  for (const i of Array.isArray(def && def.inputs) ? def.inputs : []) {
    if (!i || !i.fromParam) continue
    const entry = manifest[i.fromParam] || worked[i.fromParam]
    if (!entry || typeof entry.sourceName !== 'string') continue
    const now = isObj(inputs) && typeof inputs[i.key] === 'number' ? inputs[i.key] : i.default
    if (now !== entry.default) out[entry.sourceName] = { was: entry.default, now }
  }
  return out
}

const KEPT = new WeakMap()
/** This instance as its re-read form takes it: the moved settings are in the script now, so neither they nor the numbered
 *  parameters are handed over again. One object per instance, so nothing downstream sees a new one on every pass. */
export function instanceForForm(def, inst) {
  const held = KEPT.get(inst)
  if (held && held.def === def) return held.inst
  const gone = new Set((def.inputs || []).filter((i) => i && (i.fromScript || i.fromParam)).map((i) => i.key))
  const inputs = Object.fromEntries(Object.entries(inst.inputs || {}).filter(([k]) => !gone.has(k)))
  const next = { ...inst, inputs }
  KEPT.set(inst, { def, inst: next })
  return next
}
