/**
 * Data Charts V2 — the shell (V2-1), the stacked panels (V2-2) and honest coverage with
 * long history (V2-3), dressed as a product.
 *
 * ⚰️ UNTIL 2026-09-19 THIS FILE HAD NO PRESENTATION LAYER AT ALL — not one className, no
 * stylesheet, an `<h2>Data Charts V2</h2>` heading — and it was flipped to every member in
 * that state (D-055). The flip was verified by health checks, `/series` latency and
 * test-ids present in the DOM; nobody looked at the page. The owner found it. The design
 * it was supposed to implement (`docs/breadth/02-design.md`) had been written in Phase 2
 * and never built. ⛔ A member-facing flip of this surface needs a SCREENSHOT a human
 * would accept, next to the surface it replaces — ids and 200s prove plumbing only.
 *
 * ⛔ THE HONEST STATES COME FIRST AND ARE NOT OPTIONAL. Everything above the chart —
 * refused range, dropped keys, not-held keys, reconstructed sessions — is a claim about
 * what the reader is looking at. A chart drawn without them is more confident than the
 * data, which is the defect the whole C-lane and A-10 exist to fix.
 *
 * ⛔ V2-2 AND V2-3 ARE READ SEPARATELY. They are independent increments that the owner
 * flips and reverts separately, so this component asks for each one on its own and never
 * treats "V2 is on" as a single fact.
 *
 * ⭐ CHARTS EXPANSION (owner 2026-12-01):
 *   · The card fills the tab — full width and the viewport height under the toolbar.
 *   · LOADED vs VISIBLE window (`viewWindow.js`): the request only ever widens; a range tab
 *     eases the zoom to its window (~350 ms, none under prefers-reduced-motion) instead of
 *     refetching and snapping, and the tabs light up only while the view still matches.
 *   · Pan is ECharts-only: no React render per zoom/hover event. Pointer-speed state lives
 *     in two tiny stores (`chartStore.js`) that only the readouts subscribe to.
 *   · The price pane is the reader's pick (S&P 500, Nasdaq 100, Russell 2000, equal-weight
 *     S&P, or none), with log scale and 50/200-day averages.
 *   · Studies over every series: moving average, percentile / σ band, "show as" percentile
 *     rank or z-score (one shared axis = compare mode), drawdown shading, a measure tool,
 *     a stats rail for the window in view, saved views, PNG / CSV export.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { modalLayerOpen } from '../../../lib/topLayer'
import ReactECharts from 'echarts-for-react'
import UIcon from '../../../components/ui/UIcon'
import usePreferences, { parsePref } from '../../../hooks/usePreferences'
import { useLiveBreadth } from '../../../hooks/useLiveBreadth'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import useBreadthSeries, { MAX_KEYS } from './useBreadthSeries'
import { useDcFlags, DC_FLAG_KEYS } from './flag'
import BetaMark from '../../../components/featureStatus/BetaMark'
import { buildOption, eventsSeries, DEFAULT_CHROME, LIGHT_CHROME, LOG_UNITS, lineStyleOf } from './chartOption'
import LineStyleEditor from './LineStyleEditor'
import PaneHandles from './PaneHandles'
import { validShares } from './panels'
import { panelsFor, layoutPanels, typicalSize } from './panels'
import { useInRouterContext } from 'react-router-dom'
import StudyPanel from '../studies/StudyPanel'
import StudyUrlBridge from '../studies/StudyUrlBridge'
import { todayET, shiftISO } from '../sessionDates'
import { defaultSelectionFor } from './defaults'
import { coverageModel } from './coverage'
import { shouldSample } from './lttb'
import { assignColours } from './stickyColours'
import {
  shortOf, unitOf, CHART_GROUPS, LABEL_MAP, CHART_PRESETS, PRESET_GROUP_ORDER,
  matchPreset, resolveLines,
} from '../chartMetrics'
import { useThemeInk, SIZE_INK, withAlpha, ensureContrast, isLightSurface } from '../../../lib/theme'
import { ftdMarkers } from '../ftdMarkers'
import { describeLoadError } from '../chartLoadError'
import styles from './BreadthChartsV2.module.css'
import labStyles from './LabRail.module.css'
import LabRail from './LabRail'
import SignalInspector from './SignalInspector'
import StudyRail from './StudyRail'
import { releaseVelocity, inertiaStep, wheelTarget, easeZoom } from './panInertia'
import { QUESTIONS, VIEW_LEADS, questionFor } from './questions'
import {
  SIGNALS, SIGNAL_BY_KEY, SIGNAL_FIELDS, SIGNAL_PRICE_KEY, FOCUS_PAD, signalRows, scanSignals, eventMarks,
} from './signalMarkers'
import Input from '../../../components/ui/Input'
import { TabBody, Toolbar, Card, sig } from '../signature/sigKit'
import { fmtDay, fmtAxis } from '../signature/sigFormat'
import { tickBoundary } from '../chartTicks'
import { STUDIES, STUDY_MAX_SESSIONS, SESSIONS_PER_YEAR } from '../studies/studies'
import { ChartChooser, SeriesMenu, Popover, ToggleRow, RangeTabs, MenuRow } from './ChartsToolbar'
import { ChartLegend, RangeReadout, LiveRangeTabs, StatsRail, MeasureCard, WindowTable } from './ChartReadouts'
import { createStore } from './chartStore'
import {
  rangeTarget, minDate, indexWindow, toPercent, fromPercent, interpolateWindow,
  zoomDuration, tickSpanFor, daysBetween, historyBehind, extendFloor,
} from './viewWindow'
import { TRANSFORMS, transformValues, drawdownEpisodes } from './seriesMath'
import {
  PRICE_CHOICES, PRICE_NONE, DEFAULT_PRICE_KEY, isPriceKey, priceLabelOf, resolvePriceKey, liftPriceKey,
} from './priceChoices'
import { readViews, saveView, deleteView } from './savedViews'

/** Shared with V1 on purpose: a member's saved selection opens as the same view. */
const PREF_KEY = 'breadth_charts_state'
const DEFAULT_RANGE = '90d'

/**
 * The range control (02-design §3). `id` is the test/persistence handle and never
 * changes; `label` is what a member reads.
 *
 * ⭐ `Max` is 2008-01-02 — the documented start of stored history (`01-audit.md`'s A-11).
 * ⛔ Past one year is V2-3's long history, so those choices appear only under v23.
 */
const MAX_HISTORY_FROM = '2008-01-02'
const VIX_KEYS = ['vix']
const RANGES = [
  { id: '90d', label: '90D', days: 90 },
  { id: '6m', label: '6M', days: 182 },
  { id: '1y', label: '1Y', days: 365 },
  { id: '2y', label: '2Y', days: 730, long: true },
  { id: '5y', label: '5Y', days: 1825, long: true },
  { id: 'Max', label: 'Max', days: null, long: true },
]
const RANGE_BY_ID = Object.fromEntries(RANGES.map(r => [r.id, r]))
// The study panel's library: every group, minus the index closes — the Index menu owns those (one place, not two).
const RAIL_GROUPS = CHART_GROUPS
  .map(g => ({ ...g, metrics: g.metrics.filter(m => !isPriceKey(m.key)) }))
  .filter(g => g.metrics.length)

// (⚰️ SPLIT_SPAN_DAYS, the long-range auto split, retired 2026-12-01: one chart on every range, "Separate" on demand)

/** The default price pane under the chart (the reader can pick another, or none). */
export const PRICE_PANE_KEY = DEFAULT_PRICE_KEY

const MA_CHOICES = [10, 20, 50, 200]
const PRICE_MA_CHOICES = [50, 200]
const HOVER_CHOICES = [1, 5, 20]
const LAYOUTS = ['auto', 'grouped', 'split']
const BAND_CHOICES = ['pctile', 'sigma']
/** Throttle for the readouts while the reader drags (the chart itself is never throttled). */
const PUBLISH_MS = 90

const DAY_MS = 24 * 60 * 60 * 1000
/** Calendar days between two ISO dates, inclusive; null for anything unparseable. */
function calendarSpan(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.floor((b - a) / DAY_MS) + 1
}

const EMPTY_SET = new Set()
const EMPTY_UNITS = []
const EMPTY_SIZES = Object.freeze({})

/** Saved line looks, only the well-formed ones: { key: lineStyleOf() }. */
function readLineStyles(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_SIZES
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    const st = typeof k === 'string' && k.length < 80 ? lineStyleOf(v) : null
    if (st) out[k] = st
  }
  return out
}

/** Saved pane sizes, only the well-formed ones: { signature: [share, …] }. */
function readPaneSizes(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_SIZES
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length < 80 && validShares(v, Array.isArray(v) ? v.length : 0)) out[k] = v
  }
  return out
}
const NO_KEYS = Object.freeze([])
/** Past this many calendar days a range is "long": smoothed lines, no window-change in the legend. */
const LONG_RANGE_DAYS = 800
const AUTO_SMOOTH_SESSIONS = 20
const finiteOrNull = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const reducedMotion = () => typeof window !== 'undefined'
  && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)

/**
 * Canvas cannot read `var(--…)`, so the chart's chrome is the app's tokens RESOLVED,
 * re-resolved whenever the member's theme changes. With no stylesheet (jsdom) every token
 * is unset and the chrome falls back to the dark / light constants by `data-theme`.
 */
const CHROME_SPEC = {
  muted: ['--text-muted', null], text: ['--text', null], heading: ['--text-heading', null],
  elevated: ['--bg-elevated', null], borderAccent: ['--border-accent', null],
  info: ['--info', null], surface: ['--bg-surface', null],
  ...SIZE_INK,
}
// UCT Signature (2026-11-30): on the dark ground the canvas takes sigFormat's grey chrome
// (DEFAULT_CHROME); a light theme still derives its chrome from the theme. Type floor 11px.
// eslint-disable-next-line react-refresh/only-export-components -- the Lab reads the same theme chrome
export function useChartChrome() {
  const t = useThemeInk(CHROME_SPEC)
  return useMemo(() => {
    const light = (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light')
      || Boolean(t.surface && isLightSurface(t.surface))
    const sizes = { xs: Math.max(11, t.xs || 0), sm: Math.max(11, t.sm || 0), base: Math.max(12, t.base || 0) }
    const surface = t.surface || (light ? '#f4f5f6' : '#1a1b1f')
    const readable = c => ensureContrast(c, surface)
    // (2026-12-02) the dark themes' own surfaces for the date pill and the labels' plates (Slate is not graphite)
    if (!light) {
      return {
        ...DEFAULT_CHROME, ...sizes, surface, ftd: readable(DEFAULT_CHROME.ftd),
        ...(t.elevated ? { tooltipBg: withAlpha(t.elevated, 0.97) } : {}),
        ...(t.borderAccent ? { tooltipBorder: t.borderAccent } : {}),
      }
    }
    if (!t.text) return { ...LIGHT_CHROME, ...sizes, surface }
    return {
      ...LIGHT_CHROME,
      axis: t.muted, grid: withAlpha(t.text, 0.1), label: t.text, heading: t.heading || t.text,
      tooltipBg: withAlpha(t.elevated || surface, 0.97), tooltipBorder: t.borderAccent || withAlpha(t.text, 0.2),
      accent: t.muted, price: withAlpha(t.text, 0.7), info: t.info || LIGHT_CHROME.info, ftd: readable(DEFAULT_CHROME.ftd),
      ...sizes, surface,
    }
  }, [t])
}

/** The chart box's measured height — margins are derived from it in pixels. */
function useHeight(ref) {
  const [h, setH] = useState(null)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(entries => {
      const next = Math.round(entries[0]?.contentRect?.height ?? 0)
      if (next > 0) setH(prev => (prev === next ? prev : next))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return h
}

/** "from Jun 22, 2026 to Sep 18, 2026" — for the empty-range sentence. */
function spanText(first, last) {
  if (!first || !last) return ''
  return `from ${fmtDay(first)} to ${fmtDay(last)}`
}

const SAMPLED_NOTE = 'Some points are combined for readability on this range. Zoom in to see '
  + 'every session; every point drawn is a real reading.'

/** Calendar days the heat ribbon can show (it is capped in sessions — see studies.js). */
const RIBBON_DAYS = Math.floor((STUDY_MAX_SESSIONS.ribbon * 365) / SESSIONS_PER_YEAR)

function download(name, href) {
  const a = document.createElement('a')
  a.href = href
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
}
const csvCell = v => {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export default function BreadthChartsV2({ keys, from, to }) {
  // Eastern, like every other session date in this programme (A-35).
  const today = todayET()
  const { v22, v23 } = useDcFlags()
  const { prefs, setPref } = usePreferences()
  const isPhone = useIsPhone()
  const chrome = useChartChrome()
  const pickerId = useId()

  // ⛔⛔ CONTROLLED VS UNCONTROLLED. A `keys` prop takes over the selection completely and
  // hides the picker; the live, unwrapped mount (`<BreadthChartsV2 />`) is uncontrolled.
  const isControlled = keys !== undefined

  // The saved view, DERIVED from prefs (no copy-into-state effect: prefs resolve after
  // mount, and an effect would paint the default and then swap). Unknown keys are dropped
  // so a renamed metric cannot blank the chart; `/series` answers at most MAX_KEYS.
  const storedRaw = prefs[PREF_KEY]
  const stored = useMemo(() => {
    const saved = parsePref(storedRaw, null)
    if (!saved || typeof saved !== 'object') return null
    const picked = Array.isArray(saved.selected)
      ? saved.selected.filter(k => k in LABEL_MAP).slice(0, MAX_KEYS)
      : []
    // An older saved "Breadth vs Price" carries the S&P as a series: it is the price pane.
    const lifted = saved.priceKey === undefined && saved.price !== false
      ? liftPriceKey(picked)
      : { selected: picked, priceKey: null }
    return {
      raw: saved,
      selected: lifted.selected.length ? lifted.selected : null,
      extremes: Boolean(saved.extremes?.['MA Breadth']),
      ftd: saved.ftd === true,
      range: typeof saved.range === 'string' && RANGE_BY_ID[saved.range] ? saved.range : null,
      priceKey: lifted.priceKey ?? resolvePriceKey(saved),
      // (2026-12-02) log by default — 2008–2016 was a flat line in linear; a member's own toggle (priceLogSet) wins
      priceLog: saved.priceLogSet === true ? saved.priceLog === true : true,
      priceLogSet: saved.priceLogSet === true,
      smooth: saved.smooth !== false,
      // (2026-12-02 Lab) the index carries its 50/200-day by default; a member's own toggle (priceMaSet) wins
      priceMa: saved.priceMaSet === true && Array.isArray(saved.priceMa) ? saved.priceMa.filter(n => PRICE_MA_CHOICES.includes(n)) : [50, 200],
      priceMaSet: saved.priceMaSet === true,
      priceVix: saved.priceVix !== false,
      layout: LAYOUTS.includes(saved.layout) ? saved.layout : 'auto',
      transform: TRANSFORMS[saved.transform] ? saved.transform : 'value',
      ma: MA_CHOICES.includes(saved.ma) ? saved.ma : null,
      bands: BAND_CHOICES.includes(saved.bands) ? saved.bands : null,
      drawdowns: saved.drawdowns === true,
      hoverN: HOVER_CHOICES.includes(saved.hoverN) ? saved.hoverN : 5,
      stats: saved.stats === true,
      views: readViews(saved.views, k => k in LABEL_MAP),
      // Research Lab (owner 2026-12-01): the signals marked on the chart, and whether the library rail is open
      signals: Array.isArray(saved.signals) ? saved.signals.filter(k => k in SIGNAL_BY_KEY) : [],
      rail: saved.rail !== false,
      // (owner 2026-12-08) the breadth panes on a log axis, by unit family
      logUnits: Array.isArray(saved.logUnits) ? saved.logUnits.filter(u => LOG_UNITS.has(u)) : [],
      // (owner 2026-12-08) dragged pane sizes per pane layout
      paneSizes: readPaneSizes(saved.paneSizes),
      // (owner 2026-12-08) each line's own look
      lineStyles: readLineStyles(saved.lineStyles),
    }
  }, [storedRaw])

  // ── Studies (Charts redesign) ───────────────────────────────────────────────
  const inRouter = useInRouterContext()
  const [study, setStudy] = useState(null)

  // ⭐ The reader's display choices, each an override over the saved value (an absent
  // override = what was saved). One object so a saved view can apply them all at once.
  const [ov, setOv] = useState({})
  const setOpt = useCallback((name, value) => setOv(prev => ({ ...prev, [name]: value })), [])
  const opt = (name, fallback) => (name in ov ? ov[name] : (stored?.[name] ?? fallback))

  const priceKeyPicked = opt('priceKey', DEFAULT_PRICE_KEY)
  const priceOn = priceKeyPicked !== PRICE_NONE
  const lastPrice = ov.lastPrice ?? (priceOn ? priceKeyPicked : DEFAULT_PRICE_KEY)
  const priceLog = opt('priceLog', true)
  const logUnits = opt('logUnits', EMPTY_UNITS)
  const paneSizesSaved = opt('paneSizes', EMPTY_SIZES)
  const lineStyles = opt('lineStyles', EMPTY_SIZES)
  const [styleKey, setStyleKey] = useState(null)
  // while a handle is held: the sizes under the pointer (saved on release)
  const [paneDrag, setPaneDrag] = useState(null)
  const paneSizes = useMemo(() => (paneDrag ? { ...paneSizesSaved, ...paneDrag } : paneSizesSaved),
    [paneDrag, paneSizesSaved])
  const priceLogSet = opt('priceLogSet', false)
  // long ranges draw a 20-session average over a faint daily line (Display ▸ Long ranges)
  const smoothLong = opt('smooth', true)
  // ⛔ Arrays from the saved document are re-parsed on every save: keyed by content so a
  // save round-trip never looks like a change (it rebuilt the whole chart).
  const priceMaRaw = opt('priceMa', [50, 200])
  const priceMaSet = opt('priceMaSet', false)
  const priceVix = opt('priceVix', true)
  const priceMaKey = priceMaRaw.join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content on purpose
  const priceMa = useMemo(() => priceMaRaw, [priceMaKey])
  const layout = isControlled ? 'auto' : opt('layout', 'auto')
  const transform = isControlled ? 'value' : opt('transform', 'value')
  const ma = opt('ma', null)
  const bands = opt('bands', null)
  const showDrawdowns = opt('drawdowns', false)
  const hoverN = opt('hoverN', 5)
  const statsWanted = opt('stats', false)
  const statsOn = statsWanted && !isPhone
  const views = opt('views', [])
  // ── Research Lab (owner 2026-12-01, design A): library rail · signals on the chart · inspector ──
  const signalsRaw = opt('signals', [])
  const signalsKey = signalsRaw.join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content on purpose
  const signalPicks = useMemo(() => signalsRaw, [signalsKey])
  const pickedSignals = useMemo(() => new Set(signalPicks), [signalPicks])
  const railWanted = opt('rail', true)
  // ⚰️ The library rail retired 2026-12-02 (owner): the Lab's modes (Find precedents, Regime map) replace it.
  const railOpen = false
  // ⭐ (owner 2026-12-04) the study panel: closed = the chart owns the whole tab; opened from "+ Add study".
  const studyRailWanted = opt('studyRail', false)
  const studyRailOpen = !isControlled && v22 && studyRailWanted && !isPhone
  const [inspect, setInspect] = useState(null)   // { key, date | null } — the signal the inspector shows
  const toggleSignal = key => setOpt('signals', signalPicks.includes(key) ? signalPicks.filter(k => k !== key) : [...signalPicks, key])
  const setPrice = key => setOv(prev => ({ ...prev, priceKey: key, ...(key !== PRICE_NONE ? { lastPrice: key } : {}) }))

  // ⛔ THE DEFAULT DEPENDS ON THE FLAG (D-052).
  const defaultSelection = useMemo(() => defaultSelectionFor({ v22 }), [v22])
  const [pickedOverride, setPickedOverride] = useState(null)
  const baseSelectionRaw = isControlled
    ? keys
    : (pickedOverride ?? stored?.selected ?? defaultSelection)
  const baseSelectionKey = baseSelectionRaw.join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content (see priceMa)
  const baseSelection = useMemo(() => baseSelectionRaw, [baseSelectionKey])

  // ⛔ THE ERA NOTE'S ONE-TAP SWAP (A-11) — a layer OVER `baseSelection`, never folded in.
  const [swap, setSwap] = useState(null) // { from, to } | null
  const selection = useMemo(
    () => (swap ? baseSelection.map(k => (k === swap.from ? swap.to : k)) : baseSelection),
    [baseSelection, swap],
  )

  const [extremesOverride, setExtremesOverride] = useState(null)
  const showExtremes = extremesOverride ?? stored?.extremes ?? false
  // Follow-through days — V1's own toggle and V1's own saved field, default off.
  const [ftdOverride, setFtdOverride] = useState(null)
  const showFtd = ftdOverride ?? stored?.ftd ?? false

  // ⛔ The range is IGNORED whenever a `from` prop is given.
  const [rangeOverride, setRangeOverride] = useState(null)
  const allowedRange = id => Boolean(RANGE_BY_ID[id]) && (v23 || !RANGE_BY_ID[id].long)
  const rangeId = rangeOverride === 'custom'
    ? 'custom'
    : [rangeOverride, stored?.range, DEFAULT_RANGE].find(id => id && allowedRange(id)) ?? DEFAULT_RANGE
  const range = RANGE_BY_ID[rangeId]
  const [customFrom, setCustomFrom] = useState(() => shiftISO(today, -90))
  const [customTo, setCustomTo] = useState(today)

  // ⭐ THE TARGET (what the range asks to SEE) and the LOADED window (what was fetched).
  // The loaded window only ever widens, so going back to a shorter range is a zoom on
  // data already here, not a refetch and a snap.
  const targetFrom = from ?? (rangeId === 'custom' ? customFrom : rangeTarget(range, today, MAX_HISTORY_FROM).from)
  const targetTo = to ?? (rangeId === 'custom' ? customTo : today)
  const [loadFloor, setLoadFloor] = useState(null)
  // ⭐ (owner 2026-12-04: "drag it left and right anywhere") HISTORY BEHIND THE VIEW. A range used to load exactly its
  // own window, so the view WAS the whole history and a drag had nowhere to go. The live mount loads one more span
  // (at least a year) behind it, and `extendHistory` fetches further as a drag nears the oldest loaded session.
  const leadFrom = from === undefined && !isControlled && rangeId !== 'custom' ? historyBehind(targetFrom, today, MAX_HISTORY_FROM) : targetFrom
  const loadFrom = from ?? minDate(loadFloor, leadFrom)
  // ⛔ The history behind the view only ever WIDENS too: pin it, or a shorter range would drop it and refetch narrower.
  useLayoutEffect(() => {
    if (from === undefined && leadFrom && (loadFloor === null || leadFrom < loadFloor)) setLoadFloor(leadFrom)
  }, [from, leadFrom, loadFloor])
  const loadTo = to ?? today

  // Persist what the MEMBER changed — a page load never writes its own restored state back.
  const saveTimer = useRef(null)
  const touched = pickedOverride !== null || extremesOverride !== null || rangeOverride !== null
    || ftdOverride !== null || Object.keys(ov).length > 0
  useEffect(() => {
    if (isControlled || !touched) return undefined
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      const raw = stored?.raw ?? {}
      setPref(PREF_KEY, {
        ...raw,
        selected: baseSelection,
        extremes: { ...(raw.extremes ?? {}), 'MA Breadth': showExtremes },
        ftd: showFtd,
        range: rangeId === 'custom' ? (raw.range ?? DEFAULT_RANGE) : rangeId,
        // `price` stays for V1 and older readers; `priceKey` is which index.
        price: priceOn,
        priceKey: priceKeyPicked,
        priceLog, priceMa, layout, transform, ma, bands,
        drawdowns: showDrawdowns, hoverN, stats: statsWanted, views,
        signals: signalPicks, rail: railWanted, priceLogSet, smooth: smoothLong, priceMaSet, priceVix,
        studyRail: studyRailWanted, logUnits, paneSizes: paneSizesSaved, lineStyles,
      })
    }, 600)
    return () => clearTimeout(saveTimer.current)
  }, [isControlled, touched, baseSelection, showExtremes, showFtd, rangeId, stored, setPref,
      priceOn, priceKeyPicked, priceLog, priceMa, layout, transform, ma, bands, showDrawdowns, hoverN,
      statsWanted, views, signalPicks, railWanted, priceLogSet, smoothLong, priceMaSet, priceVix, studyRailWanted, logUnits, paneSizesSaved, lineStyles])

  // ⛔ PANELS ARE DERIVED FROM `selection` — WHAT THE MEMBER PICKED — NEVER FROM THE REQUEST.
  const panels = useMemo(() => panelsFor(selection), [selection])

  // ⛔⛔ A-11 ERA NOTE WIRING — `universe_count` rides in the REQUEST only, and only when
  // there is room under MAX_KEYS (never displacing a member's pick).
  const hasCountPanel = panels.some(p => p.unit === 'count')
  // ⭐ The price pane rides in the request the same way.
  const priceKey = priceOn ? priceKeyPicked : null
  const wantPrice = v22 && priceOn && !isControlled && !selection.includes(priceKey)
  const withPrice = wantPrice && selection.length < MAX_KEYS ? [...selection, priceKey] : selection
  const requestedKeys = (v23 && hasCountPanel && withPrice.length < MAX_KEYS
                          && !selection.includes('universe_count'))
    ? [...withPrice, 'universe_count']
    : withPrice
  // ⭐ (2026-12-04) REMOVING A SERIES NEVER REFETCHES. The live mount keeps asking for the set it already holds while
  // the new selection is a subset of it over the same window — the chart just stops drawing the one taken off.
  const heldRef = useRef({ win: '', keys: [] })
  const winKey = `${loadFrom}|${loadTo}`
  const fetchKeys = !isControlled && heldRef.current.win === winKey
    && requestedKeys.every(k => heldRef.current.keys.includes(k))
    ? heldRef.current.keys
    : requestedKeys
  const s = useBreadthSeries(fetchKeys, loadFrom, loadTo, { keepPrevious: !isControlled })
  if (!isControlled && s.series && !s.isLoading && !s.stale) heldRef.current = { win: winKey, keys: fetchKeys }
  const missingAsked = s.missing.filter(k => requestedKeys.includes(k))
  // ⭐ RESEARCH LAB · the detectors' own fields over the SAME window, fetched only while the rail, a marked signal or
  // the inspector needs them (two requests: the server takes 8 keys at a time).
  const signalsWanted = !isControlled && v22 && (railOpen || studyRailOpen || signalPicks.length > 0 || inspect !== null)
  const sigFields = useBreadthSeries(signalsWanted ? SIGNAL_FIELDS : NO_KEYS, loadFrom, loadTo, { keepPrevious: true, role: 'signals' })
  const sigPrice = useBreadthSeries(signalsWanted ? [SIGNAL_PRICE_KEY] : NO_KEYS, loadFrom, loadTo, { keepPrevious: true, role: 'signals' })
  // the rail's view cards: each view's lead series over the last year, one request, only while the rail is open
  const thumbFrom = useMemo(() => shiftISO(today, -366), [today])
  // (2026-12-02 Lab) the VIX shaded under the index: its own read, so the chart's own request is unchanged
  const vixRead = useBreadthSeries(priceVix && priceOn ? VIX_KEYS : NO_KEYS, loadFrom, loadTo, { keepPrevious: true, role: 'vix' })
  const thumbData = useBreadthSeries(railOpen ? VIEW_LEADS : NO_KEYS, thumbFrom, today, { keepPrevious: true, role: 'thumbs' })
  const sigScan = useMemo(() => {
    if (!signalsWanted || !sigFields.series || !sigFields.dates?.length) return null
    const byDate = new Map((sigPrice.dates ?? []).map((d, i) => [d, sigPrice.series?.[SIGNAL_PRICE_KEY]?.[i] ?? null]))
    const price = sigFields.dates.map(d => byDate.get(d) ?? null)
    return scanSignals(signalRows({ dates: sigFields.dates, series: sigFields.series, ftd: sigFields.ftd ?? s.ftd, price }))
  }, [signalsWanted, sigFields.series, sigFields.dates, sigFields.ftd, sigPrice.series, sigPrice.dates, s.ftd])

  // ⭐ While a WIDER window (or a new series) loads, the chart keeps drawing what it has —
  // a blank card between two ranges is what made a range change feel like a reload.
  const data = s.series ? s : null
  const refreshing = Boolean(s.stale)

  // The provisional intraday row extends every line to NOW — appended, never substituted.
  const liveEnabled = !isControlled && from === undefined && to === undefined
  const live = useLiveBreadth({ enabled: liveEnabled })
  const liveRow = liveEnabled ? live.row : null
  // the cards read the same "now" as the chart: today's live reading appended after the last stored session
  const thumbs = useMemo(() => {
    const ser = thumbData.series
    if (!ser) return null
    const last = thumbData.dates?.[thumbData.dates.length - 1]
    if (!liveRow?.date || !last || liveRow.date <= last) return ser
    return Object.fromEntries(Object.entries(ser).map(([k, v]) => [k, [...v, finiteOrNull(liveRow[k])]]))
  }, [thumbData.series, thumbData.dates, liveRow])
  const dataDates = data?.dates
  const dataSeries = data?.series
  const merged = useMemo(() => {
    const base = { dates: dataDates ?? [], series: dataSeries ?? null, liveIndex: -1 }
    if (!dataSeries || !dataDates?.length || !liveRow?.date) return base
    const last = dataDates[dataDates.length - 1]
    if (liveRow.date <= last || liveRow.date > loadTo) return base
    const dates = [...dataDates, liveRow.date]
    const series = Object.fromEntries(
      Object.entries(dataSeries).map(([k, v]) => [k, [...v, finiteOrNull(liveRow[k])]]),
    )
    return { dates, series, liveIndex: dates.length - 1 }
  }, [dataDates, dataSeries, liveRow, loadTo])

  // "Show as" — percentile rank or z-score puts every series on one shared axis.
  const shown = useMemo(() => {
    if (!merged.series || transform === 'value') return merged.series
    const out = { ...merged.series }
    for (const k of selection) if (out[k]) out[k] = transformValues(out[k], transform)
    return out
  }, [merged.series, selection, transform])

  // Which unit families the reader has asked to see on a log scale (saved with the other choices, owner 2026-12-08).
  const logPanels = useMemo(() => new Set(logUnits), [logUnits])

  // Series the reader hid from the legend, keyed to the selection it was made in.
  const selectionKey = selection.join(',')
  const [hiddenState, setHiddenState] = useState({ key: '', set: EMPTY_SET })
  const hidden = hiddenState.key === selectionKey ? hiddenState.set : EMPTY_SET
  function toggleHidden(key) {
    const next = new Set(hidden)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setHiddenState({ key: selectionKey, set: next })
  }

  // Only whether ANY series is long enough for ECharts to sample, for the honest note.
  const isSampled = v23 && shouldSample(merged.dates?.length)

  // ⛔⛔ V2-3's MODEL IS NULL WHENEVER IT HAS NOTHING HONEST TO SAY.
  const reconstructed = data?.reconstructed
  const coverage = useMemo(() => {
    if (!v23 || !merged.series || !merged.dates?.length) return null
    return coverageModel({
      dates: merged.dates,
      valuesByKey: merged.series,
      keys: selection,
      reconstructed: reconstructed ?? [],
      panels,
    })
  }, [v23, merged.series, merged.dates, selection, reconstructed, panels])

  // Metric-attached reference levels (D-009) — on the readings' own scale only.
  const refLines = useMemo(() => {
    if (!merged.series || transform !== 'value') return []
    const extentOf = unit => {
      const values = selection
        .filter(k => unitOf(k) === unit)
        .flatMap(k => merged.series[k] ?? [])
        .filter(v => typeof v === 'number' && Number.isFinite(v))
      if (!values.length) return null
      let lo = Infinity
      let hi = -Infinity
      for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v }
      return [lo, hi]
    }
    return resolveLines(selection, extentOf)
  }, [selection, merged.series, transform])

  // FTD dates → markers thinned for labelling (V1's `ftdMarkers`, fed the same shape).
  const ftdDates = data?.ftd
  const ftdMarks = useMemo(() => {
    if (!showFtd || !ftdDates?.length || !merged.dates?.length) return []
    const on = new Set(ftdDates)
    const inRange = merged.dates.filter(x => x >= targetFrom && x <= targetTo).length || merged.dates.length
    return ftdMarkers(merged.dates.map(date => ({ date, is_ftd: on.has(date) })), { gap: Math.max(5, Math.round(inRange / 18)) })
  }, [showFtd, ftdDates, merged.dates, targetFrom, targetTo])
  const firstRecorded = useMemo(() => {
    if (!dataDates?.length || !reconstructed?.length) return null
    const recon = new Set(reconstructed)
    const first = dataDates.find(x => !recon.has(x))
    return first && first !== dataDates[0] ? first : null
  }, [dataDates, reconstructed])

  const boxRef = useRef(null)
  const heightPx = useHeight(boxRef)

  // One colour map for the lines AND the legend's swatches, sticky while selected.
  const [colourState, setColourState] = useState(() => ({ key: selectionKey, map: assignColours(selection) }))
  let assigned = colourState.map
  if (colourState.key !== selectionKey) {
    assigned = assignColours(selection, colourState.map)
    setColourState({ key: selectionKey, map: assigned })
  }
  const colours = useMemo(
    () => Object.fromEntries(Object.entries(assigned).map(([k, c]) => [k, ensureContrast(c, chrome.surface)])),
    [assigned, chrome.surface],
  )

  // Layout: Auto splits long ranges into one pane per series; "show as" percentile or
  // z-score puts every series on one shared axis (compare) unless panes were asked for.
  // (owner 2026-12-01) ONE CHART by default — every series of a unit overlaid in one pane, the price pane under
  // it — whatever the range; "Separate" (the toolbar switch) gives each series its own pane. The old 'auto' split
  // long ranges per series on its own, which read as the chart falling apart.
  const split = selection.length > 1 && layout === 'split'
  // (2026-12-02) READABLE LONG RANGES: past ~2 years every daily line is a wall of spikes, so the chart draws each
  // series' 20-session average over a faint daily line — unless the member chose their own average (Overlays).
  const longRange = (calendarSpan(targetFrom, targetTo) ?? 0) > LONG_RANGE_DAYS
  const autoSmooth = smoothLong && longRange && transform === 'value' && ma === null
  const drawMa = autoSmooth ? AUTO_SMOOTH_SESSIONS : ma
  const unitFn = useMemo(() => (transform === 'value' ? undefined : () => 'norm'), [transform])
  // The price pane draws only when its series actually arrived.
  const priceDrawn = wantPrice && Array.isArray(merged.series?.[priceKey]) ? priceKey : null
  const priceLabel = priceDrawn ? priceLabelOf(priceDrawn) : null
  // (2026-12-04) one unit, very different sizes → separate panes (panels.splitByScale); sizes from the LOADED history,
  // so a pan never re-lays the stack. Value view only: percentile / z already share one comparable axis.
  const scaleOf = useMemo(() => {
    if (transform !== 'value' || !merged.series) return null
    const sizes = Object.fromEntries(Object.entries(merged.series).map(([k, v]) => [k, typicalSize(v)]))
    return k => sizes[k] ?? null
  }, [transform, merged.series])
  const drawPanels = useMemo(
    () => layoutPanels(selection, { split, priceKey: priceDrawn, priceLabel, unitFn, scaleOf }),
    [selection, split, priceDrawn, priceLabel, unitFn, scaleOf],
  )

  const drawdowns = useMemo(() => {
    if (!showDrawdowns || !priceDrawn || !merged.series) return null
    return drawdownEpisodes(merged.series[priceDrawn], merged.dates, 0.2)
  }, [showDrawdowns, priceDrawn, merged.series, merged.dates])

  // ── The visible window ──────────────────────────────────────────────────────
  // ⛔ Pointer-speed state is NOT React state here: a pan or a hover writes a ref and a
  // tiny store; only the subscribed readouts re-render (see `chartStore.js`).
  const viewStore = useMemo(() => createStore(null), [])
  const hoverStore = useMemo(() => createStore(null), [])
  const viewRef = useRef(null)          // { from, to, followEnd, dragged } — dates, survives new data
  const datesRef = useRef(merged.dates)
  const panesRef = useRef(1)
  const chartRef = useRef(null)
  const animRef = useRef(0)
  const animatingRef = useRef(false)
  const pendingRef = useRef(null)       // a target waiting on a wider load
  const publishTimer = useRef(null)
  // The axis-label granularity of the visible span; applied as a small merge, never a rebuild.
  const tickSpanRef = useRef(null)
  // The range's target window, for the first paint of new data (a ref so a range click does
  // not rebuild the whole option before the zoom eases).
  const targetRef = useRef({ from: targetFrom, to: targetTo })
  const [measure, setMeasure] = useState(null)
  const [measureMode, setMeasureMode] = useState(false)
  const measureModeRef = useRef(false)
  const panRef = useRef(() => {})        // the chart's drag-to-pan switch, for the registered Shift keys
  const bandRef = useRef(null)
  // a click on a signal's rule opens the inspector at that firing (set in an effect: never written during render)
  const onEventClickRef = useRef(null)

  const baseView = useMemo(() => {
    const d = merged.dates
    if (!d?.length) return null
    return { ...indexWindow(d, targetFrom, targetTo), dates: d, dragged: false }
  }, [merged.dates, targetFrom, targetTo])

  const getChart = () => {
    const inst = chartRef.current?.getEchartsInstance?.()
    return inst && !inst.isDisposed?.() ? inst : null
  }
  /** The window the chart should show on these dates: the reader's, else the target's. */
  const currentWindow = useCallback((d) => {
    const v = viewRef.current
    if (!v) return indexWindow(d, targetRef.current.from, targetRef.current.to)
    return indexWindow(d, v.from, v.followEnd ? null : v.to)
  }, [])

  const publish = useCallback((win, dragged) => {
    const d = datesRef.current
    if (!win || !d?.length) return
    viewStore.set({ start: win.start, end: win.end, dates: d, dragged })
    // ⭐ Tick text follows the VISIBLE span ('Nov 27' at 90 days, '2026' at Max). Changing
    // it is a merge of the bottom axis' label only — a full rebuild here was a ~150 ms
    // hitch at the end of every range ease.
    const bucket = tickSpanFor(daysBetween(d[win.start], d[win.end]))
    if (bucket !== tickSpanRef.current) {
      tickSpanRef.current = bucket
      const chart = getChart()
      const axes = chart?.getModel()?.getComponent('xAxis') ? panesRef.current : 0
      if (chart && axes) {
        const boundary = tickBoundary(d, bucket)
        chart.setOption({
          xAxis: Array.from({ length: axes }, (_x, i) => (i === axes - 1
            ? { axisLabel: { interval: boundary ?? 'auto', formatter: v => fmtAxis(String(v), bucket) } }
            : {})),
        }, { lazyUpdate: true })
      }
    }
  }, [viewStore])

  const remember = (win, dragged) => {
    const d = datesRef.current
    viewRef.current = { from: d[win.start], to: d[win.end], followEnd: win.end === d.length - 1, dragged }
  }
  const setView = useCallback((win, dragged) => {
    const d = datesRef.current
    if (!win || !d?.length) return
    remember(win, dragged)
    publish(win, dragged)
  }, [publish])

  /** Ease the zoom from where it is to `win` (index window) — or jump, for reduced motion. */
  const animateTo = useCallback((win) => {
    const d = datesRef.current
    const chart = getChart()
    if (!win || !d?.length) return
    if (!chart) { setView(win, false); return }
    cancelAnimationFrame(animRef.current)
    const n = d.length
    const startWin = currentWindow(d)
    const a = toPercent(startWin, n)
    const b = toPercent(win, n)
    const dur = zoomDuration(reducedMotion())
    animatingRef.current = true
    // The tabs say the new range at once; the readouts follow when it lands.
    viewStore.set({ ...startWin, dates: d, dragged: false })
    const t0 = performance.now()
    const step = (now) => {
      const t = dur ? Math.min(1, (now - t0) / dur) : 1
      const p = interpolateWindow(a, b, t)
      chart.dispatchAction({ type: 'dataZoom', start: p.start, end: p.end })
      // A rebuild mid-flight resumes from here, never from where the zoom began.
      remember(fromPercent(p, n), false)
      if (t < 1) {
        animRef.current = requestAnimationFrame(step)
      } else {
        animatingRef.current = false
        setView(win, false)
      }
    }
    animRef.current = requestAnimationFrame(step)
  }, [currentWindow, setView, viewStore])

  useEffect(() => () => { cancelAnimationFrame(animRef.current); clearTimeout(publishTimer.current) }, [])
  useEffect(() => { panesRef.current = Math.max(1, drawPanels.length) }, [drawPanels.length])

  useLayoutEffect(() => { targetRef.current = { from: targetFrom, to: targetTo } }, [targetFrom, targetTo])

  // ⛔ (2026-12-01) A SAVED RANGE THAT ARRIVES AFTER THE FIRST PAINT MOVES THE VIEW. Preferences resolve after mount:
  // the first data painted the default window, the saved 5Y then lit its tab, and the zoom stayed on the default's
  // 63 sessions ("5Y · Sep 2 → Dec 1"). Unless the reader has already dragged, the restored range re-targets the
  // view; a window still loading waits for its history like a range click does.
  const appliedRangeRef = useRef(rangeId)
  useLayoutEffect(() => {
    if (appliedRangeRef.current === rangeId) return
    appliedRangeRef.current = rangeId
    if (rangeOverride !== null || rangeId === 'custom') return
    const v = viewRef.current
    if (!v || v.dragged) return
    const d = datesRef.current
    const needsLoad = !d?.length || targetFrom < d[0]
    pendingRef.current = null
    if (needsLoad) { pendingRef.current = { from: targetFrom, to: targetTo }; viewRef.current = { ...v, dragged: false }; return }
    animateTo(indexWindow(d, targetFrom, targetTo))
  }, [rangeId, rangeOverride, targetFrom, targetTo, animateTo])

  // New data (a wider load, a live row, a new series): keep the reader's window; finish a
  // range change that was waiting on history. A layout effect, so the first paint of new
  // data is already at the right window.
  useLayoutEffect(() => {
    const d = merged.dates
    datesRef.current = d
    if (!d?.length) return
    const win = currentWindow(d)
    const first = !viewRef.current
    if (first) remember(win, false)
    publish(win, viewRef.current.dragged)
    const chart = getChart()
    if (first && chart) {
      animatingRef.current = true
      const p = toPercent(win, d.length)
      chart.dispatchAction({ type: 'dataZoom', start: p.start, end: p.end })
      animatingRef.current = false
    }
    const pending = pendingRef.current
    if (pending && !refreshing) {
      pendingRef.current = null
      animateTo(indexWindow(d, pending.from, pending.to))
    }
  }, [merged.dates]) // eslint-disable-line react-hooks/exhaustive-deps -- runs per data change only

  function goTo(target, needsLoad) {
    const d = datesRef.current
    if (needsLoad) {
      pendingRef.current = target
      // The tab lights at once; the zoom runs when the history arrives.
      if (viewRef.current) viewRef.current = { ...viewRef.current, dragged: false }
      if (d?.length) viewStore.set({ ...currentWindow(d), dates: d, dragged: false })
      return
    }
    if (!d?.length) { viewRef.current = null; return }
    animateTo(indexWindow(d, target.from, target.to))
  }

  useEffect(() => { onEventClickRef.current = (key, date) => setInspect({ key, date }) }, [])
  /** Zoom to a firing: FOCUS_PAD sessions either side, inside the loaded history. */
  function focusOn(date) {
    setInspect(i => (i ? { ...i, date } : i))
    const d = datesRef.current
    const at = d?.indexOf(date) ?? -1
    if (at < 0) return
    goTo({ from: d[Math.max(0, at - FOCUS_PAD)], to: d[Math.min(d.length - 1, at + FOCUS_PAD)] }, false)
  }

  function selectRange(id) {
    const r = RANGE_BY_ID[id]
    if (!r) return
    setRangeOverride(id)
    if (from !== undefined) return
    const t = rangeTarget(r, today, MAX_HISTORY_FROM)
    const next = minDate(loadFrom, t.from)
    const needsLoad = next < loadFrom
    if (needsLoad || loadFloor === null) setLoadFloor(next)
    goTo(t, needsLoad)
  }
  function chooseCustom() {
    const d = datesRef.current
    const win = d?.length ? currentWindow(d) : null
    setCustomFrom(win ? d[win.start] : targetFrom)
    setCustomTo(win ? d[win.end] : targetTo)
    if (loadFloor === null) setLoadFloor(loadFrom)
    setRangeOverride('custom')
  }
  function setCustom(which, value) {
    if (!value) return
    const f = which === 'from' ? value : customFrom
    const t = which === 'to' ? value : customTo
    // ⛔ (2026-12-04) a typed From after To (the picker's min/max do not stop typing) used to fall back to the WHOLE
    // history — an 18-year jump. An impossible window is ignored; the view stays where it was.
    if (f > t) return
    if (which === 'from') setCustomFrom(value)
    else setCustomTo(value)
    const next = minDate(loadFrom, f)
    const needsLoad = next < loadFrom
    if (needsLoad || loadFloor === null) setLoadFloor(next)
    goTo({ from: f, to: t }, needsLoad)
  }

  // The chart's own events — bound once per ECharts instance, reading refs only.
  const onChartReady = useCallback((chart) => {
    const zr = chart.getZr()
    // A chart that mounts after its data lands opens at the reader's window.
    const d0 = datesRef.current
    if (d0?.length && viewRef.current) {
      const p0 = toPercent(currentWindow(d0), d0.length)
      animatingRef.current = true
      chart.dispatchAction({ type: 'dataZoom', start: p0.start, end: p0.end })
      animatingRef.current = false
    }
    let pointerDown = false
    let drag = null
    // ⭐ Glide after release (panInertia.js): pointer samples while panning, then a decaying throw.
    let samples = []
    let zoomNow = null
    let glide = 0
    const stopGlide = () => { if (glide) { cancelAnimationFrame(glide); glide = 0 } }
    const readZoom = () => {
      const z = chart.getOption()?.dataZoom?.[0]
      return z && typeof z.start === 'number' && typeof z.end === 'number' ? { start: z.start, end: z.end } : null
    }
    const gridWidth = () => {
      try { return chart.getModel().getComponent('grid', 0).coordinateSystem.getRect().width } catch { return chart.getWidth() * 0.9 }
    }
    const throwFrom = (v) => {
      const z0 = zoomNow ?? readZoom()
      if (!v || !z0 || reducedMotion()) return
      let state = { zoom: z0, v, pxPerPct: gridWidth() / Math.max(1e-6, z0.end - z0.start) }
      let last = performance.now()
      const frame = (now) => {
        const dt = Math.min(48, now - last)
        last = now
        state = { ...state, ...inertiaStep(state, dt) }
        chart.dispatchAction({ type: 'dataZoom', start: state.zoom.start, end: state.zoom.end })
        glide = state.done ? 0 : requestAnimationFrame(frame)
      }
      glide = requestAnimationFrame(frame)
    }
    // ⭐ Smooth wheel zoom (panInertia.wheelTarget / easeZoom): ECharts' stepped wheel zoom is off (chartOption); a
    // notch moves a target and the view eases to it each frame, anchored at the cursor. A sideways swipe pans.
    let wheelGoal = null
    let wheelRaf = 0
    const gridRect = () => {
      try { return chart.getModel().getComponent('grid', 0).coordinateSystem.getRect() } catch { return null }
    }
    const onWheel = (ev) => {
      const rect = gridRect()
      const n = datesRef.current?.length ?? 0
      if (!rect || n < 2) return
      ev.preventDefault()
      stopGlide()
      const cur = zoomNow ?? readZoom()
      if (!cur) return
      const base = wheelGoal ?? cur
      const box = chart.getDom().getBoundingClientRect()
      const anchor = (ev.clientX - box.left - rect.x) / rect.width
      // never closer than ~10 sessions across the plot
      const minSpan = Math.min(100, (10 / Math.max(1, n - 1)) * 100)
      const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY
      const dx = ev.deltaMode === 1 ? ev.deltaX * 16 : (ev.shiftKey && !ev.deltaX ? ev.deltaY : ev.deltaX)
      wheelGoal = wheelTarget(base, {
        deltaY: ev.shiftKey ? 0 : dy, deltaX: dx, anchor, minSpan,
        pxPerPct: rect.width / Math.max(1e-6, base.end - base.start),
      })
      if (reducedMotion()) {
        chart.dispatchAction({ type: 'dataZoom', start: wheelGoal.start, end: wheelGoal.end })
        wheelGoal = null
        return
      }
      if (wheelRaf) return
      let z = cur
      let last = performance.now()
      const frame = (now) => {
        const r = easeZoom(z, wheelGoal, Math.min(48, now - last))
        last = now
        z = r.zoom
        chart.dispatchAction({ type: 'dataZoom', start: z.start, end: z.end })
        if (r.done) { wheelRaf = 0; wheelGoal = null } else wheelRaf = requestAnimationFrame(frame)
      }
      wheelRaf = requestAnimationFrame(frame)
    }
    chart.getDom().addEventListener('wheel', onWheel, { passive: false })
    // Double-click: back to the newest session, same width of history in view.
    zr.on('dblclick', () => {
      stopGlide()
      const d = datesRef.current
      if (!d?.length || measureModeRef.current) return
      const win = currentWindow(d)
      const len = win.end - win.start
      animateToRef.current?.({ start: Math.max(0, d.length - 1 - len), end: d.length - 1 })
    })
    const indexAt = (x, y) => {
      const n = datesRef.current?.length ?? 0
      if (!n) return null
      let inside = false
      for (let i = 0; i < panesRef.current && !inside; i += 1) inside = chart.containPixel({ gridIndex: i }, [x, y])
      if (!inside) return null
      const v = chart.convertFromPixel({ xAxisIndex: 0 }, x)
      return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(n - 1, Math.round(v))) : null
    }
    const drawBand = () => {
      const el = bandRef.current
      if (!el) return
      if (!drag) { el.hidden = true; return }
      const xa = chart.convertToPixel({ xAxisIndex: 0 }, drag.a)
      const xb = chart.convertToPixel({ xAxisIndex: 0 }, drag.b)
      el.hidden = false
      el.style.left = `${Math.min(xa, xb)}px`
      el.style.width = `${Math.max(1, Math.abs(xb - xa))}px`
    }
    chart.on('datazoom', (e) => {
      const b = e?.batch?.[0] ?? e
      if (typeof b?.start === 'number' && typeof b?.end === 'number') zoomNow = { start: b.start, end: b.end }
      if (animatingRef.current) return
      const d = datesRef.current
      if (!d?.length || typeof b?.start !== 'number' || typeof b?.end !== 'number') return
      const win = fromPercent(b, d.length)
      viewRef.current = { from: d[win.start], to: d[win.end], followEnd: win.end === d.length - 1, dragged: true }
      if (!publishTimer.current) {
        publishTimer.current = setTimeout(() => {
          publishTimer.current = null
          const dd = datesRef.current
          if (!dd?.length) return
          const w = currentWindow(dd)
          publish(w, true)
          extendRef.current?.(w, dd.length)
        }, PUBLISH_MS)
      }
    })
    chart.on('click', (e) => {
      if (e?.componentType === 'markLine' && e.data?.eventKey) onEventClickRef.current?.(e.data.eventKey, e.data.date)
    })
    chart.on('updateAxisPointer', (e) => {
      if (pointerDown || animatingRef.current) return
      const v = e?.axesInfo?.[0]?.value
      hoverStore.set(typeof v === 'number' ? v : null)
    })
    zr.on('globalout', () => hoverStore.set(null))
    zr.on('mousedown', (e) => {
      pointerDown = true
      stopGlide()
      samples = [{ x: e.offsetX, t: performance.now() }]
      zoomNow = null
      hoverStore.set(null)
      if (!(measureModeRef.current || e.event?.shiftKey)) return
      const i = indexAt(e.offsetX, e.offsetY)
      if (i === null) return
      // Shift may arrive without a keydown (a window that was not focused): stop the pan
      // here too, before the first move.
      if (!measureModeRef.current) chart.setOption({ dataZoom: [{ id: 'dz-inside', moveOnMouseMove: false }] })
      drag = { a: i, b: i, shift: !measureModeRef.current }
      drawBand()
    })
    zr.on('mousemove', (e) => {
      if (pointerDown && !drag) {
        const t = performance.now()
        samples.push({ x: e.offsetX, t })
        if (samples.length > 12) samples.shift()
      }
      if (!drag) return
      const i = indexAt(e.offsetX, e.offsetY)
      if (i === null) return
      drag.b = i
      drawBand()
    })
    zr.on('mouseup', () => {
      const wasPanning = pointerDown && !drag && !measureModeRef.current
      pointerDown = false
      if (wasPanning) throwFrom(releaseVelocity(samples, performance.now()))
      samples = []
      if (!drag) return
      const { a, b, shift } = drag
      drag = null
      if (shift) chart.setOption({ dataZoom: [{ id: 'dz-inside', moveOnMouseMove: true }] }, { lazyUpdate: true })
      drawBand()
      const d = datesRef.current
      if (a !== b && d?.length) setMeasure({ from: d[Math.min(a, b)], to: d[Math.max(a, b)] })
    })
  }, [currentWindow, hoverStore, publish])
  const animateToRef = useRef(null)
  useEffect(() => { animateToRef.current = animateTo }, [animateTo])
  // A drag near the oldest loaded session fetches more behind it (the view keeps its dates; see viewWindow.extendFloor).
  const extendRef = useRef(null)
  useEffect(() => {
    extendRef.current = (win, n) => {
      if (from !== undefined || isControlled || refreshing) return
      const next = extendFloor(win, n, loadFrom, today, MAX_HISTORY_FROM)
      if (next) setLoadFloor(f => minDate(f, next))
    }
  }, [from, isControlled, refreshing, loadFrom, today])

  // Shift held → dragging measures instead of panning; Escape clears a measurement.
  useEffect(() => {
    measureModeRef.current = measureMode
    const setPan = (on) => {
      getChart()?.setOption({ dataZoom: [{ id: 'dz-inside', moveOnMouseMove: on }] }, { lazyUpdate: true })
    }
    panRef.current = setPan
    setPan(!measureMode)
    const blur = () => { if (!measureModeRef.current) setPan(true) }
    window.addEventListener('blur', blur)
    return () => window.removeEventListener('blur', blur)
  }, [measureMode])
  // the keys through the shortcut registry (TERM-063): Shift held pauses drag-to-pan, released resumes; Escape clears
  useEffect(() => {
    try {
      return registerShortcuts({
        'breadth.chartsMeasureKeys': (e) => {
          if (e?.key === 'Shift' && !measureModeRef.current) panRef.current(false)
          if (e?.key === 'Escape' && !modalLayerOpen()) setMeasure(null)
        },
        'breadth.chartsPanRelease': () => { if (!measureModeRef.current) panRef.current(true) },
      })
    } catch { return undefined }
  }, [])


  // The signals drawn: those marked, plus the one the inspector is showing (FTD rides the Display toggle when on).
  const eventPicks = useMemo(() => {
    const keys = new Set(signalPicks)
    if (inspect?.key) keys.add(inspect.key)
    if (showFtd) keys.delete('ftd')
    return [...keys]
  }, [signalPicks, inspect, showFtd])
  const events = useMemo(
    () => {
      if (!sigScan || !eventPicks.length) return null
      // labels are spaced for the RANGE being viewed (a 90D view of a 5-year load labels every few weeks, not once)
      const d = merged.dates ?? []
      const inRange = d.filter(x => x >= targetFrom && x <= targetTo).length || d.length
      return eventMarks(sigScan, eventPicks, d, { gap: Math.max(8, Math.round(inRange / 18)) })
    },
    [sigScan, eventPicks, merged.dates, targetFrom, targetTo],
  )
  const vixAligned = useMemo(() => {
    if (!priceVix || !vixRead.series?.vix || !merged.dates?.length) return null
    const at = new Map(vixRead.dates.map((d, i) => [d, vixRead.series.vix[i]]))
    return merged.dates.map(d => at.get(d) ?? null)
  }, [priceVix, vixRead.series, vixRead.dates, merged.dates])
  const focusEvent = useMemo(() => (inspect?.date ? { key: inspect.key, date: inspect.date } : null), [inspect])
  // ⭐ (2026-12-04) ADDING A SERIES REBUILDS ONCE. While its data is still on the way the chart keeps the picture it has
  // (no half-built stack that jumps, then a second rebuild when the line lands).
  const waitingForKeys = Boolean(merged.series) && (s.isLoading || s.stale) && selection.some(k => !(k in merged.series))
  const lastOptionRef = useRef(null)
  const option = useMemo(() => {
    if (waitingForKeys && lastOptionRef.current) return lastOptionRef.current
    if (!v22 || !shown || !merged.dates?.length) return null
    // ⛔ The reader's window and tick granularity live in refs written by pan events. They
    // are read once per rebuild so a rebuild never resets the zoom, and are deliberately
    // NOT dependencies — or every pan step would rebuild the option.
    const win = currentWindow(merged.dates)
    const span = tickSpanRef.current
    const built = buildOption(merged.dates, shown, selection, {
      split, priceKey: priceDrawn, priceLabel, priceLog, priceMa: priceDrawn ? priceMa : null,
      colours, logPanels: transform === 'value' ? logPanels : EMPTY_SET, coverage, allowSampling: v23, chrome, hidden, refLines,
      extremes: showExtremes && transform === 'value',
      ftd: ftdMarks,
      live: merged.liveIndex >= 0 ? { index: merged.liveIndex, clock: live.clock } : null,
      endLabels: !isPhone,
      slider: !isPhone,
      heightPx,
      ma: drawMa, bands,
      rawFade: autoSmooth,
      axisName: TRANSFORMS[transform]?.axis ?? null,
      unitFn,
      scaleOf,
      drawdowns,
      measure,
      // (2026-12-04) read, not a dependency: toggling Measure flips one zoom flag (the effect below), no rebuild
      measureMode: measureModeRef.current,
      zoom: toPercent(win, merged.dates.length),
      tickSpan: span,
      events,
      priceVix: priceDrawn ? vixAligned : null,
      paneSizes,
      lineStyles,
    })
    lastOptionRef.current = built
    return built
  }, [waitingForKeys, v22, v23, shown, merged.dates, merged.liveIndex, selection, colours, logPanels, coverage, chrome, hidden, refLines,
      showExtremes, ftdMarks, live.clock, isPhone, heightPx, split, priceDrawn, priceLabel, priceLog, priceMa,
      transform, drawMa, autoSmooth, bands, unitFn, scaleOf, drawdowns, measure, currentWindow, events, vixAligned, paneSizes, lineStyles])

  // ⭐ RESEARCH LAB · the top pane's clickable signal rules, merged onto the chart after each option (a focus or a new
  // signal never rebuilds the chart — see chartOption.eventsSeries). An option replace (notMerge) drops them; this
  // effect runs after the chart applies it and puts them back.
  //
  // ⛔ (2026-12-01, found live: "xAxis 0 not found" took the whole tab down on a load with a signal already marked)
  // A merge onto a chart that has not received its option yet has no axes to attach to. Merge only once the chart
  // holds the top pane's x axis, retry on the next frames until it does, and never let this decoration throw.
  useEffect(() => {
    if (!option) return undefined
    let raf = 0
    let tries = 0
    const apply = () => {
      const chart = getChart()
      const model = chart?.getModel?.()
      if (!chart || !model?.getComponent?.('xAxis', 0)) {
        if (tries++ < 30) raf = requestAnimationFrame(apply)
        return
      }
      if (!events?.length && !model.getSeries?.()?.some(x => x.id === '__events')) return
      // with the Display menu's FTD labels on the top row, the signal labels take a second row just under them
      try { chart.setOption({ series: [eventsSeries(events, focusEvent, chrome, { secondRow: showFtd })] }) } catch { /* decoration only: never take the chart down */ }
    }
    apply()
    return () => cancelAnimationFrame(raf)
  }, [option, events, focusEvent, chrome, showFtd])

  // ⛔⛔ THE CANVAS IS INVISIBLE TO ASSISTIVE TECH — a one-line summary as the chart's
  // accessible name, plus a real `<table>` alternative behind a toggle.
  const chartSummary = useMemo(() => {
    if (!drawPanels.length || !merged.dates?.length) return ''
    const seriesLabels = selection.map(shortOf).join(', ')
    const n = drawPanels.length
    return `Line chart with ${n} panel${n === 1 ? '' : 's'}: `
      + `${seriesLabels}${priceDrawn ? `, with ${priceLabel} for context` : ''}. `
      + `${merged.dates.length} sessions, `
      + `${merged.dates[0]} to ${merged.dates[merged.dates.length - 1]}. `
      + 'A data table with the same values is available via the "View as table" button.'
  }, [drawPanels.length, selection, merged.dates, priceDrawn, priceLabel])
  const [showTable, setShowTable] = useState(false)

  const legendItems = useMemo(() => [
    ...selection.map(k => ({ key: k, label: shortOf(k), colour: lineStyles[k]?.color ?? colours[k], price: isPriceKey(k) })),
    ...(priceDrawn ? [{ key: priceDrawn, label: priceLabel, colour: lineStyles[priceDrawn]?.color ?? chrome.price, price: true }] : []),
  ], [selection, colours, priceDrawn, priceLabel, chrome.price, lineStyles])
  const labels = useMemo(() => Object.fromEntries(legendItems.map(i => [i.key, i.label])), [legendItems])

  // ── Controls ────────────────────────────────────────────────────────────────
  const [expandedGroups, setExpandedGroups] = useState({})
  const groupListId = group => `${pickerId}-${group.replace(/[^a-z0-9]+/gi, '-')}`
  function toggleMetricGroup(group) {
    setExpandedGroups(prev => ({ ...prev, [group]: !prev[group] }))
  }
  function togglePickedKey(key) {
    const prev = baseSelection
    // An index close is the price pane's: ticking it swaps the pane, unticking clears it.
    if (isPriceKey(key) && !prev.includes(key) && prev.length) {
      setPrice(priceKeyPicked === key ? PRICE_NONE : key)
      return
    }
    if (prev.includes(key)) {
      const next = prev.filter(k => k !== key)
      // ⛔ Never drop to zero — "the chart just vanished" is worse than a stuck checkbox.
      if (next.length) setPickedOverride(next)
      return
    }
    // ⛔ `/series` caps at MAX_KEYS — the ADD is refused and said (`v2-picker-full`).
    if (prev.length >= MAX_KEYS) return
    setPickedOverride([...prev, key])
  }
  function applyPreset(preset) {
    // A preset is a metric view: it always returns from a study.
    setStudy(null)
    setSwap(null)
    // "Breadth vs Price" / "vs Nasdaq": the index goes to the price pane, not the stack.
    const lifted = liftPriceKey(preset.metrics.slice(0, MAX_KEYS))
    setPickedOverride(lifted.selected)
    if (lifted.priceKey) setPrice(lifted.priceKey)
    setExtremesOverride((preset.extremes ?? []).includes('MA Breadth'))
    // Only ever widens: A/D Line needs a year before its trough is on screen.
    if (preset.minWindowDays && rangeId !== 'custom' && range.days !== null && range.days < preset.minWindowDays) {
      const wider = RANGES.find(r => r.days !== null && r.days >= preset.minWindowDays && allowedRange(r.id))
      if (wider) selectRange(wider.id)
    }
  }
  function toggleLog(unit) {
    setOpt('logUnits', logPanels.has(unit) ? logUnits.filter(u => u !== unit) : [...logUnits, unit])
  }
  const currentViewSpec = () => ({
    selected: baseSelection, priceKey: priceKeyPicked, range: rangeId === 'custom' ? null : rangeId,
    layout, transform, ma, bands, ftd: showFtd, drawdowns: showDrawdowns, priceLog, priceMa,
  })
  // ── question views (owner 2026-12-02) ──
  const activeQuestion = questionFor(baseSelection, !isControlled && study !== null ? study : null, { extremes: showExtremes })
  // a saved view whose series are on the chart names the chart (any order)
  const selKey = [...baseSelection].sort().join(',')
  const activeViewName = views.find(v => [...v.selected].sort().join(',') === selKey)?.name ?? null
  function applyQuestion(q) {
    setInspect(null)
    if (q.study) { setStudy(q.study); return }
    setStudy(null)
    setSwap(null)
    setPickedOverride(q.metrics.slice(0, MAX_KEYS))
    setOv(prev => ({ ...prev, layout: 'grouped', transform: 'value', ma: null, bands: null, signals: q.signals ?? [] }))
    setExtremesOverride(!!q.extremes)
  }
  function applyView(v) {
    setStudy(null)
    setSwap(null)
    setPickedOverride(v.selected.slice(0, MAX_KEYS))
    setOv(prev => ({
      ...prev,
      priceKey: v.priceKey === PRICE_NONE || isPriceKey(v.priceKey) ? v.priceKey : DEFAULT_PRICE_KEY,
      layout: LAYOUTS.includes(v.layout) ? v.layout : 'auto',
      transform: TRANSFORMS[v.transform] ? v.transform : 'value',
      ma: MA_CHOICES.includes(v.ma) ? v.ma : null,
      bands: BAND_CHOICES.includes(v.bands) ? v.bands : null,
      drawdowns: v.drawdowns === true,
      priceLog: v.priceLog === true,
      priceMa: Array.isArray(v.priceMa) ? v.priceMa.filter(n => PRICE_MA_CHOICES.includes(n)) : [],
    }))
    if (typeof v.ftd === 'boolean') setFtdOverride(v.ftd)
    if (v.range && allowedRange(v.range)) selectRange(v.range)
  }
  function togglePriceMa(n) {
    setOv(prev => ({ ...prev, priceMaSet: true, priceMa: priceMa.includes(n) ? priceMa.filter(x => x !== n) : [...priceMa, n].sort((a, b) => a - b) }))
  }
  function exportPng() {
    const chart = getChart()
    if (!chart) return
    download(`breadth-chart-${today}.png`, chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: chrome.surface }))
  }
  function exportCsv() {
    const d = merged.dates
    if (!d?.length || !merged.series) return
    const win = currentWindow(d)
    const cols = legendItems.map(i => i.key)
    const lines = [['Date', ...cols.map(k => labels[k])].map(csvCell).join(',')]
    for (let i = win.start; i <= win.end; i += 1) {
      lines.push([d[i], ...cols.map(k => merged.series[k]?.[i] ?? '')].map(csvCell).join(','))
    }
    const url = URL.createObjectURL(new Blob([`${lines.join('\n')}\n`], { type: 'text/csv' }))
    download(`breadth-${d[win.start]}-to-${d[win.end]}.csv`, url)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const activePreset = useMemo(
    () => (priceOn ? matchPreset([...baseSelection, priceKeyPicked]) : null) ?? matchPreset(baseSelection),
    [baseSelection, priceOn, priceKeyPicked],
  )
  const logCandidates = transform === 'value' ? panels.filter(p => LOG_UNITS.has(p.unit)) : []
  // The price context pane keeps ~96px (see gridFor's contextMin); split panes are shorter.
  const mainPanes = drawPanels.filter(p => !p.context).length
  const contextPx = drawPanels.length > mainPanes ? 110 : 0
  const minBoxPx = isPhone
    ? Math.max(360, mainPanes * (split ? 110 : 130) + contextPx + 40)
    : Math.max(420, mainPanes * (split ? 120 : 150) + contextPx + 90)
  // Studies swap in for the chart on the live (uncontrolled) mount only.
  const studyOn = !isControlled && study !== null
  // The regime clock draws a fixed trail, so it reads a fixed ~3 months whatever the range.
  const studyDays = study === 'clock'
    ? 90
    : (rangeId === 'custom' ? calendarSpan(customFrom, customTo) : range.days)
  const loadError = !s.tooWide && s.error ? describeLoadError(s.error) : null
  // The view menus describe HOW to draw, not WHAT was drawn, so they stay put while a
  // range loads. They hide only where there is no chart to act on.
  const viewChips = v22 && !studyOn && !s.tooWide && !(loadError && !merged.series)

  // ⛔ The screen never claims a range it is not showing.
  const rangeIgnored = studyOn && study === 'clock'
  const ribbonOn = studyOn && study === 'ribbon'
  const shownRanges = RANGES.filter(r => allowedRange(r.id)
    && (!ribbonOn || (r.days !== null && r.days <= RIBBON_DAYS)))
  const shownRangeId = ribbonOn && rangeId !== 'custom' && (range.days === null || range.days > RIBBON_DAYS)
    ? '1y'
    : rangeId

  // ⛔ THE PROVENANCE NOTES STILL SAY THEMSELVES — behind ⓘ in the toolbar (owner 2026-12-04: the chart gets the room
  // above it). Rendered even while the menu is closed, so the claim is in the page, not only on a click.
  const aboutNotes = [
    (reconstructed?.length ?? 0) > 0 && (
      <p key="recon" className={styles.menuHint} data-testid="v2-reconstructed">
        {reconstructed.length === 1
          ? '1 session in this range is reconstructed from price history.'
          : `${reconstructed.length.toLocaleString('en-US')} sessions in this range are reconstructed from price history.`}
      </p>
    ),
    option && showFtd && firstRecorded && (
      <p key="ftd" role="status" className={styles.menuHint} data-testid="v2-ftd-note">
        Follow-through days are marked from {fmtDay(firstRecorded)}, where sessions are
        recorded rather than reconstructed.
      </p>
    ),
    option && coverage?.era && (
      // A-11 "Era comparability". ⛔ The numbers are the WINDOW'S OWN. The "Use %" swap rides with it.
      <div key="era" role="status" className={styles.aboutEra} data-testid="v2-era-note">
        <p className={styles.menuHint}>{coverage.era.text}</p>
        {coverage.era.swap && (
          <button type="button" className={sig.btn} data-testid="v2-era-swap" onClick={() => setSwap(coverage.era.swap)}>
            Use %
          </button>
        )}
      </div>
    ),
  ].filter(Boolean)
  // the ⓘ carries a dot while a caveat about the window in view is waiting behind it
  const aboutFlag = Boolean(option && coverage?.era)

  const toolbarLeft = (
    <>
      {!isControlled && (
        <ChartChooser
          presets={CHART_PRESETS}
          groupOrder={PRESET_GROUP_ORDER}
          activePreset={activePreset}
          studies={STUDIES}
          activeStudy={studyOn ? study : null}
          onPreset={applyPreset}
          onStudy={setStudy}
          views={v22 ? views : null}
          onApplyView={applyView}
          onSaveView={name => setOpt('views', saveView(views, name, currentViewSpec()))}
          onDeleteView={name => setOpt('views', deleteView(views, name))}
          questions={QUESTIONS}
          activeQuestion={activeQuestion?.id ?? null}
          onQuestion={applyQuestion}
          activeViewName={activeViewName}
        />
      )}
      {!isControlled && inRouter && <StudyUrlBridge study={study} onInitial={setStudy} />}
      {/* ⛔⛔ THE METRIC PICKER — uncontrolled mount only (see `isControlled`). */}
      {!isControlled && !studyOn && (
        <SeriesMenu
          groups={CHART_GROUPS}
          selected={priceOn && !baseSelection.includes(priceKeyPicked) ? [...baseSelection, priceKeyPicked] : baseSelection}
          maxKeys={MAX_KEYS}
          expanded={expandedGroups}
          onToggleGroup={toggleMetricGroup}
          onToggleKey={togglePickedKey}
          groupListId={groupListId}
          showExtremes={showExtremes}
          onExtremes={v => setExtremesOverride(v)}
        />
      )}
      {/* TERM-039: renders only while an increment is an owner preview for this member. */}
      <BetaMark ids={[DC_FLAG_KEYS.v22, DC_FLAG_KEYS.v23]} />
    </>
  )


  const toolbarRight = (
    <>
      {from === undefined && !rangeIgnored && (studyOn
        ? <RangeTabs ranges={shownRanges} value={shownRangeId} onChange={selectRange} custom onCustom={chooseCustom} />
        : (
          <LiveRangeTabs
            ranges={shownRanges}
            rangeId={rangeId}
            viewStore={viewStore}
            fallback={baseView}
            dates={merged.dates}
            today={today}
            maxFrom={MAX_HISTORY_FROM}
            loadedFrom={loadFrom}
            onChange={selectRange}
            onCustom={chooseCustom}
          />
        ))}
      {from === undefined && !rangeIgnored && rangeId === 'custom' && (
        <div className={styles.dates}>
          <label className={styles.dateLabel}>
            From
            <Input
              type="date"
              className={styles.dateInput}
              value={customFrom}
              min={MAX_HISTORY_FROM}
              max={customTo}
              onChange={e => setCustom('from', e.target.value)}
            />
          </label>
          <label className={styles.dateLabel}>
            To
            <Input
              type="date"
              className={styles.dateInput}
              value={customTo}
              min={customFrom}
              max={today}
              onChange={e => setCustom('to', e.target.value)}
            />
          </label>
        </div>
      )}
      {viewChips && !isControlled && selection.length > 1 && (
        // (owner 2026-12-01) one chart, or a pane per series — a switch on the bar, not a menu entry
        <div className={labStyles.layoutSwitch} role="group" aria-label="Layout" data-testid="v2-layout-switch">
          <button type="button" className={labStyles.layoutBtn} aria-pressed={!split} data-testid="v2-layout-one"
                  onClick={() => setOpt('layout', 'grouped')}>One chart</button>
          <button type="button" className={labStyles.layoutBtn} aria-pressed={split} data-testid="v2-layout-split"
                  onClick={() => setOpt('layout', 'split')}>Separate</button>
        </div>
      )}
      {viewChips && !isControlled && (
        // (owner 2026-12-02) the index pane has its own menu, named after the index it shows
        <Popover label={priceOn ? priceLabelOf(priceKeyPicked) : 'Index'} align="right" panelClassName={styles.menu} testId="v2-index">
          <>
              <div className={sig.popLabel}>Index pane</div>
              <ToggleRow on={priceOn} label="Show the index under the chart" testId="v2-price-toggle" onToggle={v => setPrice(v ? lastPrice : PRICE_NONE)} />
              {PRICE_CHOICES.map(c => (
                <MenuRow key={c.key} on={priceKeyPicked === c.key} testId={`v2-price-${c.key}`} onClick={() => setPrice(c.key)}>
                  {c.menu}
                </MenuRow>
              ))}
              <ToggleRow on={priceLog} label="Log scale" testId="v2-price-log" disabled={!priceOn} onToggle={v => setOv(prev => ({ ...prev, priceLog: v, priceLogSet: true }))} />
              {PRICE_MA_CHOICES.map(n => (
                <ToggleRow
                  key={n}
                  on={priceMa.includes(n)}
                  label={`${n}-day average`}
                  testId={`v2-price-ma-${n}`}
                  disabled={!priceOn}
                  onToggle={() => togglePriceMa(n)}
                />
              ))}
              <ToggleRow on={priceVix} label="VIX shaded underneath" testId="v2-price-vix" disabled={!priceOn}
                         onToggle={v => setOpt('priceVix', v)} />
              <div className={sig.popLabel}>Markers</div>
            <ToggleRow
              on={showDrawdowns}
              label="Drawdowns of 20% or more"
              hint={priceOn ? `Peak to trough, on the ${priceLabelOf(priceKeyPicked)}` : 'Needs the price pane'}
              testId="v2-drawdowns"
              disabled={!priceOn}
              onToggle={v => setOpt('drawdowns', v)}
            />
          </>
        </Popover>
      )}
      {viewChips && (
        // ⭐ (owner 2026-12-04) ONE settings panel for Lines · Display · Tools — three columns, one button on the bar.
        <Popover label="Chart settings" align="right" panelClassName={`${styles.menu} ${styles.settingsMenu}`} testId="v2-settings">
          {close => (
          <div className={styles.settingsGrid}>
          <section className={styles.settingsCol} aria-label="Lines" data-testid="v2-overlays">
          <div className={styles.settingsHead}>Lines</div>
          <div className={sig.popLabel}>Moving average</div>
          <MenuRow on={ma === null} testId="v2-ma-off" onClick={() => setOpt('ma', null)}>None</MenuRow>
          {MA_CHOICES.map(n => (
            <MenuRow key={n} on={ma === n} testId={`v2-ma-${n}`} onClick={() => setOpt('ma', n)}>{n}-session average</MenuRow>
          ))}
          <div className={sig.popLabel}>Band</div>
          <MenuRow on={bands === null} testId="v2-band-off" onClick={() => setOpt('bands', null)}>None</MenuRow>
          <MenuRow
            on={bands === 'pctile'}
            testId="v2-band-pctile"
            hint="Each series' own 10th and 90th percentile, loaded history"
            onClick={() => setOpt('bands', 'pctile')}
          >
            10th–90th percentile
          </MenuRow>
          <MenuRow
            on={bands === 'sigma'}
            testId="v2-band-sigma"
            hint="Its own mean, and one standard deviation either side"
            onClick={() => setOpt('bands', 'sigma')}
          >
            Mean ± 1σ
          </MenuRow>
          {!isControlled && (
            <>
              <div className={sig.popLabel}>Show as</div>
              {Object.values(TRANSFORMS).map(t => (
                <MenuRow
                  key={t.id}
                  on={transform === t.id}
                  testId={`v2-show-${t.id}`}
                  hint={t.id === 'pctile' ? 'Every series against its own loaded history, on one axis'
                    : t.id === 'z' ? 'Standard deviations from its own mean, on one axis' : null}
                  onClick={() => setOpt('transform', t.id)}
                >
                  {t.label}
                </MenuRow>
              ))}
            </>
          )}
          </section>
          <section className={styles.settingsCol} aria-label="Display" data-testid="v2-display">
          <div className={styles.settingsHead}>Display</div>
          <div className={sig.popLabel}>Long ranges</div>
          <ToggleRow on={smoothLong} label="Smooth lines past 2 years" hint="A 20-session average over a faint daily line" testId="v2-smooth-long"
                     onToggle={v => setOpt('smooth', v)} />
          <div className={sig.popLabel}>Markers</div>
          <ToggleRow on={showFtd} label="Follow-through days" testId="v2-ftd-toggle" onToggle={v => setFtdOverride(v)} />
          {/* ⛔ A LOG CONTROL THAT DID NOTHING MUST SAY WHY — see the refusal notes. */}
          {logCandidates.length > 0 && (
            <div data-testid="v2-log-toggles">
              <div className={sig.popLabel}>Scale</div>
              {logCandidates.map(p => (
                <ToggleRow
                  key={p.unit}
                  on={logPanels.has(p.unit)}
                  label={`Log scale · ${p.label}`}
                  testId={`v2-log-${p.unit}`}
                  onToggle={() => toggleLog(p.unit)}
                />
              ))}
            </div>
          )}
          <div className={sig.popLabel}>Change on hover</div>
          {HOVER_CHOICES.map(n => (
            <MenuRow key={n} on={hoverN === n} testId={`v2-hover-${n}`} onClick={() => setOpt('hoverN', n)}>
              vs {n} session{n === 1 ? '' : 's'} earlier
            </MenuRow>
          ))}
          {option && isSampled && (
            // ⛔ HONEST ABOUT THE DOWNSAMPLE — quietly, here, with the full sentence on hover.
            <p role="status" className={styles.menuHint} data-testid="v2-sampled" title={SAMPLED_NOTE}>
              Long ranges: points combined to fit the screen
            </p>
          )}
          </section>
          <section className={styles.settingsCol} aria-label="Tools" data-testid="v2-tools">
          <div className={styles.settingsHead}>Tools</div>
            <>
              <ToggleRow
                on={measureMode}
                label="Measure"
                hint="Drag across the chart. Or hold Shift and drag, any time."
                testId="v2-measure-toggle"
                onToggle={v => { setMeasureMode(v); if (!v) setMeasure(null); close() }}
              />
              {!isPhone && (
                <ToggleRow on={statsOn} label="Stats for the sessions in view" testId="v2-stats-toggle" onToggle={v => setOpt('stats', v)} />
              )}
              <div className={sig.popLabel}>Export</div>
              <MenuRow testId="v2-export-png" disabled={!option} onClick={() => { exportPng(); close() }}>Download image (PNG)</MenuRow>
              <MenuRow testId="v2-export-csv" hint="The sessions in view" disabled={!option} onClick={() => { exportCsv(); close() }}>
                Download data (CSV)
              </MenuRow>
            </>
          </section>
          </div>
          )}
        </Popover>
      )}
      {viewChips && (
        <button
          type="button"
          data-testid="v2-table-toggle"
          aria-expanded={showTable}
          aria-controls="v2-data-table"
          title={showTable ? 'Hide the data table' : 'View as table'}
          className={`${sig.btn} ${showTable ? styles.btnOpen : ''}`}
          onClick={() => setShowTable(v => !v)}
        >
          <UIcon name="rows" size={13} gold={false} />
          {showTable ? 'Hide table' : 'Table'}
        </button>
      )}
      {aboutNotes.length > 0 && (
        // ⭐ (owner 2026-12-04) provenance notes moved off the chart into ⓘ — still in the DOM, one click away.
        <Popover label={<span className={styles.aboutIcon} data-flag={aboutFlag || undefined}><UIcon name="info" size={14} gold={false} /></span>}
                 ariaLabel={aboutFlag ? 'About this data: a note on the window in view' : 'About this data'} title="About this data"
                 align="right" panelClassName={styles.menu} testId="v2-about" className={styles.aboutWrap}>
          <div className={sig.popLabel}>About this data</div>
          {aboutNotes}
        </Popover>
      )}
      {viewChips && !isControlled && !isPhone && (
        <button
          type="button"
          data-testid="v2-add-study"
          aria-expanded={studyRailOpen}
          className={styles.addStudy}
          onClick={() => setOpt('studyRail', !studyRailWanted)}
        >
          {studyRailOpen ? 'Done' : '+ Add study'}
        </button>
      )}
    </>
  )

  const chips = (
    <>
      {merged.liveIndex >= 0 && (
        <span
          className={`${sig.chip} ${styles.chip}`}
          data-testid="v2-live-chip"
          title="The newest point is an intraday estimate; the recorded session replaces it after the close."
        >
          <span className={sig.dot} aria-hidden="true" />
          Live {live.clock} ET · provisional
        </span>
      )}
      {refreshing && <span className={`${sig.chip} ${styles.chip}`} role="status">Loading history…</span>}
      {measureMode && !measure && <span className={`${sig.chip} ${styles.chip}`}>Drag to measure</span>}
    </>
  )

  return (
    <TabBody className={styles.root} data-testid="breadth-charts-v2" role="region" aria-label="Data Charts">
      <Toolbar left={toolbarLeft} right={toolbarRight} />

      <div className={`${sig.stack} ${styles.stack}`}>
        <div className={labStyles.lab}>
        {railOpen && (
          <LabRail
            thumbs={thumbs}
            questions={QUESTIONS}
            activeQuestion={activeQuestion?.id ?? null}
            onQuestion={applyQuestion}
            studies={STUDIES}
            activeStudy={studyOn ? study : null}
            onStudy={id => { setStudy(id); if (id) setInspect(null) }}
            signals={SIGNALS.map(x => ({ ...x, count: sigScan?.[x.key]?.dates.length ?? null, measurable: sigScan?.[x.key]?.measurable }))}
            picked={pickedSignals}
            onToggleSignal={toggleSignal}
            onOpenSignal={key => { setStudy(null); setInspect(i => (i?.key === key ? null : { key, date: null })) }}
            openSignal={inspect?.key ?? null}
            loading={signalsWanted && !sigScan}
            views={v22 ? views : []}
            onApplyView={applyView}
            onClose={() => setOpt('rail', false)}
          />
        )}
        {studyRailOpen && !studyOn && (
          <StudyRail
            items={legendItems}
            hidden={hidden}
            onToggleHidden={toggleHidden}
            onRemove={togglePickedKey}
            groups={RAIL_GROUPS}
            selected={baseSelection}
            full={baseSelection.length >= MAX_KEYS}
            maxKeys={MAX_KEYS}
            onAdd={togglePickedKey}
            signals={SIGNALS.map(x => ({ ...x, count: sigScan?.[x.key]?.dates.length ?? null, measurable: sigScan?.[x.key]?.measurable }))}
            picked={pickedSignals}
            onToggleSignal={toggleSignal}
            onOpenSignal={key => setInspect(i => (i?.key === key ? null : { key, date: null }))}
            openSignal={inspect?.key ?? null}
            loading={signalsWanted && !sigScan}
            onClose={() => setOpt('studyRail', false)}
          />
        )}
        <div className={labStyles.labMain}>
        {studyOn && (
          <StudyPanel
            studyId={study}
            calendarDays={studyDays}
            end={rangeId === 'custom' && study !== 'clock' ? customTo : null}
            liveRow={liveRow}
          />
        )}

        {!studyOn && <>
        <div className={styles.notes}>
          {s.tooWide && (
            // ⭐ NOT an error — the app knows this range cannot be served yet.
            <p role="status" className={styles.note} data-testid="v2-range-refused">
              Range not yet available — up to {s.maxSessions} sessions for now.
            </p>
          )}
          {s.dropped.length > 0 && (
            <p role="status" className={styles.note} data-testid="v2-keys-dropped">
              Showing the first {s.keys.length} metrics; {s.dropped.length} not requested.
            </p>
          )}
          {missingAsked.length > 0 && (
            // ⛔ A requested key the row schema does not hold is REPORTED, never dropped.
            <p role="status" className={styles.note} data-testid="v2-missing">
              Not held: {missingAsked.join(', ')}
            </p>
          )}
          {option && option.__refusals.map(r => (
            <p key={r.unit} role="status" className={styles.note} data-testid={`v2-log-refused-${r.unit}`}>
              {r.reason}
            </p>
          ))}
        </div>

        {!s.tooWide && (
          <Card flush className={styles.chartCard}>
            {option && (
              <div className={styles.cardTop}>
                <ChartLegend
                  items={legendItems}
                  valuesByKey={shown}
                  viewStore={viewStore}
                  fallback={baseView}
                  hoverStore={hoverStore}
                  hoverN={hoverN}
                  windowDelta={!longRange}
                  hidden={hidden}
                  onToggle={toggleHidden}
                  editing={styleKey}
                  onEditStyle={isControlled ? null : setStyleKey}
                  renderEditor={item => (
                    <LineStyleEditor
                      label={item.label}
                      colour={item.colour ?? '#ffffff'}
                      style={lineStyles[item.key]}
                      onChange={st => {
                        const clean = lineStyleOf(st)
                        const { [item.key]: _old, ...rest } = lineStyles
                        setOpt('lineStyles', clean ? { ...rest, [item.key]: clean } : rest)
                      }}
                      onReset={() => {
                        const { [item.key]: _old, ...rest } = lineStyles
                        setOpt('lineStyles', rest)
                      }}
                      onClose={() => setStyleKey(null)}
                    />
                  )}
                />
                <RangeReadout dates={merged.dates} viewStore={viewStore} fallback={baseView} hoverStore={hoverStore} chips={chips} />
              </div>
            )}
            <div className={styles.chartBody}>
              <div
                ref={boxRef}
                className={`${styles.chartBox} ${measureMode ? styles.measuring : ''}`}
                style={{ '--v2-min-h': `${minBoxPx}px` }}
              >
                {loadError && !merged.series && (
                  <div className={styles.problem} role="alert" data-testid="v2-error">
                    <UIcon name="warning" size={20} gold={false} />
                    <div className={styles.problemText}>
                      <p className={styles.problemTitle}>{loadError.title}</p>
                      <p className={styles.problemBody}>
                        {loadError.body}{s.error?.status ? ` (${s.error.status})` : ''}
                      </p>
                    </div>
                    {loadError.action.retry
                      ? <button type="button" className={sig.btn} onClick={s.retry}>{loadError.action.label}</button>
                      : <a className={sig.btn} href={loadError.action.href}>{loadError.action.label}</a>}
                  </div>
                )}
                {!loadError && s.isLoading && !merged.series && (
                  <p role="status" className={styles.placeholder}>Loading breadth history…</p>
                )}
                {!loadError && !s.isLoading && merged.series && !merged.dates.length && (
                  <p role="status" className={styles.placeholder}>
                    No sessions {spanText(loadFrom, loadTo)}. Pick a range that includes past sessions.
                  </p>
                )}
                {option && (
                  // ⛔ `role="img"` deliberately flattens the canvas subtree for assistive tech;
                  // the legend above and the table below are the accessible content.
                  <div role="img" aria-label={chartSummary} className={styles.chartImg}>
                    <ReactECharts
                      ref={chartRef}
                      option={option}
                      style={{ height: '100%', width: '100%' }}
                      notMerge
                      lazyUpdate
                      onChartReady={onChartReady}
                    />
                  </div>
                )}
                <div ref={bandRef} className={styles.measureBand} hidden aria-hidden="true" />
                {option && !isPhone && (
                  <PaneHandles
                    grid={option.grid}
                    signature={option.__panes}
                    heightPx={heightPx}
                    onDrag={(sig, sh) => setPaneDrag({ [sig]: sh })}
                    onDone={(sig, sh) => { setOpt('paneSizes', { ...paneSizesSaved, [sig]: sh }); setPaneDrag(null) }}
                    onReset={(sig) => {
                      const { [sig]: _drop, ...rest } = paneSizesSaved
                      setOpt('paneSizes', rest)
                      setPaneDrag(null)
                    }}
                  />
                )}
                {option && measure && (
                  <MeasureCard
                    measure={measure}
                    dates={merged.dates}
                    items={legendItems}
                    valuesByKey={merged.series}
                    onClose={() => setMeasure(null)}
                  />
                )}
                {!option && merged.series && merged.dates.length > 0 && (
                  // The V2-1 diagnostic list, still the view when V2-2 is off.
                  <ul className={styles.diagnostic} data-testid="v2-series">
                    {Object.entries(merged.series).map(([key, values]) => (
                      <li key={key} data-testid={`v2-series-${key}`}>
                        {key}: {values.length} points,{' '}
                        {/* ⭐ a null is an ABSENT reading, never a zero — counted. */}
                        {values.filter(v => v === null).length} absent
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {option && statsOn && (
                <StatsRail
                  items={legendItems}
                  valuesByKey={shown}
                  rawByKey={merged.series}
                  viewStore={viewStore}
                  fallback={baseView}
                  priceKey={priceDrawn}
                  priceLabel={priceLabel}
                  transformLabel={transform !== 'value' ? `Shown as ${TRANSFORMS[transform].label.toLowerCase()}` : null}
                />
              )}
            </div>
          </Card>
        )}

        {option && showTable && (
          <Card flush title="Data table" meta="Sessions in view, newest first">
            <WindowTable
              dates={merged.dates}
              selection={selection}
              labels={labels}
              valuesByKey={merged.series}
              viewStore={viewStore}
              fallback={baseView}
              summary={chartSummary}
            />
          </Card>
        )}
        </>}
        </div>
        {inspect && !studyOn && (
          <SignalInspector
            signal={SIGNAL_BY_KEY[inspect.key]}
            scan={sigScan?.[inspect.key] ?? null}
            loading={signalsWanted && !sigScan}
            historyText={merged.dates?.length
              ? `Counted over the history on the chart, ${fmtDay(merged.dates[0])} to ${fmtDay(merged.dates[merged.dates.length - 1])}${SIGNAL_BY_KEY[inspect.key]?.family === 'washout' || inspect.key === 'highThrust' ? ', and ranked against it' : ''}. A wider range finds more.`
              : ''}
            picked={pickedSignals.has(inspect.key)}
            onToggleMark={() => toggleSignal(inspect.key)}
            focusDate={inspect.date}
            onFocus={focusOn}
            onClose={() => setInspect(null)}
          />
        )}
        </div>
      </div>
    </TabBody>
  )
}
