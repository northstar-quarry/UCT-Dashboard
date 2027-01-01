// app/src/pages/charts/grid/MultiChartGrid.jsx
//
// The Multi-Chart grid body: a fixed N×M CSS grid of GridChartCells rendered
// inside .workspaceBody (1fr tracks fill the viewport-locked area natively —
// no rowHeight math). Owns: active-cell hotkey tracking, the crosshair sync
// bus, the concurrency-limited mount queue, and the ONE shared
// ChartSettingsModal (chart_settings is a user-global blob — a per-cell gear
// would be a semantics lie).
//
// Memoization contract (load-bearing): cells are React.memo'd, and every prop
// handed to them is identity-stable across active-cell changes — isActive /
// onChange / onBarsReady are per-index functions memoized on cells.length that
// read live values through refs. The activeIdx className lives on the
// container-owned wrapper div ONLY, so a mouse sweep across a 4x4 grid
// re-renders zero StockCharts.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
import usePreferences from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['chart_settings']
import { useAuth } from '../../../context/AuthContext'
import { useWorkspace } from '../WorkspaceContext'
import useChartSurfaceSettings from '../../../components/chart/pane/useChartSurfaceSettings'
import { mergeChartSettings } from '../../../components/chart/chartDefaults'
import ChartSettingsModal from '../../../components/chart/ChartSettingsModal'
import { makeIndicatorDoors } from '../../../components/chart/pane/indicatorDoors'
import { recordIndicatorChange } from '../../../components/chart/indicatorHistoryStore'
import { pricesOn, storedPrices } from '../../../components/chart/tickerPrices'
import { anyLabelFor } from '../../../components/chart/indicatorCatalog'
import useHistoryUserId from '../../../components/chart/useHistoryUserId'
import useSavedColors from '../../../hooks/useSavedColors'
import GridChartCell from './GridChartCell'
import { createGridLayer } from './gridTypedLayer'
import useStaggeredMount from './useStaggeredMount'
import useDeviceAdmission, { devicePaintsWhole } from './useDeviceAdmission'
import { parseLayoutId, LAYOUTS } from './gridLayouts'
import { createSpike, SPIKE_SYMS } from './gridSpike'
import { makePeerFiller } from './peerFill'
import { makeGridWarmer, GRID_WARM_REST_MS } from './gridWarm'
import useWorkedCellWarm from './useWorkedCellWarm'
import { prefetchGridWarm } from '../../../utils/barsWarm'
import { fetchPeers, fetchGroupTop, fetchGroups } from './groupsApi'
import { switchGroup, refreshGroup } from './gridGroupActions'
import { chartKeys, admittedSym, makeDrawnCells, heldBadges } from './symAdmission'
import { buildCellBadges } from './cellBadge'
import GroupHeatHeader from './GroupHeatHeader'
import GroupChip from './GroupChip'
import PageBar from './PageBar'
import usePager from './usePager'
import { useLayerBoard } from '../../../components/chart/boardVisibility'
import { AxisShareContext, createAxisShare, createKeptAxisShare, settleWhenHidden } from '../../../components/chart/axisFitContext'
import { gridAxisKeepOn, gridAxisStillOn } from '../../../components/chart/pressSwitch'
import { humanizeGroupId } from './groupLabel'
import { GRID_BOARD_KEY } from './gridAgentAdapter'
import { createRangeSyncBus } from './rangeSyncBus'
import useLivePrices from '../../../hooks/useLivePrices'
import styles from './MultiChartGrid.module.css'

// `writeMainChart(nextFullSettings)`: where a settings edit from the grid lands — the member's MAIN
// chart (owner 2026-12-05, 1a). ChartsWorkspace hands it; a host without a board (the screener) hands
// null, and there the grid has no settings dialog and no gear. `mainChartSource`: the main chart's raw
// settings blob from the board in memory (undefined = cells and the dialog read it from prefs).
// For a host whose board has other charts beside this grid (the Screener's): `onCellPress(sym)`, the chart the member
// presses; `keysHere()`, whether the keyboard is this grid's now. Both must stay the same function.
export default function MultiChartGrid({ mc, writeMainChart = null, mainChartSource = undefined, mainChartId = null, onCellPress = null, keysHere = null, groupSlot = null, merged = true, gap = 6 }) {
  const { chartsTheme, chartApiById } = useWorkspace()
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const { user } = useAuth()
  const [searchParams] = useSearchParams()

  // ── Perf-spike harness (admin-only, ?gridspike=N&tf=D|5) ──
  // Forces a synthetic N-cell grid of distinct liquid tickers through the REAL
  // grid path (mount queue, lite profile, theme) with persistence disabled —
  // a spike run must never write a 16-cell board into the user's saved state.
  const spikeN = Math.max(0, Math.min(16, Number(searchParams.get('gridspike')) || 0))
  const spikeActive = spikeN > 0 && user?.role === 'admin'
  const spikeTf = searchParams.get('tf') === '5' ? '5' : 'D'
  const spikeRef = useRef(null)
  if (spikeActive && !spikeRef.current) spikeRef.current = createSpike({ n: spikeN, tf: spikeTf })
  const spikeState = useMemo(() => {
    if (!spikeActive) return null
    const cols = Math.ceil(Math.sqrt(spikeN))
    const rows = Math.ceil(spikeN / cols)
    return {
      mode: 'grid',
      layout: `${rows}x${cols}`,
      cells: SPIKE_SYMS.slice(0, spikeN).map((sym, i) => ({ id: `spike${i}`, sym, tf: spikeTf })),
      syncCrosshair: false,
    }
  }, [spikeActive, spikeN, spikeTf])

  const state = spikeState || mc.state
  const hydrated = spikeActive || mc.hydrated
  const layout = parseLayoutId(state.layout)
  const cells = state.cells
  const cellsRef = useRef(cells)
  cellsRef.current = cells

  // ── Paging (owner 2026-12-23): flip the grid through any list, a page at a time (usePager, PageBar in the top bar). ──
  const layerVis = useLayerBoard()
  const pager = usePager(mc, { vis: layerVis, enabled: !spikeActive })
  const pagingOn = pager.on && !spikeActive
  // ONE price-axis width across the grid (owner 2026-12-23, crosshair sync): a new share for each set of tickers on screen
  // (and grid size), so the widest axis of THIS page sets the column, and a page of cheaper stocks can shrink back.
  // ⚡ (2026-12-30) ...or one share for the grid's size, that each chart tells of its own new ticker (createKeptAxisShare): a new one is
  // a new context value, so all eight charts rendered and redrew for one ticker typed into one of them.
  const [axisKept] = useState(gridAxisKeepOn)
  // ⚡ (2026-12-30) the grid's ONE hidden chart, lent to the cell the keyboard is in (gridTypedLayer; null: its switch is off, or not on this
  // device). Only with the lasting share: a flip that made a new one would render every chart.
  const [typedLayer] = useState(() => (spikeActive || !axisKept ? null : createGridLayer(layerVis)))
  // (on the page for a measurement: which of them this grid opened with)
  const opened = { 'data-axis-kept': axisKept ? '' : undefined, 'data-axis-still': axisKept && gridAxisStillOn() ? '' : undefined, 'data-typed-layer': typedLayer ? '' : undefined }
  const axisSig = axisKept ? state.layout : `${state.layout}|${cells.map(c => c.sym || '').join(',')}`
  const axisShare = useMemo(() => (axisKept ? createKeptAxisShare({ still: gridAxisStillOn() }) : createAxisShare()), [axisSig])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => settleWhenHidden(axisShare), [axisShare])
  const pinSet = useMemo(() => new Set(pagingOn ? pager.pins : []), [pagingOn, pager.pins])
  const onTogglePinFns = useMemo(
    () => cells.map((_, i) => () => mc.togglePin(i)),
    [cells.length, mc.togglePin],   // eslint-disable-line react-hooks/exhaustive-deps
  )

  // ── Peer auto-fill (Groups mode): committing a ticker in any cell reseeds
  // the whole grid with [seed, ...peers]. makePeerFiller's monotonic request
  // id discards a stale response (fast second commit beats a slow first) and
  // hands back an undo snapshot of the pre-fill board. ──
  const [undo, setUndo] = useState(null)   // {label, snapshot} | null
  // Transient action feedback — group actions must never fail silently
  // (mega-review: empty fills, dead chips, failed fetches gave zero feedback).
  const [notice, setNotice] = useState(null)
  useEffect(() => { if (!notice) return undefined; const t = setTimeout(() => setNotice(null), 3000); return () => clearTimeout(t) }, [notice])
  // ONE fill sequence shared by typed peer-fills AND the also-in group switcher,
  // so a slow response from either source can never clobber a newer fill.
  const fillSeqRef = useRef({ n: 0 })
  const peerFiller = useMemo(
    () => makePeerFiller({
      fetchPeers,
      fillCells: (syms, group) => { if (!spikeActive) mc.fillCells(syms, group) },
      updateCellAt: (i, cell) => { if (!spikeActive) mc.updateCellAt(i, cell) },
      clearGroup: () => { if (!spikeActive) mc.clearGroup() },
      onUndoAvailable: setUndo,
      onNotice: setNotice,
      seq: fillSeqRef.current,
    }),
    [mc.fillCells, mc.updateCellAt, mc.clearGroup, spikeActive],   // eslint-disable-line react-hooks/exhaustive-deps
  )
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 10000); return () => clearTimeout(t) }, [undo])

  // ── Maximize: one cell expands to cover the whole grid body (no remount —
  // the cell stays mounted and its wrapper is CSS-promoted over the grid, so
  // the chart just autoSizes up and back). ──
  // The state lives on `mc` (useMultiChartState) so the UCT Agent maximizes through this same writer; a host whose `mc`
  // carries none (the screener's results grid) keeps it here.
  const [localMaxId, setLocalMaxId] = useState(null)
  const liftedMax = typeof mc.setMaxId === 'function'
  const maxId = liftedMax ? (mc.maxId ?? null) : localMaxId
  const setMaxId = liftedMax ? mc.setMaxId : setLocalMaxId
  const onToggleMaxFns = useMemo(
    () => cells.map((_, i) => () => {
      const id = cellsRef.current[i]?.id
      setMaxId(cur => (cur === id ? null : id))
    }),
    [cells.length],   // eslint-disable-line react-hooks/exhaustive-deps
  )
  // A maximized id that no longer exists (layout change / cell cleared) restores.
  useEffect(() => {
    if (maxId && !cells.some(c => c.id === maxId)) setMaxId(null)
  }, [cells, maxId])
  // Escape restores a maximized cell (mega-review: maximize was mouse-only with
  // no keyboard exit). Ignore when typing in the symbol search / a field so a
  // ticker-search Escape still just closes the dropdown.
  useEffect(() => {
    if (!maxId) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      setMaxId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [maxId])

  // Alt+\ cycles through the grid layout presets (1×2 → 2×2 → …, wrapping).
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'Backslash')) return
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (typeof mc.enterGrid !== 'function' || (keysHere && !keysHere())) return
      e.preventDefault()
      const i = LAYOUTS.findIndex(l => l.id === state.layout)
      const next = LAYOUTS[(i + 1) % LAYOUTS.length]
      if (next) mc.enterGrid(next.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state.layout, mc, keysHere])

  // ── Active-cell tracking (hover-sticky, seeded to cell 0, focus-aware) ──
  const activeCellRef = useRef(0)
  const [activeIdx, setActiveIdx] = useState(0)
  const setActive = useCallback((i) => {
    // ⚡ (2026-12-30) the cell that is active already. Right after a state change React does not drop a write of the same value: it queues an
    // urgent render, and takes along what else waits, here the chart's own second render, which its effects had left for after the
    // paint. So the refocus after a typed ticker drew nothing new and held the frame up by 12 to 22 ms.
    if (axisKept && activeCellRef.current === i) return
    activeCellRef.current = i
    setActiveIdx(i)
  }, [axisKept])
  // Custom-N×M shrink while a high-index cell is active → clamp back to 0 or
  // no cell would answer true and hotkeys would go dead.
  useEffect(() => {
    if (activeCellRef.current >= cells.length) setActive(0)
  }, [cells.length, setActive])
  const isActiveFns = useMemo(
    () => cells.map((_, i) => () => activeCellRef.current === i && (!keysHere || keysHere())),
    [cells.length, keysHere],   // eslint-disable-line react-hooks/exhaustive-deps
  )
  const inGroupMode = state.groupsMode
  // ⭐ UCT Agent: the chart the member last CLICKED ("this chart") — never the hover-sticky active cell, which moves as
  // the pointer crosses the grid on its way to the Agent panel — and the cell last changed, by each of them: "the one I
  // just changed" is the member's, "the one you just changed" the Agent's. `latest` says which came last ("we").
  const clickedIdRef = useRef(null)
  const changedRef = useRef({ member: null, agent: null, latest: null })
  const agentWritingRef = useRef(false)
  const admitNowRef = useRef(null)   // the mount queue's (below)
  const onChangeFns = useMemo(
    () => cells.map((_, i) => (next, { show } = {}) => {
      if (spikeActive) return
      const cur = cellsRef.current[i]
      // A settings write can come from the chart itself, so it counts only on the cell the member is working in
      if (next?.sym !== displayedSymRef.current[i] || next?.tf !== cur?.tf || (next?.chartType ?? null) !== (cur?.chartType ?? null)
        || (next && 'settings' in next && activeCellRef.current === i)) {
        if (!agentWritingRef.current) { changedRef.current.member = cur?.id ?? null; changedRef.current.latest = 'member' }
      }
      // A real new-ticker commit changes the sym away from what's DISPLAYED
      // (loadSym). A TF/style change carries the displayed sym unchanged.
      const isNewSym = !!next?.sym && next.sym !== displayedSymRef.current[i]
      if (isNewSym && inGroupMode) {
        peerFiller.run(next.sym, {
          n: cellsRef.current.length,
          cellIndex: i,
          cellNext: next,
          group: state.group,
          snapshot: { cells: cellsRef.current, group: state.group },
        })
      } else if (isNewSym) {
        // ⭐ (2026-12-10) admitted in the press where the queue would admit it in the render after it: the cell shows its new
        // ticker in ONE render. A copy on this computer that paints whole holds no slot (useDeviceAdmission); with no
        // slot free the queue decides, as before.
        // ⚡ (2026-12-31) the cell's hidden chart may hold it drawn: shown HERE, in the press's own frame, and never in Groups mode,
        // where the list decides what the cell gets. On screen already, it waits for no slot.
        const shown = show?.() === true
        if (cur?.id) admitNowRef.current?.(`${cur.id}::${next.sym}`, { free: shown || devicePaintsWhole(next.sym, next.tf), replaces: cur.sym ? `${cur.id}::${cur.sym}` : null })
        mc.updateCellAt(i, next)                    // non-group manual ticker change
      } else {
        // TF / chart-Style / own-settings change: merge the changed fields onto
        // the REAL target cell — never overwrite its (possibly still-loading) sym
        // with loadSym.
        // ⭐ `settings` and `chartType` are merged by PRESENCE, not by `??`. `settings`
        // is the cell's OWN chart settings (policy A): "Reset to my chart" sends
        // `settings: null`, and a nullish-coalesce would keep the fork it was asked to
        // drop. The Style picker's inherit option sends `chartType: null` the same way.
        const merged = { ...cur, tf: next?.tf ?? cur?.tf }
        if (next && 'chartType' in next) merged.chartType = next.chartType ?? null
        if (next && 'settings' in next) {
          if (next.settings) merged.settings = next.settings
          else delete merged.settings
        }
        if (next?.clearSym) merged.sym = null   // the Agent's Undo of a ticker it put on an empty cell
        mc.updateCellAt(i, merged)
      }
    }),
    [cells.length, mc.updateCellAt, spikeActive, inGroupMode, peerFiller, state.group],   // eslint-disable-line react-hooks/exhaustive-deps
  )

  // ⭐ UCT AGENT: the grid as a chart target (agent/host.js reads this entry; each cell registers its own adapter).
  // Stable: everything live comes through the ref. Not while a spike harness runs: its board is synthetic and unsaved.
  const agentLiveRef = useRef(null)
  agentLiveRef.current = { cells, layout, maxId, state, flushSave: mc.flushSave }
  const onAgentChangeFns = useMemo(
    () => cells.map((_, i) => (write) => {
      agentWritingRef.current = true
      try { write() } finally { agentWritingRef.current = false }
      changedRef.current.agent = cellsRef.current[i]?.id ?? null
      changedRef.current.latest = 'agent'
    }),
    [cells.length],   // eslint-disable-line react-hooks/exhaustive-deps
  )
  const groupsActive = useCallback(() => !!agentLiveRef.current.state.groupsMode, [])
  useEffect(() => {
    if (!chartApiById || spikeActive) return undefined
    const map = chartApiById.current
    const live = () => agentLiveRef.current
    const known = (id) => (id && live().cells.some(c => c.id === id) ? id : null)
    map.set(GRID_BOARD_KEY, {
      agent: {
        read: () => null,   // the grid itself is not a chart
        gridBoard: {
          cells: () => live().cells.map(c => ({ id: c.id, sym: c.sym || null, tf: c.tf, chartType: c.chartType ?? null, settings: c.settings ?? null })),
          shape: () => ({ rows: live().layout.rows, cols: live().layout.cols }),
          // the maximized cell is the only one on screen; otherwise the last one clicked
          selected: () => known(live().maxId) || known(clickedIdRef.current),
          lastChanged: (who = null) => known(changedRef.current[who || changedRef.current.latest]),
          maximized: () => known(live().maxId),
          syncTimeRange: () => !!live().state.syncTimeRange,
          groupsMode: () => !!live().state.groupsMode,
          persist: () => live().flushSave?.() ?? { ok: false, reason: 'not-saved' },
        },
      },
    })
    return () => { map.delete(GRID_BOARD_KEY) }
  }, [chartApiById, spikeActive])

  // ── Crosshair sync bus (ref-based; passed to cells only while Sync is on) ──
  const busRef = useRef(null)
  if (!busRef.current) {
    const listeners = new Set()
    busRef.current = {
      emit: (sourceId, payload) => listeners.forEach((fn) => fn({ sourceId, payload })),
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    }
  }
  // Spike mode wires the counting bus (validity guard for the sweep — emit()
  // counts, subscribe is a no-op so cells never fan out = sync-OFF numbers).
  const crosshairBus = spikeActive
    ? spikeRef.current.bus
    : (state.syncCrosshair ? busRef.current : null)

  // ── Time-range sync bus (mirrors the crosshair bus above) ──
  // One driver at a time + followers once a frame (rangeSyncBus.js, owner 12-27: smooth synced drag / zoom).
  const rangeBusRef = useRef(null)
  if (!rangeBusRef.current) rangeBusRef.current = createRangeSyncBus()
  const rangeBus = spikeActive ? null : (state.syncTimeRange ? rangeBusRef.current : null)

  // ── Mount queue: composite `${id}::${sym}` keys, not bare cell ids. A group
  // switch reuses a cell's id (fillCells pools overlapping syms so the chart
  // instance doesn't remount), but its SYM still changes — keying the queue
  // on id alone would let that swap slip past the throttle and fire N
  // simultaneous cold /api/bars fetches (the 2026-05-24 fetch-herd incident
  // condition). Composite keys make a sym swap re-enter the throttle exactly
  // like a fresh mount, while the DOM cell key below stays `cell.id` so React
  // never tears down the chart instance. ──
  const keys = useMemo(() => chartKeys(cells), [cells])
  const { mountedIds, release, admitFree, admitNow } = useStaggeredMount(keys, { limit: 3, slotTimeoutMs: 5000 })
  admitNowRef.current = admitNow
  useDeviceAdmission(cells, mountedIds, admitFree)

  // Remember the last admitted sym per cell id so a not-yet-admitted swap
  // keeps rendering the previous chart (no remount, no skeleton flash) until
  // its own composite key clears the throttle.
  // The sym each cell is currently DISPLAYING (loadSym) — distinct from the
  // cell's target sym in state during a mount-admission swap. onChangeFns uses
  // it to tell a real new-ticker commit (sym != displayed) from a TF/style
  // change (sym == displayed), so a TF click mid-swap can't trigger a peer-fill.
  const displayedSymRef = useRef({})
  const prevSymRef = useRef({})
  const [drawnCell] = useState(makeDrawnCells)
  useEffect(() => {
    for (const c of cells) {
      if (c.sym && mountedIds.has(`${c.id}::${c.sym}`)) prevSymRef.current[c.id] = c.sym
    }
  }, [mountedIds, cells])

  // ⛔ (2026-12-10) A SLOT IS FREED WHEN ITS CELL SHOWS THE SYMBOL ASKED FOR. The chart's own ready signal fires once per
  // mount (StockChart onBarsReady), and a ticker change keeps the chart mounted, so every swap held its slot for the whole
  // 5 s safety timeout: eight charts given new tickers loaded three, then three more at 5 s, then two at 10 s. A cell
  // now says which symbol it shows (GridChartCell), each time that changes; the slot of a cell showing what it was asked
  // for is freed then, or the moment it is admitted (a ticker typed and typed back never changes what is shown).
  const shownRef = useRef({})   // cell id -> the symbol its chart shows with its bars in
  const onBarsReadyFns = useMemo(
    () => cells.map((_, i) => (shown) => {
      const c = cellsRef.current[i]
      if (!c?.id) return
      shownRef.current[c.id] = shown || null
      if (c.sym && shown === c.sym) release(`${c.id}::${c.sym}`)
    }),
    [cells.length, release],   // eslint-disable-line react-hooks/exhaustive-deps
  )
  useEffect(() => {
    // ⛔ (2026-12-10) A CELL THAT LEFT THE BOARD SHOWS NOTHING. Its id comes back when Undo restores the board before a group
    // fill, or a layout grows again, as a NEW chart: what the old one showed would free its slot before it has drawn,
    // and (prevSymRef) mount it past the queue as if its ticker were already on screen.
    const here = new Set(cells.map((c) => c.id))
    for (const ref of [shownRef, prevSymRef]) for (const id of Object.keys(ref.current)) if (!here.has(id)) delete ref.current[id]
    for (const c of cells) {
      if (c.sym && shownRef.current[c.id] === c.sym) release(`${c.id}::${c.sym}`)
    }
  }, [mountedIds, cells, release])

  // ⭐ (2026-12-10) the cell being worked in: its other timeframes are read before one is pressed (useWorkedCellWarm)
  const viewExtRef = useRef(true)   // the extended-hours setting the cells draw with (all of them: the main chart's)
  useWorkedCellWarm({ cell: cells[activeIdx], shownRef, extRef: viewExtRef, enabled: hydrated && !spikeActive })

  // Spike instrumentation: stamp mountAt when the queue actually admits a
  // cell's chart (post-commit, so the cell's DOM node exists for the
  // first-canvas MutationObserver).
  useEffect(() => {
    const spike = spikeRef.current
    if (!spike) return
    for (const c of cells) {
      if (c.sym && mountedIds.has(`${c.id}::${c.sym}`)) spike.reportCellMount(c.id, c.sym)
    }
  }, [mountedIds, cells])

  // ── Chart settings dialog: the MAIN chart's (owner 2026-12-05, 1a) ──
  // Every cell draws the member's main chart, so the dialog shows that chart's settings (the same
  // resolution ChartPane uses) and writes through `writeMainChart`. It used to show and write the
  // chart_settings SEED, which a main chart with its own widget settings masks: the gear did nothing.
  const { cs: prefsMainCs } = useChartSurfaceSettings()
  const mainCs = useMemo(() => (mainChartSource === undefined
    ? prefsMainCs
    : mergeChartSettings(mainChartSource || prefs.chart_settings)), [mainChartSource, prefsMainCs, prefs.chart_settings])
  const { savedColors, saveColor, deleteColor } = useSavedColors()
  // Owner 2026-12-23: with chart-settings sync OFF the gear edits ITS chart (the one pressed: clickedIdRef, set in the
  // press's capture phase); with sync ON, the one look every chart wears.
  const [settingsCellId, setSettingsCellId] = useState(null)
  const openSettings = useCallback(() => { setSettingsCellId(clickedIdRef.current); mc.setSettingsOpen(true) }, [mc.setSettingsOpen])
  const ownSettingsOn = state.syncSettings === false
  const settingsIdx = ownSettingsOn ? cells.findIndex(c => c.id === settingsCellId) : -1
  const settingsCell = settingsIdx >= 0 ? cells[settingsIdx] : null
  const dialogCs = useMemo(() => (settingsCell?.settings ? mergeChartSettings(settingsCell.settings) : mainCs), [settingsCell?.settings, mainCs])
  const dialogWrite = useMemo(() => (settingsIdx >= 0
    ? (next) => onChangeFns[settingsIdx]?.({ ...cellsRef.current[settingsIdx], settings: next })
    : writeMainChart), [settingsIdx, onChangeFns, writeMainChart])
  // ⭐ (2026-12-30) ONE LOOK, ONE UNDO LIST (indicatorHistoryStore). Charts that wear the main chart's look share its list;
  // with chart-settings sync off each chart keeps its own. The window records what it writes, as the single chart's does,
  // naming the chart it was opened from: the "RSI hidden · Undo" note shows on that chart alone.
  const historyUserId = useHistoryUserId()
  const mainHistoryKey = `chart:${mainChartId || 'grid'}`
  const dialogHistoryKey = settingsCell ? `chart:${settingsCell.id}` : mainHistoryKey
  const pressedCell = cells.find(c => c.id === settingsCellId) || cells.find(c => c.sym) || null
  const dialogSym = pressedCell?.sym || null
  const dialogRecordAndWrite = (next) => {
    try {
      recordIndicatorChange(dialogHistoryKey, dialogCs, next, { userId: historyUserId, sym: dialogSym, labelOf: anyLabelFor, origin: pressedCell?.id })
    } catch { /* recording never blocks a write */ }
    dialogWrite?.(storedPrices(next, dialogSym))
  }
  // Turning sync back ON: the chart the member is working on (last pressed, else the active one) becomes the look for all.
  const prevSyncSettingsRef = useRef(state.syncSettings !== false)
  useEffect(() => {
    const on = state.syncSettings !== false
    const was = prevSyncSettingsRef.current
    prevSyncSettingsRef.current = on
    if (!on || was || !writeMainChart) return
    const list = cellsRef.current
    const worked = list.find(c => c.id === clickedIdRef.current) || list[activeCellRef.current]
    if (worked?.settings) writeMainChart(worked.settings)
  }, [state.syncSettings, writeMainChart])
  // ⭐ (2026-12-30) THE WINDOW'S DOORS ONTO A CHART (create an indicator; edit, alert on, copy one of the member's own):
  // the builder, the studio and the alert form live in each chart's own toolbar, so the grid keeps each cell's toolbar
  // API and a door asks the chart the window was opened from, else the active one, else the first that is drawn.
  const cellApisRef = useRef([])
  const toolbarApiRefs = useMemo(() => cells.map((_, i) => ({
    get current() { return cellApisRef.current[i] || null },
    set current(v) { cellApisRef.current[i] = v },
  })), [cells.length])   // eslint-disable-line react-hooks/exhaustive-deps
  const indicatorDoors = useMemo(() => makeIndicatorDoors(() => {
    const apis = cellApisRef.current
    const pressed = cellsRef.current.findIndex((c) => c.id === clickedIdRef.current)
    return apis[pressed] || apis[activeCellRef.current] || apis.find(Boolean) || null
  }, () => mc.setSettingsOpen(false)), [mc.setSettingsOpen])   // eslint-disable-line react-hooks/exhaustive-deps
  const cellOpenSettings = writeMainChart ? openSettings : null   // eslint-disable-line react-hooks/exhaustive-deps

  // ── Heat header (Groups mode): reads the SAME shared live-price pool the
  // cells already poll via useLivePrices — no extra fetch. ──
  const gridSyms = useMemo(() => cells.map(c => c.sym).filter(Boolean), [cells])
  const { prices: livePrices } = useLivePrices(gridSyms)
  const heatHoldings = useMemo(
    () => gridSyms.map(s => ({ sym: s, changePct: livePrices?.[s]?.change_pct })),
    [gridSyms, livePrices],
  )

  // ── Chart-parity warming (herd-safe): once the grid is hydrated AND its
  // initial mount-queue paint has settled, warm every cell's every timeframe
  // into IDB through the bounded prefetch queue, so any cell's TF-switch paints
  // instantly. gridWarm dedupes by sym-set content, so a TF/Style/undo/layout
  // change that leaves the sym set unchanged never re-warms. Flag: default ON,
  // set VITE_GRID_WARM_ENABLED='0' to disable. ──
  const gridWarmEnabled = import.meta.env.VITE_GRID_WARM_ENABLED !== '0'
  const [gridWarmer] = useState(() => makeGridWarmer({ warm: prefetchGridWarm }))
  // First-paint settled = every non-empty cell's composite key has been admitted
  // by the mount queue (its cold paint is done / in its last ≤3 wave). Recomputes
  // as slots free (mountedIds is state), so this flips true when the grid drains.
  const firstPaintSettled = cells.every(c => !c.sym || mountedIds.has(`${c.id}::${c.sym}`))
  useEffect(() => {
    if (!gridWarmEnabled) return undefined
    // ⭐ (2026-12-10) ...once the grid rests: a press's own cell reads its timeframes first (useWorkedCellWarm)
    const rest = setTimeout(() => gridWarmer.maybeWarm(gridSyms, hydrated && firstPaintSettled), GRID_WARM_REST_MS)
    // Re-warm periodically so a board left open past IDB's ~26h intraday-eviction
    // window (e.g. Fri close → Mon open) re-warms evicted TFs. reset() drops the
    // content-key so the same sym set warms again; the interval closure holds the
    // current gridSyms for an idle board (deps unchanged → effect never re-ran),
    // and downstream dedupe (idbGet skip + _idbSeen) makes it a near-noop unless
    // something actually evicted. Cleared/re-armed on any sym-set change.
    const id = setInterval(() => {
      gridWarmer.reset()
      gridWarmer.maybeWarm(gridSyms, hydrated && firstPaintSettled)
    }, 2 * 60 * 60 * 1000)
    return () => { clearTimeout(rest); clearInterval(id) }
  }, [gridWarmer, gridWarmEnabled, gridSyms, hydrated, firstPaintSettled])

  // ── Group meta (Groups mode): the current group's display name + universe
  // total + per-sym {tier, rationale} for the cell badges. Fetched once
  // whenever the group changes (this also restores badges on reload). Two
  // fetches are fine — user-paced, not on any hot path. Both guarded by the
  // effect's `live` flag so a fast group switch can't let a stale response
  // land after a newer one. ──
  const [groupMeta, setGroupMeta] = useState({})   // {name, total, metaBySym}
  useEffect(() => {
    const g = state.group
    if (!g?.id) { setGroupMeta({}); return undefined }
    // Industry cohorts (orphan fallback, id "industry:<Finviz name>") are not
    // themes: /api/groups/{id}/top would 404 and there's no theme row to name.
    // Use the group's own carried name and skip the theme fetches entirely.
    if (String(g.id).startsWith('industry:')) {
      setGroupMeta({ name: g.name || String(g.id).slice('industry:'.length), total: null, metaBySym: {} })
      return undefined
    }
    let live = true
    fetchGroupTop(g.id, { n: 16, by: g.by || 'today' }).then(res => {
      if (!live) return
      const metaBySym = {}
      for (const r of (res.rows || [])) metaBySym[r.sym] = { tier: r.tier, rationale: r.rationale, source: r.source }
      setGroupMeta(prev => ({ ...prev, total: res.total, metaBySym }))
    }).catch(() => { /* header degrades to name-only; never an unhandled rejection */ })
    fetchGroups().then(list => {
      if (!live) return
      const name = list.find(x => x.id === g.id)?.name
      setGroupMeta(prev => ({ ...prev, name }))
    }).catch(() => { /* keep whatever name the group state carries */ })
    return () => { live = false }
  }, [state.group?.id, state.group?.by, state.group?.name])

  // Badge meta = fetchGroupTop's top-16 rows (tier/rationale/source), overlaid
  // with the peer-fill `sources` map carried on the group state. The peer
  // ranking floats the seed's sub-theme, so a peer-fill sym (especially the
  // typed seed) can rank below the top-16 in the plain ranking — the group-state
  // map is what keeps its engine dot correct. fetchGroupTop's source wins where
  // both exist (same authority, fresher fetch).
  const badgesRef = useRef(null)
  const cellBadges = useMemo(() => {
    let meta = groupMeta.metaBySym || {}
    const src = state.group?.sources
    if (src && typeof src === 'object') {
      meta = { ...meta }
      for (const s of Object.keys(src)) {
        const cur = meta[s]
        if (!cur) meta[s] = { source: src[s] }
        else if (cur.source == null) meta[s] = { ...cur, source: src[s] }
      }
    }
    badgesRef.current = heldBadges(badgesRef.current, buildCellBadges(cells, meta, livePrices))
    return badgesRef.current
  }, [cells, groupMeta.metaBySym, state.group?.sources, livePrices])

  // Cells draw the member's own volume pane height (the main chart's), except in a
  // dense grid (9+ cells), where it is capped at 9% so volume cannot eat the price action.
  const dense = cells.length >= 9
  // Owner 2026-12-23: the more rows, the slimmer each chart's chrome (header, legend, axes). 1-2 rows: as drawn.
  const density = layout.rows >= 4 ? 2 : layout.rows === 3 ? 1 : 0
  const dailyDefaultBars = cells.length > 9 ? 90 : 126
  const canvasTheme = chartsTheme === 'sunrise' ? 'sunrise' : null

  const gridStyle = {
    gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
    gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`,
    // Owner 2026-12-21: the workspace's Merge widgets setting. Separate cards keep the board's own widget gap.
    ...(merged ? {} : { gap: `${gap}px` }),
  }

  // Multi-membership switcher: re-fill the grid with one of the seed's other
  // groups, swapping the current group INTO the switcher list so you can flip
  // back. Participates in the shared fill sequence (a stale switch response
  // must never clobber a newer typed fill) and never fails silently.
  // (gridGroupActions.switchGroup — the same function the UCT Agent runs for "switch to the group it's also in")
  const handleSwitchGroup = useCallback(async (groupId, groupName) => {
    if (spikeActive) return
    const mine = ++fillSeqRef.current.n
    const r = await switchGroup(mc, groupId, groupName, { curName: groupMeta.name || null, stale: () => mine !== fillSeqRef.current.n })
    if (!r.ok && !r.stale) setNotice(r.error)
  }, [groupMeta.name, mc, spikeActive])
  // The group chip's Refresh: the same action as the UCT Agent's "refresh the group" (gridGroupActions.refreshGroup).
  const handleRefreshGroup = useCallback(async () => {
    if (spikeActive) return
    const mine = ++fillSeqRef.current.n
    const r = await refreshGroup(mc)
    if (mine !== fillSeqRef.current.n) return
    if (!r.ok) setNotice(r.error)
  }, [mc, spikeActive])

  return (
    // Flex column: the grid takes exactly the space remaining under the heat
    // header at ANY header height (including wrapped also-in chips). With the
    // old height:100% gridBody, the header's height pushed the grid past the
    // container and clipped the bottom row (mega-review #9).
    <div className={styles.gridWrap}>
      {/* Peer group option 1 (owner 2026-12-21): with a slot in the top bar the group is a chip there; the strip above
          the grid remains only for a host that gives no slot. */}
      {groupSlot && !spikeActive && createPortal(
        <>
        <PageBar mc={mc} pager={pager} />
        {state.group && (
        <GroupChip
          groupName={state.group.name || groupMeta.name || humanizeGroupId(state.group.id)}
          seed={state.group.seed || null}
          total={groupMeta.total}
          shown={gridSyms.length}
          holdings={heatHoldings}
          alsoIn={state.group.alsoIn}
          onSwitch={handleSwitchGroup}
          onRefresh={handleRefreshGroup}
          onClear={() => mc.clearGroup()}
          onPageAll={state.group.id && !String(state.group.id).startsWith('industry:') && groupMeta.total > gridSyms.length
            ? () => mc.startPaging({ kind: 'theme', id: state.group.id, name: state.group.name || groupMeta.name || humanizeGroupId(state.group.id) })
            : null}
        />
        )}
        </>,
        groupSlot,
      )}
      {state.group && !groupSlot && (
        <GroupHeatHeader
          groupName={state.group.name || groupMeta.name || humanizeGroupId(state.group.id)}
          total={groupMeta.total}
          shown={gridSyms.length}
          holdings={heatHoldings}
          alsoIn={state.group.alsoIn}
          onSwitch={handleSwitchGroup}
        />
      )}
      <AxisShareContext.Provider value={axisShare}>
      <div className={styles.gridRow}>
      <div className={styles.gridBody} style={gridStyle} data-merged={merged ? '' : undefined} data-density={density || undefined} {...opened}>
        {cells.map((cell, i) => {
          // The sym to actually LOAD this render: the target once its own
          // composite key clears the throttle, else the last-admitted sym
          // (old chart keeps rendering, no remount), else null (first mount).
          const { sym: loadSym, admitted } = admittedSym(cell, mountedIds, prevSymRef.current)
          displayedSymRef.current[i] = loadSym
          const queued = hydrated && cell.sym && !admitted && !loadSym   // first mount, nothing to show yet
          // Pre-hydration: render skeleton frames only — never mount default
          // cells that a late-arriving saved pref would swap out (double herd).
          if (!hydrated || queued) {
            return (
              <div key={cell.id} className={styles.cellOuter}>
                <div className={styles.cell}>
                  <div className={styles.cellSkeleton}>
                    {cell.sym ? `Loading ${cell.sym}…` : ''}
                  </div>
                </div>
              </div>
            )
          }
          return (
            <div
              key={cell.id}
              className={`${styles.cellOuter} ${activeIdx === i ? styles.cellActive : ''} ${maxId === cell.id ? styles.cellMaximized : ''} ${maxId && maxId !== cell.id ? styles.cellHiddenBehindMax : ''}`}
              onPointerEnter={() => setActive(i)}
              onFocusCapture={() => setActive(i)}
              onPointerDownCapture={() => { clickedIdRef.current = cell.id; if (cell.sym) onCellPress?.(cell.sym) }}
            >
              <GridChartCell
                cell={drawnCell(cell, loadSym)}
                badge={state.group ? cellBadges[i] : null}
                rationale={state.group ? cellBadges[i]?.rationale : ''}
                scanning={state.groupsMode}
                onChange={onChangeFns[i]}
                crosshairBus={crosshairBus}
                rangeBus={rangeBus}
                dense={dense}
                axisTextMax={density === 2 ? 9 : density === 1 ? 10 : null}
                writeMainChart={writeMainChart}
                mainChartSource={mainChartSource}
                ownSettings={state.syncSettings === false}
                isActive={isActiveFns[i]}
                dailyDefaultBars={maxId === cell.id ? 126 : dailyDefaultBars}
                canvasTheme={canvasTheme}
                onOpenSettings={cellOpenSettings}
                toolbarApiRef={writeMainChart ? toolbarApiRefs[i] : null}
                historyKey={!writeMainChart ? null : ownSettingsOn ? `chart:${cell.id}` : mainHistoryKey}
                onBarsReady={onBarsReadyFns[i]}
                isMaximized={maxId === cell.id}
                hiddenBehindMax={!!maxId && maxId !== cell.id}
                onToggleMaximize={onToggleMaxFns[i]}
                chartApiById={spikeActive ? null : chartApiById}
                onAgentChange={onAgentChangeFns[i]}
                groupsActive={groupsActive}
                viewExtRef={viewExtRef}
                typedLayer={typedLayer}
                deepWarm={gridWarmEnabled && maxId === cell.id}
                pageTag={pagingOn ? pager.cellTags[i] || null : null}
                pinned={pinSet.has(i)}
                onTogglePin={pagingOn ? onTogglePinFns[i] : null}
              />
            </div>
          )
        })}
        {undo && (
          <div className={styles.undoToast} role="status">
            <span>{undo.label}</span>
            <button type="button" onClick={() => {
              // Verbatim restore: cells with their tf + chart styles + empty
              // positions, group exactly as it was (mega-review #12 — the old
              // sym-only refill silently reset every timeframe/style to Daily).
              mc.restoreCells(undo.snapshot.cells, undo.snapshot.group)
              setUndo(null)
            }}>Undo</button>
          </div>
        )}
        {notice && !undo && (
          <div className={styles.undoToast} role="status">
            <span>{notice}</span>
          </div>
        )}
      </div>
      </div>
      </AxisShareContext.Provider>
      {writeMainChart && (
        <ChartSettingsModal
          open={mc.settingsOpen}
          onClose={() => mc.setSettingsOpen(false)}
          title={settingsCell?.sym ? `Chart settings — ${settingsCell.sym}` : 'Chart settings'}
          settings={pricesOn(dialogCs, dialogSym)}
          onChange={dialogRecordAndWrite}
          chartTf={pressedCell?.tf || 'D'}
          historyKey={dialogHistoryKey}
          historyUserId={historyUserId}
          savedColors={savedColors}
          onSaveColor={saveColor}
          onDeleteColor={deleteColor}
          {...indicatorDoors}
          /* ⚰️ THE SAME VOLUME TRUTH THE CELLS GET. Cells now draw ChartPane's look (paneLookProps:
             volume in its own pane BY DEFAULT, the member may overlay it), so this asks ChartPane's
             exact question. A dialog that answered differently from the canvas wrote a `paneOrder`
             missing a pane the chart has (measured 2026-09-15: every pane got another's height). */
          volumeOpts={{ volumeSeparatePane: false, volumePaneByDefault: true, blankVolume: false }}
        />
      )}
    </div>
  )
}
