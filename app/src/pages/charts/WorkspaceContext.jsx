import { createContext, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { afterPaint } from '../../utils/afterPaint'
import { onPress } from '../../lib/pressClock'
import { flushSync } from 'react-dom'

export const WorkspaceContext = createContext(null)

const FALLBACK = {
  groupSyms: { A: null, B: null, C: null, D: null },
  // The /charts board's store of `groupSyms` (groupSymsStore.js), which useWorkspace() subscribes a reader
  // to; null here and on every host that supplies a plain `groupSyms`.
  groupSymsStore: null,
  // The /charts board's queue of timeframe presses (tfPressQueue.js): `(chartId, key, base, tf) => boolean`. null on a
  // host that has none: a press there writes its options at once (widgets/usePressedTf.js).
  pressChartTf: null,
  setGroupSym: () => {},
  // The timeframe each color group's chart is CURRENTLY showing, broadcast by
  // ChartWidget so list widgets in the same group warm the cache key the chart
  // will actually read. ⚠️ EPHEMERAL, never persisted: `opts.tf` on the chart
  // widget stays the one authority for what a layout restores to (a second
  // stored copy would fight it). Seeded 'D' to match ChartWidget's own default.
  groupTfs: { A: 'D', B: 'D', C: 'D', D: 'D' },
  // The /charts board's store of `groupTfs` + `groupTfSets` (groupTfStore.js), which useWorkspace() subscribes a
  // reader to; null here and on every host that supplies them as plain values.
  groupTfStore: null,
  setGroupTf: () => {},
  // every chart's timeframe per colour group (registerGroupTf), for lists that warm ALL of them
  groupTfSets: {},
  registerGroupTf: () => () => {},
  // COV-10 — may a list widget subscribe to its group's scan? The board derives it from
  // the auth payload; every other host (and the fallback) says no.
  chartsTheme: 'default',   // workspace-wide chart theme ('default' | 'sunrise')
  // Per-widget canvas maps, read by WidgetHost to publish a widget's own canvas
  // colour into its subtree. Empty (not undefined) so a host that supplies
  // neither still gets the default tokens instead of `undefined[type]`.
  widgetCanvasByType: {},
  widgetCanvasById: {},
  crosshairBus: { emit: () => {}, subscribe: () => () => {} },
  // request(query) → delivers to any mounted AI Search widget; returns true if one
  // handled it (so the caller can fall back to a temporary popup when false).
  aiSearchBus: { subscribe: () => () => {}, request: () => false },
  // Ref holding the widgetId of the last-hovered chart widget. null = every
  // chart handles hotkeys (pre-first-hover baseline = the legacy behavior);
  // after a hover, only the active widget's document keydown fires, so a TF
  // key no longer retimes every mounted chart / fires N duplicate pref POSTs.
  activeChartRef: null,
  // Registry of per-chart imperative APIs (getCaptureState etc). ChartWidget
  // guards with `if (!chartApiById) return undefined`, so null is safe here —
  // it simply skips registration. ⚠️ A host that wants Send to Journal or
  // Compare Symbols to WORK must supply a real `{ current: new Map() }`.
  chartApiById: null,
  // Ref holding the widgetKey of the active watchlist-ish widget.
  // ⚠️ Watchlists' guard is `!activeRef || activeRef.current == null || ...`,
  // so null means "always active" — correct for the standalone /watchlists
  // page, WRONG for a multi-widget host, where every list would answer every
  // arrow key and Shift+F. A widget host MUST supply a real ref.
  activeWatchlistRef: null,
  // Custom-Period Sort: when true, chart widgets enter drag-to-highlight mode; a
  // completed drag calls onPeriodSelected(sym, startYmd, endYmd, pctChange).
  periodSortMode: false,
  onPeriodSelected: () => {},
  onPeriodCancel: () => {},
  // Replay mode: an ISO 'YYYY-MM-DD' cutoff; linked charts hide every bar after it.
  replayCutoff: null,
  // (Breadth drill "Mark day" — `markDay` / `markDayColor` — and `replayWarmIntraday: false` are
  // supplied only by the drill's own workspace value; absent here = no mark, normal Replay warm.
  // Kept OUT of this default so the Notebook's frozen workspace (Rule 12) needs no change.)
  exitReplay: () => {},
  // Replay Mode "Pick on chart": arm click/drag on the active chart to choose the cutoff.
  replayArmPick: false,
  onReplayCutoffPicked: () => {},
  onReplayPickCancel: () => {},
  // Custom-Period Sort "Mark start date": an ISO 'YYYY-MM-DD' + style ('line' gold
  // vertical line | 'candle' gold start-date candle). Cleared by exitReplay.
  startMarker: null,
  startMarkerStyle: 'line',
  // Create a NEW widget of `type` and immediately float it on top of the canvas
  // (TC2000-style overlay), opening small at `at` = {x,y} (the right-click point).
  // Used by a chart's right-click "Add widget" submenu.
  floatNewWidget: () => {},
  // Apply a UCT chart theme's visual layer to EVERY chart in the layout at once
  // (base widgets + chart tabs + widget tabs). null-safe no-op off the workspace.
  applyThemeToAllCharts: () => {},
  // Apply a theme to EVERY widget in the layout — chart or not (watchlist, theme
  // tracker, fundamentals, breadth, …). null-safe no-op off the workspace.
  applyThemeToAllWidgets: () => {},
  // Chart Settings → "Apply to all charts" (owner 11-16): `countOtherCharts(source)` = how many OTHER chart surfaces
  // the open layout holds (null when `source` is not one of them), `applyAppearanceToOtherCharts(source, settings)`
  // copies that chart's LOOK onto them in one layout write and returns how many changed (chartAppearanceAll.js).
  // `source` = `{ chartId, tabId }`. null off the workspace ⇒ ChartWidget offers no such door.
  countOtherCharts: null,
  applyAppearanceToOtherCharts: null,
  // UCT RS 3-09: this host mounts the Compare Symbols panel and opens it on a
  // `uct:compare-open` event (the desktop Charts workspace alone), so a chart's
  // readout may offer "Open the rotation map". Off everywhere else.
  canOpenCompare: false,
}

const NO_SUBSCRIPTION = () => () => {}
const NO_TF_SNAPSHOT = () => null

/**
 * Which renders of ONE component read `groupSyms`, so only those subscribe to it.
 *
 * `getSnapshot` is what `useSyncExternalStore` compares: the store's value while the component's last
 * committed render read `groupSyms`, and otherwise the value it last saw, frozen, so a symbol switch does
 * not re-render a component that does not print one. A read is the `groupSyms` getter on the returned
 * value (destructuring it in render is a read). Every read returns the store's CURRENT value, so a
 * component reading it in a handler or an effect is never handed a stale one, whether it re-renders or not.
 * Starts as a reader: a first render that reads nothing is settled by its own commit.
 */
function makeSymsReadTracker(store) {
  let readThisRender = false
  let reads = true
  let frozen
  return {
    store,
    beginRender: () => { readThisRender = false },
    commit: () => { reads = readThisRender },
    getSnapshot: () => { if (reads) frozen = store.get(); return frozen },
    read: () => { readThisRender = true; return store.get() },
  }
}

/**
 * The workspace a widget lives in.
 *
 * ⭐ (switch render cuts, 2026-11-20) The /charts board keeps its colour groups' symbols in a store
 * (`groupSymsStore.js`) and puts the STORE on the value, so the value does not change on a symbol switch
 * and the board does not re-render for one. Here the value's `groupSyms` is a getter onto that store, and
 * a component whose render reads it re-renders when a symbol changes, exactly as it did when the whole
 * value changed; one that only takes `setGroupSym`, the theme or a bus (every widget host, most list
 * widgets) does not. A host that supplies a plain `groupSyms` (the breadth drill, the screener, the
 * Notebook's frozen workspaces) is returned as it is.
 */
export function useWorkspace() {
  const value = useContext(WorkspaceContext) || FALLBACK
  const store = value.groupSymsStore || null
  const [tracker, setTracker] = useState(() => (store ? makeSymsReadTracker(store) : null))
  // A host that swaps its store (a different board) gets a tracker of its own (a render-phase update).
  const live = tracker && store && tracker.store === store ? tracker : null
  if (store && !live) setTracker(makeSymsReadTracker(store))
  if (live) live.beginRender()
  // ⭐ (the timeframe press, 2026-12-02) the groups' timeframes the same way (groupTfStore.js): `groupTfs` and
  // `groupTfSets` are getters onto the board's store, and only a component whose render reads one re-renders for a
  // timeframe change.
  const tfStore = value.groupTfStore || null
  const [tfTracker, setTfTracker] = useState(() => (tfStore ? makeSymsReadTracker(tfStore) : null))
  const liveTf = tfTracker && tfStore && tfTracker.store === tfStore ? tfTracker : null
  if (tfStore && !liveTf) setTfTracker(makeSymsReadTracker(tfStore))
  if (liveTf) liveTf.beginRender()
  useLayoutEffect(() => { if (live) live.commit(); if (liveTf) liveTf.commit() })
  const syms = useSyncExternalStore(
    live ? store.subscribe : NO_SUBSCRIPTION,
    live ? live.getSnapshot : () => value.groupSyms,
  )
  const tfs = useSyncExternalStore(
    liveTf ? tfStore.subscribe : NO_SUBSCRIPTION,
    liveTf ? liveTf.getSnapshot : NO_TF_SNAPSHOT,
  )
  return useMemo(() => {
    if (!live && !liveTf) return value
    // (the stores' fields are defined below, never copied: a copy would freeze the value this render saw)
    const out = {}
    for (const k of Object.keys(value)) {
      if ((live && k === 'groupSyms') || (liveTf && (k === 'groupTfs' || k === 'groupTfSets'))) continue
      out[k] = value[k]
    }
    if (live) Object.defineProperty(out, 'groupSyms', { enumerable: true, configurable: true, get: live.read })
    if (liveTf) {
      Object.defineProperty(out, 'groupTfs', { enumerable: true, configurable: true, get: () => liveTf.read().tfs })
      Object.defineProperty(out, 'groupTfSets', { enumerable: true, configurable: true, get: () => liveTf.read().sets })
    }
    return out
    // `syms` / `tfs` are read by the getters, not here: a reader still gets a NEW value object when one changes,
    // as before, so a memo or effect keyed on the whole workspace re-runs for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, live, syms, liveTf, tfs])
}

/**
 * ⭐⭐ (2026-12-01, the owner's board: two linked charts and a row of linked widgets) A LINKED WIDGET'S SYMBOL, AFTER THE
 * CHARTS PAINT. A widget that reads `groupSyms` through useWorkspace re-renders inside the press's task (the store tells
 * its subscribers synchronously, and the group's charts commit in that same task): News, Options Flow and the theme
 * tracker re-rendered and refetched in front of the charts' frame. `useLinkedSym(color, { lane: 'afterPaint' })` answers
 * the group's symbol as it stood at the last paint: a change reaches the widget after the frame that shows the charts'
 * new symbol, as a transition (a press interrupts it). `lane: 'sync'` (or a host with a plain `groupSyms`): at once, as
 * useWorkspace does. The value is always the store's: never a symbol the group did not have.
 */
export function useLinkedSym(color, { lane = 'afterPaint' } = {}) {
  const value = useContext(WorkspaceContext) || FALLBACK
  const store = value.groupSymsStore || null
  const now = () => (store ? store.get() : value.groupSyms)?.[color] ?? null
  const [sym, setSym] = useState(now)
  const syncSym = useSyncExternalStore(store && lane === 'sync' ? store.subscribe : NO_SUBSCRIPTION, () => (lane === 'sync' ? now() : null))
  useEffect(() => {
    if (!store || lane === 'sync') return undefined
    let pending = false
    let cancel = null
    const apply = () => { pending = false; cancel = null; const next = store.get()?.[color] ?? null; startTransition(() => setSym(next)) }
    const later = () => { if (pending) return; pending = true; cancel = afterPaint(apply) }
    const off = store.subscribe(later)
    // a symbol that moved between this render and the effect (a press in between) is taken after the paint too
    if ((store.get()?.[color] ?? null) !== sym) later()
    return () => { off(); if (pending && cancel) cancel(); pending = false }
  }, [store, color, lane])   // eslint-disable-line react-hooks/exhaustive-deps
  if (!store) return value.groupSyms?.[color] ?? null
  return lane === 'sync' ? syncSym : sym
}

/**
 * ⛔ (2026-12-01) A WIDGET THAT ALSO PUBLISHES THE GROUP'S SYMBOL (the theme tracker's own arrow scan) must see its own
 * publish at once. With useLinkedSym alone its symbol lagged its own press by a paint: the tracker's hubSym effect then
 * took the older symbol a paint later, reverted its selection to it, and its next arrow stepped from the old row.
 * `[sym, publish] = useOwnLinkedSym(color, setGroupSym)`: `publish(s)` sets the group's symbol and is this widget's symbol
 * in the same render, for as long as the group still holds it; another widget's switch arrives after the paint, as
 * useLinkedSym's does.
 */
export function useOwnLinkedSym(color, setGroupSym) {
  const linked = useLinkedSym(color)
  const value = useContext(WorkspaceContext) || FALLBACK
  const store = value.groupSymsStore || null
  const [own, setOwn] = useState(null)
  const publish = useCallback((s) => { setOwn(s); setGroupSym(color, s) }, [color, setGroupSym])
  const live = store ? (store.get()?.[color] ?? null) : linked
  return [own != null && live === own ? own : linked, publish]
}

/**
 * ⭐ (2026-12-17, the slow-PC typed sweeps: Enter's task was ~30 ms, the group's charts' flip plus the watchlist's whole
 * re-render for the new row's highlight; CPU profiles of 10 typed Enters at 3x CPU: Watchlists, its rows and WatchlistWidget
 * 3.5-4.5 ms of it) A LIST WIDGET'S LINKED SYMBOL: ITS OWN PUBLISHES AT ONCE, ANY OTHER CHANGE AFTER THE PAINT.
 * `[sym, publish] = useListLinkedSym(color, setGroupSym)`. A symbol the list itself published (`publish`: a row click, an
 * arrow, a review) is read in the very render the store tells its readers of, exactly as a useWorkspace reader reads it: the
 * arrow's list render stays in its key task, ONE render, never a second one after the paint (useOwnLinkedSym's would be).
 * A change the list did not make (a chart's typed ticker, another list, the board restoring) is read in the first task after
 * the frame that shows the charts' new symbol (utils/afterPaint), so the list's re-render and its highlight are never in
 * front of the charts' paint. The store's value is what is read, never a symbol the group no longer has. A host with a plain
 * `groupSyms` (no store) answers at once.
 * ⛔ ...AND A PRESS BEFORE THAT TASK (a key, a pointer press, the wheel) TAKES IT FIRST: an arrow right after a typed Enter must step from the typed row,
 * never from the one before it. The press clock's capture listener (lib/pressClock) runs before the list's own key handler,
 * and renders the list there (flushSync).
 */
function makeListSymTracker(store, color) {
  const cur = () => store.get()?.[color] ?? null
  let shown = cur()
  let own
  let pending = null
  let offKey = null
  const drop = () => { if (pending) { pending(); pending = null } if (offKey) { offKey(); offKey = null } }
  const take = (cb) => {
    if (pending || offKey) return
    let done = false
    const now = () => { if (done) return; done = true; drop(); shown = cur(); cb() }
    const p = afterPaint(now)   // (a hidden document draws no frame: afterPaint runs it at once)
    if (done) return
    pending = p
    offKey = onPress(() => { flushSync(now) })   // (any press: a key, a pointer press, the wheel)
  }
  return {
    store,
    color,
    own: (s) => { own = s },
    // the store's value once it is this list's own publish (or once the paint after another's has passed), else the last
    getSnapshot: () => { const v = cur(); if (v !== shown && v === own) shown = v; return shown },
    subscribe: (cb) => {
      const off = store.subscribe(() => {
        const v = cur()
        if (v === shown) return
        if (v === own) { cb(); return }
        take(cb)
      })
      // a change made while nothing was subscribed (a re-subscribe dropped the pending one) is taken after the paint too
      if (cur() !== shown && cur() !== own) take(cb)
      return () => { off(); drop() }
    },
  }
}
export function useListLinkedSym(color, setGroupSym) {
  const value = useContext(WorkspaceContext) || FALLBACK
  const store = value.groupSymsStore || null
  const [tracker, setTracker] = useState(() => (store ? makeListSymTracker(store, color) : null))
  const live = tracker && store && tracker.store === store && tracker.color === color ? tracker : null
  if (store && !live) setTracker(makeListSymTracker(store, color))
  const sym = useSyncExternalStore(
    live ? live.subscribe : NO_SUBSCRIPTION,
    live ? live.getSnapshot : () => value.groupSyms?.[color] ?? null,
  )
  const publish = useCallback((s) => { if (live) live.own(s); setGroupSym(color, s) }, [live, color, setGroupSym])
  return [sym, publish]
}

// For hosts OUTSIDE the charts workspace that need to provide one real member
// (e.g. /ai-search provides a live aiSearchBus so a new deep-link appends a
// turn instead of remounting the widget). Spread this, override the member —
// never hand-copy the shape (second-authority defect).
export const WORKSPACE_FALLBACK = FALLBACK
