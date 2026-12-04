import { useEffect, useRef } from 'react'
import { useSWRConfig } from 'swr'
import useMobileSWR from '../../../hooks/useMobileSWR'
import useMarketOpen from '../../../hooks/useMarketOpen'
import jsonFetcher from '../../../utils/jsonFetcher'

/**
 * The live tip (owner 2026-12-04: breadth that moves like a ticker). The server re-reads breadth every 2 s in the
 * regular session (api/services/breadth_tip.py); this asks for it as often while the market is open and returns
 * `{ ok, session_date, t, row: {metric: v}, custom: {'custom:…': v} }` or null.
 *
 * `mergeTip(path, tip)` lays it on a session path as the forming end of each line: one extra point after the last
 * recorded minute, replaced by the next tip, and by the real minute once that is stored.
 *
 * It also starts the day on time: the first tip of a session the page is not drawing yet (a page opened before the
 * bell) revalidates the live read and the session paths at once, instead of at their next 60 s poll.
 */
export const TIP_URL = '/api/breadth-monitor/live/tip'
export const TIP_POLL_MS = 2_000
/** Undoes useMobileSWR's touch-screen multiplier (it passes it in for exactly this). */
const tipInterval = (_data, factor = 1) => TIP_POLL_MS / factor

export default function useBreadthTip(serverOpen, drawingDate) {
  const { isOpen } = useMarketOpen()
  const wanted = !!(serverOpen || isOpen)
  const { data } = useMobileSWR(wanted ? TIP_URL : null, jsonFetcher, {
    // ⭐ (2026-12-04) the tick is the point of this request, so it keeps its pace everywhere: a touch screen (useMobileSWR
    // doubles intervals there — every touch-screen laptop included) and SWR's 2 s dedupe would each have halved it
    // (measured on localhost: one poll per ~8 s instead of 2).
    refreshInterval: tipInterval,
    dedupingInterval: 500,
    revalidateOnFocus: true,
    keepPreviousData: true,
    shouldRetryOnError: false,
  })
  const tip = wanted && data?.ok ? data : null

  const { mutate } = useSWRConfig()
  const kicked = useRef(null)
  useEffect(() => {
    const d = tip?.session_date
    if (!d || d === drawingDate || kicked.current === d) return
    kicked.current = d
    mutate('/api/breadth-monitor/live')
    mutate(k => typeof k === 'string' && (k.startsWith('/api/breadth-monitor/session-path/') || k.startsWith('custom-paths|')))
  }, [tip?.session_date, drawingDate, mutate])

  return tip
}

/** The session path with the tip as each line's forming end. Only the tip's own session, only after the last minute. */
export function mergeTip(path, tip, date) {
  if (!tip || !path || (date && tip.session_date !== date)) return path
  let out = null
  for (const [key, pts] of Object.entries(path)) {
    const v = tip.row?.[key] ?? tip.custom?.[key]
    if (!Number.isFinite(v) || !pts?.length) continue
    const lastT = pts[pts.length - 1][0]
    if (!(tip.t > lastT)) continue
    out ??= { ...path }
    out[key] = [...pts, [tip.t, v]]
  }
  return out ?? path
}
