// app/src/components/chart/engine/financialSupply.js
//
// ─── ⭐⭐ T4 F1b — THE CHART'S OWN FINANCIAL FIGURES, ASKED ONCE PER SYMBOL ─────────────────────────────────────
//
// A Pine script's `request.financial` reads the chart's own symbol's figures from company filings (`pineFinancial.js`).
// They come from ONE door, `GET /api/pine/financial/<symbol>` (F1a, `api/routers/pine_financial.py`), never from
// `/api/bars`, and this module is the chart's cache of that door's answers, built by the SAME factory as the events
// door (`eventSupply.js::makeDoorCache`), so every rule there holds here: 200 `available` (`financial`: the document;
// `rev`: its refresh time), 202 `pending` (asked again after `Retry-After`, a bounded number of times), 401 / 402 / 403 /
// 404 `dark` (`PINE_FINANCIAL_SUPPLY_ENABLED` unset answers 404 to every member: a plain named refusal, never asked
// again this session), anything else `error` (asked again later), a switch-abort forgotten.
import { makeDoorCache } from './eventSupply'

/** How long a held answer is served before the next ensure asks again (F1a's own copy refreshes every 12 hours). */
export const FINANCIAL_MAX_AGE_MS = 6 * 3600 * 1000

const FINANCIAL = makeDoorCache({ path: '/api/pine/financial/', field: 'financial', maxAgeMs: FINANCIAL_MAX_AGE_MS,
  revOf: (doc) => (doc.refreshedAt == null ? '' : String(doc.refreshedAt)) })

// ⭐⭐ (2026-12-30) THE SAME DOOR, ASKED BY A CHART THAT READS A CURRENT LEVEL (a GEX wall, a dark-pool zone, max pain, the options
// by strike): the levels are named in the request (`?levels=gex`), so the server works them out for it, and the answer is held
// minutes, not hours. ⚰️ They were served only while some member had the matching overlay open, and then six hours old.
export const LEVELS_MAX_AGE_MS = 5 * 60 * 1000
/** (2026-12-31) Groups that change by the day, not by the minute (`chart_pictures.GROUPS`): held as the figures are. */
const SLOW_GROUPS = new Set(['congress', 'segments', 'calls', 'blocks', 'holders'])
const LEVELS = new Map()                 // 'gex,posn' -> its own cache
const doorOf = (levels) => {
  if (!levels) return FINANCIAL
  if (!LEVELS.has(levels)) {
    LEVELS.set(levels, makeDoorCache({ path: '/api/pine/financial/', query: `?levels=${levels}`, field: 'financial',
      maxAgeMs: levels.split(',').every((g) => SLOW_GROUPS.has(g)) ? FINANCIAL_MAX_AGE_MS : LEVELS_MAX_AGE_MS, keepWhilePending: true, revOf: (doc) => `${doc.refreshedAt == null ? '' : doc.refreshedAt}|${levelsAsOf(doc)}` }))
  }
  return LEVELS.get(levels)
}
/** When each current level in this answer was worked out, so a newer one is a new entry. */
const levelsAsOf = (doc) => Object.values((doc && doc.fields) || {}).filter((f) => f && f.current)
  .map((f) => (f.now && f.now.asOf) || (Array.isArray(f.points) && f.points[0] && f.points[0].publicAt) || '').join(',')

/** The one URL this module asks. */
export function financialUrl(symbol, levels = '') { return doorOf(levels).urlOf(symbol) }
/** Notified whenever an entry changes, so a chart can bind again. @returns {() => void} */
export function subscribeFinancial(fn, levels = '') { return doorOf(levels).subscribe(fn) }
/** Test seam. */
export function clearFinancial() { FINANCIAL.clear(); for (const d of LEVELS.values()) d.clear() }
/** Ask the door now. */
export function fetchFinancial(symbol, fetcher, levels = '') { return doorOf(levels).fetch(symbol, fetcher) }
/** The chart's entry for its symbol's figures (`{status: 'loading'}` until the door answers); the same object until it changes. */
export function ensureFinancial(symbol, fetcher, levels = '') { return doorOf(levels).ensure(symbol, fetcher) }
