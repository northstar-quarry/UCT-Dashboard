// app/src/lib/jsonMerge3.js
//
// ─── ⭐⭐ (owner, 2026-11-29: "changes don't stick" with the desktop app and a browser open) — A THREE-WAY MERGE OF ONE
// SAVED PREFERENCE ───────────────────────────────────────────────────────────────────────────────────────────────────
//
// `merge3(base, ours, theirs)`: the value THIS window started from (`base`), what it holds now (`ours`) and what the
// server holds now (`theirs`, another window or device saved after `base`). The answer keeps every change either side
// made since `base`; where BOTH changed the same scalar, OURS wins (it is the member's newest action, in this window).
//
//   · plain objects merge key by key, recursively; a key one side removed is removed;
//   · arrays whose every element is an object carrying a string `id` or `instanceId` (the board's widgets, a chart's
//     indicator instances) merge element by element on that id: theirs' order, ours' new elements appended in ours'
//     order, an element either side removed is removed (unless the other side CHANGED it: a change outlives a delete);
//   · any other array, and any scalar, is atomic: ours if ours changed it, else theirs.
//
// PURE: no I/O, never mutates its inputs. `MERGE_UNSAFE` (a thrown error) is never produced: anything this cannot read
// as JSON-shaped data is the caller's decision (`usePreferences` keeps its refuse-and-tell behaviour then).

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Deep structural equality of JSON-shaped values (key order ignored). */
export function jsonEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) if (!jsonEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !jsonEqual(a[k], b[k])) return false
    return true
  }
  return false
}

const idOf = (el) => (isObj(el) ? (typeof el.id === 'string' && el.id ? el.id
  : typeof el.instanceId === 'string' && el.instanceId ? el.instanceId : null) : null)

/** An array merged by element id, when all three sides are id-keyed object arrays (and ids are unique). */
function keyed(arr) {
  if (!Array.isArray(arr)) return null
  const m = new Map()
  for (const el of arr) {
    const id = idOf(el)
    if (id === null || m.has(id)) return null
    m.set(id, el)
  }
  return m
}

function mergeArrays(base, ours, theirs) {
  const b = keyed(base)
  const o = keyed(ours)
  const t = keyed(theirs)
  if (!b || !o || !t) return jsonEqual(ours, base) ? theirs : ours
  const out = []
  const put = (id) => {
    const inB = b.has(id)
    const inO = o.has(id)
    const inT = t.has(id)
    if (inO && inT) { out.push(inB ? merge3(b.get(id), o.get(id), t.get(id)) : o.get(id)); return }
    if (inO && !inT) {
      // theirs removed it (or never had it): keep only if it is new on our side or we changed it
      if (!inB || !jsonEqual(o.get(id), b.get(id))) out.push(o.get(id))
      return
    }
    if (!inO && inT) {
      // we removed it (or never had it): keep only if it is new on their side or they changed it
      if (!inB || !jsonEqual(t.get(id), b.get(id))) out.push(t.get(id))
    }
  }
  const seen = new Set()
  for (const el of theirs) { const id = idOf(el); seen.add(id); put(id) }
  for (const el of ours) { const id = idOf(el); if (!seen.has(id)) { seen.add(id); put(id) } }
  return out
}

/** The three-way merge (see the header). */
export function merge3(base, ours, theirs) {
  if (jsonEqual(ours, base)) return theirs
  if (jsonEqual(theirs, base) || jsonEqual(ours, theirs)) return ours
  if (isObj(ours) && isObj(theirs)) {
    const b = isObj(base) ? base : {}
    const out = {}
    const keys = new Set([...Object.keys(theirs), ...Object.keys(ours)])
    for (const k of keys) {
      const inB = Object.prototype.hasOwnProperty.call(b, k)
      const inO = Object.prototype.hasOwnProperty.call(ours, k)
      const inT = Object.prototype.hasOwnProperty.call(theirs, k)
      if (inO && inT) { out[k] = merge3(inB ? b[k] : undefined, ours[k], theirs[k]); continue }
      if (inO && !inT) { if (!inB || !jsonEqual(ours[k], b[k])) out[k] = ours[k]; continue }
      if (!inO && inT) { if (!inB || !jsonEqual(theirs[k], b[k])) out[k] = theirs[k] }
    }
    return out
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) return mergeArrays(Array.isArray(base) ? base : [], ours, theirs)
  return ours
}

/** Parse a serialized preference as JSON-shaped data, or `undefined` when it is not JSON. */
export function parseJsonPref(serialized) {
  if (typeof serialized !== 'string') return undefined
  try { return JSON.parse(serialized) } catch { return undefined }
}
