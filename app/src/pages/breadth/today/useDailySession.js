import { useMemo } from 'react'
import useSessionPath from '../../../hooks/useSessionPath'

/**
 * Which session the hero draws, and where its path comes from.
 *
 * While the day is provisional the path comes off the live payload; after the
 * 4:15 collector writes the row, `/api/breadth-monitor/session-path/{date}`
 * serves the finished shape. A degraded day with no stored path falls back to
 * the previous finished session, labeled as such. Returns `session` (path,
 * open, date, live) and `sessionRow` — the stored row that describes it.
 */
export default function useDailySession(rows, live) {
  const today = rows?.[0] ?? null
  const prev = rows?.[1] ?? null
  const isLive = !!live?.row
  const livePathReady = isLive && Object.keys(live?.path ?? {}).length > 0

  // Whose finished path to fetch: after the close, the top stored row's day;
  // pre-open (a carried live row with no samples yet), the previous session.
  const fetchDate = !today ? null
    : livePathReady ? null
    : isLive ? (prev?.date ?? null)
    : today.date
  const storedPath = useSessionPath(fetchDate)
  const prevFallbackDate =
    !isLive && fetchDate === today?.date && storedPath.loaded && !storedPath.ok
      ? prev?.date ?? null
      : null
  const prevPath = useSessionPath(prevFallbackDate)

  const session = livePathReady
    ? { path: live.path, open: live.openValues ?? {}, date: today?.date, live: true }
    : storedPath.ok
      ? { path: storedPath.path, open: storedPath.open, date: fetchDate, live: false }
      : prevPath.ok
        ? { path: prevPath.path, open: prevPath.open, date: prevFallbackDate, live: false }
        : { path: {}, open: {}, date: null, live: false }

  // The row that describes the session on the canvas — for a pre-open carried
  // morning that is YESTERDAY's stored row, not today's carried one.
  const sessionRow = useMemo(
    () => rows?.find(r => !r._live && r.date === session.date) ?? today,
    [rows, session.date, today],
  )

  // The canvas is only "loading" while a finished path is still on its way —
  // the hero waits for it instead of flashing the 30-session fallback first.
  const pending = !livePathReady && !!fetchDate && !storedPath.loaded

  return { session, sessionRow, pending }
}
