import { useCallback, useMemo } from 'react'
import { useUniverseFeeds } from './useIntradaySession'
import { PANEL_CATALOG, sessionOpenEpoch, priorCloseOf, feedUniverse, universeShort, isCustomId } from './intradayPanels'
import { useCustomPaths } from './useCustomMetrics'
import { mergeTip } from './useBreadthTip'

/**
 * What every panel reads, resolved once for the whole Today tab — the cards AND the "Your charts"
 * meter card read the same feeds, so a swapped metric, a new universe or a live tick moves both.
 *
 *   sessionFor(p)  the session a panel draws: UCT's (`session`, live-polled), or its universe's feed
 *   priorsFor(p)   {metric: prior close}: UCT's from the stored daily `rows`, else the universe's own
 *   emptyNoteFor(u) the quiet line for a universe with no samples yet
 *   nowT           the newest sample of a live session (the faint "now" line), else null
 */
export default function usePanelFeeds(panels, sessionIn, rows, marketOpen, tip = null) {
  // Custom metrics (owner 2026-12-04): each one's line joins UCT's session path under its own key, so a card
  // and a Today's moves row read it exactly like a built-in metric. Only the same session's line is merged.
  const customIds = useMemo(() => [...new Set(panels.map(p => p?.id).filter(isCustomId))], [panels])
  const customFeeds = useCustomPaths(customIds, !!sessionIn.live && marketOpen)
  const session = useMemo(() => {
    const mine = customFeeds.filter(f => f?.ok && f.path && (!sessionIn.date || f.date === sessionIn.date))
    let merged = sessionIn
    if (mine.length) {
      const path = { ...(sessionIn.path ?? {}) }
      for (const f of mine) Object.assign(path, f.path)
      merged = { ...sessionIn, date: sessionIn.date ?? mine[0].date, path }
    }
    // the live tip (owner 2026-12-04): every UCT line's forming end, seconds old, between the minute points
    if (!tip || !merged.live || !marketOpen) return merged
    const path = mergeTip(merged.path, tip, merged.date)
    return path === merged.path ? merged : { ...merged, path }
  }, [sessionIn, customFeeds, tip, marketOpen])
  const openEpoch = useMemo(() => sessionOpenEpoch(session.date), [session.date])
  const priorCloses = useMemo(() => {
    const out = {}
    for (const p of PANEL_CATALOG) for (const s of p.series) out[s.key] = priorCloseOf(rows, session.date, s.key)
    return out
  }, [rows, session.date])

  // US / NYSE / Nasdaq: one feed per universe in use, shared by its panels.
  const inUse = useMemo(() => new Set(panels.map(feedUniverse).filter(u => u !== 'uct')), [panels])
  const poll = !!session.live && marketOpen
  const feeds = useUniverseFeeds(session.date, inUse, poll)
  // (owner 2026-12-05: live updates for every universe) each universe's lines end at the same 2-second tip, under
  // `tip.universes[u]`; a universe the tip does not carry (not reconciled, withheld) keeps its minute points.
  const feedSessions = useMemo(() => Object.fromEntries(Object.entries(feeds).map(([u, f]) => {
    const uRow = poll ? tip?.universes?.[u] : null
    const path = uRow ? mergeTip(f.path, { ...tip, row: uRow, custom: {} }, session.date) : f.path
    return [u, { date: session.date, path, live: session.live, previous: session.previous }]
  })), [feeds, session.date, session.live, session.previous, tip, poll])

  const emptyNoteFor = useCallback(u => {
    const f = feeds[u]
    if (!f) return null
    if (!f.loaded) return `Loading ${universeShort(u)}…`
    if (f.ok) return null
    return poll ? `Recording starts at the next minute for ${universeShort(u)}`
      : `No ${universeShort(u)} samples recorded for this session`
  }, [feeds, poll])

  const nowT = useMemo(() => {
    if (!poll) return null
    let t = null
    for (const pts of Object.values(session.path ?? {})) {
      const last = pts?.[pts.length - 1]?.[0]
      if (Number.isFinite(last) && (t == null || last > t)) t = last
    }
    return t
  }, [poll, session.path])

  const sessionFor = useCallback(p => {
    const u = feedUniverse(p)
    return u === 'uct' ? session : feedSessions[u]
  }, [session, feedSessions])
  const priorsFor = useCallback(p => {
    const u = feedUniverse(p)
    return u === 'uct' ? priorCloses : feeds[u]?.prior ?? {}
  }, [priorCloses, feeds])

  return { openEpoch, poll, nowT, sessionFor, priorsFor, emptyNoteFor }
}
