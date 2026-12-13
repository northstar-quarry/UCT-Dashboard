// app/src/pages/screener/indicatorScan/SavedIndicatorScans.jsx
//
// The member's saved indicator scans and each one's newest NIGHTLY list (`indicator_scan_store.scans_for`): the
// hits, the coverage, and the refusals by name. A scan not run yet says when it will be; a night the whole scan was
// refused says why.
import { useState } from 'react'
import { reasonTitle, gateTitle } from './scanConditions'
import { formatIndicatorValue } from '../../watchlist/indicatorColumns'
import { hitValueParts, conditionsOf, describeScan } from './builderModel'
import styles from './IndicatorScan.module.css'

function ranAt(sec) {
  if (!Number.isFinite(sec)) return null
  try {
    return new Date(sec * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  } catch { return null }
}

function NightlyList({ list, reads }) {
  if (!list || !list.result) {
    return <p className={styles.muted} data-testid="saved-not-run">Not run yet. Saved scans run every night at 03:10 ET over the whole universe.</p>
  }
  const r = list.result
  const when = ranAt(list.ran_at)
  if (r.state === 'refused') {
    return (
      <div className={styles.refusal} role="note" data-testid="saved-refused">
        <p className={styles.refusalHead}><b>{gateTitle(r.gate)}</b> <code className={styles.code}>{r.gate}</code></p>
        <p className={styles.refusalWhy}>{r.why || 'The nightly run was refused.'}</p>
        {when && <p className={styles.muted}>Night of {r.session || when}</p>}
      </div>
    )
  }
  const cov = r.coverage || {}
  const refusals = Object.entries(r.refusals || {})
  const hits = Array.isArray(r.hits) ? r.hits : []
  const hitCount = Number.isFinite(r.hit_count) ? r.hit_count : hits.length
  return (
    <div data-testid="saved-list">
      <p className={styles.summary}>
        <b>{hitCount}</b> {hitCount === 1 ? 'hit' : 'hits'}
        {Number.isFinite(cov.universe) ? <> of {cov.universe} symbols</> : null}
        {Number.isFinite(cov.refused) ? <> · <b>{cov.refused}</b> refused</> : null}
        {Number.isFinite(cov.not_reached) && cov.not_reached > 0 ? <> · <b>{cov.not_reached}</b> not reached</> : null}
        {r.session ? <> · session {r.session}</> : null}
        {when ? <> · ran {when}</> : null}
      </p>
      {hits.length > 0 ? (
        <ul className={styles.symRow} aria-label="Nightly hits">
          {hits.map((h) => (
            <li key={h.sym} className={styles.symChip} title={h.t ? `On the ${h.t} close` : undefined}>
              {h.sym}{Array.isArray(h.values)
                ? hitValueParts(h.values, reads).map((p, i) => (
                  <span key={i} className={styles.muted}> {i ? '· ' : ''}{p.label} {p.text}</span>))
                : (Number.isFinite(h.value) ? <span className={styles.muted}> {formatIndicatorValue(h.value)}</span> : null)}
            </li>
          ))}
        </ul>
      ) : <p className={styles.muted}>No hits that night.</p>}
      {hitCount > hits.length && <p className={styles.muted}>The first {hits.length} hits are listed.</p>}
      {refusals.length > 0 && (
        <ul className={styles.refusals} aria-label="Nightly refusals">
          {refusals.map(([code, e]) => (
            <li key={code} className={styles.refusal} data-refusal={code}>
              <p className={styles.refusalHead}>
                <b>{reasonTitle(code)}</b> <code className={styles.code}>{code}</code> · {e.count}
                {Number.isInteger(e.cond) && reads.length > 1 ? <> · condition {e.cond + 1}</> : null}
              </p>
              {e.why && <p className={styles.refusalWhy}>{e.why}</p>}
              {Array.isArray(e.symbols) && e.symbols.length > 0 && (
                <p className={styles.muted}>{e.symbols.join(', ')}{e.count > e.symbols.length ? ` and ${e.count - e.symbols.length} more` : ''}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * @param {object} props
 * @param {'loading'|'error'|'ready'} props.status
 * @param {string} [props.error] the sentence when `status` is error
 * @param {object[]} props.scans
 * @param {Function} props.onRetry
 * @param {Function} props.onDelete `(scanId) => Promise<{ok, why?}>`
 * @param {Function} props.nameOf `(defId) => string`
 * @param {Function} props.outputLabelOf `(defId, output) => string`
 * @param {Function} [props.onOpen] `(scan) => void`: load it into the builder
 */
export default function SavedIndicatorScans({ status, error, scans, onRetry, onDelete, nameOf, outputLabelOf, onOpen }) {
  const [confirming, setConfirming] = useState(null)
  const [busy, setBusy] = useState(null)
  const [deleteError, setDeleteError] = useState(null)
  if (status === 'loading') return <p className={styles.muted} role="status" data-testid="saved-loading">Loading your saved scans…</p>
  if (status === 'error') {
    return (
      <div className={styles.error} role="alert" data-testid="saved-error">
        <span>Your saved scans could not be loaded. {error}</span>
        <button type="button" className={styles.btn} onClick={onRetry}>Retry</button>
      </div>
    )
  }
  if (!scans.length) {
    return (
      <p className={styles.muted} data-testid="saved-empty">
        No saved scans yet. Build a scan, run it, then save it: it runs every night over the whole universe.
      </p>
    )
  }
  const remove = async (id) => {
    setBusy(id)
    setDeleteError(null)
    const got = await onDelete(id)
    setBusy(null)
    setConfirming(null)
    if (!got.ok) setDeleteError(got.why || 'The scan could not be deleted.')
  }
  return (
    <>
      {deleteError && <p className={styles.error} role="alert">{deleteError}</p>}
      <ul className={styles.savedList} data-testid="saved-scans">
        {scans.map((s) => {
          const labelOf = (k) => outputLabelOf(s.def_id, k)
          const rule = describeScan(s, labelOf)
          const title = s.name || rule
          const reads = conditionsOf(s).map((c) => ({ label: labelOf(c.output), kind: c.test && c.test.kind }))
          return (
            <li key={s.scan_id} className={styles.savedItem} data-scan-id={s.scan_id}>
              <div className={styles.savedHead}>
                <div>
                  <h4 className={styles.h4}>{title}</h4>
                  <p className={styles.muted}>
                    {nameOf(s.def_id)}{s.name ? ` · ${rule}` : ''}
                    {s.params && Object.keys(s.params).length ? ' · your settings' : ' · default settings'}
                  </p>
                </div>
                <div className={styles.savedActions}>
                  {onOpen && <button type="button" className={styles.btn} onClick={() => onOpen(s)}>Open in builder</button>}
                  {confirming === s.scan_id ? (
                    <>
                      <button type="button" className={`${styles.btn} ${styles.danger}`} disabled={busy === s.scan_id}
                        onClick={() => remove(s.scan_id)}>
                        {busy === s.scan_id ? 'Deleting…' : 'Delete for good'}
                      </button>
                      <button type="button" className={styles.btn} onClick={() => setConfirming(null)}>Keep</button>
                    </>
                  ) : (
                    <button type="button" className={styles.btn} aria-label={`Delete ${title}`}
                      onClick={() => setConfirming(s.scan_id)}>Delete</button>
                  )}
                </div>
              </div>
              <NightlyList list={s.list} reads={reads} />
            </li>
          )
        })}
      </ul>
    </>
  )
}
