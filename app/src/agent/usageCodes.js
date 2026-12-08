// Content-free USAGE CODES (2026-12-07, carry-over tools): a code per event a request had to give something up for size
// (no text, no names: the code alone). Process-wide counters; a leaf module (imports nothing), so the capability registry
// and the routing helpers can both record without an import cycle.
export const USAGE_CODES = Object.freeze({
  CARRY_DROPPED_CARRIED: 'carry.dropped_carried',
  CARRY_DROPPED_GROUP: 'carry.dropped_group',
  OUTSIDE_DROPPED: 'outside.dropped',
})
const USAGE = new Map()
export function noteUsage(code) { USAGE.set(code, (USAGE.get(code) || 0) + 1) }
export function usageCounts() { return Object.fromEntries(USAGE) }
export function _resetUsage() { USAGE.clear() }
