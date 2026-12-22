// The phone alert sheet's model (top-tier audit #10): its read key and the expiry choices.

// The sheet's own read: every alert kind, armed and recent. `revalidateAllAlerts` refreshes it with every other
// alerts read (it matches the `/api/watchlist-alerts` prefix). Older readers keep the plain key, which never
// returns a % move row (its target is a percent, not a price).
export const SHEET_ALERTS_KEY = '/api/watchlist-alerts?include_moves=true'

export const EXPIRY_CHOICES = [
  ['never', 'Never expires'],
  ['today', 'Ends today'],
  ['week', 'Ends in 1 week'],
  ['month', 'Ends in 1 month'],
]

/** The ISO instant an expiry choice means, from `now` (the end of today in the member's own day). null = never. */
export function expiryFor(choice, now = new Date()) {
  const d = new Date(now.getTime())
  if (choice === 'today') { d.setHours(23, 59, 59, 0); return d.toISOString() }
  if (choice === 'week') { d.setDate(d.getDate() + 7); return d.toISOString() }
  if (choice === 'month') { d.setMonth(d.getMonth() + 1); return d.toISOString() }
  return null
}
