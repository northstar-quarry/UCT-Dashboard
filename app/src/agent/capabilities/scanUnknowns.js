// H-a: an exclusion keeps the stocks whose value is unknown, and says how many. The browser mirror of
// api/services/uct_agent/scan/unknowns.py (one rule, both paths): the gateway's `screen.run` applies it on the
// server; the Screener-route paths here (latest-session measures, a list for charts or a watchlist) apply it before
// the engine sees the spec. "Exclude earnings this week" is a lower bound, `days_to_earnings gt N`, and a flat range
// clause drops every stock with no known date. Run as the engine's own `none` group over the complement, a blank
// fails the leaf and so passes the group: it is kept (logic.to_sql is two-valued, the rule `not_in` already keeps).
// Pure functions only: the counts come from the engine (`/api/screener/count`), never from here.

/** field → what a missing value is, in the member's words */
export const KEEP_UNKNOWN = { days_to_earnings: 'known earnings date' }
/** a lower bound below every value the field holds: `key gte FLOOR` matches exactly the rows that HAVE a value */
export const FLOOR = -1e9

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** A flat lower bound on a KEEP_UNKNOWN field that removes some known values ("not within N days"). */
export function isExclusion(f) {
  if (!f || !Object.prototype.hasOwnProperty.call(KEEP_UNKNOWN, f.key) || (f.op !== 'gt' && f.op !== 'gte')) return false
  const lo = num(f.min)
  if (lo == null) return false
  // `gte 0` removes no known date: "has an upcoming date", an inclusion, left alone
  return f.op === 'gt' ? lo >= 0 : lo > 0
}

const complement = (f) => ({ key: f.key, op: f.op === 'gt' ? 'lte' : 'lt', max: f.min })

// screener/logic.py validate()'s own limits (MAX_DEPTH, MAX_LEAVES): the root is depth 1
export const LOGIC_DEPTH = 4
export const LOGIC_LEAVES = 25

/** `group` ANDed onto the screen's own tree: appended to a root `all` (no new level), else a new root `all`. */
export function joined(old, group) {
  if (!old) return group
  if (old && typeof old === 'object' && Object.keys(old).length === 1 && Array.isArray(old.all)) return { all: [...old.all, group] }
  return { all: [old, group] }
}

/** The engine's shape limits on a tree (depth, leaves), mirrored: true when logic.validate would take it. */
export function fits(tree) {
  let leaves = 0
  const walk = (n, depth) => {
    if (depth > LOGIC_DEPTH || !n || typeof n !== 'object') return false
    if (typeof n.key === 'string') return ++leaves <= LOGIC_LEAVES
    const kinds = Object.keys(n)
    if (kinds.length !== 1) return false
    const k = kinds[0]
    if (k === 'not') return walk(n.not, depth + 1)
    return Array.isArray(n[k]) && n[k].length > 0 && n[k].every(c => walk(c, depth + 1))
  }
  return walk(tree, 1)
}

/** → { spec: the spec to run, plan: null | { mode: 'kept'|'dropped', keys, without, why? } }. Never mutates `spec`.
 *  `logicOn`: true | false | null (the server did not say). `why` on a dropped plan: 'off' | 'unknown' | 'limit' (the
 *  screen's own tree has no room for one more group), so a screen that ran before this rule never stops running. */
export function keepPlan(spec, logicOn) {
  const flt = spec?.filters || []
  const bounds = flt.filter(isExclusion)
  if (!bounds.length) return { spec, plan: null }
  const keys = [...new Set(bounds.map(f => f.key))]
  const rest = flt.filter(f => !isExclusion(f))
  const without = { ...spec, filters: rest }
  if (logicOn !== true) return { spec, plan: { mode: 'dropped', keys, without, why: logicOn === false ? 'off' : 'unknown' } }
  const tree = joined(spec.logic, { none: bounds.map(complement) })
  if (!fits(tree)) return { spec, plan: { mode: 'dropped', keys, without, why: 'limit' } }
  return { spec: { ...spec, filters: rest, logic: tree }, plan: { mode: 'kept', keys, without } }
}

/** why a dropped-mode run could not keep the unknowns (scan/unknowns.py LEFT_OUT_WHY, the same sentences) */
export const LEFT_OUT_WHY = {
  off: "keeping them needs the Screener's grouped criteria, which are off on this server",
  unknown: "keeping them needs the Screener's grouped criteria, and this server did not say whether they are on",
  limit: "keeping them needs one more grouped criterion, and this screen's groups are already at the Screener's limit",
}

/** `spec` plus `key gte FLOOR`: the rows that hold a value of `key`. */
export const withValue = (spec, key) => ({ ...spec, filters: [...(spec.filters || []), { key, op: 'gte', min: FLOOR }] })

/** The sentences for `counts` ({key: n | null}); a null count is said without a number. */
export function unknownNotes(plan, counts) {
  if (!plan) return []
  const out = []
  for (const [key, n] of Object.entries(counts || {})) {
    if (n === 0) continue
    const what = KEEP_UNKNOWN[key] || 'known value'
    const lead = n == null ? `Stocks with no ${what} were` : `${n.toLocaleString()} ${n === 1 ? 'stock' : 'stocks'} with no ${what} ${n === 1 ? 'was' : 'were'}`
    out.push(plan.mode === 'kept'
      ? `${lead} kept: the exclusion removes only stocks whose date is known`
      : `${lead} left out: ${LEFT_OUT_WHY[plan.why] || LEFT_OUT_WHY.off}`)
  }
  return out
}
