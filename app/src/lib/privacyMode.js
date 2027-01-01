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

/** A money string for a place the CSS mask cannot reach (a toast, a live-region sentence, a `title`, a list built
 *  as text): the mask while privacy mode shows, else the string. Read at the moment it is called, so it is for text
 *  made on demand (a toast, a panel opened now); a figure that stays on screen uses `data-private`. */
export const hideIfPrivate = (text) => (privacyShowing() ? PRIVACY_MASK : text)

// A dollar figure inside a sentence: an optional sign, `$`, digits with commas, optional cents and a k/M suffix.
const DOLLARS = /[-+\u2212]?\$\d[\d,]*(?:\.\d+)?[kKmM]?/g

/** A sentence split into its dollar figures and the words between them: [{ text, money }]. Pure. */
export function splitDollars(text) {
  const parts = []
  let at = 0
  for (const m of String(text).matchAll(DOLLARS)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index), money: false })
    parts.push({ text: m[0], money: true })
    at = m.index + m[0].length
  }
  if (at < String(text).length) parts.push({ text: String(text).slice(at), money: false })
  return parts
}

/** A sentence with its dollar figures masked while privacy mode shows, still in one piece of text. What stays on screen asks `usePrivacyOn` as
 *  well, so that it is written anew when the mode changes. */
export const hideDollars = (text) => splitDollars(text).map((p) => (p.money ? hideIfPrivate(p.text) : p.text)).join('')

/** Is the page masked right now (the attribute is the one truth on screen). */
export function privacyShowing() {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.privacy === 'on'
}
