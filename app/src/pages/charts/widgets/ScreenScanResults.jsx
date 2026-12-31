// Results of a criteria scan (a UCT starter screen, the member's own scan or a community one),
// in the REAL watchlist table in read-only scan mode — the same rows, columns, sort, flag star
// and live prices as the Watchlist widget (owner 11-28: "looks the same as our watchlist").
// The scan's criteria are its first-open columns (scanColumns.js).
import { useEffect, useId, useMemo } from 'react'
import useMobileSWR from '../../../hooks/useMobileSWR'
import Watchlists from '../../Watchlists'
import UIcon from '../../../components/ui/UIcon'
import { FooterShotButton } from '../share/WidgetShotButton'
import { ChartsSymContext } from '../ChartsSymContext'
import { useWorkspace } from '../WorkspaceContext'
import { useListSymContext } from '../listSymTracker'
import { WL_COLS_LS } from '../../watchlist/watchlistTemplates'
import { runScan } from './scanLibrary'
import { fmtScanTime } from './captures/scannerCapture'
import { criteriaColumns, columnsToFetch, scanColumnsFor, defaultColsFor, specKey } from './scanColumns'
import styles from './ScannerResults.module.css'

const MAX_ROWS = 500
// The screener re-measures during the session about once a minute; poll at that pace.
const POLL_MS = 60_000

// A short hash of the criteria: the scan's column storage is per criteria, so editing a scan's
// criteria opens it on its NEW criteria columns (the member's edits to the old set stay with it).
const hashOf = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; return h.toString(36) }

// (2026-12-04) one formatter for both scanner views: `as_of` arrives in epoch seconds (see fmtScanTime)
const fmtTime = (v) => fmtScanTime(v) || null

export default function ScreenScanResults({ scanKey, scanName, spec, metaByKey, color, settingsOverride = null, onSettingsPersist = null, onExit, titleBefore = null, titleAfter = null, onCount = null }) {
  const ws = useWorkspace() || {}
  const { setGroupSym, groupTfs, activeWatchlistRef } = ws
  const widgetId = useId()
  // ⭐ (2026-12-26, listSymTracker.useListSymContext) the list follows its colour's symbol through a store: this widget
  // never renders for a switch, its own row's publish reaches the list at once and any other switch after the charts' paint
  const scopedSymContext = useListSymContext(ws, color, setGroupSym, color ? groupTfs?.[color] : undefined)

  const crit = useMemo(() => criteriaColumns(spec, metaByKey || {}), [spec, metaByKey])
  const fetchCols = useMemo(() => columnsToFetch(crit), [crit])
  const key = useMemo(() => (spec ? ['scan-run', specKey(spec), fetchCols.join(',')] : null), [spec, fetchCols])
  // the shared polling hook (hooks/pollingSites.rail.test.js): the same interval on a desktop, halved on touch, paused
  // while the tab is hidden; revalidateOnFocus stays off as before
  const { data, error, mutate, isValidating } = useMobileSWR(key, async () => {
    const body = { filters: spec.filters || [], rank: spec.rank || undefined, logic: spec.logic || undefined, sort: spec.sort || undefined, view: spec.view || 'overview', page_size: MAX_ROWS }
    try {
      return await runScan({ ...body, columns: fetchCols.length ? ['ticker', ...fetchCols] : undefined })
    } catch (e) {
      // a column this pod has not built yet refuses the whole request: run without the extra columns
      if (fetchCols.length) return runScan(body)
      throw e
    }
  }, { refreshInterval: POLL_MS, dedupingInterval: 20_000, revalidateOnFocus: false, keepPreviousData: true })

  const rows = useMemo(() => data?.rows || [], [data])
  const symKey = rows.map((r) => r.ticker).join(',')
  const symbols = useMemo(() => (symKey ? symKey.split(',').map((s) => s.toUpperCase()) : []), [symKey])
  const scanColumns = useMemo(() => scanColumnsFor(crit, rows), [crit, rows])
  const defaultColCfg = useMemo(() => defaultColsFor(spec, crit), [spec, crit])
  const total = data?.total ?? null
  useEffect(() => { onCount?.(data ? symbols.length : null) }, [data, symbols.length, onCount])

  const updated = fmtTime(data?.snapshot?.live?.as_of || data?.snapshot?.built_at || null)
  const scanEmptyText = !data
    ? (error ? 'This scan could not be run. Use Refresh below to try again.' : 'Running the scan…')
    : 'No stocks match every criterion right now.'
  const scanFooter = (
    <div className={styles.scanFooter} data-chrome="footer">
      {/* (2026-12-04) "0 stocks" while the scan still runs read as "nothing matched" (the owner's board: ~20 s after a load) */}
      <span className={styles.scanCount}>{data ? `${symbols.length} ${symbols.length === 1 ? 'stock' : 'stocks'}` : (error ? 'Scan failed' : 'Running the scan…')}</span>
      {total != null && total > symbols.length && <span className={styles.scanUpdated}>· first {symbols.length} of {total}</span>}
      {updated && <span className={styles.scanUpdated}>· Updated {updated} ET</span>}
      {!updated && data?.snapshot_date && <span className={styles.scanUpdated}>· As of {data.snapshot_date}</span>}
      <FooterShotButton />
      <button type="button" className={styles.scanRefresh} onClick={() => mutate()} title="Run the scan again" aria-label="Run the scan again">
        <UIcon name="refresh" size={12} gold={false} className={isValidating ? styles.scanRefreshSpin : undefined} />
      </button>
    </div>
  )

  return (
    <ChartsSymContext.Provider value={scopedSymContext}>
      <Watchlists
        // a new scan (or edited criteria) remounts the table so its first-open columns apply
        key={`${scanKey}|${specKey(spec)}`}
        embedded
        pickList="__scan__"
        scanSymbols={symbols}
        pickName={scanName || 'Scan'}
        onExitPick={onExit}
        pickTitleBefore={titleBefore}
        pickTitleAfter={titleAfter}
        settingsOverride={settingsOverride}
        onSettingsPersist={onSettingsPersist}
        activeRef={activeWatchlistRef}
        widgetKey={widgetId}
        listView={{ type: 'scanner', color, key: scanKey }}
        colStorageKey={`${WL_COLS_LS}.scanner.${scanKey}.${hashOf(specKey(spec))}`}
        scanEmptyText={scanEmptyText}
        defaultColCfg={defaultColCfg}
        scanColumns={scanColumns}
        scanFooter={scanFooter}
      />
    </ChartsSymContext.Provider>
  )
}
