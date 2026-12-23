// The phone alert sheet's model (top-tier audit #10): its read key and the expiry choices.
// Lane R1 (2026-12-22): the choices and their words live in lib/alertKinds.js, shared with the desktop chart card,
// the Alerts widget and /alerts, so a phone and a desktop say the same thing.

// The sheet's own read: every alert kind, armed and recent. `revalidateAllAlerts` refreshes it with every other
// alerts read (it matches the `/api/watchlist-alerts` prefix). Older readers keep the plain key, which never
// returns a % move row (its target is a percent, not a price).
export const SHEET_ALERTS_KEY = '/api/watchlist-alerts?include_moves=true'

export { EXPIRY_CHOICES, expiryFor } from '../../../lib/alertKinds'
