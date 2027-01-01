import { optionText } from './shell/optionText'

// The RS screens' Setup label and its flag: a stock with no value for one of these is the ordinary case (no label, no
// flag), so a blank passes an exclude list and "Why it's here" may tick it. Every other filter's blank is a gap.
export const CODE_ENUM_KEYS = new Set(['rs_setup', 'rs_flag'])

// A stored code said in words, for when nothing offers a name for it: "flat_base" is "Flat base". Anything that is not
// a code ("Technology", "A+", 80, a date) is itself.
const CODE = /^,?[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+,?$|^,[a-z][a-z0-9]*,$/
export function codeWords(value) {
  const said = String(value)
  if (!CODE.test(said)) return said
  const words = said.replace(/^,|,$/g, '').replace(/[_-]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The registry's own word for a stored value, or null when it offers none. */
export function offeredWord(def, value) {
  const hit = (def?.presets || []).find(o => o && o.value === value && typeof o.label === 'string' && o.label && o.label !== 'Any')
  return hit ? hit.label : null
}

// One stored value in the registry's own word for it: `at_pivot` is "At pivot", ",hammer," is "Hammer".
// ⚰️ Lists used to be printed value by value with an "s" added, which is right for the Type filter alone (Stocks,
// ETFs): two sectors read "Technologys, Energys", and a candle ",hammer,s".
export function valueWord(def, value) {
  return offeredWord(def, value) ?? codeWords(value)
}

// How a column says a set answer. Stored is a code (`full-bull`), or several of them between commas
// (`,advancing-structure,green-line-breakout,`); said are the filter's own words, the ones a scan asks for
// (`asked`) first: a column is narrow, and those are why the stock is listed. A column with words of its own
// (BMO) keeps them, and a code nothing names is still said.
export const CODE_LIST = /^,.*,$/
export const answerSayer = (def, own, asked = []) => (value, row) => {
  const stored = String(value ?? '')
  if (!CODE_LIST.test(stored)) {
    const words = own(value, row)
    return words === stored ? valueWord(def, stored) : words
  }
  const codes = stored.split(',').filter(Boolean).map(c => `,${c},`)
  return [...codes.filter(c => asked.includes(c)), ...codes.filter(c => !asked.includes(c))].map(c => valueWord(def, c)).join(', ') || '—'
}

// Human-readable label for an active filter spec, for the removable chips row.
export function chipLabel(def, spec) {
  if (!def || !spec) return ''
  const preset = (def.presets || []).find(o =>
    o.op === spec.op && o.value === spec.value && o.min === spec.min && o.max === spec.max)
  if (preset && preset.label && preset.label !== 'Any') {
    return `${def.label}: ${optionText(def.key, preset.label)}`
  }
  // A list of values: {op:'in'|'not_in', values:[…]}. The Type filter counts them (Stocks, ETFs).
  if (Array.isArray(spec.values) && spec.values.length) {
    const many = v => (def.key === 'security_type' && !v.endsWith('s') ? `${v}s` : v)
    const names = spec.values.map(v => many(valueWord(def, v))).join(', ')
    return spec.op === 'not_in' ? `${def.label}: not ${names}` : `${def.label}: ${names}`
  }
  const isMoney = def.unit === '$'
  const unit = def.unit && !isMoney ? def.unit : ''
  const pfx = isMoney ? '$' : ''
  const n = v => `${pfx}${v}${unit}`
  switch (spec.op) {
    // "-5%–0%" reads as three dashes: with a negative end the two are joined by a word
    case 'between': return `${def.label}: ${n(spec.min)}${spec.min < 0 || spec.max < 0 ? ' to ' : '–'}${n(spec.max)}`
    case 'gte': return `${def.label}: ≥ ${n(spec.min)}`
    case 'lte': return `${def.label}: ≤ ${n(spec.max)}`
    // ⚠️ STRICT, and the chip must say so. `gt`/`lt` reach here only from the
    // factual presets (`dividend_yield > 0`, `beta < 1`), which normally match
    // the preset branch above and render their own label — this is the fallback
    // for a spec restored from a saved screen whose preset was since reworded.
    // Printing ≥/≤ for them would state a different filter than the one running.
    case 'gt': return `${def.label}: > ${n(spec.min)}`
    case 'lt': return `${def.label}: < ${n(spec.max)}`
    case 'eq':
    case 'contains': return `${def.label}: ${valueWord(def, spec.value)}`
    // Fallback only (SharedScreen and any surface without the scan chip):
    // the filter object may carry the scan's name as `label`.
    case 'in': return spec.label || def.label
    default: return def.label
  }
}
