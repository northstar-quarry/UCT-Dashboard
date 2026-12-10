import { useMemo } from 'react'
import useSWR from 'swr'
import { lastGoodOptions } from '../../../lib/lastGood'
import useMobileSWR from '../../../hooks/useMobileSWR'
import jsonFetcher from '../../../utils/jsonFetcher'
import { PANEL_POINT_LIMIT } from './intradayPanels'

const pathKey = date => (date ? `/api/breadth-monitor/session-path/${date}?limit=${PANEL_POINT_LIMIT}` : null)

/**
 * The session the Today panels draw, at a point a minute.
 *
 *   - Live day: `/session-path/{today}?limit=400`, re-read every 60 s while the market is open (the
 *     store gains one sample a minute). SWR keeps the previous answer while the next is in flight, so
 *     the panels update in place without flicker. If the store read fails the live payload's own
 *     (coarser, 60-point) path stands in.
 *   - Pre-open (a carried live row, no samples yet), or a stored day with no recorded path: the
 *     previous session, labeled as such.
 *
 * Returns `{ date, path, live, previous, pending }`. `previous` = drawing an earlier session than
 * the newest row.
 */
export default function useIntradaySession(rows, live) {
  const top = rows?.[0] ?? null
  const isLive = !!live?.row
  const marketOpen = isLive && !!live?.marketOpen
  const topDate = top?.date ?? null
  const prevDate = topDate
    ? rows.find(r => r && !r._live && r.date < topDate)?.date ?? null
    : null

  // (owner 2026-12-10) the session's last path paints at once (lib/lastGood); the server is asked behind it
  const primary = useMobileSWR(pathKey(topDate), jsonFetcher, lastGoodOptions(pathKey(topDate), {
    refreshInterval: marketOpen ? 60_000 : 0,
    revalidateOnFocus: marketOpen,
    revalidateIfStale: marketOpen,
    keepPreviousData: true,
  }, d => !!d?.ok))
  const primaryOk = !!primary.data?.ok
  const livePath = isLive && Object.keys(live?.path ?? {}).length > 0 ? live.path : null
  const primaryDone = primary.data !== undefined || primary.error !== undefined

  // A finished session never changes; a missing one stays missing.
  const wantPrev = primaryDone && !primaryOk && !livePath && !!prevDate
  const previous = useSWR(wantPrev ? pathKey(prevDate) : null, jsonFetcher, lastGoodOptions(wantPrev ? pathKey(prevDate) : null, {
    revalidateOnFocus: false, revalidateIfStale: false,
  }, d => !!d?.ok))

  if (primaryOk) {
    return { date: topDate, path: primary.data.path ?? {}, live: isLive, previous: false, pending: false }
  }
  if (livePath) {
    return { date: topDate, path: livePath, live: true, previous: false, pending: false }
  }
  if (previous.data?.ok) {
    return { date: prevDate, path: previous.data.path ?? {}, live: false, previous: true, pending: false }
  }
  const pending = !!topDate && (!primaryDone || (wantPrev && previous.data === undefined && previous.error === undefined))
  return { date: null, path: {}, live: false, previous: false, pending }
}

const universeKey = (date, u) =>
  (date ? `/api/breadth-monitor/session-path/${date}?limit=${PANEL_POINT_LIMIT}&universe=${u}` : null)

function useUniverseFeed(u, wanted, date, poll) {
  const key = wanted ? universeKey(date, u) : null
  const { data, error } = useMobileSWR(key, jsonFetcher, lastGoodOptions(key, {
    refreshInterval: poll ? 60_000 : 0,
    revalidateOnFocus: poll,
    revalidateIfStale: poll,
    keepPreviousData: true,
  }, d => !!d?.ok))
  return useMemo(() => ({
    ok: !!data?.ok,
    path: data?.ok ? data.path ?? {} : {},
    prior: data?.prior ?? {},
    loaded: data !== undefined || error !== undefined,
    error: error ?? null,
  }), [data, error])
}

/**
 * The US / NYSE / Nasdaq feeds the panels use (owner 2026-12-01: any metric on any of the four
 * universes). ONE request per universe in use, shared by every panel on it; the same session date
 * the UCT feed resolved; re-read every 60 s while the market is open. A universe no panel uses
 * fetches nothing. Each carries its own `prior` (the universe's previous close per metric).
 */
export function useUniverseFeeds(date, inUse, poll) {
  const us = useUniverseFeed('us', inUse.has('us'), date, poll)
  const nyse = useUniverseFeed('nyse', inUse.has('nyse'), date, poll)
  const nasdaq = useUniverseFeed('nasdaq', inUse.has('nasdaq'), date, poll)
  return useMemo(() => ({ us, nyse, nasdaq }), [us, nyse, nasdaq])
}
