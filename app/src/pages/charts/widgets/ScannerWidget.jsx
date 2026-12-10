import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ScannerPicker from './ScannerPicker'
import ScannerResults from './ScannerResults'
import ScreenScanResults from './ScreenScanResults'
import HistoryScanResults from './HistoryScanResults'
import AsOfPicker from './AsOfPicker'
import ScanLibraryRail from './ScanLibraryRail'
import ScanBuilder from './ScanBuilder'
import DockedWatchlistLook from '../density/DockedWatchlistLook'
import UIcon from '../../../components/ui/UIcon'
import railStyles from './LibraryRail.module.css'
import styles from './ScannerWidget.module.css'
import { useUctControlsSlot } from '../uctHeaderSlot'
import { useScanLibrary, useScreenerMeta, isPresetKey, useAsOfInfo } from './scanLibrary'
import { railPaneWidth } from './railPaneWidth'

// The Scanner widget: a library of scans and the stocks that pass the open one.
//
// On the /charts board (UCT frame, owner 11-28 design A) it is the Watchlist widget's twin: a
// library rail (Prebuilt · Community · My scans) beside the open scan's results, which render
// in the real watchlist table with the scan's criteria as its first-open columns. "New scan"
// (or a scan's "Edit criteria") swaps the results for the builder. Narrow widget: the rail
// slides over the results instead of squeezing them, exactly like the Watchlist rail.
// Elsewhere (no UCT frame) it keeps the original picker → results flow.
//
// opts: scanKey / scanName (the open scan), scanTab (the library it came from), scanSpec (a
// criteria scan's filters, so it reopens without the library), libraryRail (false = hidden on
// a wide widget), libraryTab, settings (the per-widget watchlist look), scanAsOf ('YYYY-MM-DD': the open
// scan shown as it stood on that past day, rebuilt from history — HistoryScanResults; null = live).
const RAIL_SIDE_MIN_W = 520

export default function ScannerWidget({ color, opts, onOptsChange }) {
  const uctFrame = useUctControlsSlot() != null
  const scanKey = opts?.scanKey || null
  const settingsOverride = opts?.settings || null
  const persistSettings = useCallback(
    (next) => onOptsChange?.({ ...(opts || {}), settings: next }),
    [opts, onOptsChange],
  )
  const pickScan = useCallback(
    (sel) => onOptsChange?.({
      ...(opts || {}),
      scanKey: sel?.key || null, scanName: sel?.name || null, scanTab: sel?.tab || null,
      scanSpec: sel?.spec || null, scanAsOf: null,
    }),
    [opts, onOptsChange],
  )
  const exitScan = useCallback(
    () => onOptsChange?.({ ...(opts || {}), scanKey: null, scanName: null, scanSpec: null }),
    [opts, onOptsChange],
  )

  // ── the library + the screener registry (the board only; the meta is fetched once) ──
  const lib = useScanLibrary('', uctFrame)
  const isPreset = scanKey ? isPresetKey(scanKey) : false
  const live = scanKey ? lib.all.find((s) => s.key === scanKey) : null
  const spec = isPreset ? null : (live?.spec || opts?.scanSpec || null)
  const meta = useScreenerMeta(uctFrame || !!spec)
  const asOfInfo = useAsOfInfo(uctFrame && !!spec)
  const metaByKey = useMemo(() => Object.fromEntries((meta?.filters || []).map((f) => [f.key, f])), [meta])

  // ── builder: null, or { initial } (initial = null for a brand-new scan) ──
  const [building, setBuilding] = useState(null)
  // the open scan's stock count for the header, reported by its results view (per scan key)
  const [countFor, setCountFor] = useState({ key: null, n: null })
  const count = countFor.key === scanKey ? countFor.n : null
  const setCount = useCallback((n) => setCountFor({ key: scanKey, n }), [scanKey])

  // ── rail placement (same rules as WatchlistWidget) ──
  const [splitEl, setSplitEl] = useState(null)
  const [narrow, setNarrow] = useState(null)
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [railClosing, setRailClosing] = useState(false)
  const closeTimerRef = useRef(null)
  useEffect(() => () => clearTimeout(closeTimerRef.current), [])
  useLayoutEffect(() => {
    const view = splitEl?.ownerDocument?.defaultView
    if (!splitEl) return undefined
    // measured before the first paint, so a narrow widget never mounts the side rail first
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNarrow(railPaneWidth(splitEl) < RAIL_SIDE_MIN_W)
    if (!view?.ResizeObserver) return undefined
    const ro = new view.ResizeObserver(() => setNarrow(railPaneWidth(splitEl) < RAIL_SIDE_MIN_W))
    ro.observe(splitEl)
    return () => ro.disconnect()
  }, [splitEl])

  // ── not on the board: the original picker → results flow ──
  if (!uctFrame) {
    if (!scanKey) {
      return <ScannerPicker onPick={pickScan} settingsOverride={settingsOverride} onSettingsPersist={persistSettings} />
    }
    if (!isPreset && spec) {
      return (
        <ScreenScanResults scanKey={scanKey} scanName={opts?.scanName} spec={spec} metaByKey={metaByKey} color={color}
          settingsOverride={settingsOverride} onSettingsPersist={persistSettings} onExit={exitScan} />
      )
    }
    return (
      <ScannerResults scanKey={scanKey} scanName={opts?.scanName} color={color}
        settingsOverride={settingsOverride} onSettingsPersist={persistSettings} onExit={exitScan} />
    )
  }

  // ── the board ──
  const noScan = !scanKey && !building
  // the rail always shows while nothing is open (it is the only way in)
  const railShown = narrow !== null && (narrow ? (overlayOpen || railClosing || noScan) : (opts?.libraryRail !== false || noScan))
  const RAIL_OUT_MS = 170
  const closeOverlay = () => {
    if (railClosing) return
    setRailClosing(true)
    clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => { setRailClosing(false); setOverlayOpen(false) }, RAIL_OUT_MS)
  }
  const toggleRail = () => {
    if (narrow) { if (railShown && !railClosing) closeOverlay(); else if (!railShown) setOverlayOpen(true) }
    else onOptsChange?.({ ...(opts || {}), libraryRail: opts?.libraryRail === false })
  }
  const railTab = opts?.libraryTab || opts?.scanTab || 'prebuilt'
  const setRailTab = (t) => { if (t !== railTab) onOptsChange?.({ ...(opts || {}), libraryTab: t }) }
  const railPick = (sel) => {
    if (narrow) closeOverlay()
    setBuilding(null)
    if (!sel) exitScan()
    else pickScan(sel)
  }
  const startNew = () => { if (narrow) closeOverlay(); setBuilding({ initial: null }) }
  const startEdit = (sel) => { if (narrow) closeOverlay(); setBuilding({ initial: sel }) }

  const railToggle = (
    <button
      type="button"
      className={`${railStyles.toggle}${railShown ? ' ' + railStyles.toggleOn : ''} charts-no-drag`}
      onClick={toggleRail}
      aria-pressed={railShown}
      aria-label={railShown ? 'Hide the library' : 'Show the library'}
      title={railShown ? 'Hide the library' : 'Show the library: Prebuilt, Community and My scans'}
      data-guide="scanner.libraryToggle"
    ><UIcon name="columns" size={15} gold={false} /></button>
  )
  const countEl = count != null ? <span className={railStyles.count} data-list-count="">{count}</span> : null
  // the open scan, when it is the member's own: "Edit criteria"; anyone else's: "Copy & edit"
  const ownOpen = live && live.tab === 'mine' ? live : null
  const asOf = spec ? (opts?.scanAsOf || null) : null
  const setAsOf = (d) => onOptsChange?.({ ...(opts || {}), scanAsOf: d || null })
  const asOfPicker = (
    <AsOfPicker value={asOf} onChange={setAsOf} earliest={asOfInfo?.earliest || undefined}
      disabledReason={!spec ? 'This live UCT scan has no past-date view. Criteria scans (Prebuilt starters, Community and My scans) do.'
        : (asOfInfo && !asOfInfo.earliest ? 'Past dates are still being prepared.' : null)} />
  )
  const titleAfter = (
    <>
      {countEl}
      {asOfPicker}
      {spec && (
        <button type="button" className={`${styles.editBtn} charts-no-drag`}
          onClick={() => startEdit(ownOpen || { ...(live || {}), key: scanKey, name: live?.name || opts?.scanName || 'Scan', spec, copy: true })}
          title={ownOpen ? 'Edit this scan’s criteria' : 'Copy this scan and edit its criteria'} data-guide="scanner.editCriteria">
          {ownOpen ? 'Edit criteria' : 'Copy & edit'}
        </button>
      )}
    </>
  )

  let pane
  if (building) {
    const editingOwn = building.initial && !building.initial.copy
    pane = (
      <div className={styles.builderWrap}>
        <div className={styles.builderHead}>
          {railToggle}
          <span className={styles.builderTitle}>{editingOwn ? building.initial.name : 'New scan'}</span>
          <span className={styles.builderSub}>{editingOwn ? 'editing criteria' : 'draft · not saved'}</span>
        </div>
        <div className={styles.builderBody}>
          {meta ? (
            <ScanBuilder
              key={building.initial?.key || 'new'}
              meta={meta}
              initial={building.initial}
              onCancel={() => setBuilding(null)}
              onSaved={(sel) => { setBuilding(null); onOptsChange?.({ ...(opts || {}), scanKey: sel.key, scanName: sel.name, scanTab: 'mine', scanSpec: sel.spec, libraryTab: 'mine', scanAsOf: null }) }}
            />
          ) : <div className={styles.empty}>Loading criteria…</div>}
        </div>
      </div>
    )
  } else if (!scanKey) {
    pane = (
      <div className={styles.emptyPane}>
        <div className={styles.builderHead}>{railToggle}<span className={styles.builderTitle}>Scanner</span></div>
        <div className={styles.emptyBody}>
          <div className={styles.emptyTitle}>Open a scan</div>
          <div className={styles.emptyHint}>Pick a scan from the library, or build your own from any criteria UCT measures.</div>
          <button type="button" className={styles.emptyNew} onClick={startNew}><UIcon name="plus" size={13} gold={false} /> New scan</button>
        </div>
      </div>
    )
  } else if (!isPreset && spec && asOf) {
    pane = meta ? (
      <HistoryScanResults scanKey={scanKey} scanName={live?.name || opts?.scanName} spec={spec} date={asOf} metaByKey={metaByKey} color={color}
        settingsOverride={settingsOverride} onSettingsPersist={persistSettings} onExit={exitScan}
        titleBefore={railToggle} titleAfter={titleAfter} onCount={setCount} onToday={() => setAsOf(null)} onDate={setAsOf} earliest={asOfInfo?.earliest || null} />
    ) : <div className={styles.empty}>Loading the scan…</div>
  } else if (!isPreset && spec) {
    pane = meta ? (
      <ScreenScanResults scanKey={scanKey} scanName={live?.name || opts?.scanName} spec={spec} metaByKey={metaByKey} color={color}
        settingsOverride={settingsOverride} onSettingsPersist={persistSettings} onExit={exitScan}
        titleBefore={railToggle} titleAfter={titleAfter} onCount={setCount} />
    ) : <div className={styles.empty}>Loading the scan…</div>
  } else if (isPreset) {
    pane = (
      <ScannerResults scanKey={scanKey} scanName={opts?.scanName} color={color}
        settingsOverride={settingsOverride} onSettingsPersist={persistSettings} onExit={exitScan}
        titleBefore={railToggle} titleAfter={<>{countEl}{asOfPicker}</>} onCount={setCount} />
    )
  } else {
    // a saved scan that no longer exists (deleted, or a community scan made private)
    pane = (
      <div className={styles.emptyPane}>
        <div className={styles.builderHead}>{railToggle}<span className={styles.builderTitle}>{opts?.scanName || 'Scan'}</span></div>
        <div className={styles.emptyBody}>
          <div className={styles.emptyTitle}>{lib.loaded ? 'This scan is no longer available' : 'Loading…'}</div>
          {lib.loaded && <div className={styles.emptyHint}>It was deleted or made private. Pick another scan from the library.</div>}
        </div>
      </div>
    )
  }

  const rail = (overlay) => (
    <ScanLibraryRail overlay={overlay} closing={overlay && railClosing} currentKey={building ? null : scanKey}
      tab={railTab} onTab={setRailTab} onPick={railPick} onNew={startNew} onEdit={startEdit} />
  )
  return (
    <div ref={setSplitEl} className={railStyles.split} data-library-rail={railShown ? (narrow ? 'over' : 'side') : 'off'}>
      {railShown && !narrow && <div className={railStyles.side}>{rail(false)}</div>}
      <div className={railStyles.pane}>{pane}</div>
      {/* no list open: its look settings still show in the Widget settings window */}
      {(noScan || building) && <DockedWatchlistLook settingsOverride={settingsOverride} onSettingsPersist={persistSettings} />}
      {railShown && narrow && (
        <>
          {!noScan && <button type="button" className={`${railStyles.scrim}${railClosing ? ' ' + railStyles.scrimOut : ''}`} aria-label="Close the library" onClick={closeOverlay} />}
          {rail(true)}
        </>
      )}
    </div>
  )
}
