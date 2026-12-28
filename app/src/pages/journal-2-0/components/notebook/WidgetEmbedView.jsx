import { Component, Suspense, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { NodeViewWrapper } from '@tiptap/react'
import { UNSAFE_NavigationContext, useInRouterContext, useNavigate } from 'react-router-dom'
import {
  resolveEmbedRender, embedAutoCaption, countLiveEmbeds, LIVE_EMBEDS_PER_ENTRY,
  retimeChartParams, resymbolChartParams, embedRenderHeight, makeCrosshairBus, chartPlanEnabled,
  EMBED_MAX_H, EMBED_LEGACY_DEFAULT_HEIGHT,
} from '../../lib/widgetEmbedCore'
import { widgetMeta, isTraderBlock, paramsPlainText } from '../../../../widgets/registry'
import { chartsLinkPath } from '../../../../lib/chartDeepLink'
import { peekDrawings } from '../../../../components/chart/drawingsPeek' // not drawingsStore: keeps it off Notebook first open
import { useCoarsePointer } from '../../../../components/chart/coarsePointer'
import { captureElementPng, storeFallbackImage, kickSnapshotWarm } from '../../lib/embedArchive'
import { RENDER_UNAVAILABLE, showsUnavailableFrame } from '../../../../lib/captureSafety'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { DRAW_CARDS } from '../../lib/drawCards'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import { BP } from '../../../../styles/breakpoints'
import styles from './WidgetEmbedView.module.css'
import { lazyLeaf } from '../../lib/lazyChunk'
import useToolbarRoving from '../../lib/useToolbarRoving'
import { CardMenuContext } from '../../lib/cardMenu'
import { etDayOf } from '../../lib/calendar'
import CardMenu from './CardMenu'
import { isoDayText } from './captureStamp'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import { useBlockParams } from './blocks/useBlockParams'
import { isSnapshotKind, isDedicatedKind, widgetKind, WIDGET_KINDS } from '../../lib/notebookWidgets'
import { CHART_EMBED_TYPE_EVENT } from '../../lib/widgetEmbedNode'

// S3: the Charts page's own ticker search, as the chart embed's ticker button. Loaded on use: only
// an editable live chart embed renders it.
const SymbolSearch = lazyLeaf(() => import('../../../../components/chart/SymbolSearch'))

// Free-resize bounds (px). MAX_W is generous so a resize can reach the full
// note-column width on wide screens; `.sized { max-width: 100% }` keeps it
// responsive (never wider than the column).
const EMBED_MIN_W = 260
const EMBED_MAX_W = 3200
const EMBED_MIN_H = 160
// EMBED_MAX_H lives in widgetEmbedCore.js (shared with the resize handles).

// A plot has no height of its own, so it gets one. Every other card is as high as what it says, up to this (or the height
// it was dragged to), and scrolls past it.
const PLOT_KINDS = new Set(['chart', 'nhnlPulse', 'scatter'])
const CARD_MAX_H = 640
const CARD_MIN_H = 80
// A chart on touch narrower than this has no room for Draw, Plan and Replay beside its name: they are rows of its menu.
const TOOLS_MIN_W = 340

// How long a live embed gets to settle (bars fetched, chart painted) before
// the self-archive rasterizes it. A late capture is fine — a blank one isn't.
const ARCHIVE_SETTLE_MS = 3500
// The settle clock alone raced a still-painting chart (live finding: a
// re-capture fired ~4s after the embed scrolled into a cold session and
// archived a candle-less frame). The chart's zero-arg onBarsReady signal
// gates the capture; if it hasn't fired, re-check on this cadence, bounded.
const ARCHIVE_RETRY_MS = 2000
const ARCHIVE_MAX_RETRIES = 5

// The journal's widget-component bindings — which registry ids can mount LIVE
// inside a note, and with what renderer. Everything else renders its archived
// image. Lazy so opening a note with no live embeds never loads chart code --
// through lib/lazyChunk.js's LEAF form (one in-place retry of a failed fetch, never a page
// reload -- wave 7 I-1, ruling D-I2), so EmbedErrorBoundary below catches whatever a chunk
// throws and the embed falls back to its archived image.
// ⚠️ A registry entry flipped reconstructable WITHOUT a binding here degrades
// to its archive (never crashes) — flip both together.
const snapshotEmbeds = () => import('./widgets/snapshotEmbeds')
const EMBED_COMPONENTS = {
  chart: lazyLeaf(() => import('./ChartEmbed')),
  calendar: lazyLeaf(() => import('./CalendarEmbed')),
  aisearch: lazyLeaf(() => import('./AiSearchEmbed')),
  fundamentals: lazyLeaf(() => import('./FundamentalsEmbed')),
  news: lazyLeaf(() => import('./NewsEmbed')),
  breadth: lazyLeaf(() => import('./BreadthEmbed')),
  indexes: lazyLeaf(() => import('./IndexesEmbed')),
  marketcontext: lazyLeaf(() => import('./MarketContextEmbed')),
  alerts: lazyLeaf(() => import('./AlertsEmbed')),
  scanner: lazyLeaf(() => import('./ScannerEmbed')),
  watchlist: lazyLeaf(() => import('./WatchlistEmbed')),
  themes: lazyLeaf(() => import('./ThemesEmbed')),
  // G-040 (wave 10, lane CX): the three capture-only kinds. This is their ONLY
  // host — no /charts widget exists behind them (registry `captureOnly`).
  screener: lazyLeaf(() => import('./ScreenerEmbed')),
  cot: lazyLeaf(() => import('./CotEmbed')),
  visual: lazyLeaf(() => import('./VisualEmbed')),
  modelbook: lazyLeaf(() => import('./ModelBookEmbed')),
  // The rest of the Charts page (2026-12-23): two lazy modules, so only a drawn chart loads the chart library.
  ...Object.fromEntries(['nhnl', 'volumescan', 'profile', 'optionsflow', 'periodsort'].map((k) => [k, lazyLeaf(() => import('./boardLists'), undefined, k)])),
  ...Object.fromEntries(['nhnlPulse', 'scatter'].map((k) => [k, lazyLeaf(() => import('./boardPlots'), undefined, k)])),
  // UCT News V2: a Trade Exchange headline sent from UCT News (capture-only, frozen).
  tradeExchangeHeadline: lazyLeaf(() => import('./NewsHeadlineEmbed')),
  // Notebook widgets (Task 7): the snapshot kinds, each rendered from its frozen params. ONE lazy
  // import serves them all (Task 16D, as R41 did for the captures): a kind costs a row, not a chunk
  // and its preload list, on the first open. Keyed by widget id in widgets/snapshotEmbeds.js.
  ...Object.fromEntries(WIDGET_KINDS.map((k) => [k.id, lazyLeaf(snapshotEmbeds, undefined, k.id)])),
}

// Notebook P2: a trader block is NOT an embed. It has no toolbar, no archive and no resize; its state
// is its params, changed only through blocks/useBlockParams.js. Lazy, so a note with no block loads none
// of it. ⛔ EmbedErrorBoundary (S15): a stale BlockNodeView chunk after a deploy shows the block's own
// line, never a crashed note. An older bundle never reaches here: it has no registry row, so the block
// keeps the "needs a newer version" card (docs/notebook/p1-verify-before-building.md §b).
const BlockNodeView = lazyLeaf(() => import('./blocks/BlockNodeView'))

// Wave 13 lane 13I-2: the technical fingerprint under a chart block (dark behind
// notebook_ta_fingerprint_enabled). Lazy, so a note with the gate off loads none of it.
const FingerprintPanel = lazyLeaf(() => import('./FingerprintPanel'))
// Wave 13 lane 13H-2: the chart plan panel (roles on drawn levels, R:R + size, alerts at a
// level) and "what happened next" bar replay. Lazy, like every live embed, and only mounted
// while 13H-1's gate (`notebook_chart_plan_enabled`) is on -- so the Notebook's first-open
// bytes do not move and a gate-off tab never loads it.
const ChartPlanPanel = lazyLeaf(() => import('./ChartPlanPanel'))

// The never-a-broken-embed rule, enforced at the React layer too: any render
// error inside a live embed drops the block to its archived image (or the
// labeled placeholder), never a crashed entry.
class EmbedErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

// ⭐ EVERY "this is NOT the live widget" frame carries RENDER_UNAVAILABLE, and
// the self-archive refuses to rasterize a body that contains one. Without it the
// archive pipeline will happily freeze the placeholder chip / grey skeleton /
// archived-image-of-an-image as the permanent evidence PNG — which is exactly
// what a double-clicked Re-capture did on 2026-08-16: the second click cleared
// `fallback` while the live chart was still re-settling, the sticky
// `barsReadyRef` meant the bars gate was already satisfied, and the settle
// timer rasterized "[chart: AMD D] · snapshot image not captured yet" over a
// real chart. A marker on the markup (not a guess at component state) is what
// makes that structurally impossible.
//
// ⚠️ This is NOT a duplicate of embedArchive's `canvasesLookPainted` probe, and
// the two must not be collapsed. That one asks "are this widget's canvases
// blank?" and FAILS OPEN (a late frame beats no archive) — and a placeholder
// has no canvases at all, so `sized.length === 0` returns "painted" and it
// waves the chip straight through. This one asks "is this the widget at all?"
// and FAILS CLOSED. Different question, opposite default, both needed.
//
// The mark is SHARED with the widgets themselves (lib/captureSafety): StockChart
// stamps it on its own "Failed to load chart" / empty-range / skeleton frames,
// which live INSIDE the live component and therefore look nothing like an embed
// fallback from out here. Same question — "are these pixels the artifact?" —
// so the same attribute and one selector, never a second string to keep in sync.

/** A card's caption with every date in words, in its two parts: its name, and the day it was kept. */
function cardWords(attrs) {
  const [name, day] = embedAutoCaption(attrs).split(' · captured ')
  return { name: name.replace(' — ', ': ').replace(/\b\d{4}-\d{2}-\d{2}\b/g, isoDayText) || 'A card', day: day ? `as of ${day}` : null }
}

function ArchivedImage({ attrs }) {
  const card = cardWords(attrs)
  return (
    <figure className={styles.archived} {...RENDER_UNAVAILABLE}>
      <img
        className={styles.archivedImg}
        src={attrs.fallback.url}
        width={attrs.fallback.w || undefined}
        height={attrs.fallback.h || undefined}
        alt={embedAutoCaption(attrs)}
        loading="lazy"
      />
      <figcaption className={styles.archivedLabel}>
        {['Saved picture', card.name, card.day].filter(Boolean).join(' · ')}
      </figcaption>
    </figure>
  )
}

/** P1.7(b): what an older bundle says about a block from a newer version. The node itself is
 *  kept and written back unchanged (docs/notebook/p1-verify-before-building.md §b). */
export const UNKNOWN_BLOCK_SENTENCE = 'This block needs a newer version of the app. Reload to see it.'

function PlaceholderChip({ attrs, reason, shareView = false }) {
  // ⛔ Wave 8 final review, M-10: on a PUBLIC page (a share link or a published page) a widget
  // with no archived image is described by its own caption -- the words its image would carry
  // (`embedAutoCaption`). That no picture was saved is a note to the author; a stranger can do nothing with it.
  const card = cardWords(attrs)
  if (shareView) {
    return (
      <div className={styles.placeholder} {...RENDER_UNAVAILABLE}>
        <span className={styles.placeholderLine}>{card.name}</span>
        {card.day && <span className={styles.placeholderWhy}>{card.day}</span>}
      </div>
    )
  }
  if (reason === 'unknown-widget') {
    const line = String(attrs.searchText || '').replace(/^\[|\]$/g, '')
    return (
      <div className={`${styles.placeholder} ${styles.placeholderUnknown}`} {...RENDER_UNAVAILABLE}>
        <span className={styles.placeholderLine}>{line || 'A block from a newer version of the app'}</span>
        <span className={styles.placeholderWhy}>{UNKNOWN_BLOCK_SENTENCE}</span>
        {/* Several unknown blocks on one page would give several identical "Reload" buttons;
            the name says which block it is for and still STARTS with the visible word. */}
        <button type="button" className={styles.placeholderReload}
          aria-label={line ? `Reload to see ${line}` : undefined}
          onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    )
  }
  return (
    <div className={styles.placeholder} {...RENDER_UNAVAILABLE}>
      <span className={styles.placeholderLine}>{card.name}</span>
      <span className={styles.placeholderWhy}>{card.day && `${card.day}. `}No picture was saved with this card.</span>
    </div>
  )
}

// The node view TipTap mounts for every widgetEmbed node: a trader block goes to BlockNodeView, every
// other widget to EmbedNodeView. Two component TYPES (not a branch inside one) keep every hook of
// EmbedNodeView in a stable order. Both receive TipTap's props untouched.
// S12 remainder (audit M9, point 2): phone chart mode. The width is READ from `window.innerWidth`, at mount
// and on every resize, never from a media hook: the media hooks are stale at first paint (CLAUDE.md) and the
// test environment's matchMedia always answers false. Tier 1b reads the same number the same way.
const isPhoneWidth = () => typeof window !== 'undefined' && window.innerWidth <= BP.phone
function usePhoneWidth(active) {
  const [phone, setPhone] = useState(() => active && isPhoneWidth())
  useEffect(() => {
    if (!active) return undefined
    const read = () => setPhone(isPhoneWidth())
    read()
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [active])
  return active && phone
}
/** The timeframe as the compact header says it ("NVDA · 1D"). */
const TF_WORDS = { 1: '1m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', D: '1D', W: '1W', M: '1M' }
export const chartTfWord = (tf) => TF_WORDS[String(tf ?? 'D')] || String(tf)
const TF_CHOICES = ['1', '5', '15', '30', '60', 'D', 'W', 'M'].map((value) => ({ value, label: TF_WORDS[value] }))

/** What a card in a note shows until it is near the screen, and while its code loads: what it is. */
function CardWaiting({ attrs, height }) {
  return (
    <div className={styles.loading} style={height ? { height } : undefined} data-card-waiting="" {...RENDER_UNAVAILABLE}>
      {cardWords(attrs).name.split(': ')[0]}
    </div>
  )
}

// S12 fix round 1 (review 4): the full-screen door. A real link (middle-click, long-press semantics) that the
// editor never sees (`widgetEmbedStopEvent` returns true inside `[data-phone-chart-open]`), and, inside the app's
// router, a client-side hop to /charts so a pending autosave is never raced by a document unload. The width is
// read again at the tap: wider than a phone by then, nothing happens. `data-archive-exclude`: the self-archive
// never rasterises it (lib/embedArchive.js `captureElementPng`'s filter; review 1).
function PhoneOpenLink({ href, label, navigate }) {
  return (
    <a
      className={styles.phoneOpen}
      title={label}
      href={href}
      contentEditable={false}
      data-phone-chart-open=""
      data-archive-exclude=""
      aria-label={label}
      onClick={(e) => {
        if (!isPhoneWidth()) { e.preventDefault(); return }
        if (navigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
          e.preventDefault()
          navigate(href)
        }
      }}
    >
    </a>
  )
}
function RoutedPhoneOpenLink(props) {
  const navigate = useNavigate()
  return <PhoneOpenLink {...props} navigate={navigate} />
}
function PhoneOpen(props) {
  return useInRouterContext() ? <RoutedPhoneOpenLink {...props} /> : <PhoneOpenLink {...props} navigate={null} />
}

export default function WidgetEmbedView(props) {
  if (isTraderBlock(props.node?.attrs?.widgetId)) {
    const line = props.node.attrs.searchText || ''
    return (
      <EmbedErrorBoundary fallback={<NodeViewWrapper className={styles.frame} data-widget-embed-view="block-failed"><p>{line}</p></NodeViewWrapper>}>
        <Suspense fallback={<NodeViewWrapper className={styles.frame} data-widget-embed-view="block-loading" />}>
          <BlockNodeView {...props} />
        </Suspense>
      </EmbedErrorBoundary>
    )
  }
  return <EmbedNodeView {...props} />
}

function EmbedNodeView({ node, selected, editor, updateAttributes, deleteNode, getPos }) {
  const attrs = node.attrs || {}
  const decision = resolveEmbedRender(attrs)
  const half = attrs.layout?.width === 'half'
  // Frozen: the real widget, held still (no pointer reaches it). Still resizable, and its menu thaws it.
  const frozen = !!attrs.frozen
  // An explicit pixel width (from the corner handle) wins over the full/half
  // breakout system; number = free-sized, string ('full'|'half') = preset.
  const sizedWidth = typeof attrs.layout?.width === 'number' ? attrs.layout.width : null
  const bodyRef = useRef(null)
  const wrapRef = useRef(null)
  const chartRef = useRef(null)          // ChartEmbed imperative handle (openSettings)
  const attrsRef = useRef(attrs)
  attrsRef.current = attrs
  const archivedOnceRef = useRef(false)
  const [toolbarMsg, setToolbarMsg] = useState(null)
  // The stop starts on Plan when the plan door is there: the plan is the row's main door.
  const toolbarRoving = useToolbarRoving({ prefer: '[data-tour="chart-plan-open"]' })
  const [toolsShown, setToolsShown] = useState(true)       // Draw, Plan and Replay on a chart
  const [bodyRows, setBodyRows] = useState(null)           // menu rows of the piece this card holds (lib/cardMenu.js)
  const [resizing, setResizing] = useState(false)
  // 13H-2: the plan panel and the replay modal (view state; their writes are explicit actions).
  const [planOpen, setPlanOpen] = useState(false)
  const [replayOpen, setReplayOpen] = useState(false)

  // Public share page (SharedNotePage stamps shareView before the editor
  // view exists): every embed renders its ARCHIVED IMAGE — a public reader
  // never mounts live components that poll auth-scoped APIs. The durable
  // image IS the shared artifact -- except a built widget, drawn from the
  // server-reduced params it carries (a snapshot: it fetches nothing on mount;
  // `builtPublic` below, the W10.7 walk fix).
  const shareView = !!editor?.storage?.uctJournalWidgets?.shareView

  // R-T12-C (fix round, I-1): the market context stamp's "Capture now" writes its params the way a
  // prep block does — the SAME setParams (blocks/useBlockParams.js: one updateAttributes, one editor
  // transaction, the note's own save path). Handed to that one embed only (below).
  const embedEditable = editor?.isEditable !== false && !shareView
  const setEmbedParams = useBlockParams({ attrs, updateAttributes, editable: embedEditable })
  // Fix round 2 (I-1): a capture that clears the archive (`fallback: null`, in that ONE write) re-arms the
  // self-archive first, exactly as switchTf / syncFromMyChart do, so the archive
  // re-freezes the captured stamp instead of keeping the uncaptured frame.
  // Fix round 3 (N-1): `fallback: null` over a fallback that was ALREADY null (the budget stamp's archive
  // skipped while its door showed) changes no dependency of the archive effect, so a landed capture also
  // bumps `archiveEpoch`, which that effect depends on: a capture always re-arms the archive. Only this
  // door bumps it; switchTf / syncFromMyChart keep exactly their behaviour.
  const [archiveEpoch, setArchiveEpoch] = useState(0)
  const captureEmbedParams = useCallback((patch, opts) => {
    const rearm = opts?.clearArchive === true
    if (rearm) archivedOnceRef.current = false
    const landed = setEmbedParams(patch, opts)
    if (rearm && landed) setArchiveEpoch((n) => n + 1)
    return landed
  }, [setEmbedParams])

  // Notebook widgets (Task 7): See it now and the share switch hand back a WHOLE params object (a
  // refresh replaces the payload, so a key the new payload no longer carries must go, which a merge
  // would keep). ONE updateAttributes: the params, the searchText derived from them, and
  // `fallback: null` because the archived image shows the old numbers (or the old privacy chip). A
  // refresh that moves `asOf` moves `capturedAt` with it in the same write. No request of its own.
  // ⛔ Writability is read LIVE, at write time, from the editor itself (never the captured
  // `embedEditable`): a refresh that resolves after the note turned read-only, or inside a share
  // view, writes nothing.
  const editorRef = useRef(editor)
  editorRef.current = editor
  const updateSnapshotParams = useCallback((next) => {
    const ed = editorRef.current
    if (ed?.isEditable === false || ed?.storage?.uctJournalWidgets?.shareView) return false
    if (typeof updateAttributes !== 'function') return false
    if (!next || typeof next !== 'object' || Array.isArray(next)) return false
    const cur = attrsRef.current
    const write = { params: next, searchText: paramsPlainText(cur.widgetId, next), fallback: null }
    if (typeof next.asOf === 'string' && next.asOf && next.asOf !== cur.params?.asOf) write.capturedAt = next.asOf
    archivedOnceRef.current = false
    updateAttributes(write)
    setArchiveEpoch((n) => n + 1)
    return true
  }, [updateAttributes])

  // Linked crosshair (spec Phase 6 #6): ONE bus per note, shared by every
  // chart embed through editor.storage. Lazily created by the first embed
  // that renders — the page's onCreate can run after node views mount, so
  // stamping it there (the noteId pattern) would hand early mounts a null
  // they never re-read. No bus on the share page (nothing live to link).
  let crosshairBus = editor?.storage?.uctJournalWidgets?.crosshairBus || null
  if (!crosshairBus && !shareView && editor?.storage) {
    crosshairBus = makeCrosshairBus()
    editor.storage.uctJournalWidgets = {
      ...(editor.storage.uctJournalWidgets || {}), crosshairBus,
    }
  }

  // Screenshot-like proportions: with no explicit height, derive it from the
  // embed's own rendered width at ~the chart page's aspect. Track width via
  // ResizeObserver so Half/Full toggles and window resizes re-proportion.
  const [wrapWidth, setWrapWidth] = useState(0)
  // Chart-paint signal for the self-archive gate (zero-arg contract; carries
  // no data). Sticky within a mount: once bars have painted, later
  // re-captures in the same session need no wait.
  const barsReadyRef = useRef(false)
  const handleBarsReady = useCallback(() => { barsReadyRef.current = true }, [])
  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width
      if (Number.isFinite(w) && w > 0) setWrapWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const height = embedRenderHeight(attrs.layout?.height, wrapWidth)
  const plot = PLOT_KINDS.has(attrs.widgetId)
  const setByHand = Number.isFinite(attrs.layout?.height) && attrs.layout.height > 0
    && attrs.layout.height !== EMBED_LEGACY_DEFAULT_HEIGHT ? Math.round(attrs.layout.height) : null

  // ── Below-the-fold laziness (Phase 6 #10, ~20-embeds/entry target) ────────
  // A live component only mounts once the block nears the viewport; until
  // then the archived image (or skeleton) holds its exact box. Once revealed
  // it STAYS mounted — no unmount thrash while scrolling. Environments
  // without IntersectionObserver (jsdom) render eagerly. A picture or a print of the
  // whole note asks for every card at once (lib/drawCards.js).
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (inView || typeof IntersectionObserver === 'undefined') return undefined
    const el = wrapRef.current
    if (!el) { setInView(true); return undefined }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setInView(true); io.disconnect() }
    }, { rootMargin: '400px 0px' })
    io.observe(el)
    const now = () => { setInView(true); io.disconnect() }
    window.addEventListener(DRAW_CARDS, now)
    return () => { io.disconnect(); window.removeEventListener(DRAW_CARDS, now) }
  }, [inView])

  useEffect(() => {
    if (!toolbarMsg) return undefined
    const t = setTimeout(() => setToolbarMsg(null), 4000)
    return () => clearTimeout(t)
  }, [toolbarMsg])

  // ── Toolbar actions (owner spec Phase 5; explicit actions are the ONLY
  //    writes — scroll/zoom inside the chart never persist anything) ────────
  const toggleLive = () => {
    setPeek(false) // mode changes make the peek moot (live already tracks now)
    if (attrs.mode === 'live') {
      // Freezing an ANNOTATED live embed: the stored archive predates the
      // marks — clear it so self-archive re-freezes what's shown now,
      // drawings included. Unannotated freezes keep their archive (it still
      // matches the frozen params). ⛔ Only clear when the frozen params can
      // still RENDER live: past a re-render ceiling the self-archive never
      // re-arms, and clearing would destroy the only image with nothing to
      // replace it — the same destructive class the Re-capture gate exists
      // for (panel finding: this was a second door to it).
      const hasMarks = Array.isArray(attrs.annotations) && attrs.annotations.length > 0
      const refreezable = resolveEmbedRender({ ...attrs, mode: 'snapshot' }).kind === 'live'
      if (hasMarks && refreezable) archivedOnceRef.current = false
      updateAttributes?.(hasMarks && refreezable ? { mode: 'snapshot', fallback: null } : { mode: 'snapshot' })
      return
    }
    // Count over the live ProseMirror doc, not editor.getJSON(): getJSON
    // serializes the ENTIRE document (every embed dragging its multi-KB
    // frozen settings blob) just to count nodes — a main-thread hitch that
    // grows with note length, on every toolbar click. countLiveEmbeds stays
    // the JSON-shaped twin for callers that hold a doc JSON.
    let liveCount = 0
    if (editor?.state?.doc) {
      editor.state.doc.descendants((n) => {
        if (n.type.name === 'widgetEmbed' && n.attrs?.mode === 'live') liveCount += 1
        return true
      })
    } else {
      liveCount = countLiveEmbeds(editor?.getJSON?.() || {})
    }
    if (liveCount >= LIVE_EMBEDS_PER_ENTRY) {
      setToolbarMsg(`A note can hold ${LIVE_EMBEDS_PER_ENTRY} charts with live prices.`)
      return
    }
    updateAttributes?.({ mode: 'live' })
  }
  const toggleWidth = () => {
    updateAttributes?.({ layout: { ...(attrs.layout || {}), width: half ? 'full' : 'half' } })
  }
  /** Back from a size dragged by hand to the note's own width, and the height that goes with it. */
  const fullWidth = () => {
    updateAttributes?.({ layout: { ...(attrs.layout || {}), width: 'full', height: null } })
  }
  // "What happened next" (spec Phase 6 #2): VIEW-ONLY peek that extends an
  // anchored snapshot's window through today — anchorDate framing instead of
  // the replayCutoff, nothing persisted, the reader sees the aftermath and
  // toggles back. Local state on purpose: attrs never change, so the frozen
  // evidence stays frozen and a reload always reopens anchored.
  const [peek, setPeek] = useState(false)
  const canPeek = attrs.widgetId === 'chart' && decision.kind === 'live'
    && attrs.mode === 'snapshot' && attrs.params?.to != null
  const togglePeek = () => {
    // Entering the peek: a pending self-archive must never rasterize the
    // extended view as the permanent PNG — needsArchive gates on !peek below,
    // and resetting the once-latch re-arms the archive after the peek ends.
    if (!peek) archivedOnceRef.current = false
    setPeek(!peek)
  }

  const recapture = () => {
    // Clearing the archive re-arms the self-archive effect: fresh settle,
    // fresh PNG, fresh upload — an explicit re-freeze of what's shown NOW.
    // capturedAt is NOT touched: it is the EVIDENCE date the caption renders,
    // and re-stamping it relabeled March evidence "captured June" the moment
    // the user annotated it (panel finding).
    setPeek(false) // never archive the peeked (through-now) view
    archivedOnceRef.current = false
    updateAttributes?.({ fallback: null })
    setToolbarMsg('Taking the picture again…')
  }
  // Timeframe switch (chart embeds; spec Phase 4): re-anchor around the SAME
  // CENTER at the new tf — never jump to now. Explicit toolbar action = the
  // only kind of write an embed takes. Native tfs only: custom multipliers
  // fall through both durability rails (no to=, no warm) by design.
  // ── S3: the chart's ticker, from its header ───────────────────────────────────────────────
  // ⛔ Audit 2026-11-05, spec S3 (B7). The ticker could not be changed from the chart at all, and a
  // key typed over the selected chart REPLACED it (widgetEmbedNode.jsx's chartTypeToSearch plugin
  // now hands that key here instead). The header's ticker button is the Charts page's SymbolSearch;
  // a typed key opens it with that key (`openWith`), as on /charts.
  const canRetarget = attrs.widgetId === 'chart' && decision.kind === 'live' && !shareView
    && editor?.isEditable !== false && !frozen
  // (2026-12-22) On a computer the chart's own header carries the ticker search and the timeframes, as on the Charts
  // page, so the toolbar repeats neither; the touch tier keeps the toolbar's 44 px controls.
  // SymbolSearch's imperative handle, once its chunk has loaded. A ref plus a ready FLAG, never the
  // handle in state: the handle is a new object on every render, and storing it would loop.
  const symRef = useRef(null)
  const [symReady, setSymReady] = useState(false)
  const setSymApi = useCallback((h) => { symRef.current = h; setSymReady(Boolean(h)) }, [])
  const [chartReady, setChartReady] = useState(false)
  const setChartApi = useCallback((h) => { chartRef.current = h; setChartReady(Boolean(h)) }, [])
  const [pendingSearch, setPendingSearch] = useState(null)
  const switchSymbol = (sym) => {
    const next = resymbolChartParams(attrs, sym)
    if (!next) return
    // Drawings (a plan's entry/stop/target among them) were drawn on THIS ticker's prices; carrying
    // them to another would draw a plan at the wrong prices. Say so instead.
    if (Array.isArray(attrs.annotations) && attrs.annotations.length > 0) {
      setToolbarMsg(`This chart has drawings on ${attrs.params?.symbol}. Insert a new chart for ${next.params.symbol}.`)
      return
    }
    setPeek(false)
    archivedOnceRef.current = false
    barsReadyRef.current = false
    kickSnapshotWarm(next.params)
    updateAttributes?.({ params: next.params, searchText: next.searchText, fallback: null })
  }
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    const onType = (e) => {
      if (!canRetarget) {
        setToolbarMsg('This chart is fixed. Insert a new chart for another ticker.')
        return
      }
      setPendingSearch(e.detail?.text || '')
    }
    el.addEventListener(CHART_EMBED_TYPE_EVENT, onType)
    return () => el.removeEventListener(CHART_EMBED_TYPE_EVENT, onType)
  }, [canRetarget])
  useEffect(() => {
    if (pendingSearch == null) return
    if (symReady && symRef.current?.openWith) symRef.current.openWith(pendingSearch)
    else if (!(chartReady && chartRef.current?.openSymbolSearch?.(pendingSearch))) return
    setPendingSearch(null)
  }, [pendingSearch, symReady, chartReady])

  const switchTf = (newTf) => {
    // null: a custom favourite, which a note cannot keep (ChartEmbed checks: its chunk has the timeframe module, this one
    // must not: 2.7 KB on every Notebook first open, past the budget that gates every deploy)
    if (!newTf) {
      setToolbarMsg('A note chart uses the standard timeframes, 1m to 1M.')
      return
    }
    const next = retimeChartParams(attrs, newTf)
    if (!next) return
    // Refuse a switch the render chain can't serve live (e.g. 1m beyond its
    // 60-day wall): the archive shows the OLD tf, so relabeling it would lie.
    if (resolveEmbedRender({ ...attrs, params: next.params }).kind !== 'live') {
      setToolbarMsg('There is no data that far back at that timeframe.')
      return
    }
    // The old archive PNG shows the old tf — clear it so self-archive
    // re-freezes at the new one, and warm the new tf's history. The new tf's
    // bars haven't painted yet: reset the ready gate or the re-freeze could
    // rasterize the OLD tf mid-swap.
    setPeek(false) // a fresh window starts anchored
    archivedOnceRef.current = false
    barsReadyRef.current = false
    kickSnapshotWarm(next.params)
    updateAttributes?.({ params: next.params, searchText: next.searchText, fallback: null })
  }

  // The look (settings, indicators, header) is the MAIN chart's, drawn live (ChartEmbed.jsx, owner 2026-12-22): nothing
  // here stores or pulls it. Drawings are the note's own, so this copies the ticker's Charts-page drawings in.
  const syncFromMyChart = () => {
    // MERGE drawings by id — marks the user drew ON this embed (Draw mode
    // writes only the node's attrs) must survive; a wholesale replace with an
    // empty store destroyed them and the archive together (review finding).
    // A same-id /charts drawing wins (fresher); embed-only marks are kept.
    const fromStore = peekDrawings(attrsRef.current.params?.symbol)
    if (!fromStore.length) { setToolbarMsg('You have no drawings on this ticker in Charts.'); return }
    const storeIds = new Set(fromStore.map((d) => d?.id))
    const existing = Array.isArray(attrsRef.current.annotations) ? attrsRef.current.annotations : []
    archivedOnceRef.current = false
    updateAttributes?.({
      annotations: [...fromStore, ...existing.filter((d) => !storeIds.has(d?.id))],
      fallback: null,
    })
    setToolbarMsg('Copied your drawings from Charts.')
  }

  // A settings edit made on this chart went to the main chart; only this note's archived image is now stale. Clear it
  // and re-arm the self-archive (the switchTf idiom); its settle timer debounces rapid colour picks. Read live: a
  // read-only note or a chart whose image cannot be retaken keeps the image it has.
  const canRefreezeRef = useRef(false)
  canRefreezeRef.current = embedEditable && decision.kind === 'live' && attrs.mode === 'snapshot'
  const onLookEdited = useCallback(() => {
    if (!canRefreezeRef.current || !attrsRef.current.fallback) return
    archivedOnceRef.current = false
    updateAttributes?.({ fallback: null })
  }, [updateAttributes])

  const openEmbedSettings = () => chartRef.current?.openSettings?.()
  const openChartMenu = () => bodyRef.current?.querySelector('[data-more-door]')?.click()

  // Freeze: keep the chart as a REAL chart (never rasterize — a PNG loses
  // quality), just make it static — pointer-events off so there's
  // no crosshair and no scroll/zoom. It stays crystal clear because it's still
  // the live canvas. Resizable via the corner handle like any chart.
  const toggleFrozen = () => updateAttributes?.({ frozen: !frozen })

  // The app router's history, when the note is drawn inside it (null in a render outside any router).
  const routerHistory = useContext(UNSAFE_NavigationContext)?.navigator
  const openInCharts = () => {
    const path = chartsLinkPath({ symbol: attrs.params.symbol, tf: attrs.params.tf })
    if (routerHistory) routerHistory.push(path)
    else window.location.assign(path)
  }

  // Corner resize (all four corners). Live width/height are written straight to
  // the DOM during the drag (no React churn), then committed to attrs.layout on
  // release — so the size persists and re-renders match. First resize converts a
  // full/half preset into an explicit pixel size.
  const startResize = (corner) => (e) => {
    e.preventDefault(); e.stopPropagation()
    const frame = wrapRef.current
    const body = bodyRef.current
    if (!frame) return
    const startW = frame.getBoundingClientRect().width
    const startH = body ? body.getBoundingClientRect().height : height
    const startX = e.clientX, startY = e.clientY
    const signX = (corner === 'ne' || corner === 'se') ? 1 : -1
    const signY = (corner === 'sw' || corner === 'se') ? 1 : -1
    let liveW = startW, liveH = startH
    const minH = plot ? EMBED_MIN_H : CARD_MIN_H
    const prevMax = body?.style.maxHeight || ''
    const prevCursor = document.body.style.cursor
    document.body.style.cursor = (corner === 'ne' || corner === 'sw') ? 'nesw-resize' : 'nwse-resize'
    setResizing(true)
    const onMove = (ev) => {
      liveW = Math.max(EMBED_MIN_W, Math.min(EMBED_MAX_W, startW + signX * (ev.clientX - startX)))
      liveH = Math.max(minH, Math.min(EMBED_MAX_H, startH + signY * (ev.clientY - startY)))
      frame.style.width = `${liveW}px`
      if (body) body.style[plot ? 'height' : 'maxHeight'] = `${liveH}px`
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = prevCursor
      setResizing(false)
      if (body && !plot) body.style.maxHeight = prevMax
      const layout = { ...(attrsRef.current.layout || {}), width: Math.round(liveW) }
      // A card that is as high as its words keeps that, unless its lower edge was dragged.
      if (plot || Math.abs(liveH - startH) > 4) layout.height = Math.round(liveH)
      updateAttributes?.({ layout })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // ── Self-archive + capture-time warm (the durability pipeline) ────────────
  // A freshly-inserted snapshot has no archive yet: once the live render has
  // settled, rasterize the embed, upload through the note-image pipeline, and
  // patch fallback onto the node (autosave persists it). Fire the bars warm
  // immediately so the (symbol, tf) history lands in the forever-store.
  // Owner-editing sessions only (editor.isEditable) — a reader never uploads.
  // inView gates the archive too (review finding): below the fold the body
  // holds only the grey loading skeleton — rasterizing THAT would upload a
  // blank PNG as the permanent archive. The settle clock starts once the
  // live component is actually mounting.
  // !peek: the aftermath view must never become the permanent archive PNG.
  // !shareView: a public reader never uploads anything.
  // Notebook widgets (fix round 1): public pages render an embed from its archived image only
  // (shareView keeps every embed on `fallback`; ReadOnlyNote stamps it). So an ACCOUNT snapshot kind
  // may be archived only while the member has it shared: never while private, and switching share
  // off clears `fallback` in the same write (updateSnapshotParams) and does not re-archive.
  // W10-R56: a ready-made dedicated kind is private whatever `share` says, so it is never archived to an image.
  const archiveAllowed = (attrsNow) => !isDedicatedKind(attrsNow?.widgetId)
    && (widgetKind(attrsNow?.widgetId)?.account !== true || attrsNow?.params?.share === true)
  const needsArchive = decision.kind === 'live' && !attrs.fallback?.url && attrs.mode === 'snapshot' && inView && !peek && !shareView
    && archiveAllowed(attrs)
  useEffect(() => {
    if (!needsArchive || archivedOnceRef.current) return undefined
    archivedOnceRef.current = true
    // The warm needs no note context and the server rail is bounded/throttled
    // — fire it the moment a fresh snapshot mounts.
    kickSnapshotWarm(attrs.params)
    let timer = null
    let retries = 0
    // The body is showing one of the NOT-the-live-widget frames (placeholder
    // chip, grey skeleton, an archived image) rather than the widget itself.
    // Reading the MARKUP, not component state, is the point: every route to a
    // fallback — !inView, Suspense, a thrown render caught by the error
    // boundary — lands here without the archive having to enumerate them.
    const showingFallback = () => showsUnavailableFrame(bodyRef.current)
    const fire = async () => {
      // Don't rasterize a chart that hasn't painted its bars yet — the settle
      // clock alone once archived a candle-less frame (live finding). After
      // the retry budget, capture anyway: non-chart live embeds have no bars
      // signal, and a best-effort late frame beats no archive at all.
      if ((!barsReadyRef.current || showingFallback()) && retries < ARCHIVE_MAX_RETRIES) {
        retries += 1
        timer = setTimeout(fire, ARCHIVE_RETRY_MS)
        return
      }
      // ⛔ …but the fallback check does NOT expire into "capture anyway".
      // `barsReadyRef` is sticky within a mount, so on a RE-capture the bars
      // gate is already satisfied and the budget above would wave a placeholder
      // straight through — freezing "snapshot image not captured yet" as the
      // permanent evidence PNG (observed in prod, 2026-08-16). No archive is
      // strictly better than a wrong one: the embed still renders live, and
      // clearing the once-latch re-arms the whole pipeline on the next open.
      if (showingFallback()) {
        archivedOnceRef.current = false
        console.debug('[widget-embed] archive skipped (body is a fallback, not the live widget)')
        return
      }
      // Resolve the gates HERE, after the settle window — node-view effects
      // can run before the page's onCreate stamps editor.storage, and gating
      // at effect time silently killed the archive on every mount.
      const noteId = editor?.storage?.uctJournalWidgets?.noteId
      if (!noteId || editor?.isEditable === false) {
        archivedOnceRef.current = false
        console.debug('[widget-embed] archive skipped (noteId=%s editable=%s)', noteId, editor?.isEditable)
        return
      }
      try {
        const blob = await captureElementPng(bodyRef.current)
        if (!blob) return
        const up = await storeFallbackImage(noteId, blob)
        // The capture and upload are async: a member who switched an account widget's share OFF
        // meanwhile must not get the image stamped back on.
        if (!archiveAllowed(attrsRef.current)) {
          archivedOnceRef.current = false
          return
        }
        updateAttributes?.({ fallback: { url: up.url, w: up.width || null, h: up.height || null } })
      } catch (e) {
        // Best-effort: the embed stays live; the next editing session retries.
        archivedOnceRef.current = false
        console.debug('[widget-embed] archive failed: %s', e?.message || e)
      }
    }
    timer = setTimeout(fire, ARCHIVE_SETTLE_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsArchive, editor, inView, archiveEpoch])

  // ⛔ The W10.7 / W8.7 walk fix: on a public page a BUILT widget is drawn from its params, which the server reduced
  // and relabelled (public_note_payload: the result only, a note's title as "Note 1", an account as "Account 1"),
  // NEVER from its archived image. That image is a picture of the member's editor: their real note titles, folder and
  // account names, and their own controls. The server no longer sends it; this branch never shows one either (an
  // older server's, or a hand-made body's), and its fallback is the caption line, never the image.
  const builtPublic = shareView && attrs.widgetId === 'builtWidget'
  const archived = attrs.fallback?.url && !builtPublic
    ? <ArchivedImage attrs={attrs} />
    : <PlaceholderChip attrs={attrs} reason={decision.reason} shareView={shareView} />

  // ── Per-embed annotations (drawings + text saved ON the snapshot) ────────
  // Draw mode mounts StockChart's controlled annotation toolbar inside the
  // embed; every add/edit/remove streams into attrs.annotations (autosave
  // persists), renders read-only on later opens, and never touches the
  // global /charts drawing store — frozen evidence stays frozen.
  const [annotate, setAnnotate] = useState(false)
  // A search asked for while drawing is dropped, never opened later behind Done (fix round 1).
  useEffect(() => { if (annotate && pendingSearch != null) setPendingSearch(null) }, [annotate, pendingSearch])
  // Marks changed this draw session → the stored archive PNG no longer shows
  // what the reader sees. Cleared when the exit re-freeze fires.
  const annotationsDirtyRef = useRef(false)
  const handleAnnotationsChange = useCallback(
    (drawings) => {
      annotationsDirtyRef.current = true
      updateAttributes?.({ annotations: Array.isArray(drawings) ? drawings : [] })
    },
    [updateAttributes],
  )
  const toggleAnnotate = () => {
    const exiting = annotate
    if (!exiting) setPeek(false) // draw on the EVIDENCE window, never the peek
    setAnnotate(!annotate)
    // Done after changed marks: re-arm the self-archive so the fallback
    // re-freezes WITH the drawings — otherwise annotations exist only on the
    // live render path and vanish the day the embed degrades to its image.
    // Snapshot mode only: self-archive never runs for mode:'live' (clearing
    // there would orphan the archive); toggleLive's freeze re-freezes instead.
    if (exiting && annotationsDirtyRef.current) {
      annotationsDirtyRef.current = false
      if (attrs.mode === 'snapshot') recapture()
    }
  }
  // The drawing overlay owns window keydown while editable — Ctrl+Z/V/Escape
  // get preventDefault'd page-wide, and its input guard exempts only
  // INPUT/TEXTAREA, NOT the contenteditable prose editor. Draw mode left on
  // while writing would eat the editor's undo. Returning the caret to the
  // prose is a natural Done — exit draw mode, re-freezing the archive if
  // marks changed, exactly like the button.
  useEffect(() => {
    if (!annotate || typeof editor?.on !== 'function') return undefined
    const exit = () => {
      setAnnotate(false)
      if (annotationsDirtyRef.current) {
        annotationsDirtyRef.current = false
        if (attrs.mode === 'snapshot') recapture()
      }
    }
    editor.on('focus', exit)
    return () => editor.off('focus', exit)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotate, editor])

  // ⚰️ Wave 13 lane 13H-3 had a Draw-mode toolbar-clearance MEASUREMENT here
  // (`drawClearance` + a `useLayoutEffect` reading the floating ChartToolbar's
  // bottom edge) feeding `widgetEmbedCore.annotateEffectiveHeight`. **13H-4
  // removed both**: the complete fix is StockChart's own MobileDrawBar swap
  // (passed below via `mobileDrawBar`), which replaces the floating desktop
  // toolbar with a fixed-height, bottom-docked, single-row strip on a coarse
  // pointer — there is nothing left to measure or grow the embed around. See
  // widgetEmbedCore.js's `EMBED_MAX_H` comment and wave13-13h4.md §3-4.
  //
  // `isCoarsePointer` stays: it is what decides whether THIS note's chart embed
  // asks StockChart for MobileDrawBar at all (same read the 13H-3 effect used).
  const isCoarsePointer = useCoarsePointer()
  const touchTier = useIsTouch()      // 1024 px and below
  // S12 (M9 point 2): at phone width a chart embed is a compact header over a readable chart: the ticker and
  // timeframe, and the menu, which holds Draw, Plan, Replay and Insights (Chart IQ and the auto-labels, OFF until
  // asked; view-only, nothing is saved). A tap on the chart opens it full screen in the phone /charts app.
  const phoneChart = usePhoneWidth(attrs.widgetId === 'chart' && !shareView)
  const phoneMode = phoneChart && !annotate
  const [insightsOn, setInsightsOn] = useState(false)
  // ⛔ Fix round 1 (review 1, CRITICAL): the archive PNG is the note's permanent evidence (the public page and every
  // unavailable render show it), so it is taken from the FULL render whatever the device. While an archive is due on
  // an editable note, the chart renders as on a desktop (watermark, Chart IQ, labels, no tap layer); phone mode
  // applies once the image is stored. The tap layer is also excluded from the raster itself (data-archive-exclude).
  const archivePending = needsArchive && editor?.isEditable !== false
  const phoneRender = phoneChart && !archivePending
  // 13H-2: the chart-plan doors, gate-checked at render (the latch never moves mid-tab).
  const planDoors = attrs.widgetId === 'chart' && decision.kind === 'live' && !shareView
    && editor?.isEditable !== false && !frozen && chartPlanEnabled()

  // ── The card's rows, in its one "…" ─────────────────────────────────────────────────
  // First what the piece inside brings (`bodyRows`), then what the card itself can do, each under its own guard:
  //  - Live prices: only a widget that can follow the market.
  //  - Show up to today: the VIEW-ONLY "what happened next" peek on an anchored chart snapshot. Nothing is written, a
  //    reload reopens anchored.
  //  - Open in Charts: the REVERSE of the capture flow, inside the app's router, so a pending autosave is never raced
  //    by a document unload.
  //  - Refresh the saved picture: only where a NEW picture can be taken. For image-only widget types the picture IS the
  //    capture, and clearing it would destroy the only one with nothing to take it again.
  //  - Chart settings: the member's ONE chart. On a computer the chart's own header has them.
  //  - Indicators, scale, alert: the plot's own menu, which a computer opens with a right-click. On a phone it is in the
  //    chart at full screen.
  const isChart = attrs.widgetId === 'chart'
  const isLiveChart = isChart && decision.kind === 'live' && !shareView
  const snapshotEmbed = isSnapshotKind(attrs.widgetId)
  const tools = isLiveChart && embedEditable && !frozen           // Draw, Plan and Replay
  // On touch the tools stand in a row above the plot, which is the chart's header there: always for a chart that can be
  // changed, and on a phone for every chart (the plot has none of its own).
  const headRow = touchTier && isLiveChart && (tools || phoneRender)
  const ownHead = headRow && tools && !phoneChart && !archivePending
  const folded = phoneMode || (headRow && wrapWidth > 0 && wrapWidth < TOOLS_MIN_W)
  const cardRows = !embedEditable ? [] : [
    folded && tools && { label: 'Draw', icon: 'edit', run: toggleAnnotate },
    folded && planDoors && { label: 'Plan', icon: 'ruler', run: () => setPlanOpen((o) => !o) },
    folded && planDoors && { label: 'Replay', icon: 'play', run: () => setReplayOpen(true) },
    phoneMode && phoneRender && isLiveChart && { label: 'Insights on the chart', tick: insightsOn, run: () => setInsightsOn((o) => !o) },
    !frozen && widgetMeta(attrs.widgetId)?.liveCapable === true && { label: 'Live prices', tick: attrs.mode === 'live', run: toggleLive },
    !frozen && canPeek && { label: 'Show up to today', tick: peek, run: togglePeek },
    isChart && attrs.params?.symbol && { label: 'Open in Charts', icon: 'chart', run: openInCharts },
    tools && touchTier && { label: 'Chart settings', icon: 'sliders', run: openEmbedSettings },
    tools && touchTier && !phoneMode && { label: 'Indicators, scale, alert', icon: 'more', run: openChartMenu },
    tools && { label: 'Copy my drawings from Charts', icon: 'copy', run: syncFromMyChart },
    !phoneChart && { label: 'Half width', tick: half, line: true, run: toggleWidth },
    !phoneChart && sizedWidth != null && { label: 'Full width', icon: 'columns', run: fullWidth },
    tools && !folded && { label: 'Show Draw, Plan and Replay', tick: toolsShown, run: () => setToolsShown((o) => !o) },
    decision.kind === 'live' && (frozen || !snapshotEmbed) && { label: 'Freeze', tick: frozen, run: toggleFrozen },
    !frozen && decision.kind === 'live' && archiveAllowed(attrs) && { label: 'Refresh the saved picture', icon: 'camera', run: recapture },
  ].filter(Boolean)
  const rows = !bodyRows?.length ? cardRows
    : [...bodyRows, ...cardRows.map((row, i) => (i === 0 ? { ...row, line: true } : row))]
  const menu = !annotate && (
    <CardMenu rows={rows} editor={editor} getPos={getPos} move={embedEditable && touchTier}
      onRemove={embedEditable ? () => deleteNode?.() : null}
      buttonProps={{ 'data-tour': 'chart-embed-more' }} />
  )
  // A chart's one small date: the day it stops at, or that it follows the market. Every other card says its own in its head.
  const chartDay = isLiveChart ? isoDayText(etDayOf(attrs.params?.to)) : null
  const stamp = isLiveChart && (attrs.mode === 'live' ? 'Live' : peek ? 'Up to today' : chartDay ? `as of ${chartDay}` : null)
  const stampLine = stamp && !annotate && <span className={styles.stamp} data-card-stamp="">{stamp}</span>
  const drawTools = tools && !folded && (annotate || toolsShown)
  const toolButtons = tools && (<>
    {/* Draw mode: Done exits; the marks are already saved with every stroke. It is the only control there: the chart's
        own drawing toolbar owns the top of the plot, and a Remove next to a drawing gesture is a misclick. */}
    {(drawTools || annotate) && (
      <button type="button" className={`${styles.toolBtn} ${annotate ? styles.toolBtnActive : ''}`} onClick={toggleAnnotate} data-export-exclude=""
        data-tour="chart-plan-draw" title={annotate ? 'Stop drawing' : 'Draw on this chart. The marks are saved in this note.'}>
        {annotate ? 'Done' : 'Draw'}
      </button>
    )}
    {/* 13H-2: the drawn plan (roles, R:R + size, alerts) and "what happened next". */}
    {drawTools && !annotate && planDoors && (
      <button type="button" className={`${styles.toolBtn} ${planOpen ? styles.toolBtnActive : ''}`} onClick={() => setPlanOpen((o) => !o)} data-export-exclude=""
        data-tour="chart-plan-open" aria-expanded={planOpen} title="Mark your lines as entry, stop and target, and size the trade">
        Plan
      </button>
    )}
    {drawTools && !annotate && planDoors && (
      <button type="button" className={styles.toolBtn} onClick={() => setReplayOpen(true)} data-export-exclude=""
        data-tour="chart-plan-replay" title="Replay what came after this note, bar by bar">
        Replay
      </button>
    )}
  </>)

  let body = archived
  if (builtPublic) {
    const Built = EMBED_COMPONENTS.builtWidget
    body = (
      <EmbedErrorBoundary fallback={archived}>
        <Suspense fallback={<CardWaiting attrs={attrs} />}>
          <Built attrs={attrs} height="auto" editable={false} shareView />
        </Suspense>
      </EmbedErrorBoundary>
    )
  } else if (decision.kind === 'live' && !shareView) {
    const Live = EMBED_COMPONENTS[attrs.widgetId]
    const waiting = <CardWaiting attrs={attrs} height={plot ? height : null} />
    body = !Live ? archived : !inView ? waiting : (
      <EmbedErrorBoundary fallback={archived}>
        <Suspense fallback={waiting}>
          <Live
            ref={attrs.widgetId === 'chart' ? setChartApi : undefined}
            attrs={attrs}
            height={plot ? height : (attrs.widgetId === 'visual' && setByHand) || 'auto'}
            annotate={annotate}
            onAnnotationsChange={annotate ? handleAnnotationsChange : null}
            onBarsReady={handleBarsReady}
            crosshairBus={crosshairBus}
            peekToNow={canPeek && peek}
            {...(attrs.widgetId === 'chart' ? {
              onLookEdited,
              onSymbolChange: canRetarget && !annotate ? switchSymbol : null,
              onTfChange: canRetarget && !annotate ? switchTf : null,
              ownHead,
            } : null)}
            // 13H-4: the complete fix for the touch Draw-mode bug 13H-3 worked
            // around by growing the embed — give StockChart's annotationsEditable
            // branch the same MobileDrawBar swap showDrawingTools already has, on
            // a coarse pointer (`isCoarsePointer`, above). Only chart embeds in
            // Draw mode ask for it; every other widget type ignores an unused prop.
            mobileDrawBar={annotate && isCoarsePointer}
            {...(attrs.widgetId === 'chart' && phoneRender ? { phoneMode: true, insights: insightsOn } : {})}
            {...(attrs.widgetId === 'marketcontext' ? { setParams: captureEmbedParams, editable: embedEditable, embedFrozen: frozen } : {})}
            {...(isSnapshotKind(attrs.widgetId) ? { editable: embedEditable, onUpdateParams: updateSnapshotParams, uid: editor?.storage?.uctJournalWidgets?.uid } : {})}
            // Wave 8 (Task 8.14): a built widget's ⋯ menu opens the builder at this node (editor + getPos).
            {...(attrs.widgetId === 'builtWidget' ? { editor, getPos, shareView } : {})}
          />
        </Suspense>
      </EmbedErrorBoundary>
    )
  }

  const drawn = decision.kind === 'live' && !shareView
  const bodyStyle = attrs.widgetId === 'visual' || !(drawn || builtPublic) ? undefined
    : plot ? { height } : { maxHeight: setByHand || CARD_MAX_H, overflow: 'auto' }
  const phoneTitle = attrs.params?.symbol ? `${attrs.params.symbol} · ${chartTfWord(attrs.params.tf)}` : null
  return (
    <NodeViewWrapper
      ref={wrapRef}
      data-tour="chart-embed"
      className={`${styles.frame} ${sizedWidth ? styles.sized : (half ? styles.half : styles.full)} ${selected ? styles.selected : ''} ${annotate ? styles.annotating : ''} ${resizing ? styles.resizing : ''} ${frozen ? styles.frozen : ''}`}
      style={sizedWidth ? { width: sizedWidth } : undefined}
      data-widget-embed-view={attrs.widgetId || 'unknown'}
      data-snapshot-embed={snapshotEmbed ? 'true' : undefined}
      // Final polish: in phone chart mode the compact header is a row ABOVE the plot, never laid over it.
      data-phone-chart={phoneMode && phoneRender ? 'true' : undefined}
    >
      {isLiveChart ? ((tools || headRow || embedEditable) && (
        // ONE Tab stop for the whole row (the toolbar pattern): Left and Right move inside
        // it, Home and End jump to its ends. Tabindex only; hover and touch are untouched.
        <div className={`${styles.toolbar} ${headRow ? styles.headRow : styles.onPlot}`} contentEditable={false}
          role="toolbar" aria-label="Chart tools"
          ref={toolbarRoving.ref} onKeyDown={toolbarRoving.onKeyDown} onFocus={toolbarRoving.onFocus}>
          {headRow && phoneRender && phoneTitle && <span className={styles.phoneTitle} data-phone-chart-title="">{phoneTitle}</span>}
          {/* S3: the ticker button -- the Charts page's SymbolSearch. A key typed over the
              selected chart opens it with that key. */}
          {ownHead && !annotate && canRetarget && attrs.params?.symbol && (
            <span className={styles.tickerBtn} data-tour="chart-embed-ticker">
              <EmbedErrorBoundary fallback={null}>
                <Suspense fallback={<span className={styles.toolBtn} aria-hidden="true">{attrs.params.symbol}</span>}>
                  <SymbolSearch
                    ref={setSymApi}
                    sym={attrs.params.symbol}
                    onSymbolChange={switchSymbol}
                    hideIcon
                    labelColor="var(--set-bright)"
                    ariaLabel={`Chart ticker, ${attrs.params.symbol}. Change it`}
                  />
                </Suspense>
              </EmbedErrorBoundary>
            </span>
          )}
          {/* The timeframe: native ones only (a custom one skips both durability rails). A switch re-anchors around the
              same moment. */}
          {ownHead && !annotate && canRetarget && (
            <span className={styles.tfBtn} data-tour="chart-embed-timeframe">
              <ChoiceMenu ariaLabel="Timeframe" value={String(attrs.params?.tf ?? 'D')} options={TF_CHOICES} onChange={switchTf}
                btnClassName={styles.tfPick} />
            </span>
          )}
          {headRow && stampLine}
          {headRow && <span className={styles.gap} />}
          {toolButtons}
          {/* A reader's chart on a phone has no menu, so Insights (view-only) is its own button. */}
          {headRow && phoneRender && !embedEditable && (
            <button type="button" className={`${styles.toolBtn} ${insightsOn ? styles.toolBtnActive : ''}`} aria-pressed={insightsOn} data-export-exclude=""
              onClick={() => setInsightsOn((o) => !o)} title="Chart IQ and the pattern labels, on this screen only">
              Insights
            </button>
          )}
          {menu}
        </div>
      )) : (
        <div className={`${styles.toolbar} ${styles.corner}`} contentEditable={false}>{menu}</div>
      )}
      {!headRow && stampLine}
      {/* Explicit pixel height + inline-size containment: every workspace
          widget root is height:100% and several use @container queries — a
          content-sized notebook parent collapses them to zero without this. */}
      {/* data-widget-embed-body: the ONE marker widgetEmbedNode.jsx's stopEvent
          reads to tell ProseMirror "this click is mine" (see that file's
          comment for the full mechanism — the 13H-2 draw-mode focus-steal
          fix). Its VALUE is "draw" exactly while Draw mode is on: only then does
          stopEvent keep the click from the editor; otherwise a click on the body
          selects the block. Keep this attribute on whatever element wraps the live
          chart/drawing surface; moving the ref without moving the marker
          reopens the bug silently. */}
      <div ref={bodyRef} data-widget-embed-body={annotate ? 'draw' : ''} className={styles.body} style={bodyStyle}>
        <CardMenuContext.Provider value={setBodyRows}>{body}</CardMenuContext.Provider>
        {/* S12: tap the chart to open it full screen in the phone /charts app, on this ticker and timeframe
            (lib/chartDeepLink.js, the same link as More > Open in Charts). The width is read again at the tap. */}
        {phoneMode && phoneRender && attrs.params?.symbol && (
          <PhoneOpen
            href={chartsLinkPath({ symbol: attrs.params.symbol, tf: attrs.params.tf })}
            label={`Open ${attrs.params.symbol} ${chartTfWord(attrs.params.tf)} full screen`}
          />
        )}
      </div>
      {planDoors && inView && (
        <EmbedErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <ChartPlanPanel
              attrs={attrs}
              noteId={editor?.storage?.uctJournalWidgets?.noteId || null}
              updateAttributes={updateAttributes}
              open={planOpen}
              replayOpen={replayOpen}
              onCloseReplay={() => setReplayOpen(false)}
            />
          </Suspense>
        </EmbedErrorBoundary>
      )}
      {/* What the card has to say for a moment (a limit, a refusal, a copy that landed). Mounted empty and filled: a live
          region that comes in with its words is generally not read. */}
      {embedEditable && <p className={toolbarMsg ? styles.said : styles.unseen} role="status">{toolbarMsg}</p>}
      {/* The keys a selected chart answers, for a screen reader: said once, when it is selected. */}
      {isChart && embedEditable && !(phoneMode && phoneRender) && (
        <p className={styles.unseen} aria-live="polite" data-chart-hint>
          {!selected ? '' : canRetarget
            ? 'Selected · type a ticker to switch it (for example A, M, D) · Del removes the chart · Esc back to writing'
            : 'Selected · Del removes the chart · Esc back to writing'}
        </p>
      )}
      {attrs.caption ? <div className={styles.caption}>{attrs.caption}</div> : null}
      {attrs.widgetId === 'chart' && !shareView && notebookFlag('notebook_ta_fingerprint_enabled') === true && (
        <EmbedErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <FingerprintPanel attrs={attrs} updateAttributes={updateAttributes} editor={editor} />
          </Suspense>
        </EmbedErrorBoundary>
      )}
      {/* Bottom-right resize handle (editable + not drawing) — works on live
          charts and frozen images alike. */}
      {editor?.isEditable !== false && !annotate && (
        <div className={`${styles.resizeHandle} ${styles.hSE}`} onPointerDown={startResize('se')} aria-hidden="true" />
      )}
    </NodeViewWrapper>
  )
}
