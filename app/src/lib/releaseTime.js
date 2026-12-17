// app/src/lib/releaseTime.js
// The time of day a company puts its results out, as the calendar row carries it.
//
// `time_et` is honoured only with an explicit offset or Z (a bare local string
// parses in the VIEWER's zone: an hour of skew on a CT machine; see
// earningsLifecycle.js). `time_src: 'usual'` means the server read it from the
// company's recent results filings (api/services/earnings_time.py), so it is
// shown with a tilde: an estimate, never a promise.

const HAS_OFFSET = /([Zz]|[+-]\d{2}:?\d{2})$/
const CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit',
})

/** { text: '~4:15 PM', title } for a row's release time, or null when there is none. */
export function releaseTime(timeEt, src) {
  if (typeof timeEt !== 'string' || !HAS_OFFSET.test(timeEt.trim())) return null
  const ms = Date.parse(timeEt)
  if (!Number.isFinite(ms)) return null
  const clock = CLOCK.format(new Date(ms))
  return src === 'usual'
    ? { text: `~${clock}`, title: `Usually out about ${clock} ET, from its recent results filings` }
    : { text: clock, title: `Out at ${clock} ET` }
}
