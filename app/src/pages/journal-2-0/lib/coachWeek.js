// The Monday of the last week that has closed, for a weekly review: this week's once Friday is over, last week's until
// then. `today` is the New York day ('2026-12-22'); the server names a week by its Monday. Pure.
const DAY = 86400000
export function lastClosedWeek(today) {
  const at = Date.parse(`${today}T00:00:00Z`)
  if (!Number.isFinite(at)) return null
  const since = (new Date(at).getUTCDay() + 6) % 7      // days since Monday
  const monday = at - since * DAY
  return new Date(since >= 5 ? monday : monday - 7 * DAY).toISOString().slice(0, 10)
}
