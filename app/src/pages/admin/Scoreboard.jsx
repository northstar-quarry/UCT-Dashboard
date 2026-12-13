import { useEffect, useState } from 'react'
import styles from './Scoreboard.module.css'

// Admin: the indicator programme's live scoreboard (plan item 7). Reads `GET /api/admin/scoreboard`, the small JSON
// `tools/scoreboard_publish.py` writes from what the 100-idea eval, the Create Indicator live check, the Pine census
// and the alert parity harness already produce. Counts, percents and times only. ADMIN ONLY (the API refuses everyone
// else).

const SCOREBOARD_URL = '/api/admin/scoreboard'

const fmt = (v, digits = 1, unit = '') => (v === null || v === undefined || Number.isNaN(Number(v))
  ? '—' : `${Number(v).toFixed(digits)}${unit}`)
const sha = (s) => (typeof s === 'string' && s ? s.slice(0, 10) : '—')
const when = (s) => (typeof s === 'string' && s ? s.replace('T', ' ').slice(0, 16) : '—')

function EvalTable({ rows }) {
  if (!rows.length) return <p className={styles.empty}>No graded 100-idea run has been published.</p>
  return (
    <table className={styles.table} data-testid="scoreboard-eval">
      <thead>
        <tr><th>Commit</th><th>Arm</th><th>Run</th><th>Ideas</th><th>Headline</th><th>Strict</th><th>Mean</th><th>p50</th><th>p90</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.commit}-${r.arm}`}>
            <td className={styles.mono}>{sha(r.commit)}</td>
            <td>{r.arm}</td>
            <td>{when(r.at)}</td>
            <td>{r.ideas}</td>
            <td className={styles.strong}>{fmt(r.headline, 0)}</td>
            <td>{fmt(r.strict, 0)}</td>
            <td>{fmt(r.mean, 1)}</td>
            <td>{fmt(r.p50_s, 1, ' s')}</td>
            <td>{fmt(r.p90_s, 1, ' s')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function LiveTable({ rows }) {
  if (!rows.length) return <p className={styles.empty}>No live check has been published.</p>
  return (
    <table className={styles.table} data-testid="scoreboard-live">
      <thead><tr><th>Commit</th><th>Run</th><th>Passed</th><th>Middle time</th><th>Slowest</th><th>Spend</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.commit}-${r.at}`}>
            <td className={styles.mono}>{sha(r.commit)}</td>
            <td>{when(r.at)}{r.complete ? '' : ' (stopped early)'}</td>
            <td className={styles.strong}>{r.passed}/{r.asks}</td>
            <td>{fmt(r.p50_s, 1, ' s')}</td>
            <td>{fmt(r.max_s, 1, ' s')}</td>
            <td>{r.usd === null || r.usd === undefined ? '—' : `$${Number(r.usd).toFixed(2)}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function CensusTable({ rows }) {
  if (!rows.length) return <p className={styles.empty}>No census has been published.</p>
  return (
    <table className={styles.table} data-testid="scoreboard-census">
      <thead><tr><th>Census</th><th>Commit</th><th>Served</th><th>Honestly servable</th><th>Coverage</th><th>Scripts</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.name}>
            <td>{r.name}</td>
            <td className={styles.mono}>{sha(r.commit)}</td>
            <td>{r.served}</td>
            <td>{r.servable}</td>
            <td className={styles.strong}>{fmt(r.coverage, 1, '%')}</td>
            <td>{r.scripts}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Alerts({ a }) {
  if (!a || !a.options) return <p className={styles.empty}>No alert parity run has been published.</p>
  const groups = Object.entries(a.by || {})
  return (
    <>
      <p className={styles.meta} data-testid="scoreboard-alerts-total">
        {a.options_equal}/{a.options} alert options fire exactly where the chart shows the signal;
        {' '}{a.missed} missed and {a.extra} extra of {a.chart_fires} chart fires. Commit {sha(a.commit)}, {when(a.at)}.
      </p>
      <table className={styles.table} data-testid="scoreboard-alerts">
        <thead><tr><th>Kind / timeframe</th><th>Options equal</th><th>Chart fires</th><th>Missed</th><th>Extra</th></tr></thead>
        <tbody>
          {groups.map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td className={styles.strong}>{v.options_equal}/{v.options}</td>
              <td>{v.chart_fires}</td>
              <td>{v.missed}</td>
              <td>{v.extra}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

export default function Scoreboard() {
  const [state, setState] = useState({ data: null, error: null, loading: true })
  useEffect(() => {
    let cancelled = false
    fetch(SCOREBOARD_URL, { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
      .then((data) => { if (!cancelled) setState({ data, error: null, loading: false }) })
      .catch((e) => { if (!cancelled) setState({ data: null, error: String(e.message || e), loading: false }) })
    return () => { cancelled = true }
  }, [])

  const d = state.data
  return (
    <div className={styles.page}>
      <h1 className={styles.h1}>Indicator scoreboard</h1>
      <p className={styles.sub}>
        The 100-idea score per commit, the Create Indicator live check, Pine census coverage and alert parity, read from
        what each of them already writes. Headline counts PASS, honest limits and good clarifying questions; strict
        counts PASS only; mean is the five grade dimensions out of 100. Times are per turn, less the test rig&apos;s own overhead.
      </p>
      {state.loading && <p className={styles.empty}>Loading…</p>}
      {state.error && <p className={styles.error} role="alert">The scoreboard could not be read ({state.error}).</p>}
      {d && !d.published && <p className={styles.empty} data-testid="scoreboard-unpublished">Nothing has been published yet.</p>}
      {d && d.published && (
        <>
          <p className={styles.meta}>Published {when(d.published_at)} UTC.</p>
          <h2 className={styles.h2}>100-idea eval, newest run per commit</h2>
          <EvalTable rows={d.eval || []} />
          <h2 className={styles.h2}>Create Indicator live check</h2>
          <LiveTable rows={d.live_check || []} />
          <h2 className={styles.h2}>Pine census coverage</h2>
          <CensusTable rows={d.census || []} />
          <h2 className={styles.h2}>Alert parity</h2>
          <Alerts a={d.alerts} />
        </>
      )}
    </div>
  )
}
