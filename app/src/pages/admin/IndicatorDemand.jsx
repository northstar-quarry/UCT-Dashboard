import { useCallback, useEffect, useState } from 'react'
import styles from './IndicatorDemand.module.css'
import LearningSet from './LearningSet'

// Admin: what members asked Create Indicator for and did not get, as a ranked fix list.
// Reads the demand loop (api/services/indicator_demand.py): the weekly digest stored on the web volume, with the
// nightly $0 replay's "fixed in" marks laid over it. ADMIN ONLY (the API refuses everyone else).

const BASE = '/api/admin/indicator-demand'

const STATUS_LABEL = {
  open: 'Open',
  failing: 'Still failing',
  resolved: 'Fixed',
  not_reproduced: 'Replay cannot reproduce',
  not_replayable: 'Model-only (no $0 replay)',
}

export default function IndicatorDemand() {
  const [live, setLive] = useState(false)
  const [state, setState] = useState({ data: null, loading: true, error: null })
  const [running, setRunning] = useState(false)
  const [open, setOpen] = useState(null)

  const load = useCallback(() => {
    let cancelled = false
    setState((s) => ({ ...s, loading: true, error: null }))
    fetch(`${BASE}/digest${live ? '?live=1' : ''}`, { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
      .then((data) => { if (!cancelled) setState({ data, loading: false, error: null }) })
      .catch((e) => { if (!cancelled) setState({ data: null, loading: false, error: String(e) }) })
    return () => { cancelled = true }
  }, [live])
  useEffect(() => load(), [load])

  const runNow = async () => {
    setRunning(true)
    try {
      await fetch(`${BASE}/run?job=all`, { method: 'POST', credentials: 'include' })
    } finally {
      setRunning(false)
      load()
    }
  }

  const d = state.data
  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div>
          <h1 className={styles.h1}>Create Indicator demand</h1>
          <p className={styles.sub}>
            Every refusal, clarifying question, stand-in, failed build and Report issue press, grouped by gate and by
            similar wording, ranked by distinct members x recency. A cluster the nightly $0 replay once reproduced and
            no longer does is marked fixed, with the build it was fixed in.
          </p>
        </div>
        <div className={styles.actions}>
          <button type="button" className={live ? styles.toggleOn : styles.toggle} onClick={() => setLive((v) => !v)}
            data-testid="demand-live">{live ? 'Live (computed now)' : 'Weekly snapshot'}</button>
          <button type="button" className={styles.toggle} onClick={runNow} disabled={running} data-testid="demand-run">
            {running ? 'Running…' : 'Run digest + replay now'}</button>
          <a className={styles.toggle} href={`${BASE}/digest.md`} target="_blank" rel="noreferrer">Markdown</a>
        </div>
      </div>

      {state.loading && !d && <div className={styles.empty}>Loading…</div>}
      {state.error && <div className={styles.error} role="alert">Could not load the digest ({state.error}).</div>}
      {d && (
        <>
          <p className={styles.meta} data-testid="demand-meta">
            {d.week} · generated {d.generated_at} · build {d.build} · {d.rows} rows · {d.members} members ·
            {' '}{d.clusters} clusters · window {d.window_days} days · rows kept {d.retention_days} days
          </p>
          {!d.ranked || d.ranked.length === 0 ? (
            <div className={styles.empty}>Nothing logged in this window.</div>
          ) : (
            <table className={styles.table}>
              <thead>
                <tr><th>#</th><th>Gate</th><th>Members</th><th>Asks</th><th>Score</th><th>Last seen</th><th>Status</th><th>Likely cause</th></tr>
              </thead>
              <tbody>
                {d.ranked.map((it) => (
                  <FixRow key={it.key} it={it} open={open === it.key} onToggle={() => setOpen(open === it.key ? null : it.key)} />
                ))}
              </tbody>
            </table>
          )}
          {d.operational && Object.keys(d.operational).length > 0 && (
            <>
              <h2 className={styles.h2}>Operational (not ranked)</h2>
              <ul className={styles.ops}>
                {Object.entries(d.operational).map(([g, n]) => <li key={g}><code>{g}</code> {n}</li>)}
              </ul>
            </>
          )}
        </>
      )}

      <LearningSet />
    </div>
  )
}

function FixRow({ it, open, onToggle }) {
  const status = it.status || 'open'
  return (
    <>
      <tr className={styles.row} onClick={onToggle} data-testid="demand-row" data-status={status}>
        <td>{it.rank}</td>
        <td><code>{it.gate || 'no gate'}</code></td>
        <td>{it.members}</td>
        <td>{it.count}</td>
        <td>{it.score}</td>
        <td>{it.last_seen}</td>
        <td><span className={styles[`st_${status}`] || styles.st_open}>{STATUS_LABEL[status] || status}
          {status === 'resolved' && it.fixed_in ? ` in ${it.fixed_in}` : ''}</span></td>
        <td className={styles.cause}>{it.likely_cause}</td>
      </tr>
      <tr className={styles.examplesRow}>
        <td />
        <td colSpan={7}>
          <ul className={styles.examples} data-testid="demand-examples">
            {(it.examples || []).slice(0, open ? 5 : 1).map((e) => <li key={e}>{e}</li>)}
          </ul>
          {open && (
            <div className={styles.detail}>
              outcomes {Object.entries(it.kinds || {}).map(([k, n]) => `${k} ${n}`).join(', ')}
              {' '}· lanes {Object.entries(it.lanes || {}).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}
              {' '}· spend ${Number(it.cost_usd || 0).toFixed(4)} · builds {(it.builds || []).join(', ') || 'none'}
              {' '}· first seen {it.first_seen}
            </div>
          )}
        </td>
      </tr>
    </>
  )
}
