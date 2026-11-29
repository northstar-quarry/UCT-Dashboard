// ── M1 · a small validator for the CLOSED ledger schemas (row.schema.json) ─────────────────────────────────────────
//
// The subset the schema uses, nothing more: $ref (#/$defs/…), type, enum, properties, required, additionalProperties
// (false or a schema), propertyNames, items, maxItems, minimum, maximum, pattern, oneOf. An unknown keyword is an error
// (a schema edit cannot silently stop checking). → a list of problems ('' path = the root); empty = valid.

import SCHEMA from './row.schema.json'

const KNOWN = new Set(['$comment', '$ref', '$defs', 'type', 'enum', 'properties', 'required', 'additionalProperties', 'propertyNames', 'items', 'maxItems', 'minimum', 'maximum', 'pattern', 'oneOf'])
const typeOk = (t, v) => (t === 'object' ? !!v && typeof v === 'object' && !Array.isArray(v)
  : t === 'array' ? Array.isArray(v)
    : t === 'integer' ? Number.isInteger(v)
      : t === 'string' ? typeof v === 'string'
        : t === 'boolean' ? typeof v === 'boolean'
          : t === 'null' ? v === null : false)

function check(schema, v, at, out, root) {
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) { out.push(`${at}: schema keyword ${k} is not supported`); return }
  if (schema.$ref) {
    const name = /^#\/\$defs\/(.+)$/.exec(schema.$ref)?.[1]
    const def = name && root.$defs?.[name]
    if (!def) { out.push(`${at}: unresolved ${schema.$ref}`); return }
    check(def, v, at, out, root)
    return
  }
  if (schema.oneOf) {
    const hits = schema.oneOf.filter(s => { const o = []; check(s, v, at, o, root); return !o.length }).length
    if (hits !== 1) out.push(`${at}: matches ${hits} of oneOf`)
    return
  }
  if (schema.enum && !schema.enum.some(e => e === v)) { out.push(`${at}: ${JSON.stringify(v)} not in enum`); return }
  if (schema.type && !typeOk(schema.type, v)) { out.push(`${at}: not ${schema.type}`); return }
  if (typeof v === 'number') {
    if (schema.minimum != null && v < schema.minimum) out.push(`${at}: below ${schema.minimum}`)
    if (schema.maximum != null && v > schema.maximum) out.push(`${at}: above ${schema.maximum}`)
  }
  if (typeof v === 'string' && schema.pattern && !new RegExp(schema.pattern).test(v)) out.push(`${at}: ${JSON.stringify(v)} fails ${schema.pattern}`)
  if (Array.isArray(v)) {
    if (schema.maxItems != null && v.length > schema.maxItems) out.push(`${at}: more than ${schema.maxItems} items`)
    if (schema.items) v.forEach((x, i) => check(schema.items, x, `${at}[${i}]`, out, root))
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const r of schema.required || []) if (!Object.hasOwn(v, r)) out.push(`${at}: missing ${r}`)
    for (const [k, x] of Object.entries(v)) {
      if (schema.propertyNames) check(schema.propertyNames, k, `${at}.${k}(name)`, out, root)
      if (schema.properties && Object.hasOwn(schema.properties, k)) check(schema.properties[k], x, `${at}.${k}`, out, root)
      else if (schema.additionalProperties === false) out.push(`${at}: unexpected key ${k}`)
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') check(schema.additionalProperties, x, `${at}.${k}`, out, root)
    }
    if (Object.getOwnPropertySymbols(v).length) out.push(`${at}: carries a Symbol key`)
  }
}

/** Problems of `value` against `#/$defs/<def>` ('row' | 'stats'). */
export function schemaProblems(value, def = 'row') {
  const out = []
  check({ $ref: `#/$defs/${def}` }, value, '', out, SCHEMA)
  return out
}
