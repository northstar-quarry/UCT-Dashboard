// ⚡ (2026-11-30, the 40 ms flip program) DO TWO RENDERS OF A CHART PANE ASK FOR THE SAME THING?
//
// The React profile build (lib/reactProfHook.js, speed rig run 46504753345) measured ChartPane rendering 13 times a
// flip on a two-chart board, most for `props:stockChartProps,slots`: ChartWidget builds both as fresh object literals
// (and the slots as fresh JSX) on every render, once per double-buffer layer, so a widget render re-rendered every
// layer's pane, the hidden ones holding another symbol included, with values equal in every part.
//
// Equal here means STRUCTURALLY equal, which is exactly "this render would draw the same": the same primitive values,
// functions and class instances by IDENTITY (a new inline arrow is a new prop, as before), plain objects and arrays
// key by key, and React elements by type, key and props (their `ref` rides in props in React 19). Anything else, or
// a structure deeper than MAX_DEPTH, is unequal: the pane renders, as it did before this existed.

const MAX_DEPTH = 12
const ELEMENT_TYPES = new Set([Symbol.for('react.transitional.element'), Symbol.for('react.element')])

function isPlain(v) {
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}

export function sameStructure(a, b, depth = 0) {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (depth >= MAX_DEPTH) return false
  if (ELEMENT_TYPES.has(a.$$typeof) || ELEMENT_TYPES.has(b.$$typeof)) {
    return a.$$typeof === b.$$typeof && a.type === b.type && a.key === b.key && sameStructure(a.props, b.props, depth + 1)
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameStructure(a[i], b[i], depth + 1)) return false
    return true
  }
  if (Array.isArray(b) || !isPlain(a) || !isPlain(b)) return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !sameStructure(a[k], b[k], depth + 1)) return false
  }
  return true
}

/** `memo`'s comparator for ChartPane: top-level props by identity, except the two its hosts rebuild every render. */
export function samePaneProps(prev, next) {
  const kp = Object.keys(prev)
  if (kp.length !== Object.keys(next).length) return false
  for (const k of kp) {
    if (Object.is(prev[k], next[k])) continue
    if (!Object.prototype.hasOwnProperty.call(next, k)) return false
    if ((k === 'stockChartProps' || k === 'slots') && sameStructure(prev[k], next[k], 1)) continue
    return false
  }
  return true
}
