// The small line under an attention fact (Watchlists' popover, the open book, a position's page): when it happened,
// where it comes from and how current that is, in plain words. The server's codes ("fmp", "end_of_day") are its own.
const SOURCES = { fmp: 'analyst ratings', finnhub: 'analyst ratings', benzinga: 'analyst ratings' }
const FRESHNESS = { end_of_day: 'end of day', real_time: 'live', realtime: 'live', near_real_time: 'live', degraded: 'may be out of date', stale: 'out of date' }

/** The fact's own date as "Dec 21" (with the year when it is not this one). Never a clock reading. */
export function factDay(asOf, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(asOf || ''))
  if (!m) return ''
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return day.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(+m[1] === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/** Only what a reader has to allow for: that the fact is old. "Live" and "end of day" are how it should be. */
export const factCaveat = fact => (fact?.freshness === 'stale' || fact?.freshness === 'degraded' ? FRESHNESS[fact.freshness] : '')

export function factSource(fact) {
  const source = fact?.source ? SOURCES[String(fact.source).toLowerCase()] || fact.source : 'unknown source'
  const f = fact?.freshness
  return f && f !== 'unknown' ? `${source} · ${FRESHNESS[f] || String(f).replace(/_/g, ' ')}` : source
}
