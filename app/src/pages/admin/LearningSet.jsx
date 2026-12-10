import { useCallback, useEffect, useState } from 'react'
import styles from './IndicatorDemand.module.css'

// Admin: the Create Indicator LEARNING SET (learning loop phase 3, api/services/indicator_demand.py
// `learning_items`): one row per distinct failed ask, with how often and by how many members it came back.
// The ask text is stored already scrubbed server-side; it is shown as stored. ADMIN ONLY (the routes are
// admin-guarded and this section lives on the admin page). One fetch per filter change, no polling.

const BASE = '/api/admin/indicator-demand/learning-set'
// The statuses POST /learning-set/{id}/status accepts (demand.LEARNING_STATUSES). `all` is a GET filter only.
export const LEARNING_STATUSES = ['new', 'fixed', 'wontfix']
const STATUS_LABEL = { new: 'New', fixed: 'Fixed', wontfix: "Won't fix" }
const FILTERS = [...LEARNING_STATUSES, 'all']
const LIMIT = 500 // demand.LEARNING_EXPORT_MAX: the server ranks by members, so take them all and sort here

const newestFirst = (a, b) =>
  String(b.last_seen || '').localeCompare(String(a.last_seen || ''))
  || String(b.first_seen || '').localeCompare(String(a.first_seen || ''))
  || (b.learning_id || 0) - (a.learning_id || 0)

export default function LearningSet() {
  const [filter, setFilter] = useState('new')
  const [state, setState] = useState({ items: null, loading: true, error: null })
  const [pending, setPending] = useState({})
  const [saveError, setSaveError] = useState(null)

  const load = useCallback(() => {
    let cancelled = false
    setState((s) => ({ ...s, loading: true, error: null }))
    fetch(`${BASE}?status=${filter}&limit=${LIMIT}`, { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
      .then((data) => {
        if (!cancelled) setState({ items: [...(data?.items || [])].sort(newestFirst), loading: false, error: null })
      })
      .catch((e) => { if (!cancelled) setState({ items: null, loading: false, error: String(e) }) })
    return () => { cancelled = true }
  }, [filter])
  useEffect(() => load(), [load])

  const setStatus = async (item, status) => {
    const id = item.learning_id
    const prev = item.status
    if (prev === status || pending[id]) return
    setSaveError(null)
    setPending((p) => ({ ...p, [id]: true }))
    const patch = (st) => setState((s) => ({
      ...s, items: (s.items || []).map((it) => (it.learning_id === id ? { ...it, status: st } : it)),
    }))
    patch(status) // optimistic
    try {
      const r = await fetch(`${BASE}/${id}/status`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
    } catch (e) {
      patch(prev)
      setSaveError(`Could not mark item ${id} ${STATUS_LABEL[status] || status} (${String(e)}).`)
    } finally {
      setPending((p) => { const n = { ...p }; delete n[id]; return n })
    }
  }

  const items = state.items
  return (
    <section className={styles.learning} aria-labelledby="learning-set-h">
      <div className={styles.learningHead}>
        <h2 id="learning-set-h" className={styles.h2}>Learning set</h2>
        <label className={styles.filter}>
          Status
          <select value={filter} onChange={(e) => setFilter(e.target.value)} data-testid="learning-filter">
            {FILTERS.map((f) => <option key={f} value={f}>{f === 'all' ? 'All' : STATUS_LABEL[f]}</option>)}
          </select>
        </label>
      </div>
      <p className={styles.sub}>
        One row per distinct failed ask (refusals, empty builds, Not what I meant, undo or re-edit after a build),
        newest first. Mark an item fixed once the nightly replay builds it, or won't fix when the refusal is right.
      </p>

      {saveError && <div className={styles.error} role="alert" data-testid="learning-save-error">{saveError}</div>}
      {state.loading && !items && <div className={styles.empty}>Loading…</div>}
      {state.error && (
        <div className={styles.error} role="alert">Could not load the learning set ({state.error}).</div>
      )}
      {items && (items.length === 0 ? (
        <div className={styles.empty} data-testid="learning-empty">No learning items for this filter.</div>
      ) : (
        <table className={styles.table}>
          <caption className={styles.srOnly}>Learning items, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Ask</th><th scope="col">Kind</th><th scope="col">Count</th><th scope="col">Members</th>
              <th scope="col">First seen</th><th scope="col">Last seen</th><th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.learning_id} className={styles.learnRow} data-testid="learning-row" data-status={it.status}>
                <td className={styles.ask}>{it.message}</td>
                <td><code>{it.kind}</code></td>
                <td>{it.count}</td>
                <td>{it.distinct_members}</td>
                <td>{it.first_seen}</td>
                <td>{it.last_seen}</td>
                <td>
                  <div className={styles.statusBtns} role="group" aria-label={`Status of item ${it.learning_id}`}>
                    {LEARNING_STATUSES.map((st) => (
                      <button key={st} type="button" aria-pressed={it.status === st}
                        className={it.status === st ? styles.toggleOn : styles.toggle}
                        disabled={!!pending[it.learning_id]} onClick={() => setStatus(it, st)}
                        data-testid={`learning-set-${st}`}>
                        {STATUS_LABEL[st]}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </section>
  )
}
