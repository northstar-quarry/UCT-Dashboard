/**
 * invalidateJournal — the one way the browser says "this member's journal data changed".
 *
 * Before this, every writer (the fills check, the log-trade buttons, the tag editors)
 * refreshed its own hand-typed list of SWR keys, and each list missed some views. Call
 * this instead; it revalidates every view built from trades, positions, option
 * strategies, day notes, accounts and excursions.
 *
 * It is driven two ways:
 *   - `useJournalDataVersion` calls it when the server's change counter moves
 *     (GET /api/j2/data-version), which covers writes this tab did not make: a broker
 *     sync, an import, another tab or device.
 *   - a writer in this tab may call it directly, for an immediate refresh.
 *
 * The Notebook is deliberately NOT in the list: notes have their own offline sync and
 * revision checks, and a trade landing must never refetch the note being typed in.
 */

/** Path prefixes of the views built from the member's trading data. */
export const JOURNAL_DATA_PREFIXES = Object.freeze([
  '/api/j2/trades',
  '/api/j2/positions',
  '/api/j2/options',
  '/api/j2/accounts',
  '/api/j2/analytics',
  '/api/j2/metrics',
  '/api/j2/calendar',
  '/api/j2/insights',
  '/api/j2/my-playbook',
  '/api/j2/plan-grades',
  '/api/j2/rules',
  '/api/j2/trust',
  '/api/j2/wrapped',
  '/api/j2/broker',
])

/** The counter's own address. Never invalidated by the signal it drives. */
export const DATA_VERSION_URL = '/api/j2/data-version'

const pathOf = (key) => {
  const raw = typeof key === 'string' ? key : (Array.isArray(key) && typeof key[0] === 'string' ? key[0] : null)
  return raw == null ? null : raw.split('?')[0]
}

/** True for an SWR key (a string, or an array led by one) that reads journal trading data. */
export function isJournalDataKey(key) {
  const path = pathOf(key)
  if (path == null) return false
  return JOURNAL_DATA_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
}

/**
 * Reload every journal data view IN PLACE. `mutate` is SWR's global mutate.
 *
 * ⛔ ONE ARGUMENT. `mutate(filter, undefined, options)` is not "no new data": SWR writes `undefined` over what each view
 * holds, then reloads. Every widget went blank whenever the data changed, and the account settings went with them, so the
 * Log trade form closed under the member mid-save and came back empty, as if the trade had not been saved (2026-12-08 to
 * 2026-12-24). With the filter alone, what is on screen stays until the new answer lands.
 */
export function invalidateJournal(mutate) {
  return mutate(isJournalDataKey)
}
