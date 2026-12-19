// app/src/components/chart/SymbolSearch.jsx — Clickable symbol badge + centered symbol-search modal
import { memo, useState, useRef, useEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react'
import { createPortal } from 'react-dom'
import CompanyLogo from '../CompanyLogo'
import uctMark from '../intro/assets/compass-mark.webp'
import styles from './SymbolSearch.module.css'
import { POPULAR_RESULTS, CHIPS, INDICES_PRESET, TYPE_LABEL, matchQ, rowIdentity, shownTicker, isBreadthRow, breadthChipRows, canonicalTicker } from './symbolSearchModel'
import useMarketIndicators from '../../hooks/marketIndicatorRegistry'
import { ensureTickerUniverse, ensureCommonShares, ensureEtfs, isKnownTicker, uniqueCompletion, hasLongerCompletion, noteTickerUniverseVersion, rankedCompletions } from '../../lib/tickerUniverse'
import { historyScore } from '../../lib/typedHistory'
import { localSuggestionRows, hasLocalRows, mergeServerRows, typedFirst } from './localSuggestions'
import { useTypedLocalReport, useTypedExactReport, typedDominant } from './typedLocal'
import { buildingRatio, ratioRows, typedLegs, typedRatio, unfinishedRatio, COMMON_LEGS, RATIO_OPERATORS, RATIO_PRESETS } from './ratioSearch'
import { isRatioSymbol, parseRatio } from '../../lib/ratioSymbol'
import { noteTypedText, resetTypedText, typedGateMs } from './typedPace'
import { noteTypingText, endTypingBurst } from '../../utils/typingBurst'
/** How long a typed ratio with a symbol this page does not know rests before it is prepared. */
const TYPED_RATIO_REST_MS = 120
// Re-exported: `POPULAR_RESULTS` has existing importers that reach for it here.
export { POPULAR_RESULTS }

// Default suggestions shown when the input is empty. Hardcoded names so the
// empty-state list always shows them even before the ticker_meta cache fills.


// Render `text` with every case-insensitive occurrence of the typed query wrapped in
// a gold `.hit` span (TradingView highlights the matched term; ours is gold).
// How long the typed text must hold still before the host is told (see onTypedIntent).
// LONGER than a typist's inter-key gap (~70-120 ms) on purpose: a prefix on the way to the
// ticker (G, GO, GOO, GOOG) is not intent, and warming it is cache churn plus, when the
// today-pack is unusable, a wasted /api/bars request.
export const TYPED_INTENT_SETTLE_MS = 140
// ⭐ (2026-11-27, owner: "fully instant like deepvue", then "close to 30MS for everything always") How long the HIGHLIGHTED
// suggestion must stay highlighted before the host is told it (the same warm as the settled text: the chart fetches its
// covering page before Enter). ZERO: a highlighted row is a real ticker from the search, never a prefix being typed through,
// and a cold page takes 100-350 ms, so every millisecond waited here is one Enter can find. A newer highlight still cancels
// a pending one (the timer), and the chart's typed warm keeps one warm at a time.
export const HIGHLIGHT_INTENT_MS = 0
// ⛔ (review of #2938, T2) How long an EXACT ticker that can still grow (A -> AM -> AMZN, GOOG -> GOOGL) waits before it is
// told: typed through at a typist's pace it is cancelled by the next key, so single letters no longer start a warm (and
// up to three linked fetches) each. A ticker nothing longer starts with, and a unique completion, are told at once.
// ⭐ (2026-11-28, cold-arch 3.3 item 2: "prefetch every keystroke that spells a known ticker") ZERO. At a typist's pace
// (150-250 ms a key) the 80 ms settle fired A and AM anyway; it only held back the ticker the member stops on, by 80 ms.
// What bounds the fetches is the warm, not this pause: the chart's typed warm keeps ONE text live (a newer text aborts the
// older one's tail and its linked fetches, data/barStore/prefetch `typed` / `_linkedCtl`), and a cold daily key asks the
// edge's sealed history and only the newest rows of the origin.
export const EXACT_PREFIX_SETTLE_MS = 0
// (2026-11-28, zero-network plan 1.4) How many completions of the typed text the host is told (onTypedCandidates): the
// first takes the chart's typed slot and its hidden pane, the others are fetched to cover the view.
// ⭐ (2026-11-28, the lead's typed-prefetch budget) at most TWO: fast typing never has more than two symbols in flight
export const TYPED_CANDIDATES_K = 2
// ⭐ (2026-12-11, typed-switch requests on live production: ~10 /api/bars a typed switch for prefixes typed through, A and AM
// on the way to AMZN, and each text's top completion) HOW LONG THE TEXT MUST HOLD BEFORE THE HOST'S TYPED WARM ASKS THE
// ORIGIN (`originGate`, told with every intent and candidate list): the device's copy and the edge's pieces go at once, the
// server's bars, the linked charts' rows and the companions once the text held, or at Enter on it. A new text cancels it.
// `_EXACT_`: a text that IS a ticker, held 70 ms (the ABBA of 2026-12-11, 1 / 4 / 8 linked charts at 90 and 135 ms a key: 140 for
// it cost the 1-chart typist; 70 matched or beat production in every block, 4 linked at 90 ms a key 24/28 -> 28/28 within 60 ms).
export const TYPED_ORIGIN_HOLD_MS = 140
export const TYPED_ORIGIN_HOLD_EXACT_MS = 70
// (measurement only, the typed-switch ABBA) `localStorage['uct.typedOriginHold.measure'] = '<ms>,<exact ms>'`
const ORIGIN_HOLD_MEASURE_KEY = 'uct.typedOriginHold.measure'
function originHoldFor(exact) {
  try {
    const m = /^(\d{1,4}),(\d{1,4})$/.exec(String(globalThis.localStorage?.getItem(ORIGIN_HOLD_MEASURE_KEY) || ''))
    if (m) return Number(exact ? m[2] : m[1])
  } catch { /* no storage */ }
  return exact ? TYPED_ORIGIN_HOLD_EXACT_MS : TYPED_ORIGIN_HOLD_MS
}
/** A promise of `text` having held: true once `open()` (the hold passed, or Enter on it), false once `cancel()` (a new text,
 *  a close, another symbol chosen). Settles once. */
/** (review of #4891, L2) A told name as `submit` spells the chosen one (canonicalTicker: an alias or a breadth spelling). */
function toldName(x, breadthAll) {
  const c = canonicalTicker(String(x || ''), breadthAll)
  return String(c || x || '').toUpperCase()
}
export function makeOriginGate(text) {
  let settle = null
  const promise = new Promise((r) => { settle = r })
  const g = { text, promise, done: false }
  g.open = () => { if (!g.done) { g.done = true; settle(true) } }
  g.cancel = () => { if (!g.done) { g.done = true; settle(false) } }
  return g
}
/** (2026-12-11, typed-switch requests on live production: ~71 of a typed ticker's ~186 requests were the dropdown's logos,
 *  every result row of every text typed through) The result rows' logos are asked only once the text has held this long,
 *  and only for the rows on screen (`logoRowsOnScreen`); a scroll releases the rows it brings in. */
export const LOGO_HOLD_MS = 150
/** ⚡ (2026-12-16, the slow-PC rig at ~4x CPU: a typed key cost ~110 ms of main thread, 60-130 ms of it style and layout,
 *  and the keys and Enter queued behind it) HOW MANY RESULT ROWS A TYPED TEXT RENDERS AT ITS KEYSTROKE. Each key replaced
 *  the whole list (up to LOCAL_SUGGESTIONS_K = 40 new rows: G*, then GL*) while the list's box shows about nine. The rows
 *  past these are rendered when the member goes looking for them: a scroll of the list, or the highlight (arrow keys, the
 *  mouse) reaching the last row shown. An empty search's list is whole as before. */
export const TYPED_ROWS_FIRST = 12
/** How many leading rows of `list` are on screen or above it (the list's box plus `pad` px below it). Read in a timer or a
 *  scroll, never in a keystroke's commit. */
export function logoRowsOnScreen(list, pad = 60) {
  if (!list) return 0
  let bottom
  try { bottom = list.getBoundingClientRect().bottom + pad } catch { return 0 }
  let n = 0
  for (const el of list.children) {
    let top = 0
    try { top = el.getBoundingClientRect().top } catch { top = 0 }
    if (top >= bottom) break
    n++
  }
  return n
}
/** (2026-11-28) The candidates are told once the text has held this long (a burst of keys, a paste in pieces: one report
 *  for the text it settles on). Below a typist's gap between keys (150-250 ms), so a typed ticker is still asked on its
 *  last key plus this. */
export const TYPED_CANDIDATES_DEBOUNCE_MS = 70

function highlighted(text, query, styles) {
  if (!text) return null
  const q = (query || '').trim()
  if (!q) return text
  const tl = text.toLowerCase()
  const ql = q.toLowerCase()
  if (!tl.includes(ql)) return text
  const parts = []
  let idx = 0, pos = tl.indexOf(ql, idx), k = 0
  while (pos !== -1) {
    if (pos > idx) parts.push(text.slice(idx, pos))
    parts.push(<span key={k++} className={styles.hit}>{text.slice(pos, pos + q.length)}</span>)
    idx = pos + q.length
    pos = tl.indexOf(ql, idx)
  }
  if (idx < text.length) parts.push(text.slice(idx))
  return parts
}

// T3 integrated chart header only (splitLabel): "SPY (State Street …)" renders as a ticker
// span + a name span so the header can style them apart. Same text content order, so the
// label still reads "SPY State Street …" to assistive tech. Anything that does not match
// the "TICKER (Name)" shape renders unchanged.
function splitSymLabel(label, customColor = false, reserveName = false) {
  const m = typeof label === 'string' ? /^(\S+) \((.+)\)$/.exec(label) : null
  // customColor: the member set a title colour — mark the spans so the header leaves it alone.
  const c = customColor ? { 'data-sym-custom': '' } : null
  // ⭐ (2026-11-29, zero shifts item 2) a name RESERVED for this symbol (its name was not known at the first render: a
  // first-ever symbol on this device) sits in a fixed room before and after it lands, so the row's fit, decided before the
  // paint, never changes when it lands (a longer name ellipsizes in the room)
  const r = reserveName ? { 'data-sym-name-reserve': '' } : null
  if (reserveName === 'whole') {
    // (review of #3350, A2) the company mode: the label IS the name (the symbol until it lands): one room for all of it
    if (typeof label !== 'string' || !label) return label
    return <span data-sym-name="" {...c} {...r}>{label}</span>
  }
  if (!m) {
    if (!reserveName || typeof label !== 'string' || !label) return label
    return <><span data-sym-ticker="" {...c}>{label}</span> <span data-sym-name="" {...c} {...r} aria-hidden="true" /></>
  }
  return <><span data-sym-ticker="" {...c}>{m[1]}</span> <span data-sym-name="" {...c} {...r}>{m[2]}</span></>
}

/** [[row, key]]: each result row with a key that names the ROW (its kind and ticker), stable while a keystroke moves it;
 *  a second row of the same kind and ticker is numbered. */
export function resultKeys(rows) {
  const seen = new Map()
  return (rows || []).map((r) => {
    const base = `${r._typed ? 'go:' : r.economic ? 'econ:' : ''}${r.ticker}`
    const n = seen.get(base) || 0
    seen.set(base, n + 1)
    return [r, n ? `${base}#${n}` : base]
  })
}

const SymbolSearch = forwardRef(function SymbolSearch({ sym, onSymbolChange, hideIcon = false, logoSym = null, brandLogo = false, displayLabel = null, fullLabel = false, splitLabel = false, reserveName = false, labelColor = null, boundsRef = null, themeVars = null, economic = false, ariaLabel = null, onTypedIntent = null, onTypedCandidates = null, onTypedLocal = null, onTypedExact = null, onTypedLegs = null }, ref) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, showResults] = useState(POPULAR_RESULTS)
  const [activeIdx, setActiveIdx] = useState(0)
  // the highlighted row, for a server answer that lands after the arrow keys moved it (localSuggestions: kept in place)
  const activeIdxRef = useRef(0)
  activeIdxRef.current = activeIdx
  // a search that warms the typed symbol holds the universe (a boolean: a new handler each render re-runs nothing)
  const warmsTyped = !!onTypedIntent
  const [chip, setChip] = useState('all')
  const [breadthPayload, setBreadthPayload] = useState(null)
  // ⭐ The breadth-derived market indicators (NYMO, NASI, US:MCO, the A/D ratios…) belong in
  // the Breadth chip too. Same once-per-session registry the chart itself reads.
  // ⛔ `rows` is a fresh `[]` on every render until the registry lands — read it only once
  // ready (then it is the cached array) or this memo, and the results effect keyed on it,
  // would re-run on every render.
  const marketIndicators = useMarketIndicators()
  const miRows = marketIndicators.ready ? marketIndicators.rows : null
  const breadthAll = useMemo(
    () => breadthChipRows(breadthPayload?.symbols, breadthPayload?.display_symbols, miRows),
    [breadthPayload, miRows])
  // ⭐ ECONOMIC SERIES — opt-in per surface (`economic`: a chart that can draw
  // one), loaded lazily, and present only once `/api/econ/catalog` answered 200
  // for this member (`econSearch.probeEconomic`). Until then — and forever on a
  // dark deploy — `econ` is null and this component is exactly what it was.
  const [econ, setEcon] = useState(null)
  const chips = useMemo(() => (econ ? econ.withEconomicChip(CHIPS) : CHIPS), [econ])
  const inputRef = useRef(null)
  const wrapRef = useRef(null)
  const listRef = useRef(null)
  // (2026-12-11) the text the result rows' logos were released for, and how many leading rows (LOGO_HOLD_MS above)
  const [logoAt, setLogoAt] = useState({ q: null, rows: 0 })
  // (TYPED_ROWS_FIRST) the chip and text whose whole list a scroll released
  const [rowsAllFor, setRowsAllFor] = useState(null)
  const abortRef = useRef(null)
  const dialogRef = useRef(null)
  // Was the highlighted row chosen by KEYBOARD (arrows)? Enter only honors a row when
  // this is true — a mouse hovering a row must NOT hijack Enter away from the typed
  // symbol (typing TSLA + Enter goes to TSLA even if the cursor sits on another row).
  const navByKbdRef = useRef(false)
  const lastIntentRef = useRef(null)   // the text last reported through onTypedIntent
  // the real tickers this open search has been answered with (ticker-search rows): typed text equal to one IS a ticker, so
  // it is reported at once (the first unambiguous match), not after the typing pause
  const knownRef = useRef(new Set())
  // The typing pause's timer. `submit` clears it: the Enter commit no longer re-renders the search (its teardown waits
  // for the frame), so a pause still running at Enter would otherwise report the entered text after the switch.
  const intentTimerRef = useRef(0)
  const originGateRef = useRef(null)   // (2026-12-11) the text's origin gate (makeOriginGate)
  // (review of #4891) the names told to the host under that gate (the text's intent, its candidate lists): choosing one of
  // them is the text's own choice, and opens the gate rather than cancelling the warm already running for it
  const toldUnderGateRef = useRef({ gate: null, names: new Set() })
  // (the gate reads the breadth catalogue for the text's shape only: its landing is no new text, and does not re-arm the hold)
  const breadthAllRef = useRef(null)
  breadthAllRef.current = breadthAll

  // Imperative open-with-text — used by ChartPane so typing a letter on the
  // chart opens the search with that letter already entered.
  const openRef = useRef(false)
  // ⭐ (2026-11-23, item 2, review of #2624 section 5) ENTER TAKES THE DIALOG OFF SCREEN IN ITS OWN TASK AND UNMOUNTS IT
  // AFTER THE CHARTS' FRAME. `submit` hides the portal root (display:none: out of rendering and out of the
  // accessibility tree) and takes the dialog's role and aria-modal off, so every reader of "a dialog is open"
  // (utils/modalOpen, the pane's type-to-search and the chart shortcuts; lib/topLayer) reads it closed from the Enter
  // task on; the React teardown (40 rows, the input, the blur layer's node) runs after the paint. `closingRef` holds
  // that pending teardown (a token; false when none, and on unmount). A reopen inside the gap (a letter typed on the
  // chart, the badge, the notebook embed's door, which calls openWith from an effect) cancels it and mounts a FRESH
  // dialog through a normal render (`mountKey`), which is what a reopen after the teardown shows. Not flushSync: inside
  // an effect React refuses to flush (react-dom 19 logs an error), and that door calls openWith from one.
  const closingRef = useRef(false)
  const [mountKey, setMountKey] = useState(0)
  openRef.current = open && !closingRef.current
  const reshow = () => {
    if (!closingRef.current) return
    closingRef.current = false
    // (review of #3719, L1) the close a choice started is called off: the search stays open, and its next close is its own
    typedSelectedRef.current = false
    setMountKey(k => k + 1)
    lastIntentRef.current = null
  }
  useEffect(() => () => { closingRef.current = false }, [])
  useImperativeHandle(ref, () => ({
    openWith: (text = '') => {
      // Append when already open so fast chart type-to-search keystrokes during the
      // async focus gap don't reset the query; fresh start when the box was closed.
      reshow()
      const wasOpen = openRef.current
      openRef.current = true
      setOpen(true)
      if (!wasOpen) setChip('all')
      setQuery(q => (wasOpen ? q + (text || '') : (text || '')).toUpperCase())
    },
  }), [])

  // ⭐ (2026-12-14, ./typedPace) THE TYPIST'S PACE: every change of the text is noted BEFORE any lane below arms its timer (an
  // effect runs in declaration order), so each lane's gate (typedGateMs) knows the gap this keystroke closed. A search that
  // opens starts the text again; the pace measured so far is the device's and is kept.
  const pacedOpenRef = useRef(false)
  useEffect(() => {
    // (2026-12-19, utils/typingBurst) THIS search closed (Enter, Escape, a result clicked): the typing burst ends. Only one that
    // was open: every other chart's search (a hidden layer's pane mounting) runs this effect closed, and ends nothing.
    if (!open) { if (pacedOpenRef.current) endTypingBurst('closed'); pacedOpenRef.current = false; return }
    if (!pacedOpenRef.current) { pacedOpenRef.current = true; resetTypedText() }
    noteTypedText(query)
    // (2026-12-19, utils/typingBurst) ...and the typing burst: work that is not the member's typing waits for its end
    noteTypingText(query)
  }, [open, query])

  // Focus the input once the modal is mounted.
  useEffect(() => {
    if (open && inputRef.current && document.activeElement !== inputRef.current) {
      inputRef.current.focus()
      const len = inputRef.current.value.length
      try { inputRef.current.setSelectionRange(len, len) } catch { /* */ }
    }
  }, [open, mountKey])

  // Close on Escape
  useEffect(() => {
    if (!open) return undefined
    const handler = (e) => { if (e.key === 'Escape' && !closingRef.current) { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [open])

  // Return focus to the chart when the modal CLOSES so type-to-search works again.
  const wasOpenRef = useRef(false)
  useEffect(() => {
    const justClosed = wasOpenRef.current && !open
    wasOpenRef.current = open
    if (!justClosed) return undefined
    const host = boundsRef?.current
    if (!host) return undefined
    const id = requestAnimationFrame(() => {
      const ae = document.activeElement
      if (!ae || ae === document.body) {
        try { host.focus({ preventScroll: true }) } catch { /* not focusable */ }
      }
    })
    return () => cancelAnimationFrame(id)
  }, [open, boundsRef])

  useEffect(() => {
    if (!economic || !open || econ) return undefined
    let alive = true
    import('./economic/econSearch')
      .then((m) => m.probeEconomic().then((ok) => { if (alive && ok) setEcon(m) }))
      .catch(() => { /* offline: no economic chip */ })
    return () => { alive = false }
  }, [economic, open, econ])

  // Fetch the full UCT breadth catalog once (on first open) so the Breadth chip has a
  // real list to preload + filter (works on any backend — independent of search).
  useEffect(() => {
    if (!open || breadthPayload) return undefined
    let alive = true
    fetch('/api/breadth-symbols')
      .then(r => (r.ok ? r.json() : { symbols: [] }))
      .then(d => {
        if (!alive) return
        setBreadthPayload({ symbols: d.symbols || [], display_symbols: d.display_symbols || {} })
      })
      .catch(() => { /* leave empty */ })
    return () => { alive = false }
  }, [open, breadthPayload])

  // Results. Indices + Breadth are OUR OWN closed universes → served entirely
  // client-side (empty-state preload + search both filter the curated/fetched list),
  // so their filter is exact regardless of the backend. Stocks/ETFs/All go to the
  // server; the chip type-filters the response (once the server labels a type).
  useEffect(() => {
    if (!open) return undefined
    navByKbdRef.current = false   // a fresh query/chip resets keyboard selection
    // ⭐ A RATIO BEING TYPED (`QQQ/SP`): everything below searches its LAST symbol and lists whole formulas (./ratioSearch)
    const b = buildingRatio(query)
    let rawRows = []
    const setResults = b ? (next) => { rawRows = typeof next === 'function' ? next(rawRows) : next; showResults(ratioRows(rawRows, b)) } : showResults
    const q = b ? b.leg : query.trim()
    const typeParam = chip === 'ratio' ? '' : (chips.find(c => c.key === chip)?.type || '')

    if (b && !q) {
      setResults(COMMON_LEGS)
      setActiveIdx(0)
      return undefined
    }
    if (chip === 'ratio' && !b) {
      setResults(RATIO_PRESETS.filter(r => matchQ(r, q)))
      setActiveIdx(0)
      return undefined
    }
    if (chip === 'index') {
      setResults(INDICES_PRESET.filter(r => matchQ(r, q)))
      setActiveIdx(0)
      return undefined
    }
    if (chip === 'breadth') {
      setResults(breadthAll.filter(r => matchQ(r, q)))
      setActiveIdx(0)
      return undefined
    }
    if (chip === 'economic' && !q) {
      setResults(econ ? econ.browseEconomicRows() : [])
      setActiveIdx(0)
      return undefined
    }
    if (!q) {
      setResults(typeParam ? POPULAR_RESULTS.filter(r => r.type === typeParam) : POPULAR_RESULTS)
      setActiveIdx(0)
      return undefined
    }
    // Instant lock so "Go to {typed}" + Enter always work with no network wait.
    // ⭐ (2026-11-28) ...and the tickers the text can become, from this browser's universe, in this same update
    // (localSuggestions.js): the list is right at the keystroke; the answer below only enriches it, never re-orders
    // what is under the cursor.
    // (this browser's copy is adopted synchronously here: the open's own effect below runs after this one)
    if (warmsTyped) { ensureTickerUniverse(); ensureCommonShares(); ensureEtfs() }
    const local = localSuggestionRows(q, { typeParam, score: historyScore })
    setResults(local || [{ ticker: q.toUpperCase(), name: null, _typed: true }])
    setActiveIdx(0)
    if (abortRef.current) abortRef.current.abort()
    const ctl = new AbortController()
    abortRef.current = ctl
    const url = `/api/ticker-search?q=${encodeURIComponent(q)}&limit=40${typeParam ? `&type=${typeParam}` : (econ ? '&type=all_economic' : '')}`
    const t = setTimeout(() => {
      fetch(url, { signal: ctl.signal })
        .then(r => {
          // (review of #2938) every answer names the universe version: a stale browser copy is replaced now
          try { noteTickerUniverseVersion(r.headers?.get?.('x-ticker-universe')) } catch { /* a check only */ }
          return r.ok ? r.json() : Promise.reject(r.status)
        })
        .then(j => {
          // ⛔ A SUPERSEDED OR ABORTED REQUEST IS NOT A RESULT (2026-11-23). A newer keystroke, Enter or the dialog
          // closing aborts it (this effect's cleanup); an answer that lands anyway must not replace the newer list.
          if (ctl.signal.aborted) return
          let arr = Array.isArray(j?.results) ? j.results : []
          // Client-side safety net: if a category is active AND the server labeled
          // types, keep only that type (so a stale/typeless server can't leak the
          // wrong category through). Typeless responses (old server) pass through.
          if (typeParam && arr.some(r => r.type)) arr = arr.filter(r => r.type === typeParam)
          for (const r of arr) if (r && !r.econ && typeof r.ticker === 'string') knownRef.current.add(r.ticker.toUpperCase())
          if (local) {
            // the list on screen came from the universe: the answer fills in names and adds what the browser does not
            // hold; the highlighted row (and every row above it) keeps its place
            const keep = navByKbdRef.current ? activeIdxRef.current : 0
            setResults((prev) => (hasLocalRows(prev) ? mergeServerRows(prev, arr, { keep, typed: q }) : prev))
            return
          }
          // (review of #3159) ROW 0 IS THE TYPED TEXT'S OWN ROW here too (a type chip, no universe held, nothing local
          // starts with it): the highlighted row is what Enter opens. Its exact ticker leads when listed, else "Go to"
          // leads, never a longer ticker (NVD typed, NVDA highlighted, Enter opening NVD)
          setResults(typedFirst(arr, q))
          setActiveIdx(0)
        })
        .catch(() => {
          // ...and its AbortError is not a failure: written, it rendered the search again right after Enter's switch,
          // and while typing it put "Go to {earlier text}" back under the newer text. A real failure still clears.
          if (ctl.signal.aborted) return
          if (local) return   // the universe's rows stay: a failed enrichment takes nothing off the screen
          setResults(typeParam ? [] : [{ ticker: q.toUpperCase(), name: null, _typed: true }])
          setActiveIdx(0)
        })
    }, 150)
    return () => { clearTimeout(t); ctl.abort() }
  }, [query, open, chip, breadthAll, econ, chips, warmsTyped])

  // (2026-12-11) THE TEXT'S ORIGIN GATE, before every effect that tells the host (they read it): opened once the text held
  // (TYPED_ORIGIN_HOLD_MS), cancelled by the next text or a close; Enter on the text opens it (submit)
  useEffect(() => {
    if (!open || !(onTypedIntent || onTypedCandidates)) return undefined
    const q = query.trim()
    const clean = q ? canonicalTicker(q, breadthAllRef.current) : ''
    if (!clean) return undefined
    const text = String(clean).toUpperCase()
    const g = makeOriginGate(text)
    originGateRef.current = g
    toldUnderGateRef.current = { gate: g, names: new Set() }
    let exact = false
    try { exact = knownRef.current.has(text) || isKnownTicker(text) === true } catch { exact = false }
    // (./typedPace) on a busy page, longer than the typist's gap: a prefix typed through asks the origin nothing
    const t = setTimeout(g.open, typedGateMs(originHoldFor(exact)))
    return () => { clearTimeout(t); if (originGateRef.current === g) originGateRef.current = null; g.cancel() }
  }, [query, open, onTypedIntent, onTypedCandidates])
  // (2026-12-11) THE RESULT ROWS' LOGOS ONCE THE TEXT HAS HELD: LOGO_HOLD_MS after the text (or its result list) last changed,
  // the rows on screen are released (`logoAt`); a text typed through asks for none. The empty search's popular list is
  // released the same way once the search has been open that long.
  // (the list's tickers, not its array: a re-list of the same rows is no new list)
  const logoListSig = Array.isArray(results) ? results.map((r) => r && r.ticker).join(',') : ''
  useEffect(() => {
    if (!open) return undefined
    const t = setTimeout(() => { setLogoAt({ q: query, rows: logoRowsOnScreen(listRef.current) }) }, LOGO_HOLD_MS)
    return () => clearTimeout(t)
  }, [open, query, logoListSig])
  // ...and rows the held text's list gains after the release (the search's own answer, landing in the same tick as the hold)
  // are released too, after the paint that shows them (a passive effect: no layout read inside a commit)
  useEffect(() => {
    if (!open || logoAt.q !== query) return
    const n = logoRowsOnScreen(listRef.current)
    if (n > logoAt.rows) setLogoAt({ q: query, rows: n })
  }, [open, query, logoAt, logoListSig])
  // ⭐ TYPE-TO-SEARCH WARM (2026-11-11): tell the host what is being typed, so the chart can
  // start fetching that symbol BEFORE Enter (see `warmTypedSymbol`), once the text has held
  // still for TYPED_INTENT_SETTLE_MS (prefixes typed through are not reported). Plain-ticker text only.
  useEffect(() => {
    if (!open || !onTypedIntent || chip === 'economic' || chip === 'breadth') return undefined
    const q = query.trim()
    if (!q) return undefined
    const clean = canonicalTicker(q, breadthAll)
    if (!clean || isRatioSymbol(clean) || !/^[A-Z0-9][A-Z0-9.^-]{0,11}$/i.test(clean) || clean.toUpperCase() === String(sym || '').toUpperCase()) return undefined
    const text = clean.toUpperCase()
    // ⭐ (2026-11-27, "close to 30MS for everything always") THE FIRST UNAMBIGUOUS MATCH, told NOW, not after the pause:
    // text that IS a ticker (the universe this browser holds, lib/tickerUniverse, or a ticker this search was answered
    // with: typing CRBG after CRB's answer listed it), or else the ONE ticker the text can still become (NVD -> NVDA). A
    // prefix that is itself a ticker (GOOG on the way to GOOGL) is warmed too; the chart's typed warm keeps one warm at a
    // time and the next text cancels it. Anything else waits for the pause, as before.
    const exact = knownRef.current.has(text) || isKnownTicker(text) === true
    const completion = exact ? null : uniqueCompletion(text)
    const target = completion && completion !== String(sym || '').toUpperCase() ? completion : text
    const now = exact || target !== text
    // ⛔ (2026-11-28, plan 1.4) TEXT THAT IS NO TICKER BUT HAS COMPLETIONS BELONGS TO THE CANDIDATE POOL (below): telling it
    // after the pause would take the chart's typed slot from the pool's top candidate (aborting it) for a prefix the chart
    // then calls 'unknown', and clear the hidden pane it had prepared.
    if (!now && onTypedCandidates && hasLongerCompletion(text) === true) return undefined
    // Once per text: a re-run for another reason (the breadth catalogue landing) is not new intent.
    if (lastIntentRef.current === target) return undefined
    // ⭐ (2026-12-14, ./typedPace) ...and on a busy page with a slow typist, never before the text outlasted the typist's gap:
    // a prefix that IS a ticker (G, GL on the way to GLD) was told at once and started its warm, its linked charts' reads
    // and its daily prepare in front of the next key. typedGateMs is the delay itself everywhere else.
    // ⭐ (2026-12-17, ./typedLocal typedDecided) ...BUT A DECIDED TEXT IS TOLD AT ONCE, never after the typist's gap: the ticker
    // itself with no longer ticker starting with it (AAPL), or the one ticker a prefix can become (NVD -> NVDA). Nothing the
    // member can still type makes another ticker of it, and its warm, its linked charts' reads and its hidden layers' name
    // are what the flip at Enter needs (at ~4x Enter came 1.1-1.5 gaps after the last key: the gap's hold reached it late).
    let decided = false
    // (2026-12-17, ./typedLocal typedDominant) ...or the ticker typed is many times busier than every longer one it starts (GLD)
    try { decided = text.length > 1 && (exact ? (target === text && (hasLongerCompletion(text) === false || typedDominant(text))) : target !== text) } catch { decided = false }
    const delay = decided ? 0 : typedGateMs(!now ? TYPED_INTENT_SETTLE_MS : (exact && target === text && hasLongerCompletion(text) === true ? EXACT_PREFIX_SETTLE_MS : 0))
    const t = setTimeout(() => {
      lastIntentRef.current = target
      const g = originGateRef.current
      if (g && toldUnderGateRef.current.gate === g) toldUnderGateRef.current.names.add(toldName(target, breadthAllRef.current))
      // ⭐ (2026-12-14) `exact`: the text IS this ticker (not its completion): the host asks the switch tails now (ChartPane)
      try { onTypedIntent(target, { originGate: g ? g.promise : null, ...(exact && target === text ? { exact: true } : {}), ...(decided ? { decided: true } : {}) }) } catch { /* a warm never breaks search */ }
    }, delay)
    intentTimerRef.current = t
    return () => clearTimeout(t)
  }, [query, open, chip, onTypedIntent, onTypedCandidates, breadthAll, sym])
  // ⭐ (2026-11-27) ...AND THE HIGHLIGHTED SUGGESTION: the row Enter would open (the top result as the member types, or the
  // one the arrow keys moved to), once it has stayed highlighted for HIGHLIGHT_INTENT_MS. A new highlight cancels the
  // pending one, and the chart's typed warm itself keeps one warm at a time (a newer symbol aborts the older one), so a
  // member arrowing down the list starts at most one fetch per pause. Once per symbol per open search, shared with the
  // settled text (lastIntentRef): the same ticker is never told twice.
  const hlRow = open ? results?.[activeIdx] : null
  // ⛔ Never the instant "Go to {text}" row: it is set on EVERY keystroke and IS the typed text, so warming it here would
  // report each prefix typed through (G, GO, GOO...). The settled-text effect above owns that text.
  const highlightedTicker = hlRow && !hlRow.econ && !hlRow._typed && typeof hlRow.ticker === 'string' ? hlRow.ticker.toUpperCase() : null
  useEffect(() => {
    // (only once the member has typed: the empty search's popular list is no intent)
    if (!open || !onTypedIntent || chip === 'economic' || chip === 'breadth' || !highlightedTicker || !query.trim()) return undefined
    if (!/^[A-Z0-9][A-Z0-9.^-]{0,11}$/.test(highlightedTicker) || highlightedTicker === String(sym || '').toUpperCase()) return undefined
    // a row from an earlier answer (results land after the typing pause) is not the text's: it must complete what is typed
    if (!highlightedTicker.startsWith(query.trim().toUpperCase())) return undefined
    // ⛔ (2026-11-28) ONLY THE ROW ENTER WOULD OPEN: one the arrow keys moved to (handleInputKey: a keyboard-selected row
    // below the top beats the typed text). The top result as the member types is NOT what Enter opens (Enter opens the
    // typed text), so warming it was an origin fetch per search answer for a chart Enter never shows, and it aborted the
    // typed text's own warm (one typed slot). The typed text's warm (above) covers the ticker being typed.
    if (!navByKbdRef.current || !(activeIdx > 0)) return undefined
    const t = setTimeout(() => {
      if (!openRef.current) return   // Enter (or a close) came first: nothing is reported after it
      // ⛔ (review of #4794, one rule with #4891's submit) A NAME TOLD UNDER THIS TEXT, ARROWED ONTO, OPENS THE TEXT'S GATE, as
      // Enter or a click on it would: the arrow is the member's choice (no text typed through), so the warm already running
      // for it (CRW told CRWD, its unique completion) asks the origin now, and is kept, not replaced by a second warm
      const og = originGateRef.current
      if (og && toldUnderGateRef.current.gate === og && toldUnderGateRef.current.names.has(toldName(highlightedTicker, breadthAllRef.current))) og.open()
      if (lastIntentRef.current === highlightedTicker) return   // told already: its warm is the one just released
      lastIntentRef.current = highlightedTicker
      try { onTypedIntent(highlightedTicker) } catch { /* a warm never breaks search */ }
    }, HIGHLIGHT_INTENT_MS)
    return () => clearTimeout(t)
  }, [highlightedTicker, open, chip, onTypedIntent, sym, query, activeIdx])
  // ⭐⭐ (2026-11-28, zero-network plan 1.4) ...AND THE TEXT'S LIKELIEST COMPLETIONS, ON EVERY KEYSTROKE AND ON A PASTE.
  // The effect above tells the host only text that IS a ticker or has ONE completion, so a ticker whose prefix others
  // share (CRB on the way to CRBG) was first fetched on its LAST key, ~150 ms before a typist's Enter. Now every change
  // of the text reports, at once (no pause), the first TYPED_CANDIDATES_K tickers of the universe that start with it,
  // ranked exact > this member's history (lib/typedHistory) > popularity > A-Z (lib/tickerUniverse rankedCompletions).
  // The host warms all of them and gives the first to the typed slot (ChartPane handleTypedCandidates). A paste is one
  // change: its exact ticker leads. Nothing while the universe is not held (the effect above keeps the old rules), for
  // the economic and breadth chips, or for text that is not ticker-shaped. Told again only when the list changes.
  const lastCandidatesRef = useRef('')
  const lastCandGateRef = useRef(null)
  useEffect(() => {
    if (!open || !onTypedCandidates || chip === 'economic' || chip === 'breadth') return
    const q = query.trim()
    // ⛔ a ratio's text completes no ticker, yet it names one: told `[]` here, the host took back the ratio it had just given
    // the hidden chart (onTypedLegs), and Enter redrew instead of flipping
    if (buildingRatio(q)) return undefined
    const clean = q ? canonicalTicker(q, breadthAll) : ''
    const shaped = !!clean && !isRatioSymbol(clean) && /^[A-Z0-9][A-Z0-9.^-]{0,11}$/i.test(clean)
    // ⛔ (2026-11-28) NEVER A ONE-LETTER PREFIX'S COMPLETIONS: "A" is no intent (it would fetch AAPL, AMZN ... for a
    // member typing ACGL). Only the letter itself when it IS a ticker (F, T, X).
    const up = shaped ? clean.toUpperCase() : ''
    const list = !shaped ? []
      : up.length === 1
        ? (isKnownTicker(up) === true && up !== String(sym || '').toUpperCase() ? [up] : [])
        : rankedCompletions(clean, TYPED_CANDIDATES_K, { score: historyScore, exclude: sym })
    const sig = list.join(',')
    // (2026-12-11) a text with no completions after one that had some (Backspace to nothing, a text no ticker starts with):
    // told `[]` once, so the host takes back the names it gave for the text the member deleted
    if (!list.length && !lastCandidatesRef.current) return undefined
    // (2026-12-11) ...and the same list again for a NEW text: its top one's origin asks wait on this text's gate
    const g = list.length ? originGateRef.current : null
    if (sig === lastCandidatesRef.current && (!list.length || g === lastCandGateRef.current)) return undefined
    const t = setTimeout(() => {
      if (!openRef.current) return   // Enter (or a close) came first
      lastCandidatesRef.current = sig
      lastCandGateRef.current = g
      if (g && toldUnderGateRef.current.gate === g) for (const x of list) toldUnderGateRef.current.names.add(toldName(x, breadthAllRef.current))
      try { onTypedCandidates(list, { originGate: g ? g.promise : null }) } catch { /* a warm never breaks search */ }
    }, typedGateMs(TYPED_CANDIDATES_DEBOUNCE_MS))   // (./typedPace: longer than a slow typist's gap on a busy page)
    return () => clearTimeout(t)
  }, [query, open, chip, onTypedCandidates, breadthAll, sym])
  // ⭐ (2026-12-02, typed top-2) THE SEARCH CLOSED: the host is told `null` once (it withdraws the typed names it gave
  // the hidden chart layers). Only after it was open and told something: never on mount, never for a search that named nothing.
  // (declared BEFORE the reset below: it reads what this session told)
  const typedOpenRef = useRef(false)
  const typedSelectedRef = useRef(false)   // the close in progress chose a symbol
  useEffect(() => {
    // ⛔ (review of #3719) THE CHOICE IS FORGOTTEN ONLY WHEN A SEARCH OPENS (closed -> open; `typedOpenRef` is what this
    // effect last saw). This effect also re-runs while open whenever the host hands a new onTypedCandidates, and Enter
    // leaves `open` true until its close (rAF + setTimeout, see `submit`): clearing on every open run let a host
    // re-render in that gap turn the chosen close into a plain one (both lanes withdrew the names; the flip was lost).
    // A reopen inside the gap never closed, so `reshow` clears it instead. Rail: typedLocal.test.jsx TL-S2, TL-S3, TL-S4.
    // ⛔ THE ONE OWNER of "a new session starts unchosen" (with `reshow` for the reopen in the gap): `submit` does not clear it again.
    if (open) { if (!typedOpenRef.current) { typedOpenRef.current = true; typedSelectedRef.current = false } return }
    if (!typedOpenRef.current) return
    typedOpenRef.current = false
    // (read, not cleared: the device lane's close report below reads the same flag; a search that OPENS clears it)
    const selected = typedSelectedRef.current
    if (!lastCandidatesRef.current && !lastIntentRef.current) return   // nothing was told this session: nothing to withdraw
    try { if (selected) onTypedCandidates?.(null, { selected: true }); else onTypedCandidates?.(null) } catch { /* a close never breaks search */ }
  }, [open, onTypedCandidates])
  // (review of #3719, F3) ...and when the search UNMOUNTS while open (its widget closed, the board changed)
  const typedCloseRef = useRef(onTypedCandidates)
  typedCloseRef.current = onTypedCandidates
  useEffect(() => () => {
    if (!typedOpenRef.current || (!lastCandidatesRef.current && !lastIntentRef.current)) return
    typedOpenRef.current = false
    try { if (typedSelectedRef.current) typedCloseRef.current?.(null, { selected: true }); else typedCloseRef.current?.(null) } catch { /* a close never breaks search */ }
  }, [])
  // A new search session may warm the same text again.
  useEffect(() => { if (!open) { lastIntentRef.current = null; knownRef.current = new Set(); lastCandidatesRef.current = '' } }, [open])
  // the universe the keystroke reads (lib/tickerUniverse): fetched the first time a search that warms opens, never before
  // (2026-11-28) and the common shares beyond the cap universe (a small cap is known at its last key too)
  useEffect(() => { if (open && onTypedIntent) { ensureTickerUniverse(); ensureCommonShares() } }, [open, onTypedIntent])

  // (2026-12-02, zero-network item 1) ...and, with no pause, the completions the host reads from the DEVICE store alone
  // (no network: the pause and the cap of two above are budgets for fetches). All of it lives in ./typedLocal.
  useTypedLocalReport({ open, query, chip, sym, breadthAll, onTypedLocal, openRef, selectedRef: typedSelectedRef })
  useTypedExactReport({ open, query, chip, sym, breadthAll, onTypedExact, openRef })

  // ⭐ A RATIO'S SYMBOLS, told as each one is a ticker (QQQ at the `/`, SPY at its Y): the host warms them, so Enter finds
  // both sides held and the ratio opens as fast as a symbol
  const legsTold = useRef('')
  useEffect(() => {
    if (!open) { legsTold.current = ''; return undefined }
    if (!onTypedLegs) return undefined
    const tell = (legs, whole) => {
      const sig = `${legs.join(',')}|${whole ?? ''}`
      if (sig === legsTold.current || (!legs.length && !legsTold.current)) return
      legsTold.current = sig
      try { onTypedLegs(legs, whole) } catch { /* a warm never breaks search */ }
    }
    const spell = (l) => canonicalTicker(l, breadthAllRef.current)
    const whole = typedRatio(query)
    tell(typedLegs(query).map(spell), whole)
    // a symbol the page's own list does not hold (an ETF, a new listing): once the text has rested, what Enter would open
    const r = !whole && buildingRatio(query) ? parseRatio(query) : null
    if (!r) return undefined
    const t = setTimeout(() => { if (openRef.current) tell(r.legs.map(spell), r.symbol) }, TYPED_RATIO_REST_MS)
    return () => clearTimeout(t)
  }, [query, open, onTypedLegs])

  /** An operator button: into the text at the caret (over a selection), the caret after it. */
  const putOperator = (op) => {
    const el = inputRef.current
    const a = el?.selectionStart ?? query.length, z = el?.selectionEnd ?? a
    const t = query.trim()
    const next = op.wrap ? (buildingRatio(t) ? `1/(${t})` : `1/${t}`) : query.slice(0, a) + op.put + query.slice(z)
    const at = op.wrap ? next.length : a + op.put.length
    setQuery(next)
    requestAnimationFrame(() => { el?.focus(); try { el?.setSelectionRange(at, at) } catch { /* */ } })
  }

  // Auto-scroll active item into view during keyboard navigation
  useEffect(() => {
    const el = listRef.current?.children?.[activeIdx]
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  }, [activeIdx])

  const submit = useCallback((ticker) => {
    // a formula still missing a part (`QQQ/`, an open parenthesis) is completed here, never opened
    if (unfinishedRatio(ticker)) { setQuery(String(ticker).toUpperCase()); inputRef.current?.focus(); return }
    // ⭐ A typed member-facing `UCT:A50` opens the canonical `UCTA50`.
    const clean = canonicalTicker(ticker, breadthAll)
    // hidden and closed to every reader FIRST (see closingRef), then the symbol, then the teardown after the paint
    const token = {}
    closingRef.current = token
    openRef.current = false
    abortRef.current?.abort()
    clearTimeout(intentTimerRef.current)
    const d = dialogRef.current
    if (d) {
      // ⚡ (2026-12-17, the slow-PC typed sweeps: Enter's hide cost 100-160 ms, 70+ of it style, layout and paint, in the
      // frame of the switch) HIDDEN, NOT TAKEN OUT OF THE LAYOUT: the portal root (the backdrop) is its own compositing layer
      // (SymbolSearch.module.css `.backdrop`), so `opacity: 0` lays nothing out and repaints nothing under it, where
      // `display: none` laid the page's root out again and repainted everything the scrim covered. The input lets the focus
      // go here (a hidden field keeps no keys), and the root leaves the accessibility tree at once (`aria-hidden`).
      // ⚡ (2026-12-17, the same sweeps: every typed switch's frame ran a chart canvas's `mouseenter`, lightweight-charts'
      // crosshair, 6-40 ms before the paint; a click or an arrow never did) ...AND THE POINTER'S TARGET DOES NOT CHANGE IN THE
      // FRAME OF THE SWITCH: opacity leaves the hit test as it was, where `visibility: hidden` and `pointer-events: none` put the
      // chart under the resting pointer and the browser dispatched its enter events before the paint. The root stays in the
      // pointer's way until the teardown after the paint (a press there in that gap closes the search, closing already).
      const root = d.parentElement.style
      root.opacity = '0'
      try { d.parentElement.setAttribute('aria-hidden', 'true') } catch { /* a hint for readers only */ }
      d.removeAttribute('role')
      d.removeAttribute('aria-modal')
      try { if (inputRef.current && document.activeElement === inputRef.current) inputRef.current.blur() } catch { /* nothing focused */ }
    }
    // ⛔ (re-check of #3723, for #3719) THIS CLOSE IS A SELECTION: the host is told so (`selected`), and keeps the typed
    // names it gave its hidden layers: the hand-off may show the chosen symbol up to 300 ms later, and the layer
    // prepared on it must still be there for the flip
    // (2026-12-11) Enter on the typed text releases its origin asks now (they join the switch's own); any other choice drops them
    const og = originGateRef.current
    // ⛔ (review of #4891) ...and so does choosing a name already told under this text (CRW typed, the CRWD row clicked, or an
    // arrowed row whose own re-tell had not run yet): the warm running for it under this gate is the head start of the very
    // switch being made, and a cancel would abort it (its lake frame, its primes, its linked charts' pieces)
    const chosen = clean ? String(clean).toUpperCase() : ''
    const toldHere = !!og && toldUnderGateRef.current.gate === og && toldUnderGateRef.current.names.has(chosen)
    if (og) { if (chosen && (chosen === og.text || toldHere)) og.open(); else og.cancel() }
    if (clean && clean !== sym) { typedSelectedRef.current = true; onSymbolChange(clean) }
    const close = () => { if (closingRef.current === token) { closingRef.current = false; setOpen(false); setQuery('') } }
    if (document.hidden) close()
    else requestAnimationFrame(() => setTimeout(close, 0))
  }, [sym, onSymbolChange, breadthAll])

  const handleInputKey = useCallback((e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      navByKbdRef.current = true
      setActiveIdx(i => Math.min(i + 1, Math.max(0, results.length - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      navByKbdRef.current = true
      setActiveIdx(i => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      const typed = query.trim()
      // Only a KEYBOARD-selected row (arrowed to) beats the typed symbol; a row the
      // mouse happens to hover never does.
      if (navByKbdRef.current && activeIdx > 0 && results[activeIdx]?.ticker) submit(results[activeIdx].ticker)
      else if (typed) submit(typed)
      else if (results[activeIdx]?.ticker) submit(results[activeIdx].ticker)
    } else if (e.key === 'Tab') {
      // Tab / Shift+Tab cycles the category chips (TradingView-ish quick filter).
      e.preventDefault()
      const i = chips.findIndex(c => c.key === chip)
      const n = (i + (e.shiftKey ? -1 : 1) + chips.length) % chips.length
      setChip(chips[n].key)
    }
  }, [results, activeIdx, submit, query, chip, chips])

  // (TYPED_ROWS_FIRST) a typed text's list renders its first rows only, until a scroll asks for the rest or the highlight
  // reaches the last row shown (the next arrow key's row is then on the page). Keys are taken over the whole list, so a row
  // keeps its key when the rest arrive.
  const rowsKey = `${chip}|${query}`
  const capRows = open && !!query.trim() && rowsAllFor !== rowsKey && activeIdx < TYPED_ROWS_FIRST - 1
  const keyedRows = resultKeys(results)
  const shownRows = capRows ? keyedRows.slice(0, TYPED_ROWS_FIRST) : keyedRows

  if (!onSymbolChange) {
    // Read-only mode — just show symbol, not clickable
    return <div className={styles.badge}>{sym}</div>
  }

  return (
    <div ref={wrapRef} className={styles.wrap}>
      <button
        className={styles.badge}
        style={hideIcon ? { justifyContent: fullLabel ? 'flex-start' : 'center', width: fullLabel ? 'auto' : '100%' } : undefined}
        onClick={() => { if (openRef.current) { setOpen(false) } else { reshow(); setQuery(''); setChip('all'); setOpen(true) } }}
        title={displayLabel ? `${sym} — click to search` : 'Search ticker'}
        // `ariaLabel`: a caller whose badge does something OTHER than retarget this
        // chart (the "+ Compare" doors) names that action; omitted = unchanged.
        aria-label={ariaLabel || (sym ? `${sym} — click to search a different ticker` : 'Search ticker')}
      >
        {displayLabel ? (
          <span
            className={styles.labelWrap}
            style={{ ...(fullLabel ? { maxWidth: 'none' } : null), ...(labelColor ? { color: labelColor } : null) }}
          >
            {logoSym ? (
              <span className={styles.labelLogo}><CompanyLogo sym={logoSym} name={displayLabel} size={splitLabel ? 20 : 16} round /></span>
            ) : brandLogo ? (
              <span className={styles.labelLogo}>
                <img src={uctMark} alt="Uncharted Territory" width={20} height={20} style={{ display: 'block', objectFit: 'contain' }} />
              </span>
            ) : null}
            {/* ⭐ THE SAME TEST ID THE STATIC BRANCH USES. ChartIdentityRow has
                always CLAIMED both branches render under `sym-label` ("Same test id
                the SymbolSearch branch renders under") — it was not true, and the
                workspace always takes THIS branch, so any probe of the visible
                identity silently found nothing. Making the comment true costs one
                attribute and makes the member-visible ticker addressable. */}
            <span data-testid="sym-label" className={styles.labelText} style={fullLabel ? { overflow: 'visible', textOverflow: 'clip', whiteSpace: 'nowrap' } : undefined}>{splitLabel ? splitSymLabel(displayLabel, !!labelColor, reserveName) : displayLabel}</span>
          </span>
        ) : sym}
        {!hideIcon && (
          <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="5" cy="5" r="3.5" />
            <line x1="7.5" y1="7.5" x2="10.5" y2="10.5" />
          </svg>
        )}
      </button>

      {open && createPortal(
        <div
          key={mountKey}
          className={styles.backdrop}
          onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false) }}
        >
          <div
            ref={dialogRef}
            className={styles.dialog}
            style={themeVars || undefined}
            role="dialog"
            aria-modal="true"
            aria-label="Symbol search"
          >
            <div className={styles.dialogHead}>
              <span className={styles.dialogTitle}>Symbol search</span>
              <button type="button" className={styles.dialogClose} onClick={() => setOpen(false)} aria-label="Close">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <line x1="2" y1="2" x2="12" y2="12" /><line x1="12" y1="2" x2="2" y2="12" />
                </svg>
              </button>
            </div>

            <div className={styles.searchRow}>
              <svg className={styles.searchIcon} viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="7" cy="7" r="4.5" /><line x1="10.5" y1="10.5" x2="14" y2="14" />
              </svg>
              <input
                ref={inputRef}
                className={styles.searchInput}
                value={query}
                onChange={e => setQuery(e.target.value.toUpperCase())}
                onKeyDown={handleInputKey}
                placeholder="Search symbol or company…"
                aria-label="Search symbol or company"
                spellCheck={false}
                maxLength={120}
              />
              {query && (
                <button type="button" className={styles.searchClear} onClick={() => { setQuery(''); inputRef.current?.focus() }} aria-label="Clear">
                  <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                    <line x1="2" y1="2" x2="12" y2="12" /><line x1="12" y1="2" x2="2" y2="12" />
                  </svg>
                </button>
              )}
            </div>

            <div className={styles.opRow} role="group" aria-label="Build a ratio">
              <span className={styles.opLabel}>Ratio</span>
              {RATIO_OPERATORS.map(op => (
                <button key={op.key} type="button" className={styles.opBtn} title={op.title} aria-label={op.title}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => putOperator(op)}>{op.label}</button>
              ))}
            </div>

            <div className={styles.chipRow}>
              {chips.map(c => (
                <button
                  key={c.key}
                  type="button"
                  className={`${styles.chip} ${chip === c.key ? styles.chipActive : ''}`}
                  aria-pressed={chip === c.key}
                  onClick={() => { setChip(c.key); inputRef.current?.focus() }}
                >{c.label}</button>
              ))}
            </div>

            <div ref={listRef} className={styles.resultList} data-logo-rows={logoAt.q === query ? logoAt.rows : -1}
              onScroll={() => {
                if (capRows) setRowsAllFor(rowsKey)
                if (logoAt.q === query) { const n = logoRowsOnScreen(listRef.current); if (n > logoAt.rows) setLogoAt({ q: query, rows: n }) }
              }}>
              {shownRows.map(([r, k], i) => (
                <button
                  // ⚡ (2026-12-03, the owner's board: search keystrokes 32% <= 40 ms, 2.1 s of `set src` in 152 of them) KEYED BY
                  // THE ROW, NOT ITS POSITION: an index key remounted every row a keystroke moved, and each remount set its
                  // logo's src again (resultKeys: the ticker, a second row of one ticker numbered)
                  key={k}
                  className={[
                    styles.resultRow,
                    r.ticker === sym ? styles.resultCurrent : '',
                    i === activeIdx ? styles.resultActive : '',
                  ].filter(Boolean).join(' ')}
                  onMouseEnter={() => { navByKbdRef.current = false; setActiveIdx(i) }}
                  onClick={() => submit(r.ticker)}
                >
                  {r._typed ? (
                    <span className={styles.resultTyped}>Go to <strong>{r.ticker}</strong></span>
                  ) : (r.economic && econ) ? (
                    <econ.EconRowBody r={r} query={query} styles={styles} highlighted={highlighted} />
                  ) : (
                    <>
                      <span className={styles.resultLogo}>
                        {isBreadthRow(r)
                          ? <img src={uctMark} alt="" width={20} height={20} style={{ display: 'block', objectFit: 'contain' }} />
                          // ⚡ (2026-12-03, the owner's board: slow search keystrokes paid 6.3 ms of `set src` for the rows a
                          // keystroke mounted) each new row asks for its logo a frame after it mounts, out of the keystroke's
                          // commit (CompanyLogo deferSrc): the monogram shows until the image loads, as before
                          // ...and (2026-12-11) none until the text has held and the row is on screen (`logoAt`)
                          : <CompanyLogo sym={r.leg || r.ticker} name={r.name || r.ticker} size={26} round deferSrc holdSrc={!(logoAt.q === query && i < logoAt.rows)} />}
                      </span>
                      <span className={styles.resultMain}>
                        <span className={styles.resultSym}>{highlighted(shownTicker(r), query, styles)}</span>
                        {r.name && <span className={styles.resultName}>{highlighted(r.name, query, styles)}</span>}
                      </span>
                      {/* ⭐ ONE AUTHORITY with the phone sheet — `rowIdentity`
                          decides what identifies a row, so the two surfaces can
                          never again disagree about what a symbol IS. The desktop
                          badges plain stocks too (it has the width); that is the
                          single parameterised difference, not a second copy. */}
                      <span className={styles.resultRight}>
                        {(() => {
                          const { exchange, badge } = rowIdentity(r, { badgeStock: true })
                          return (
                            <>
                              {exchange && <span className={styles.resultExch}>{exchange}</span>}
                              {badge && (
                                <span
                                  className={`${styles.typeBadge} ${badge.kind === 'delisted' ? styles.badgeDelisted : badge.kind === 'breadth' ? styles.badgeBreadth : styles['badge_' + badge.kind] || ''}`}
                                  title={badge.kind === 'breadth' ? (r.group_label ? `UCT Breadth · ${r.group_label}` : 'UCT Breadth indicator') : undefined}
                                >{/^[A-Z]{2,3}$/.test(badge.text) ? badge.text : badge.text.charAt(0).toUpperCase() + badge.text.slice(1).toLowerCase()}</span>
                              )}
                              {/* UCT Signature gold mix (owner 11-15): the symbol already on this chart gets the gold ✓;
                                  the highlighted row shows a quiet ↵ "open" hint. */}
                              {r.ticker === sym && <span className={styles.resultCheck} aria-label="on this chart">✓</span>}
                              <span className={styles.resultEnter} aria-hidden="true">↵</span>
                            </>
                          )
                        })()}
                      </span>
                    </>
                  )}
                </button>
              ))}
              {results.length === 0 && (
                <div className={styles.resultEmpty}>
                  {query.trim() && chip === 'all'
                    ? <button className={styles.resultRow} onClick={() => submit(query)}><span className={styles.resultTyped}>Go to <strong>{query.trim().toUpperCase()}</strong></span></button>
                    : 'No matches found'}
                </div>
              )}
            </div>

            <div className={styles.dialogFoot}>
              <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
              <span><kbd>↵</kbd> select</span>
              <span><kbd>Tab</kbd> category</span>
              <span><kbd>esc</kbd> close</span>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
})

// ⚡ (2026-11-30, the 40 ms flip program) memo: its identity row re-rendered it on every ChartPane render (13 a flip),
// 123 of 133 times with props shallow-EQUAL to the last (the React profile build, lib/reactProfHook.js). Its own state
// (the open dropdown, the typed query) re-renders it as before.
export default memo(SymbolSearch)
