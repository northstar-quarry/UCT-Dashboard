// A rule about a number as its two ends, and a rule again from two ends: { lo, hi }, each { at, open } or null. `open`:
// the end itself is not in it. `between` holds both of its ends, so two ends are one rule only when neither is open.
const LOW = { gte: false, gt: true, between: false }, HIGH = { lte: false, lt: true, between: false }
const end = (v, open) => (Number.isFinite(v) ? { at: v, open } : null)

/** Null for a rule that is not a range: a group, a yes or no, one field against another. */
export function endsOf(rule) {
  if (!rule || !(rule.op in LOW || rule.op in HIGH)) return null
  return { lo: rule.op in LOW ? end(rule.min, LOW[rule.op]) : null, hi: rule.op in HIGH ? end(rule.max, HIGH[rule.op]) : null }
}

/** Null when no single rule says it, or when nothing could pass it. */
export function ruleOf({ lo, hi }) {
  if (lo && hi) return lo.open || hi.open || lo.at > hi.at ? null : { op: 'between', min: lo.at, max: hi.at }
  return lo ? { op: lo.open ? 'gt' : 'gte', min: lo.at } : hi ? { op: hi.open ? 'lt' : 'lte', max: hi.at } : null
}

const tighter = (p, q, way) => (!p || !q ? p || q : p.at === q.at ? (p.open ? p : q) : (p.at - q.at) * way > 0 ? p : q)
/** The ends that leave what two rules leave together, or null when one of them is no range. */
export function bothEnds(a, b) {
  const p = endsOf(a), q = endsOf(b)
  return p && q && { lo: tighter(p.lo, q.lo, 1), hi: tighter(p.hi, q.hi, -1) }
}
