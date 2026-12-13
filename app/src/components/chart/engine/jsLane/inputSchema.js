// app/src/components/chart/engine/jsLane/inputSchema.js
//
// ⭐⭐ (2026-12-12, plan-beat-deepvue S1) THE JAVASCRIPT LANE'S TYPED INPUTS, read from the ONE schema file
// (`inputSchema.json`, which the writer's contract table, the server's check run and the settings pass read too):
//   * `strictInputSchema()` — what a NEW build's check run hands the prelude (`IN.inputSchema`), with the ticker spelling
//     and the timeframes from the one bounds file (`crossContext.json`), never restated;
//   * `storedInputOf(key, spec)` — one declared setting as the stored definition's input, in the panel's own vocabulary
//     (`defSchema.INPUT_TYPES`), so the settings dialog and the phone sheet render it as they render a formula's or a
//     Pine script's: a select of options, a source menu, a colour, a symbol box, a timeframe menu, a session, a text box.
// ⛔ A leaf: JSON only.
import SCHEMA from './inputSchema.json'
import CROSS from '../../builder/authoring/crossContext.json'

export const INPUT_SCHEMA = SCHEMA
/** The JavaScript lane's input types, in the schema's order. */
export const SCRIPT_INPUT_TYPES = Object.freeze(SCHEMA.types.map((r) => r[0]))

/** A declared type, its alias resolved (`number` is a float, `colour` a color, ...); null when it is none of them. */
export function scriptInputType(type) {
  const t = Object.prototype.hasOwnProperty.call(SCHEMA.aliases, type) ? SCHEMA.aliases[type] : type
  return SCRIPT_INPUT_TYPES.includes(t) ? t : null
}

/** The schema the prelude checks a new build's settings against. */
export function strictInputSchema() {
  return { types: SCHEMA.types, aliases: SCHEMA.aliases, fields: SCHEMA.fields, sources: SCHEMA.sources,
    textMaxLength: SCHEMA.textMaxLength, tickerPattern: CROSS.tickerPattern, timeframes: [...CROSS.scriptTimeframes] }
}

const str = (v) => (typeof v === 'string' && v ? v : undefined)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const withDefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/**
 * One setting a program declares (`inputs: { key: spec }`) as the stored definition's input, or null for one the panel
 * cannot hold (an unknown type, a default of the wrong kind): such a setting keeps its default in the run.
 * ⛔ An int, a float and a bool are written EXACTLY as before this schema (key, label, type, default, min, max), so a
 * saved document and a re-made one are byte-identical; only the presentation fields a program now declares are added.
 */
export function storedInputOf(key, spec) {
  if (!spec || typeof spec !== 'object') return null
  const t = scriptInputType(spec.type)
  if (!t) return null
  const d = spec.default
  const base = { key, label: spec.label || key, type: SCHEMA.stored[t], default: d }
  const shown = withDefined({ group: str(spec.group), inline: str(spec.inline), tooltip: str(spec.tooltip) })
  switch (t) {
    // (taken as they always were: the definition's own check judges the default, as it did before)
    case 'int':
    case 'float':
      return { ...base, ...withDefined({ min: num(spec.min), max: num(spec.max), step: num(spec.step) }), ...shown }
    case 'bool':
      return { ...base, ...shown }
    case 'source':
      if (!SCHEMA.sources.includes(d)) return null
      return { ...base, options: SCHEMA.sources.map((s) => [s, SCHEMA.sourceLabels[s] || s]), ...shown }
    case 'select': {
      const opts = Array.isArray(spec.options) ? spec.options.filter((o) => typeof o === 'string' || Number.isFinite(o)) : []
      if (!opts.length || !opts.includes(d)) return null
      return { ...base, options: opts.map((o) => [o, String(o)]), ...shown }
    }
    case 'color':
      return typeof d === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(d.trim()) ? { ...base, default: d.trim(), ...shown } : null
    case 'symbol': {
      const v = typeof d === 'string' ? d.trim().toUpperCase() : ''
      if (!new RegExp(CROSS.tickerPattern).test(v)) return null
      return { ...base, default: v, pattern: CROSS.tickerPattern, case: 'upper', maxLength: 7, placeholder: 'SPY',
        hint: 'A US ticker such as SPY or BRK.B', scriptRead: 'symbol', ...shown }
    }
    case 'timeframe': {
      const v = String(d == null ? '' : d).toUpperCase()
      if (!CROSS.scriptTimeframes.includes(v)) return null
      return { ...base, default: v, options: CROSS.scriptTimeframes.map((c) => [c, SCHEMA.timeframeLabels[c] || c]), scriptRead: 'timeframe', ...shown }
    }
    case 'session':
      return typeof d === 'string' && d ? { ...base, ...shown } : null
    case 'text':
      return typeof d === 'string' && d.length <= SCHEMA.textMaxLength ? { ...base, maxLength: SCHEMA.textMaxLength, ...shown } : null
    default:
      return null
  }
}
