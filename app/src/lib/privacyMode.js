// app/src/lib/privacyMode.js
//
// ─── PRIVACY MODE: hide the member's own money on screen ──────────────────────────────────────────────────────────
//
// Top-tier audit round 2 §3 (Lane A). Robinhood's "hide amounts": one switch masks the member's OWN figures (account
// value, P&L, position size and cost, journal dollar amounts) as "••••". Market prices are never masked: they are
// public, and a chart a member cannot read is not private, it is broken.
//
// HOW: `data-privacy="on"` on <html>. Every element carrying `data-private` is then hidden (visibility, so the
// layout does not move and a screen reader does not read the number) and shows "••••" in a neutral ink (so the
// green/red of a gain or a loss does not give the sign away). styles/tokens.css holds the rule.
//
// WHERE IT IS KEPT: per account, the `privacy_mode` preference ('on' / 'off'), so it follows the member to every
// device. This device also keeps its last answer (PRIVACY_CACHE_KEY) so index.html can mask the very first paint,
// before the account's preferences load: without it a reload would flash the balance.
//
// Pure, no React. components/a11y/DisplayPrefsHost.jsx applies it; PrivacyToggle.jsx is the quick eye.

export const PRIVACY_PREF = 'privacy_mode'
export const PRIVACY_CACHE_KEY = 'uct.privacyMode.v1'
export const PRIVACY_MASK = '\u2022\u2022\u2022\u2022'

/** The stored preference means "on" only when it says so. */
export const privacyOn = (value) => value === 'on'

/** Put the mode on an element (<html>): off removes the attribute. */
export function applyPrivacy(el, on) {
  if (!el?.dataset) return
  if (on) el.dataset.privacy = 'on'
  else delete el.dataset.privacy
}

/** This device's copy, read by index.html before anything else runs. */
export function cachePrivacy(on) {
  try {
    if (on) localStorage.setItem(PRIVACY_CACHE_KEY, 'on')
    else localStorage.removeItem(PRIVACY_CACHE_KEY)
  } catch { /* storage refused (private window): the account's preference still applies once it loads */ }
}

/** Is the page masked right now (the attribute is the one truth on screen). */
export function privacyShowing() {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.privacy === 'on'
}
