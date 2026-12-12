// app/src/lib/priceAlert.js
//
// WHAT A SURFACE SAYS ABOUT AN ALERT IT JUST ASKED FOR (2026-12-12). `createAlert` / `createPriceAlert`
// (hooks/useWatchlistAlerts.js, the one writer) answer with what the server said; say "set" only when this is null.

/** How long a surface keeps a refusal on screen: a sentence to read, not a two-word confirmation. */
export const REFUSAL_MS = 8000

/** The sentence to show instead of "Alert set", or null when the alert was accepted. */
export const alertRefusal = (result) => (result && result.ok === false ? result.error || 'Could not set the alert.' : null)
