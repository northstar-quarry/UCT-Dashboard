import { useMemo } from 'react'
import useSWR, { preload } from 'swr'
import { tickerIpoKey } from './tickerIpoKey'
import { TICKER_IPO_PREFIX, TICKER_IPO_TTL_MS } from '../lib/persistence/tickerCaches'
import { noteCacheWriteFull } from '../lib/persistence/safeStorage'

// Per-symbol IPO / first-listing date for the chart's first-bar "IPO" badge.
// The listing date is immutable, so we persist it to localStorage and seed SWR's
// fallbackData from it — the badge decision can be made on the very first frame
// for any previously-seen ticker instead of waiting on the network.

const NULL_IPO = Object.freeze({ list_date: null })
// ⭐⭐ (coordinator ruling 2026-11-20) THE ANSWER NOT IN YET: the same no-date shape (every reader of `list_date` sees
// null, as before), marked `pending` while the first request for THIS symbol is in flight with nothing cached. A chart
// run whose first bars rest on the listing waits on it instead of refusing (`requestSupply.js::aboveChartRead`).
// ⛔ An answer that failed is NULL_IPO, never pending: a wait must end.
export const PENDING_IPO = Object.freeze({ list_date: null, pending: true })
// ⚠️ BOUNDED like tmeta: (lib/persistence/tickerCachePrune.js, safeStorage.js). Names + TTL: tickerCaches.js.
const LS_PREFIX = TICKER_IPO_PREFIX
const LS_TTL = TICKER_IPO_TTL_MS // 30 days (list_date never changes)
// ⛔ Must EXCEED the hook's `dedupingInterval` (60 s below): SWR 2.x runs an interval
// revalidation WITH dedupe, so a shorter poll is silently swallowed (measured: a 30 s
// poll never refetched).
const DEDUPE_MS = 60000
export const NON_FINAL_POLL_MS = DEDUPE_MS + 5000

// The number of the rule that decides a first-trade day on the server (`api/services/ticker_ipo.py` FIRST_TRADE_RULE;
// `tests/test_ticker_ipo.py` holds the two equal).
export const FIRST_TRADE_RULE = 2

// A FINAL answer an older rule decided, which today's could decide differently: it says the history does not start on the
// first trade. (One that says nothing about it comes from an older server and is kept as before.) It is drawn with as it is, and asked again until the server has decided it once more; one that already
// says so cannot change. This browser may have kept it for up to 30 days.
export function outdatedTickerIpo(d) {
  return !!d && d.first_trade_final === true && !!d.list_date && d.history_from_first_trade === false
    && d.first_trade_rule !== FIRST_TRADE_RULE
}

function lsGet(sym) {
  try {
    const raw = localStorage.getItem(LS_PREFIX + sym)
    if (!raw) return undefined
    const { t, d } = JSON.parse(raw)
    if (!t || Date.now() - t > LS_TTL || !d) return undefined
    return d
  } catch {
    return undefined
  }
}

function lsPut(sym, data) {
  // Only persist a REAL listing date — never cache a null miss (a cold/renamed
  // ticker that resolves later must not be pinned to "no IPO date").
  if (!sym || !data || !data.list_date) return
  // ⛔ And never a NON-FINAL answer. `/api/ticker-ipo` answers a cache miss at once
  // with `first_trade_final: false` while it resolves the first-trade date in the
  // background (`api/services/ticker_ipo.py`); persisting that for 30 days would pin
  // the chart's listing statement to the uncorrected date long after the server
  // knows better. A payload without the flag (a pod that predates it) persists as before.
  if (data.first_trade_final === false) return
  try {
    localStorage.setItem(LS_PREFIX + sym, JSON.stringify({ t: Date.now(), d: data }))
  } catch (e) {
    // quota: free the oldest per-ticker entries at idle, at most once a minute (lib/persistence/safeStorage.js)
    noteCacheWriteFull(e)
  }
}

// True when this browser already holds the symbol's listing date as a FINAL answer. A listing
// date never changes, so a caller may skip asking again (the Focus screener's chart does).
export function hasFinalTickerIpo(sym) {
  const d = sym ? lsGet(sym) : undefined
  return !!d && d.first_trade_final === true && !outdatedTickerIpo(d)
}

// A failure must be an ERROR (not cached null), so a transient backend miss
// self-heals on retry rather than sticking as "no IPO date" all session — same
// lesson as useTickerMeta.
export async function fetcher(url) {
  const r = await fetch(url, { credentials: 'include' })
  if (!r.ok) throw new Error(`ticker-ipo ${r.status}`)
  const j = await r.json()
  // `first_trade_date` is the corroborated first session the listing statement
  // compares against (`listingSeed.listingReferenceDate`); absent until the server
  // sends it, and then the statement reads `list_date` exactly as before.
  const out = { list_date: j?.list_date ?? null }
  if (typeof j?.first_trade_date === 'string') out.first_trade_date = j.first_trade_date
  if (typeof j?.first_trade_final === 'boolean') out.first_trade_final = j.first_trade_final
  // (2026-12-02) the server's statement that the deep history STARTS on the first trade date (ticker_ipo.py
  // `history_from_first_trade`): what lets a chart call a short D / W / M series whole (`wholeFromListing`)
  if (typeof j?.first_trade_rule === 'number') out.first_trade_rule = j.first_trade_rule
  if (typeof j?.history_from_first_trade === 'boolean') out.history_from_first_trade = j.history_from_first_trade
  return out
}

// Warm before a chart mounts (hover/selection), mirroring prefetchTickerMeta.
export function prefetchTickerIpo(sym) {
  const kept = sym ? lsGet(sym) : undefined
  if (!sym || (kept && !outdatedTickerIpo(kept))) return
  preload(`/api/ticker-ipo/${encodeURIComponent(sym)}`, async (url) => {
    const d = await fetcher(url)
    lsPut(sym, d)
    return d
  })
}

export default function useTickerIpo(sym, isPaused) {
  const fallbackData = useMemo(() => (sym ? lsGet(sym) : undefined), [sym])
  // `isPaused` (optional): a chart passes its rest gate, so a symbol the member is racing past is not
  // asked for (components/chart/restedReaders.js). Without it this is an ordinary read.
  const { data, isLoading } = useSWR(
    tickerIpoKey(sym),
    fetcher,
    {
      fallbackData,
      revalidateOnFocus: false,
      revalidateIfStale: true,     // a transient null-miss re-resolves on next view
      dedupingInterval: DEDUPE_MS,
      errorRetryCount: 4,
      errorRetryInterval: 4000,
      onSuccess: (d) => lsPut(sym, d),
      // While the server is still resolving the first-trade date, ask again so the
      // chart picks up the final answer in-session; a final answer stops polling.
      refreshInterval: (d) => (d && (d.first_trade_final === false || outdatedTickerIpo(d)) ? NON_FINAL_POLL_MS : 0),
      ...(isPaused && { isPaused }),
    },
  )
  return data || (sym && isLoading ? PENDING_IPO : NULL_IPO)
}
