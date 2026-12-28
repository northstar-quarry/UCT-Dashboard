import { useCallback, useMemo, useRef, useState } from 'react'
import { createGroupTfRegistry } from '../../charts/groupTfRegistry'
import { createGroupTfStore } from '../../charts/groupTfStore'
import { createGroupSymsStore } from '../../charts/groupSymsStore'
import { beginGroupSwitch, chartGroupKey } from '../../../hooks/handoffGroups'

// The breadth drill's WorkspaceContext value — "one component, three hosts".
// /charts, the journal note (frozenWorkspace.js) and now the breadth drill all
// mount the SAME workspace widgets; only the context under them differs.
//
// ⛔ BUILD RULE (inherited verbatim from frozenWorkspace.js, and it is the rule
// that matters most in this file): the ENTIRE surface the real provider
// supplies is enumerated here, every member either LIVE or stubbed
// DELIBERATELY — a member accidentally falling through to WorkspaceContext's
// FALLBACK (or to undefined) is a silent dead end.
//
// ⛔⛔ DO NOT "just spread WORKSPACE_FALLBACK". Its own doc comment invites you
// to, and that is the trap: the FALLBACK carries 19 members while the real
// provider carries 23. The four it omits are all read by widgets —
//   widgetCanvasByType / widgetCanvasById → WidgetHost; without them a widget's
//     chrome stops following that widget's own canvas colour.
//   chartApiById → ChartWidget registers its imperative API here. Without it
//     Send to Journal (getCaptureState) and Compare Symbols go dead SILENTLY.
//   activeWatchlistRef → Watchlists' `isActiveWidget()` is
//     `!activeRef || activeRef.current == null || activeRef.current === widgetKey`,
//     so an undefined ref passes VACUOUSLY and the list answers every arrow key
//     and every Shift+F regardless of focus.
// drillWorkspace.test.jsx derives the real provider's key set from
// ChartsWorkspace.jsx's SOURCE and fails BY NAME when the workspace grows a
// member this file does not carry.
//
// ── How this host differs from the journal's ──────────────────────────────
// The journal embed is FROZEN: every write is inert and the owner refs are
// sentinels, deliberately, so an embed can never swallow the page's keys.
// The drill is LIVE: the list must drive the chart, own ↑/↓ and Shift+F, and
// the chart must own its own hotkeys. So the refs here are REAL refs seeded
// null — never sentinels, and never left undefined.

/** Members that are inert in a two-widget modal, each with the reason.
 *  Kept as a named function (not inlined) so the completeness rail can see the
 *  keys and a reader can see, in one place, exactly what the drill gives up. */
function inertWorkspaceMembers() {
  return {
    // No AI Search widget is mounted in the drill, so nothing can receive a
    // request. This costs nothing: ChartWidget's "Ask AI about {sym}" does NOT
    // use this bus — it navigates to the canonical /research/:sym?section=ai
    // route (see ChartWidget's comment on why a security-scoped AI action must
    // mean the same canonical Ask AI everywhere).
    aiSearchBus: { subscribe: () => () => {}, request: () => false },

    // Custom-Period Sort is a whole-board mode driven by the Period Sort widget,
    // which the drill does not host.
    periodSortMode: false,
    onPeriodSelected: () => {},
    onPeriodCancel: () => {},

    // Replay Mode is a whole-board mode driven by the workspace's Replay panel.
    replayCutoff: null,
    // The /charts step bar's replay state (fetched-to day, start day, which chart plays, candles per
    // second). The drill hosts no step bar, so all are "off".
    replayLoadCutoff: null,
    replayOrigin: null,
    replayPlayId: null,
    replaySpeed: 1,
    exitReplay: () => {},
    // No "Exit Replay Mode" pill in the drill (owner 2026-11-20): the header's Replay chip is the
    // one switch. ChartWidget shows the pill unless a host sets this false.
    showReplayExit: false,
    replayArmPick: false,
    onReplayCutoffPicked: () => {},
    onReplayPickCancel: () => {},
    startMarker: null,
    startMarkerStyle: 'line',
    // The scan day's "Mark day": BreadthDrillModal lays the drill date and its color over these.
    markDay: null,
    markDayColor: null,
    // Scanning switches symbols every second: Replay warms no intraday timeframes per ticker.
    replayWarmIntraday: false,

    // The chart's right-click "Add widget ▸" submenu floats a NEW widget onto
    // the board. The drill's board is exactly two widgets by construction, so
    // the row is absent (null ⇒ ChartWidget offers none).
    floatNewWidget: null,

    // "Apply theme to all charts / all widgets" walks the saved layout. The
    // drill's two widgets carry their own opts in breadth_drill_board and are
    // not part of charts_workspace_layout (null ⇒ the themes window offers "This chart" only).
    applyThemeToAllCharts: null,
    applyThemeToAllWidgets: null,

    // The chart legend's "compare" door opens the /charts Compare Symbols panel,
    // which the drill does not mount — so the door must not be offered here.
    canOpenCompare: false,

    // (2026-12-28) the save receipt's "Show on my board" writes the /charts board; the drill has no board to
    // write, so the door is absent (null ⇒ the receipt offers no such step).
    showIndicatorOnBoard: null,

    // Chart Settings "Apply to all charts" is a /charts layout action; the drill has no
    // layout to write, so the door is absent (null ⇒ ChartWidget offers no control).
    countOtherCharts: null,
    applyAppearanceToOtherCharts: null,
    // "Widgets match the chart" (11-27) is a /charts layout switch; no layout here, so the
    // door is absent (null ⇒ no "Match the chart" controls offered).
    matchChart: null,
    setMatchChart: null,
    // "Use as my main chart" is a /charts board choice; this board only follows it (null: no mark, no menu row).
    mainChartKey: null,
    chooseMainChart: null,
  }
}

/** A crosshair bus scoped to ONE board — per-instance on purpose, so two boards
 *  can never cross-talk. One throwing subscriber must not stop the rest. */
function makeCrosshairBus() {
  const subs = new Set()
  return {
    emit: (payload) => { subs.forEach(fn => { try { fn(payload) } catch { /* a bad subscriber must not stop the rest */ } }) },
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
  }
}

/** Build the drill host's context value from its live pieces.
 *  Pure + exported so the completeness rail can assert the full key set without
 *  standing up React state. */
export function drillWorkspaceValue({
  groupSyms,
  groupSymsStore = null,
  setGroupSym,
  groupTfs,
  setGroupTf,
  groupTfSets = {},
  groupTfStore = null,
  registerGroupTf = () => () => {},
  chartsTheme = 'default',
  widgetCanvasByType = {},
  widgetCanvasById = {},
  crosshairBus,
  activeChartRef,
  chartApiById,
  activeWatchlistRef,
}) {
  const value = {
    // ── LIVE: the drill is an interactive host ──
    groupSyms,
    // ⭐ (2026-12-10) THE SAME STORE THE /charts BOARD HAS (groupSymsStore.js), so a chart here switches on the same path:
    // it is the scope of the key press's decision and device read (hooks/handoffGroups) and what makes the chart
    // eligible for the next row drawn ahead (chart/useDoubleBuffer). Without it the drill's chart took neither: every
    // pick was one render, one passive effect and one full draw later than the same pick on /charts. useWorkspace()
    // reads the symbols from it. null (a value built with none): the plain `groupSyms`, as before.
    groupSymsStore,
    // ⭐ (2026-12-10) ...and the board's timeframe store (groupTfStore.js): `groupTfs` / `groupTfSets` as plain values were
    // React state of the whole window, set by the chart's effects inside the press's own task, so the window, its list and
    // the warm of that list at the new timeframe all ran between the chart's draw (8 ms after the press) and the frame
    // that showed it (73-157 ms). A list hears of a timeframe after that frame. null (a value built with none): the plain values.
    groupTfStore,
    // The host that owns the chart's options supplies its queue of presses (BreadthDrillModal); null: a press writes its
    // options at once.
    pressChartTf: null,
    setGroupSym,
    // LIVE, not inert: the drill board pairs a Watchlists widget with a REAL
    // ChartWidget, which is exactly the pairing `groupTfs` exists for — the list
    // must warm the timeframe the drill's own chart is showing, or scanning a
    // breadth drill-down is cold on every row (see ThemeTrackerPage's warmTf).
    groupTfs,
    setGroupTf,
    groupTfSets,
    registerGroupTf,
    chartsTheme,
    widgetCanvasByType,
    widgetCanvasById,
    crosshairBus,
    activeChartRef,
    chartApiById,
    activeWatchlistRef,
    // ── INERT, deliberately ──
    ...inertWorkspaceMembers(),
  }
  // (the store is the one authority: a direct reader of the value never sees the symbols as of an older render)
  if (groupSymsStore) Object.defineProperty(value, 'groupSyms', { enumerable: true, configurable: true, get: groupSymsStore.get })
  if (groupTfStore) {
    Object.defineProperty(value, 'groupTfs', { enumerable: true, configurable: true, get: () => groupTfStore.get().tfs })
    Object.defineProperty(value, 'groupTfSets', { enumerable: true, configurable: true, get: () => groupTfStore.get().sets })
  }
  return value
}

/** React hook owning the drill board's live workspace state.
 *  `initialSym` seeds colour group A so the chart paints the first row's symbol
 *  on the very first frame rather than after a selection round-trip. */
export default function useDrillWorkspace({ initialSym = null, chartsTheme = 'default', widgetCanvasByType, widgetCanvasById } = {}) {
  const [groupSymsStore] = useState(() => createGroupSymsStore({ A: initialSym, B: null, C: null, D: null }))

  // Stable across renders: Watchlists memoizes its row-select handler on this,
  // so an unstable identity would re-render every row on every selection.
  // The /charts board's own order (ChartsWorkspace setGroupSym): the group's charts start their device reads and decide
  // whether they can show the symbol in this task, THEN it is written, and they take it in that one render.
  const setGroupSym = useCallback((color, sym) => {
    if (groupSymsStore.get()[color] === sym) return
    if (sym) beginGroupSwitch(groupSymsStore, chartGroupKey(color), sym)
    groupSymsStore.set((prev) => ({ ...prev, [color]: sym }))
  }, [groupSymsStore])

  // The timeframe each colour group's chart is showing. EPHEMERAL, like the
  // workspace's — `opts.tf` on the widget stays the authority. A store, as on
  // /charts: its readers re-render after the frame that shows the new timeframe.
  const [groupTfStore] = useState(() => createGroupTfStore())
  const setGroupTf = groupTfStore.setTf
  // Every chart's timeframe on a colour (charts/groupTfRegistry.js): a drill list linked to two charts
  // warms both. LIVE, like groupTfs.
  const [tfRegistry] = useState(() => createGroupTfRegistry(groupTfStore.setSets))
  const registerGroupTf = useCallback((color, id, tf) => tfRegistry.register(color, id, tf), [tfRegistry])

  // Per-instance registries and owner refs. Per-instance matters for the same
  // reason it does in the journal host: two boards must never share a chart-api
  // map. Seeded null (NOT a sentinel) because the drill's widgets are supposed
  // to win their hotkeys once hovered.
  // ⛔ Built with useState's LAZY INITIALISER, not `useRef(null)` plus an
  // assign-on-first-render. Reading or writing a ref DURING RENDER is unsafe under
  // concurrent rendering (and the lint rule says so). The initialiser runs exactly
  // once per mount, which is what "per-instance registry" actually asks for.
  const [crosshairBus] = useState(makeCrosshairBus)
  const activeChartRef = useRef(null)
  const activeWatchlistRef = useRef(null)
  // ChartWidget does `chartApiById.current.set(id, …)`, so the context member is a
  // REF-SHAPED box whose .current IS the Map — not the Map itself.
  const [chartApiById] = useState(() => ({ current: new Map() }))

  // The ref OBJECTS are packaged into the context value; nothing dereferences
  // `.current` here. The widgets read them in effects and event handlers, which is
  // exactly where refs belong. Satisfying the rule literally would mean inlining
  // drillWorkspaceValue, and the completeness rail asserts against that shared
  // factory — so the rule is wrong about this call, not the code.
  // eslint-disable-next-line react-hooks/refs
  return useMemo(() => drillWorkspaceValue({
    groupSymsStore,
    setGroupSym,
    groupTfStore,
    setGroupTf,
    registerGroupTf,
    chartsTheme,
    widgetCanvasByType,
    widgetCanvasById,
    crosshairBus,
    activeChartRef,
    chartApiById,
    activeWatchlistRef,
  }), [groupSymsStore, setGroupSym, groupTfStore, setGroupTf, registerGroupTf, chartsTheme, widgetCanvasByType, widgetCanvasById, crosshairBus, chartApiById])
}
