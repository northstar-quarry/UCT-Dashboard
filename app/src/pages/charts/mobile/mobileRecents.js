// Recently-viewed symbols for the phone symbol sheet. Pure localStorage helpers
// (private-mode safe) so the list logic is unit-testable without a DOM mount.
// Lane RC: this copy follows the member to every device through the `search_recents` preference
// (lib/searchRecentsSync.js keeps the two in step); CAP equals that module's SEARCH_RECENTS_MAX.
export const RECENTS_KEY = 'uct.charts.mobileRecents'
const KEY = RECENTS_KEY
const CAP = 20

export function listRecents() {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || '[]')
    if (!Array.isArray(arr)) return []
    return arr.filter((s) => typeof s === 'string' && s).slice(0, CAP)
  } catch {
    return []
  }
}

export function pushRecent(sym) {
  const s = String(sym || '').toUpperCase().trim()
  // Synthetic pseudo-tickers (theme indexes) aren't typeable and read as noise
  // in a recents rail — keep the list to real symbols.
  // Economic series (ECON:USCPI) are not tickers either, and a recents row would
  // fetch a company logo for one — they are re-found through the Economic chip.
  if (!s || s.startsWith('$IDX:') || s.startsWith('ECON:')) return listRecents()
  const next = [s, ...listRecents().filter((x) => x !== s)].slice(0, CAP)
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* private mode */ }
  return next
}

/** Empties the list (the search's "Clear" in its Recent section). The key stays this account's (memberScope). */
export function clearRecents() {
  try { localStorage.setItem(KEY, '[]') } catch { /* private mode */ }
  return []
}
