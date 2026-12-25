// A rule written from the member's own words (api/services/screener/own_rules.py). It rides on a list's one scan filter:
// `value` holds its handle, like any saved scan's, and `own` its words, so any page that opens the list can have it checked.
const many = v => (Array.isArray(v) ? v : v ? [v] : [])

/** [{ handle, name, rule, lines }]: the rules of its own that a scan filter carries. */
export const ownOf = f => many(f?.own).filter(r => r?.rule && r.handle && many(f.value).includes(r.handle))
export const handlesOf = f => many(f?.value)
/** The saved scans beside them. */
export const savedOf = f => many(f?.value).filter(h => !ownOf(f).some(r => r.handle === h))

/** One scan filter for these rules and saved scans, or null for none. A stock has to pass all of them. */
export function scanOf(own, saved = [], label = '') {
  const value = [...own.map(r => r.handle), ...saved], said = own.length ? own.map(r => r.name).join(' and ') : label
  if (!value.length) return null
  return { key: 'scan', op: 'in', value: value.length > 1 ? value : value[0], ...(said ? { label: said } : {}), ...(own.length ? { own } : {}) }
}
const once = own => own.filter((r, i) => own.findIndex(x => x.handle === r.handle) === i)
/** Two scan filters as one: a list keeps one filter for each field. */
export const joinScans = (was, add) => scanOf(once([...ownOf(was), ...ownOf(add)]), [...new Set([...savedOf(was), ...savedOf(add)])], [...new Set([was.label, add.label].filter(Boolean))].join(' and '))
// (Its label said the names of its own rules, so it does not outlive them.)
export const withoutScan = (f, handle) => scanOf(ownOf(f).filter(r => r.handle !== handle), savedOf(f).filter(h => h !== handle), ownOf(f).length ? '' : f.label)
/** A scan filter as what a member can take off it: each rule of its own by its name, then the saved scans beside them (no name).
 *  [{ id, name, left: the filter without it, or null }], and [] when it holds only saved scans. */
export function piecesOf(f) {
  const own = ownOf(f)
  if (!own.length) return []
  return [...own.map(r => ({ id: r.handle, name: r.name, left: withoutScan(f, r.handle) })), ...(savedOf(f).length ? [{ id: 'saved', name: null, left: scanOf(own) }] : [])]
}
const POOLS = new Set(['universe', 'list']) // where a screen searches, not a filter
/** How many filters a member sees on a screen: each rule of its own is one. */
export const countFilters = filters => Object.entries(filters || {}).reduce((n, [k, v]) => (!v || POOLS.has(k) ? n : n + ((k === 'scan' && piecesOf(v).length) || 1)), 0)
/** Every rule of its own in these lists of filters, each once. */
export const rulesIn = (...lists) => once(lists.flatMap(filters => (filters || []).filter(f => f.key === 'scan').flatMap(ownOf)))
