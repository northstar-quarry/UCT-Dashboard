import { useCallback, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { SkeletonTileContent } from '../../../components/Skeleton'
import { HM_METRICS, PCTILE_KEYS, FFILL_KEYS } from '../heatmapMetrics'
import TodayHeader from './TodayHeader'
import useIntradaySession from './useIntradaySession'
import IntradayGrid, { PanelActions } from './IntradayGrid'
import useTodayPanels from './useTodayPanels'
import { MAX_PANELS } from './intradayPanels'
import usePanelFeeds from './usePanelFeeds'
import useBreadthTip from './useBreadthTip'
import { analoguesKey, attributionKey } from '../views/breadthEndpoints'
import { optionDefaults, resolveDefaultVisible } from '../views/viewMetricConfig'
import { sig } from '../signature/sigKit'
import TodayBrief from './TodayBrief'
import RailModules from './RailModules'
import ChartsMeterCard from './ChartsMeterCard'
import styles from './TodayTab.module.css'
import useTodayLook from './todayLook'

/**
 * The Today tab (key `overview`) — intraday breadth (owner 2026-12-01: "Today should be an intraday
 * section where it shows all the live intraday ticks").
 *
 *   Direction A, "calm cards" (owner 2026-12-01) — and no generated headline or sentence on the page.
 *   1. Header (`TodayHeader`) — one row: live dot and state, date, phase chip, a quiet "The read"
 *      button (the read in a popover), "+ Add chart" / "Reset to default"; tiles for Health (ring),
 *      UCT Exposure and how much of the session is done.
 *   2. The cards (`IntradayGrid`, default six, 3 rows × 2 columns, filling the viewport): each a
 *      metric and universe the member picks, drawn 9:30 → 4:00 ET a point a minute, split at the
 *      prior close. Live-polled while the market is open.
 *   3. The rail (owner 2026-12-02: "see this all on one screen"): beside the cards from 1400px, under
 *      them below that — "Today's moves" (a one-line meter row per card, live, in the
 *      grid's order; while the mouse is on a chart it reads that minute) over Signals (fired today with
 *      what followed past firings, then every signal by how close it is to firing).
 *
 * ⭐ THE READ'S TWO CACHED CLAUSES ARE FED FROM HERE. `TodayRead` may never
 * fetch — it reads the analogues and score-components answers out of the SWR
 * cache. On the Views tab the lenses fill that cache; on this tab nothing else
 * would, so TodayTab requests both under the SAME keys (`breadthEndpoints.js`)
 * and the strip's cache read lands.
 *
 * Props are the ones `DailyOverview` takes: `rows` newest-first (a live row
 * may sit on top), `live` (useLiveBreadth), `cols` (the monitor's COLS),
 * `phaseClassFn`, `onDrill(row, col, live)`. Optional `loading` shows the
 * skeleton while the first read is in flight with no rows yet.
 */

// One-shot reads: the analogues refresh 6-hourly and a finished session's
// score never changes, so no focus revalidation and no polling here.
const ONCE = { revalidateOnFocus: false, shouldRetryOnError: false }

// Signals read a longer stored history than the 90-session monitor window: their history dots and
// what-followed stats need it. One read, no polling (stored sessions change once a day).
const SIGNAL_HISTORY_DAYS = 260
const SIGNAL_HISTORY_KEY = `/api/breadth-monitor?days=${SIGNAL_HISTORY_DAYS}`

export default function TodayTab({ rows, live, cols, loading = false, headerSlot = null, hdr = undefined }) {
  const safeRows = useMemo(() => rows ?? [], [rows])
  const look = useTodayLook()   // the app theme's chart colors (owner 2026-12-01)
  const allMetrics = useMemo(() => HM_METRICS.filter(m => !m.isHeader), [])

  // The same forward-fill the Views tab applies, so The Read reads the same
  // window there and here.
  const filledRows = useMemo(() => {
    const carry = {}
    const out = []
    for (const row of [...safeRows].reverse()) {
      const filled = { ...row }
      for (const k of FFILL_KEYS) {
        if (filled[k] == null && carry[k] != null) filled[k] = carry[k]
        else if (filled[k] != null) carry[k] = filled[k]
      }
      out.push(filled)
    }
    return out.reverse()
  }, [safeRows])

  const intraday = useIntradaySession(safeRows, live)
  const panelsApi = useTodayPanels()
  // the Breadth Lab's "Keep as card" / a metric row: chart a custom metric, once (owner 2026-12-04)
  const { chartThis, panels: curPanels } = panelsApi
  const chartCustom = useCallback(id => {
    if (!curPanels.some(p => p.id === id)) chartThis(null, { id })
  }, [chartThis, curPanels])
  const marketOpen = !!live?.row && !!live?.marketOpen
  // The feeds cover the charts AND a custom scoreboard's rows (a row may read a universe no chart uses).
  const railItems = panelsApi.rail.mode === 'custom' ? panelsApi.rail.items : null
  const feedPanels = useMemo(() => (railItems ? [...panelsApi.panels, ...railItems] : panelsApi.panels), [panelsApi.panels, railItems])
  // the live tip: lines and numbers move every 2 s, and a page opened before the bell goes live at it
  const tip = useBreadthTip(marketOpen, intraday.live ? intraday.date : null)
  const feedsCtx = usePanelFeeds(feedPanels, intraday, safeRows, marketOpen, tip)
  // A card and its meter row light up together.
  const [highlightUid, setHighlightUid] = useState(null)
  // The minute under the mouse on any card (epoch seconds) — the rail's meters read it.
  const [cursorT, setCursorT] = useState(null)

  // The window's rows (live row on top) + older stored sessions from the longer read.
  const history = useSWR(safeRows.length ? SIGNAL_HISTORY_KEY : null, jsonFetcher, ONCE)
  const signalRows = useMemo(() => {
    const older = Array.isArray(history.data?.rows) ? history.data.rows : []
    const oldest = filledRows[filledRows.length - 1]?.date
    if (!oldest || !older.length) return filledRows
    return [...filledRows, ...older.filter(r => r?.date && r.date < oldest)]
  }, [filledRows, history.data])

  const moduleData = useMemo(() => ({ signalRows, windowRows: filledRows, live: marketOpen }), [signalRows, filledRows, marketOpen])

  // ── fetches The Read quotes (see header) ──
  const analogueTopN = Number(optionDefaults('analogues').matches ?? 5)
  useSWR(safeRows.length ? analoguesKey(analogueTopN) : null, jsonFetcher, ONCE)
  // Score components exist for STORED sessions only. On a live day the newest
  // stored row is the last close — said so on the card.
  const storedTop = useMemo(() => safeRows.find(r => !r._live) ?? null, [safeRows])
  useSWR(attributionKey(storedTop?.date ?? null, safeRows.length), jsonFetcher, ONCE)

  // ── the brief's inputs: the ladder's metric set (its "stands out" row) and the live 50-day reading ──
  const ladderMetrics = useMemo(() => {
    const keys = resolveDefaultVisible('ladder', allMetrics)
    return allMetrics.filter(m => keys.has(m.key))
  }, [allMetrics])
  const phase = safeRows[0]?.webster_phase ?? safeRows[0]?.market_phase ?? null
  // The brief quotes the SAME live number the "% above 50-day" card shows (owner 2026-12-01: 29.8 vs 27.4).
  const liveLevel = useMemo(() => {
    const p = intraday?.path?.pct_above_50sma
    return intraday?.date && intraday.date === safeRows[0]?.date && p?.length ? Number(p[p.length - 1][1]) : null
  }, [intraday, safeRows])

  if (!safeRows.length) {
    return loading
      ? <div className={styles.loading} data-testid="today-loading"><SkeletonTileContent lines={4} /></div>
      : <div className={styles.empty}>No session recorded yet — the path starts at the open.</div>
  }

  return (
    <div className={`${sig.stack} ${styles.wrap}`} data-testid="today-tab" style={look}>
      {/* (owner 2026-12-01) the header lives in the Breadth tab bar's right side, like the Monitor's controls */}
      {(() => {
        const header = (
          <TodayHeader rows={safeRows} live={live} cols={cols} session={intraday}
                       actions={<PanelActions api={panelsApi} hdr={hdr} />}
                       read={<TodayBrief rows={filledRows} ladderMetrics={ladderMetrics} phase={phase} liveLevel={liveLevel} />} />
        )
        return headerSlot ? createPortal(header, headerSlot) : header
      })()}

      <div className={styles.layout} data-testid="today-split">
        <IntradayGrid session={intraday} api={panelsApi} feedsCtx={feedsCtx} marketOpen={marketOpen}
                      highlightUid={highlightUid} onHighlight={setHighlightUid} onCursor={setCursorT} />

        <aside className={styles.rail} aria-label="Today at a glance" data-testid="today-rail">
          <div className={styles.railInner}>
            <ChartsMeterCard panels={panelsApi.panels} feedsCtx={feedsCtx} rows={safeRows} live={live} compact
                             rail={panelsApi.rail} onChartThis={panelsApi.chartThis} canAddChart={panelsApi.panels.length < MAX_PANELS}
                             cursorT={cursorT} highlightUid={highlightUid} onHighlight={setHighlightUid} />
            {/* (owner 2026-12-02) the breadth module stack: Signals, Streaks & records, Breadth regime — the member's own */}
            <RailModules modules={panelsApi.rail.modules} api={panelsApi.rail} data={moduleData}
                         onChart={chartCustom} canAddChart={panelsApi.panels.length < MAX_PANELS} />
          </div>
        </aside>
      </div>
    </div>
  )
}
