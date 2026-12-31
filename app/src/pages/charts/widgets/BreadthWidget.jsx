/**
 * Breadth widget — the /breadth Monitor's pulse, live on the /charts board.
 *
 * A single HEATMAP of the breadth readings (the page's HM_METRICS registry +
 * 8-tier colors from breadth/heatmapMetrics.js), grouped Score / Primary / MA /
 * Regime / Highs-Lows / Sentiment. Real-time: the stored history (/api/breadth-
 * monitor) with today's LIVE intraday row (useLiveBreadth) laid on top, exactly
 * like the Breadth section. The footer's refresh re-pulls BOTH.
 *
 * Per-widget customization (persists through the workspace layout save path,
 * opts.hiddenMetrics): hover a tile → an ✕ removes that reading (survivors FLIP-
 * slide to fill); the ＋ menu (grouped, checkmarked) adds/removes any reading.
 * Appearance (canvas/text/palette) stays the global ⚙ pref (breadth_widget_settings).
 */
import { useDockedSettingsState } from '../density/widgetDock'
import { Suspense, useCallback, useMemo, useRef, useState, useEffect, useLayoutEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { mutate as globalMutate } from 'swr'
import useMobileSWR from '../../../hooks/useMobileSWR'
import usePreferences from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = [BREADTH_WIDGET_SETTINGS_KEY]
import { tagAppTheme } from '../../../components/chart/chartThemes'
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import { useLiveBreadth } from '../../../hooks/useLiveBreadth'
import { menuThemeVars } from '../../../utils/dividerColor'
import { sendCaptureToJournal } from '../../journal-2-0/lib/sendToJournal'
import { useWidgetDoor } from '../widgetDoors'
import { useJournalToast, JournalToast } from '../../journal-2-0/lib/useJournalToast'
import CaptureMenu from '../../journal-2-0/components/CaptureMenu'
import UIcon from '../../../components/ui/UIcon'
import useCardMenu from '../../journal-2-0/lib/cardMenu'
import { HM_METRICS, TIER_SCORES, TIER_TIP_COLORS, TIER_CELL_COLORS } from '../../breadth/heatmapMetrics'
import { buildBreadthCapture, breadthCaptureSettings, breadthCurrentRow, breadthSeries, breadthUpdated } from './captures/breadthCapture'
import BreadthSettingsPanel from './BreadthSettingsPanel'
import lazy from '../../../utils/lazyWithRetry'
import {
  BREADTH_WIDGET_SETTINGS_KEY, mergeBreadthWidgetSettings, breadthDefaultsForTheme,
  breadthWidgetStyleVars, customBreadthColors, isLightCanvas,
  LIGHT_TIER_CELL_COLORS, LIGHT_TIER_TIP_COLORS,
  CARD_CELLS,
} from './breadthWidgetSettings'
import styles from './BreadthWidget.module.css'
import { FooterShotButton } from '../share/WidgetShotButton'
import UctCtrlPortal from '../UctCtrlPortal'  // owner 11-14: the ⚙ goes top-right on the board

const TickListMenu = lazy(() => import('./TickListMenu'))   // in no page's first load; fetched ahead of the press that opens it
const fetchList = () => { TickListMenu.load().catch(() => {}) }

const fetcher = (url) => fetch(url).then(r => r.json())

const LIVE_URL = '/api/breadth-monitor/live'
const ALL_METRICS = HM_METRICS.filter(m => !m.isHeader)

// Heatmap group display order + labels (match the /breadth board).
const HEATMAP_GROUPS = ['Score', 'Primary', 'Internals', 'MA', 'Regime', 'Highs/Lows', 'Sentiment']
const GROUP_LABELS = {
  Score: 'Score', Primary: 'Primary breadth', Internals: 'Internals', MA: 'MA breadth',
  Regime: 'Regime', 'Highs/Lows': 'Highs and lows', Sentiment: 'Sentiment',
}

// ── Ratio bars view: horizontal split gauges for the paired bull/bear internals.
// Each pair renders one bar — the winning side's share fills from its end in the
// up/down color, with the raw counts flanking and the dominant % centered. Values
// resolve straight off the live currentRow; a pair with no data is skipped. ──
const RATIO_PAIRS = [
  { key: 'advdec', label: 'Advance / decline',      up: 'advancing',     upLabel: 'Advancing',     dn: 'declining',      dnLabel: 'Declining' },
  { key: 'nhnl',   label: 'New highs / new lows',   up: 'new_52w_highs', upLabel: 'New highs',     dn: 'new_52w_lows',   dnLabel: 'New lows' },
  { key: 'p4',     label: 'Up 4% / down 4%',        up: 'up_4pct_today', upLabel: 'Up 4%',         dn: 'down_4pct_today', dnLabel: 'Down 4%' },
  { key: 'open',   label: 'Up / down from open',    up: 'up_from_open',  upLabel: 'Up from open',  dn: 'down_from_open', dnLabel: 'Down from open' },
  { key: 'vol',    label: 'Up / down on volume',    up: 'up_on_volume',  upLabel: 'Up on volume',  dn: 'down_on_volume', dnLabel: 'Down on volume' },
]

// FLIP: animate tiles sliding to their new spot when one is removed/added. Reads
// [data-mkey] positions before/after each layout and plays the delta. No-ops under
// reduced-motion / where Element.animate is unavailable (jsdom).
function useFlip(containerRef, dep) {
  const prev = useRef(new Map())
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) { prev.current = new Map(); return }
    const reduce = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const tiles = el.querySelectorAll('[data-mkey]')
    const next = new Map()
    tiles.forEach(t => next.set(t.getAttribute('data-mkey'), t.getBoundingClientRect()))
    if (!reduce) {
      tiles.forEach(t => {
        const key = t.getAttribute('data-mkey')
        const p = prev.current.get(key), n = next.get(key)
        if (p && n && (p.left !== n.left || p.top !== n.top) && typeof t.animate === 'function') {
          const dx = p.left - n.left, dy = p.top - n.top
          try { t.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0,0)' }], { duration: 190, easing: 'cubic-bezier(0.22,0.61,0.36,1)' }) } catch { /* WAAPI unavailable */ }
        }
      })
    }
    prev.current = next
  }, [dep, containerRef])
}

// A tile's woven-in trend line. viewBox is 100×VBH stretched to the tile
// (preserveAspectRatio none + non-scaling stroke), so it fits any tile width.
//   mode 'spark'  → a short line strip UNDER the value (in-flow)
//   mode 'area'   → a filled trend as the tile BACKDROP
//   mode 'ghost'  → a faint line as the tile BACKDROP
const SPARK_VBW = 100
function TileSpark({ values, mode }) {
  const vbh = mode === 'spark' ? 18 : 44
  const shape = useMemo(() => {
    const vals = (values || []).filter(v => v != null && v !== '' && Number.isFinite(Number(v))).map(Number)
    if (vals.length < 2) return null
    const min = Math.min(...vals), max = Math.max(...vals)
    const span = (max - min) || 1
    const pad = 2, h = vbh - pad * 2
    const x = i => (i / (vals.length - 1)) * SPARK_VBW
    const y = v => pad + h - ((v - min) / span) * h
    const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
    return { line, area: `${line}L${SPARK_VBW},${vbh}L0,${vbh}Z`, open: vals[0], now: vals.at(-1), lastX: x(vals.length - 1), lastY: y(vals.at(-1)) }
  }, [values, vbh])
  if (!shape) return null
  // One ink colour — black lines, not green/red (owner). Adaptive: dark ink on a
  // light canvas (--bw-spark, emitted by breadthWidgetStyleVars) / light on dark.
  const stroke = 'var(--bw-spark, color-mix(in srgb, var(--text) 82%, transparent))'
  const backdrop = mode !== 'spark'
  return (
    <svg
      className={backdrop ? styles.tileSparkBg : styles.tileSparkInline}
      viewBox={`0 0 ${SPARK_VBW} ${vbh}`} preserveAspectRatio="none" aria-hidden="true"
    >
      {mode === 'area' && <path d={shape.area} fill={stroke} opacity="0.16" />}
      <path
        d={shape.line} fill="none" stroke={stroke} strokeWidth={mode === 'ghost' ? 1.4 : 1.6}
        strokeLinejoin="round" strokeLinecap="round" opacity={mode === 'ghost' ? 0.42 : 0.95}
        vectorEffect="non-scaling-stroke"
      />
      {!backdrop && <circle cx={shape.lastX} cy={shape.lastY} r="1.8" fill={stroke} />}
    </svg>
  )
}

// ── Heatmap: grouped 8-tier tile grid, each tile removable on hover ──
function HeatmapView({ currentRow, visibleKeys, tileStyle, seriesFor, onDrill, onRemove, cellColors, tipColors, textColor }) {
  const wrapRef = useRef(null)
  useFlip(wrapRef, visibleKeys.join(','))
  const backdrop = tileStyle === 'area' || tileStyle === 'ghost'
  return (
    <div className={styles.hmWrap} ref={wrapRef}>
      {HEATMAP_GROUPS.map(g => {
        const metrics = ALL_METRICS.filter(m => m.group === g && visibleKeys.includes(m.key))
        if (!metrics.length) return null
        return (
          <div key={g} className={styles.hmGroup}>
            <div className={styles.hmGroupLabel}>{GROUP_LABELS[g] || g}</div>
            <div className={styles.hmGrid}>
              {metrics.map(m => {
                const tier = m.getTier(currentRow)
                const score = TIER_SCORES[tier]
                const spark = tileStyle !== 'values'
                  ? <TileSpark values={seriesFor(m.key)} mode={tileStyle} />
                  : null
                return (
                  <button
                    key={m.key}
                    data-mkey={m.key}
                    type="button"
                    className={`${styles.hmTile}${backdrop ? ' ' + styles.hmTileBackdrop : ''}`}
                    style={{ background: cellColors[tier] ?? cellColors[''] }}
                    onClick={() => onDrill?.(m)}
                    title={onDrill ? `${m.label}: open the Breadth page` : m.label}
                  >
                    {backdrop && spark}
                    {onRemove && (
                    <span
                      className={styles.hmTileX}
                      role="button"
                      tabIndex={-1}
                      aria-label={`Remove ${m.label}`}
                      title={`Remove ${m.label}`}
                      onClick={(e) => { e.stopPropagation(); onRemove(m.key) }}
                    ><UIcon name="x" size={9} gold={false} /></span>
                    )}
                    <span className={styles.hmTileLabel}>{m.label}</span>
                    <span className={styles.hmTileVal} style={{ color: textColor || (score != null ? tipColors[score] : 'var(--bw-text-dim, var(--text-muted))') }}>
                      {m.getFmt(currentRow)}
                    </span>
                    {tileStyle === 'spark' && spark}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── Ratio Bars: a stacked set of premium gauge CARDS, one per bull/bear pair.
// Each card: centered title, winning % top-right, a glossy split pill (green vs
// red, gloss gradient + a soft 50% midpoint tick + a crisp seam), then the raw
// counts + labels. The pill's down side is the bar background with a single
// absolutely-positioned up-fill over it, so both halves are always identical
// height. Live-only pairs with no reading yet (outside RTH) render a calm
// "awaiting session" card instead of vanishing — so the set never looks empty. ──
function RatioBarsView({ ratioRow, upColor, dnColor, upText, dnText, textColor }) {
  const bars = RATIO_PAIRS.map(p => {
    const u = ratioRow?.[p.up]
    const d = ratioRow?.[p.dn]
    const has = !(u == null && d == null)
    const uu = Math.max(0, Number(u) || 0)
    const dd = Math.max(0, Number(d) || 0)
    const tot = uu + dd
    const bullWins = uu >= dd
    // DeepVue-style single shade: the WINNER fills from ITS side of a neutral
    // track, so bar length = dominance and colour = direction. % = winner share.
    const winFrac = tot > 0 ? (bullWins ? uu : dd) / tot : 0.5
    const pct = has && tot > 0 ? Math.round(winFrac * 100) : null
    return { ...p, has, uu, dd, bullWins, winPct: winFrac * 100, pct }
  })
  return (
    <div className={styles.ratioWrap}>
      {bars.map(b => (
        <div key={b.key} className={`${styles.ratioCard}${b.has ? '' : ' ' + styles.ratioCardEmpty}`}>
          <div className={styles.ratioHead}>
            <span className={styles.ratioLabel} style={textColor ? { color: textColor } : undefined}>{b.label}</span>
            <span
              className={styles.ratioPct}
              style={b.pct != null ? { color: b.bullWins ? upText : dnText } : undefined}
            >{b.pct != null ? `${b.pct}%` : '—'}</span>
          </div>
          <div className={styles.ratioBar}>
            {b.has && (
              <div
                className={`${styles.ratioFill} ${b.bullWins ? styles.ratioFillL : styles.ratioFillR}`}
                style={{ width: `${b.winPct}%`, background: b.bullWins ? upColor : dnColor }}
              />
            )}
            <span className={styles.ratioMid} aria-hidden="true" />
          </div>
          <div className={styles.ratioFoot}>
            {b.has ? (
              <>
                <span className={styles.ratioFootUp} style={{ color: upText }}>
                  <b className={styles.ratioCount}>{b.uu.toLocaleString()}</b> {b.upLabel}
                </span>
                <span className={styles.ratioFootDn} style={{ color: dnText }}>
                  <b className={styles.ratioCount}>{b.dd.toLocaleString()}</b> {b.dnLabel}
                </span>
              </>
            ) : (
              <>
                <span className={styles.ratioFootMuted}>{b.upLabel}</span>
                <span className={styles.ratioFootMuted}>{b.dnLabel}</span>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── The list of readings (TickListMenu), opened by the ＋ here and by the card's "…" on a Journal board ──
const READING_GROUPS = HEATMAP_GROUPS.map(g => ({ name: GROUP_LABELS[g] || g, items: ALL_METRICS.filter(m => m.group === g).map(m => ({ key: m.key, label: m.label })) })).filter(g => g.items.length)

const NO_TIPS = Object.freeze({})

export default function BreadthWidget({
  opts, onOptsChange,
  // Frozen-embed mode (journal host): `frozen` carries {row, series, settings,
  // updated} — the captured heat-map verbatim. A mid-session capture holds
  // the LIVE intraday row the 4:15 collector DISCARDS: this payload is the
  // only record of it anywhere (owner-approved freeze). readOnly strips the
  // gear (writes the GLOBAL settings pref), add/remove metric editing, tile
  // drill (navigates away), and the footer refresh (globalMutate refetches
  // app-wide — the structural-readOnly audit finding).
  frozen = null, readOnly = false, journalDoor = true,
  // On a Journal board (board/PartWidget.jsx): the card's look (CARD_CELLS) and the card's one menu.
  card = false,
}) {
  const navigate = useNavigate()

  // ── Appearance settings (⚙) ──
  const { prefs, setPref } = usePreferences(true, { keys: PREF_KEYS })
  const placedTheme = usePlacedTheme()
  const bwSettings = useMemo(
    () => (frozen?.settings != null ? mergeBreadthWidgetSettings(frozen.settings) : breadthCaptureSettings(prefs, placedTheme)),
    [prefs, frozen, placedTheme],
  )
  const [settingsOpen, setSettingsOpen] = useDockedSettingsState()   // Widget Settings window (density/widgetDock)
  const [choosing, setChoosing] = useState(null)   // the button that opened the list of readings
  const closeChoosing = useCallback(() => setChoosing(null), [])
  const settingsBtnRef = useRef(null)
  const rootRef = useRef(null)
  const patchSettings = useCallback((patch) => {
    setPref(BREADTH_WIDGET_SETTINGS_KEY, JSON.stringify(tagAppTheme({ ...bwSettings, ...patch }, placedTheme)))
  }, [bwSettings, setPref, placedTheme])
  const resetSettings = useCallback(() => {
    setPref(BREADTH_WIDGET_SETTINGS_KEY, JSON.stringify(breadthDefaultsForTheme(placedTheme)))
  }, [setPref, placedTheme])
  const bwStyle = useMemo(() => (card ? undefined : breadthWidgetStyleVars(bwSettings)), [bwSettings, card])
  const bwMenuVars = useMemo(() => {
    const canvas = bwSettings.bgMode === 'gradient' ? (bwSettings.bgGradient?.top || bwSettings.bg) : bwSettings.bg
    return menuThemeVars(canvas) || {}
  }, [bwSettings])

  // ── Per-widget hidden readings (persist via workspace opts; default = all shown) ──
  const hidden = useMemo(() => new Set(Array.isArray(opts?.hiddenMetrics) ? opts.hiddenMetrics : []), [opts])
  const visibleKeys = useMemo(() => ALL_METRICS.filter(m => !hidden.has(m.key)).map(m => m.key), [hidden])
  const removeMetric = useCallback((key) => {
    if (hidden.has(key)) return
    onOptsChange?.({ ...(opts || {}), hiddenMetrics: [...hidden, key] })
  }, [opts, onOptsChange, hidden])
  const toggleMetric = useCallback((key) => {
    const next = new Set(hidden)
    if (next.has(key)) next.delete(key); else next.add(key)
    onOptsChange?.({ ...(opts || {}), hiddenMetrics: [...next] })
  }, [opts, onOptsChange, hidden])

  // ── Data: stored history + LIVE intraday row on top (real-time, like /breadth) ──
  const { data, mutate, isValidating } = useMobileSWR(frozen ? null : '/api/breadth-monitor?days=90', fetcher, {
    refreshInterval: 300_000, dedupingInterval: 60_000, revalidateOnFocus: false,
  })
  const rows = useMemo(() => data?.rows ?? [], [data])
  const liveBreadth = useLiveBreadth({ enabled: !frozen })
  // Live intraday row on top of stored history; forward-fill the sparse weekly
  // sentiment keys (AAII/NAAIM) from recent rows so those tiles aren't "—".
  // (captures/breadthCapture.js: the same rule the Notebook's /breadth insert freezes.)
  const currentRow = useMemo(
    () => (frozen?.row ? frozen.row : breadthCurrentRow(rows, liveBreadth.row)),
    [frozen, liveBreadth.row, rows],
  )

  // Per-reading trend series for the sparkline tile styles: today's INTRADAY path
  // for the 7 live-sampled readings (real-time), else the last ~month of daily
  // values (newest = the live row, so the endpoint tracks live). oldest-first.
  const seriesFor = useCallback((key) => {
    if (frozen) return Array.isArray(frozen.series?.[key]) ? frozen.series[key] : []
    return breadthSeries(key, rows, liveBreadth, currentRow)
  }, [frozen, liveBreadth, rows, currentRow])

  // When we last pulled the data (client-side), so the footer always shows a TIME
  // like the Scanner widget — not just a date once the live row is superseded.
  // Stamped when the fetched `data` object changes (render-time ref, not an
  // effect → no setState-in-effect, and no one-render lag).
  const stampRef = useRef({ data: null, at: null })
  if (data && data !== stampRef.current.data) stampRef.current = { data, at: Date.now() }
  const fetchedAt = stampRef.current.at
  const [refreshing, setRefreshing] = useState(false)
  const [journalMsg, setJournalMsg] = useJournalToast()
  // Wave 1 (P1-1): the destination+comment picker state; {anchor, capture}.
  const [captureMenu, setCaptureMenu] = useState(null)
  const refreshAll = useCallback(async () => {
    setRefreshing(true)
    try { await Promise.all([mutate(), globalMutate(LIVE_URL)]) } finally { setRefreshing(false) }
  }, [mutate])
  const spinning = refreshing || isValidating

  // "Last updated" always carries a time: the live intraday clock while a live row
  // stands, else the last fetch time. ET, "h:mm AM/PM".
  const updated = frozen
    ? (frozen.updated || currentRow?.date || null)
    : breadthUpdated(liveBreadth, fetchedAt, currentRow)

  const drill = useCallback(() => navigate('/breadth'), [navigate])

  // Freeze exactly what the widget shows right now — shared by the one-click default send, the Wave 1 destination-picker
  // and the Agent, so every path captures the identical payload.
  const doorCapture = () => {
    const series = {}
    for (const k of visibleKeys) series[k] = seriesFor(k)
    return buildBreadthCapture({ row: currentRow, series, updated },
      { hiddenMetrics: opts?.hiddenMetrics, settings: bwSettings })
  }
  useWidgetDoor(() => ({
    options: () => ({ reading: ALL_METRICS.map(m => ({ value: m.key, label: m.label || m.key })) }),
    capture: () => (journalDoor && !readOnly && currentRow ? { kind: 'breadth', capture: doorCapture(), label: 'Breadth' } : null),
  }))

  const lightCanvas = useMemo(() => isLightCanvas(bwSettings), [bwSettings])
  const custom = useMemo(() => customBreadthColors(bwSettings, lightCanvas), [bwSettings, lightCanvas])
  const cellColors = card ? CARD_CELLS : custom ? custom.cellColors : (lightCanvas ? LIGHT_TIER_CELL_COLORS : TIER_CELL_COLORS)
  const tipColors = card ? NO_TIPS : custom ? custom.tipColors : (lightCanvas ? LIGHT_TIER_TIP_COLORS : TIER_TIP_COLORS)
  const readingInk = card ? 'var(--set-bright)' : bwSettings.valueColor || null

  // ── View: Heatmap (default) ⇄ Ratio Bars (persist via workspace opts; a local
  // fallback keeps the toggle live in frozen/journal embeds with no onOptsChange) ──
  const [localView, setLocalView] = useState(null)
  // a change that arrives through opts (the layout, Undo, the Agent) wins over the last click here
  useEffect(() => { setLocalView(null) }, [opts?.view])
  const ownTiles = bwSettings.tileStyle || 'values'
  // A Journal card keeps the choice of a trend line on the tiles with the card ('trend'), not in the Charts settings.
  const asked = localView ?? opts?.view
  const view = asked === 'ratio' ? 'ratio' : 'heatmap'
  const trend = card && asked !== 'heatmap' && (asked === 'trend' || ownTiles !== 'values')
  const tileStyle = !card ? ownTiles : trend ? (ownTiles === 'values' ? 'spark' : ownTiles) : 'values'
  const setView = useCallback((v) => {
    setLocalView(v)
    onOptsChange?.({ ...(opts || {}), view: v })
  }, [opts, onOptsChange])

  // Ratio-bar hues: the custom up/down override wins, else the UCT green/red —
  // the same family as the heatmap tiles + the app's up/down values (medium,
  // flat; NOT the neon bright and NOT the dark tile fill).
  const ratioUp = card ? 'var(--gain)' : custom ? custom.viewPalette.tier.g3 : (lightCanvas ? '#15833f' : '#1c9b54')
  const ratioDn = card ? 'var(--loss)' : custom ? custom.viewPalette.tier.r3 : (lightCanvas ? '#c0392f' : '#bf3b34')
  // Brighter text for the % + counts (the heatmap idiom: medium fill, bright value)
  // so the labels stay legible on the widget canvas instead of reading dull.
  const ratioUpText = card ? 'var(--set-up)' : custom ? custom.viewPalette.tier.g3 : (lightCanvas ? '#15803d' : '#3ad684')
  const ratioDnText = card ? 'var(--set-down)' : custom ? custom.viewPalette.tier.r3 : (lightCanvas ? '#c0392f' : '#f57368')

  // The row the Ratio-Bars view reads: REAL-TIME only during the regular session;
  // otherwise the frozen last-close internals (held until the next 9:30 open).
  // NH/NL + Up/Down-4% live in the daily row too, so they fall back to currentRow
  // when no intraday freeze exists yet.
  const ratioRow = useMemo(() => {
    if (liveBreadth.marketOpen && liveBreadth.row) return liveBreadth.row
    const frozen = liveBreadth.frozen
    return (frozen && Object.keys(frozen).length) ? { ...currentRow, ...frozen } : currentRow
  }, [liveBreadth.marketOpen, liveBreadth.row, liveBreadth.frozen, currentRow])

  // On a Journal card the choices stand in the card's own "…" menu (lib/cardMenu.js), and nothing is drawn for them here.
  const cardItems = useMemo(() => (!card ? null : [
    { label: 'Heatmap', on: view === 'heatmap' && !trend, run: () => setView('heatmap') },
    { label: 'Heatmap with trend lines', on: view === 'heatmap' && trend, run: () => setView('trend') },
    { label: 'Ratio bars', on: view === 'ratio', run: () => setView('ratio') },
    ...(view === 'heatmap' ? [{ label: 'Choose readings', icon: 'columns', line: true, run: el => setChoosing(el) }] : []),
  ]), [card, view, trend, setView])
  useCardMenu(cardItems)
  useEffect(() => { if (card) fetchList() }, [card])

  return (
    <div ref={rootRef} className={`${styles.root}${card ? ' ' + styles.onCard : ''}`} style={bwStyle}>
      {settingsOpen && !card && (
        <BreadthSettingsPanel
          settings={bwSettings} onChange={patchSettings} onReset={resetSettings}
          onClose={() => setSettingsOpen(false)} gearEl={settingsBtnRef.current}
          hostEl={rootRef.current} themeVars={bwMenuVars}
        />
      )}

      {/* Single top row (no "Breadth Monitor" title): the Heatmap/Ratio Bars view
          tabs (flat, like the Watchlist/Scanner pickers) + the journal/add/⚙ buttons
          on the right. */}
      {!card && <div className={styles.tabBar} data-chrome="subrow">
        {currentRow && (
          <>
            <button
              type="button"
              className={`${styles.pill}${view === 'heatmap' ? ' ' + styles.pillOn : ''}`}
              onClick={() => setView('heatmap')} aria-pressed={view === 'heatmap'}
            >Heatmap</button>
            <button
              type="button"
              className={`${styles.pill}${view === 'ratio' ? ' ' + styles.pillOn : ''}`}
              onClick={() => setView('ratio')} aria-pressed={view === 'ratio'}
            >Ratio bars</button>
          </>
        )}
        <span className={styles.tabSpacer} />
        {/* Send to Journal: freeze the shown heat-map into the note (payload capture,
            owner decision). A mid-session capture preserves the live intraday row the
            4:15 collector discards. */}
        {journalDoor && !readOnly && currentRow && (() => {
          return (
            <>
              <button
                type="button" className={styles.iconBtn}
                onClick={async () => {
                  setJournalMsg('sending…')
                  setJournalMsg(await sendCaptureToJournal('breadth', doorCapture(), { label: 'Breadth' }))
                }}
                title="Send this snapshot to Journal" aria-label="Send this snapshot to Journal"
              ><UIcon name="journal" size={13} /></button>
              <button
                type="button" className={styles.iconBtn}
                onClick={(e) => setCaptureMenu({
                  anchor: { x: e.clientX, y: e.clientY }, capture: doorCapture(),
                })}
                title="Send to Journal — choose where" aria-label="Send to Journal — choose where"
              ><UIcon name="chevronDown" size={13} /></button>
            </>
          )
        })()}
        <JournalToast msg={journalMsg} />
        {captureMenu && (
          <CaptureMenu
            open
            onClose={() => setCaptureMenu(null)}
            anchor={captureMenu.anchor}
            widgetId="breadth"
            capture={captureMenu.capture}
            label="Breadth"
            onSent={setJournalMsg}
          />
        )}
        {!readOnly && (
        <button
          type="button"
          className={`${styles.iconBtn}${choosing ? ' ' + styles.iconBtnActive : ''}`} aria-haspopup="menu" aria-expanded={Boolean(choosing)}
          onPointerEnter={fetchList} onFocus={fetchList}
          onClick={(e) => { const el = e.currentTarget; setChoosing(o => (o ? null : el)) }} title="Add / remove readings" aria-label="Add or remove readings"
        ><UIcon name="plus" size={14} /></button>
        )}
        {!readOnly && (
        <UctCtrlPortal><button
          ref={settingsBtnRef} type="button"
          className={`${styles.iconBtn}${settingsOpen ? ' ' + styles.iconBtnActive : ''}`}
          data-guide="widget.settings" onClick={() => setSettingsOpen(o => !o)} title="Breadth widget settings" aria-label="Breadth widget settings"
        ><UIcon name="gear" size={13} /></button></UctCtrlPortal>
        )}
      </div>}
      {choosing && (
        <Suspense fallback={null}>
          <TickListMenu title="Readings" groups={READING_GROUPS} hidden={hidden} onToggle={toggleMetric} onClose={closeChoosing}
            opener={choosing} toggler={card ? null : choosing} hostEl={rootRef.current} themeVars={bwMenuVars} />
        </Suspense>
      )}

      {!currentRow && (
        <div className={styles.hint}>{data || liveBreadth.meta ? 'No breadth data yet.' : 'Loading breadth…'}</div>
      )}

      {currentRow && (
        <div className={styles.viewArea}>
          {view === 'ratio'
            ? <RatioBarsView
                ratioRow={ratioRow} upColor={ratioUp} dnColor={ratioDn}
                upText={ratioUpText} dnText={ratioDnText}
                textColor={card ? null : bwSettings.valueColor || null}
              />
            : visibleKeys.length === 0
              ? <div className={styles.hint}>{card ? 'No readings are chosen. Pick some under “Choose readings” in this card\'s menu.' : 'All readings hidden. Add some with ＋.'}</div>
              : <HeatmapView
                  currentRow={currentRow} visibleKeys={visibleKeys}
                  tileStyle={tileStyle} seriesFor={seriesFor}
                  onDrill={readOnly ? null : drill} onRemove={readOnly || card ? null : removeMetric}
                  cellColors={cellColors} tipColors={tipColors} textColor={readingInk}
                />}
        </div>
      )}

      {/* Footer: last-updated + refresh (mirrors the Scanner widget). A Journal card with nothing on it has none. */}
      {(!card || currentRow) && <div className={styles.footer} data-chrome="footer">
        <span className={styles.footerUpdated}>{updated ? `Updated ${updated}` : 'Live'}</span>
        {!card && <FooterShotButton />}
        {!readOnly && !card && (
        <button type="button" className={styles.footerRefresh} onClick={refreshAll} title="Refresh" aria-label="Refresh">
          <UIcon name="refresh" size={12} gold={false} className={spinning ? styles.footerRefreshSpin : undefined} />
        </button>
        )}
      </div>}
    </div>
  )
}
