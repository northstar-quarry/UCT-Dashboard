// app/src/pages/screener/indicatorScan/IndicatorScanPanel.jsx
//
// ⭐ (2026-12-12, plan item 4 UI) The Screener's "Scan with my indicator" door: a Sheet (a modal on desktop, a
// bottom sheet on a phone) holding the builder and the member's saved indicator scans.
//
// Its two reads: the member's indicators with their scannable outputs (the columns catalog,
// `GET /api/user-definitions/columns/catalog`: one entry per output, the server's own labels) joined to the stored
// documents (`useUserDefinitions`, for the settings the chart shows), and the saved scans (`GET /scans`).
import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import Sheet from '../../../components/mobile/Sheet'
import { useUserDefinitions } from '../../../hooks/useUserDefinitions'
import { INDICATOR_CATALOG_URL } from '../../../hooks/useIndicatorColumns'
import IndicatorScanBuilder from './IndicatorScanBuilder'
import { indicatorsFrom, startInitial } from './builderModel'
import SavedIndicatorScans from './SavedIndicatorScans'
import { listScans, deleteScan, refusalOf, SCANS_URL } from './indicatorScanApi'
import styles from './IndicatorScan.module.css'

async function catalogFetcher(url) {
  let r
  try { r = await fetch(url, { credentials: 'include' }) } catch {
    const e = new Error('The server could not be reached.'); e.status = 0; throw e
  }
  if (!r.ok) {
    let body = null
    try { body = await r.json() } catch { body = null }
    const e = new Error(refusalOf(r.status, body).why); e.status = r.status; throw e
  }
  const body = await r.json()
  return Array.isArray(body && body.columns) ? body.columns : []
}

async function savedFetcher() {
  const got = await listScans()
  if (!got.ok) throw new Error(got.why)
  return got.scans
}

/**
 * @param {object} props
 * @param {boolean} props.open
 * @param {Function} props.onClose
 * @param {string[]} [props.resultSymbols]
 * @param {{value: string, label: string}[]} [props.lists]
 * @param {Function} [props.onAddColumn]
 * @param {object} [props.returnFocusTo]
 * @param {string|null} [props.startDefId]  (2026-12-29) the indicator a chart handed over ("Run over a list"): the
 *   builder opens on it, one condition on its first output, as if the member had picked it. One the catalog does not
 *   hold (no output a scan can read) is said in a line, and the picker is the picker.
 */
export default function IndicatorScanPanel({ open, onClose, resultSymbols, lists, onAddColumn, returnFocusTo, startDefId = null }) {
  const [tab, setTab] = useState('build')
  const [opened, setOpened] = useState(null)
  const [builderKey, setBuilderKey] = useState(0)
  const { data: catalog, error: catError, isLoading: catLoading, mutate: retryCatalog } = useSWR(
    open ? INDICATOR_CATALOG_URL : null, catalogFetcher, { revalidateOnFocus: false, dedupingInterval: 60_000 })
  const { rows, error: defsError } = useUserDefinitions()
  const indicators = useMemo(() => indicatorsFrom(catalog, rows), [catalog, rows])
  const status = catError ? 'error' : (catLoading || !catalog ? 'loading' : 'ready')
  // the handed-over indicator as the builder's starting point, once the catalog can answer for it
  const start = useMemo(() => startInitial(startDefId, status === 'ready' ? indicators : null), [startDefId, status, indicators])
  const startMissing = !!startDefId && status === 'ready' && !start

  const { data: savedScans, error: savedError, mutate: reloadSaved } = useSWR(open ? SCANS_URL : null, savedFetcher,
    { revalidateOnFocus: false })
  const loadSaved = useCallback(() => { reloadSaved() }, [reloadSaved])
  const saved = savedError ? { status: 'error', scans: [], error: savedError.message }
    : (savedScans ? { status: 'ready', scans: savedScans, error: null } : { status: 'loading', scans: [], error: null })

  const nameOf = (id) => (indicators.find((i) => i.defId === id) || { name: 'An indicator no longer saved' }).name
  const outputLabelOf = (id, k) => {
    const ind = indicators.find((i) => i.defId === id)
    return ((ind && ind.outputs.find((o) => o.key === k)) || { label: k }).label
  }
  const tabs = [['build', 'Build a scan'], ['saved', `Saved scans${saved.scans.length ? ` (${saved.scans.length})` : ''}`]]
  const onTabKey = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const next = tab === 'build' ? 'saved' : 'build'
    setTab(next)
    const el = document.getElementById(`isp-tab-${next}`)
    if (el) el.focus()
  }

  return (
    <Sheet open={open} onClose={onClose} title="Scan with my indicator" labelledByTitle maxWidth={760}
      returnFocusTo={returnFocusTo}>
      <div className={styles.tabs} role="tablist" aria-label="Indicator scans">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`isp-tab-${id}`} aria-selected={tab === id}
            aria-controls={`isp-panel-${id}`} tabIndex={tab === id ? 0 : -1} onKeyDown={onTabKey}
            className={`${styles.tab} ${tab === id ? styles.tabOn : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`isp-panel-${tab}`} aria-labelledby={`isp-tab-${tab}`} className={styles.panelBody}>
        {tab === 'build' ? (
          <>
            {defsError && status === 'ready' && (
              <p className={styles.muted} role="note">Your indicators&apos; settings could not be read, so scans run at their defaults.</p>
            )}
            {startMissing && !opened && (
              <p className={styles.muted} role="note" data-testid="indicator-scan-start-missing">
                The indicator you came from has no output a scan can read (a scan reads a number or a signal on each bar).
                Choose another one here.
              </p>
            )}
            <IndicatorScanBuilder key={`${builderKey}:${start && !opened ? start.def_id : ''}`} indicators={indicators} status={status}
              error={catError ? catError.message : null} onRetry={() => retryCatalog()}
              resultSymbols={resultSymbols} lists={lists} onAddColumn={onAddColumn} initial={opened || start}
              onSaved={() => loadSaved()} onShowSaved={() => setTab('saved')} />
          </>
        ) : (
          <SavedIndicatorScans status={saved.status} error={saved.error} scans={saved.scans} onRetry={loadSaved}
            nameOf={nameOf} outputLabelOf={outputLabelOf}
            onOpen={(s) => { setOpened(s); setBuilderKey((k) => k + 1); setTab('build') }}
            onDelete={async (id) => { const got = await deleteScan(id); if (got.ok) loadSaved(); return got }} />
        )}
      </div>
    </Sheet>
  )
}
