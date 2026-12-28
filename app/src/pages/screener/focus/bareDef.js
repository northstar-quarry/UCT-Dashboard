// What the page can say of a filter the registry has not described: it is still loading, it could not be loaded, or it
// no longer lists the key. The name is the plain one or the column's own header, the unit is the one that column prints.
// ⛔ Never the key. On 2026-12-28 the registry took 30 s after a restart and the Screener read "sma200_rising" and
// "price ≥ 10" for that long.
import { COLUMN_DEFS } from '../columnDefs'
import { bareName } from './plainWords'

export { bareName }

// How the column itself shows a 1: "$1.00", "+1.0%", "1.0×", "✓".
function one(key) {
  try { return String(COLUMN_DEFS[key]?.fmt?.(1, {}) ?? '') } catch { return '' }
}

// A share of something whose column leaves the sign to its header ("Avg daily range": 4.2).
const SHARE = /_pct(_|$)/

const YES_NO = [{ label: 'Any' }, { label: 'Yes', op: 'eq', value: 1 }, { label: 'No', op: 'eq', value: 0 }] // the registry's own two

export function bareDef(key) {
  const shown = one(key)
  const def = { key, label: bareName(key), presets: [], unit: /[$%×]/.exec(shown)?.[0] || (SHARE.test(key) ? '%' : null) }
  return /^(✓|Yes)$/.test(shown) ? { ...def, type: 'bool', presets: YES_NO } : def
}
