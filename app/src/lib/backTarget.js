// app/src/lib/backTarget.js — where "Back" goes from a detail screen (iOS app program, 2026-12-19).
//
// On a phone there was no way back from a detail route but the menu (mobile UX audit problem 3), and inside the iOS
// app there is no browser Back button at all. Each DETAIL route names its parent here; a tab root or a menu section has
// none, so the top bar shows no chevron there. The chevron walks the member's own history when the previous entry is
// inside the app (so it returns to the exact list they came from, scroll included), and falls back to the parent when
// the detail screen was the first one opened (a push notification, a shared link, a cold start).
//
// One table, read by the top bar; the edge swipe in Safari and in the app shell walks the same history natively.

const RULES = [
  // [pattern, parent(match) -> path, parent's title]
  [/^\/research\/([^/]+)\/compare\/[^/]+\/?$/, (m) => `/research/${m[1]}`, 'Research'],
  [/^\/research\/[^/]+\/?$/, () => '/charts', 'Charts'],
  [/^\/community\/[^/]+\/?$/, () => '/community', 'Community'],
  [/^\/desk\/article\/[^/]+\/?$/, () => '/desk', 'The Desk'],
  [/^\/journal-2-0\/(?:calendar|position|trade|wrapped)\/[^/]+\/?$/, () => '/journal', 'Journal'],
  [/^\/journal-2-0\/(?:report|playbook)\/?$/, () => '/journal', 'Journal'],
  [/^\/journal\/notebook\/(?:playbook|setups|research\/[^/]+)\/?$/, () => '/journal/notebook', 'Notebook'],
  [/^\/methodology\/[^/]+\/?$/, () => '/methodology', 'Methodology'],
  [/^\/calendar\/mystocks\/?$/, () => '/calendar', 'UCT Terminal'],
  [/^\/formulas\/library\/.+$/, () => '/formulas/library', 'Formula library'],
  [/^\/admin\/.+$/, () => '/admin', 'Admin'],
]

/** `{ to, label }` for a detail route, or null for a root screen (no Back chevron). */
export function backTargetFor(pathname) {
  if (typeof pathname !== 'string') return null
  for (const [re, parent, label] of RULES) {
    const m = pathname.match(re)
    if (m) return { to: parent(m), label }
  }
  return null
}

/** True when the entry before this one is inside the app (React Router's BrowserRouter numbers its entries `idx`). */
export function canGoBackInApp(win = typeof window !== 'undefined' ? window : null) {
  const idx = win?.history?.state?.idx
  return typeof idx === 'number' && idx > 0
}

/**
 * The Back chevron's name (it is an icon, so this is what a screen reader says and what a long press shows).
 *
 * ⛔ 2026-12-29 (phone UX audit #13): it always said "Back to <parent>" ("Back to Charts" on a stock page) while the
 * press walked history, so Today -> search NVDA -> Back said Charts and went to Today. The name follows the ACTION:
 *   · the press walks the member's own history  -> plain "Back" (history does not say where the entry before is, and
 *     a guess is how the name came to be wrong);
 *   · the press goes to the parent (no history) -> "Back to <parent>", the one case where the place is known.
 */
export function backLabelFor(target, walksHistory) {
  if (!target) return null
  return walksHistory ? 'Back' : `Back to ${target.label}`
}
