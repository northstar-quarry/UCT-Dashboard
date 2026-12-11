import { useEffect, useState } from 'react'
import { formatETFull } from '../../utils/timeAgo'
import styles from './ChartHealth.module.css'
import { isAppVisible } from '../../lib/deskVisibility'
import { useConfirm } from './AdminConfirm'
import Input from '../../components/ui/Input'
import Select from '../../components/ui/Select'

/** Severity → row treatment. A TABLE, looked up against the DECLARED vocabulary.
 *
 * ⛔ THE VOCABULARY IS DECLARED IN `api/services/alerts.py` AND IT IS THREE WORDS:
 * `SEVERITY_INFO` / `SEVERITY_WARNING` / `SEVERITY_CRITICAL` = `info` / `warning` /
 * `critical`. This view never read it. `chart_health_alerts.emit()` takes `severity` as
 * a free string and validates nothing, so a word from any scale is accepted, stored,
 * and served straight to this table.
 *
 * ⛔ THE OLD PREDICATE WAS `a.severity === 'warning' || a.severity === 'error'`, AND IT
 * WAS WRONG THREE WAYS AT ONCE. `error` is not in the declared vocabulary and is emitted
 * nowhere in `api/**` — a branch that could not fire. `critical` was absent, and it is
 * the ONE severity that pages Discord (`chart_health_alerts._should_page_discord`), so
 * the class that means "wake the owner" rendered LESS marked than a warning sitting next
 * to it. And a real fourth word was already falling through to an unstyled row:
 * `api/services/bars_reconciliation.py` emitted `warn`, which is the AUDIT diff scale's
 * word (`api/services/audit.py`: `ok`/`warn`/`fail`), not an alert severity. A concurrent
 * lane has corrected that call site to `warning`; the rail on the Python side is
 * `tests/test_chart_health_severity_vocabulary.py`.
 *
 * ⛔ SO AN UNDECLARED WORD IS MARKED AND NAMED — never normalised, never silent. An
 * earlier draft of this table aliased `warn` to the warning tier, and that is the wrong
 * answer: it would render a mis-scaled word as a legitimate warning and remove its last
 * visible symptom, on the one page an operator would have seen it. `info` is the declared
 * all-clear and the ONLY unmarked answer, so "unmarked" is a decision taken against a
 * declared word rather than a fall-through.
 *
 * `tier` states the ranking so a test can assert it instead of inferring it from colour.
 * Unknown sits BELOW warning deliberately: it is marked so nobody misses it, not
 * escalated on a guess about what it means.
 *
 * ⚠ Nothing pins these three words to `alerts.py` — that rail deliberately does not read
 * this file (it would then agree that `warn` was fine). Keep them in step by hand.
 *
 * Styling is inline because this file does not own its stylesheet; the quality heatmap
 * below does the same. Background and weight only: `.table` is `border-collapse: collapse`,
 * where a border or box-shadow on a `<tr>` is not reliably painted. Every `var()` carries
 * a literal fallback — an undefined custom property is a silent no-op.
 */
export const SEVERITY_TIER = { quiet: 0, unknown: 1, warning: 2, critical: 3 }

export const UNKNOWN_SEVERITY_NOTE = 'unrecognised severity'

const CRITICAL_ROW_STYLE = { background: 'var(--set-bad-soft-hi, rgba(232,102,90,0.18))', fontWeight: 600 }
const UNKNOWN_ROW_STYLE = { background: 'rgba(224,168,78,0.12)', fontStyle: 'italic' }

export function severityTreatment(raw) {
  const severity = String(raw ?? '').trim().toLowerCase()
  if (severity === 'critical') {
    return { tier: SEVERITY_TIER.critical, className: styles.staleRow, style: CRITICAL_ROW_STYLE, note: '' }
  }
  if (severity === 'warning') {
    return { tier: SEVERITY_TIER.warning, className: styles.staleRow, style: undefined, note: '' }
  }
  if (severity === 'info') {
    return { tier: SEVERITY_TIER.quiet, className: undefined, style: undefined, note: '' }
  }
  return { tier: SEVERITY_TIER.unknown, className: undefined, style: UNKNOWN_ROW_STYLE, note: UNKNOWN_SEVERITY_NOTE }
}

export default function ChartHealth() {
  const [report, setReport] = useState(null)
  const [quarantineCount, setQuarantineCount] = useState(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState(null)
  const [liveness, setLiveness] = useState({})
  const [sourceHealth, setSourceHealth] = useState({ sources: {}, by_source: {} })
  const [provLookup, setProvLookup] = useState({ ticker: '', tf: '30', barTime: '' })
  const [provResult, setProvResult] = useState(null)
  const [provError, setProvError] = useState(null)
  const [quality, setQuality] = useState({})
  const [alerts, setAlerts] = useState([])
  const [hotTier, setHotTier] = useState({ size: 0, capacity: 500 })

  async function loadStatus() {
    try {
      const [a, q] = await Promise.all([
        fetch('/api/admin/bars/audit/latest', { credentials: 'include' }).then(r => r.json()),
        fetch('/api/admin/bars/quarantine/count', { credentials: 'include' }).then(r => r.json()),
      ])
      setReport(a.report)
      setQuarantineCount(q.count)
    } catch (e) {
      setError(String(e))
    }
  }

  async function loadLiveness() {
    try {
      const r = await fetch('/api/admin/bars/liveness', { credentials: 'include' })
      if (r.ok) {
        const data = await r.json()
        setLiveness(data.ages || {})
      }
    } catch {}
  }

  async function loadSourceHealth() {
    try {
      const r = await fetch('/api/admin/bars/source-health', { credentials: 'include' })
      if (r.ok) {
        const data = await r.json()
        setSourceHealth({
          sources: data.sources || {},
          by_source: data.by_source || {},
        })
      }
    } catch {}
  }

  async function loadQuality() {
    try {
      const r = await fetch('/api/admin/bars/quality', { credentials: 'include' })
      if (r.ok) {
        const data = await r.json()
        setQuality(data.scores || {})
      }
    } catch {}
  }

  async function loadAlerts() {
    try {
      const r = await fetch('/api/admin/bars/alerts', { credentials: 'include' })
      if (r.ok) {
        const data = await r.json()
        setAlerts(data.alerts || [])
      }
    } catch {}
  }

  async function loadHotTier() {
    try {
      const r = await fetch('/api/admin/bars/hot-tier', { credentials: 'include' })
      if (r.ok) {
        const data = await r.json()
        setHotTier(data || { size: 0, capacity: 500 })
      }
    } catch {}
  }

  async function runSmokeAudit() {
    try {
      const r = await fetch('/api/admin/bars/smoke', {
        method: 'POST',
        credentials: 'include',
      })
      if (r.ok) {
        setTimeout(() => { loadStatus(); loadAlerts() }, 3000)
      }
    } catch {}
  }

  async function lookupProvenance(e) {
    e?.preventDefault()
    setProvError(null)
    setProvResult(null)
    if (!provLookup.ticker || !provLookup.barTime) {
      setProvError('Ticker and bar_time required')
      return
    }
    try {
      const params = new URLSearchParams({
        ticker: provLookup.ticker,
        tf: provLookup.tf,
        bar_time: provLookup.barTime,
      })
      const r = await fetch(`/api/admin/bars/provenance?${params}`, { credentials: 'include' })
      if (r.ok) {
        const data = await r.json()
        setProvResult(data.provenance)
      } else {
        setProvError(`HTTP ${r.status}`)
      }
    } catch (e) {
      setProvError(String(e))
    }
  }

  // Rule 6: every poll here skips while the app or tab is hidden (a left-open Chart Health tab was polling five
  // endpoints every 5-30 s all night).
  const every = (fn, ms) => setInterval(() => { if (isAppVisible()) fn() }, ms)

  useEffect(() => {
    loadStatus()
    const id = every(loadStatus, 10000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    loadLiveness()
    const id = every(loadLiveness, 5000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    loadSourceHealth()
    const id = every(loadSourceHealth, 10000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    loadQuality()
    loadAlerts()
    loadHotTier()
    const id = every(() => {
      loadQuality()
      loadAlerts()
      loadHotTier()
    }, 30000)
    return () => clearInterval(id)
  }, [])

  const [confirm, confirmDialog] = useConfirm()

  async function runAudit(scope = 'priority') {
    if (scope === 'universe' && !(await confirm({
      title: 'Run the full universe audit?',
      body: <>Every ticker on all eight timeframes: thousands of bars requests. It runs on the server for a long time and competes with members&apos; chart loads, so prefer a quiet hour.</>,
      confirmLabel: 'Run full audit',
    }))) return
    setRunning(true)
    setError(null)
    try {
      const body = scope === 'priority'
        ? { tickers: [], tfs: ['5', '30', '60', 'D'], bars_counts: [5000], parallelism: 4, scope: 'priority' }
        : { tickers: [], tfs: ['1', '5', '15', '30', '60', 'D', 'W', 'M'], bars_counts: [5000], parallelism: 4, scope: 'universe' }
      const r = await fetch('/api/admin/bars/audit/run', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      await loadStatus()
    } catch (e) {
      setError(String(e))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className={styles.page}>
      <h1 className={styles.heading}>Chart health</h1>
      {error && <div className={styles.error}>{error}</div>}

      <div className={styles.summary}>
        <div className={styles.metric}>
          <div className={styles.label}>Quarantined bars</div>
          <div className={styles.value}>{quarantineCount ?? '—'}</div>
        </div>
        <div className={styles.metric}>
          <div className={styles.label}>Last audit</div>
          <div className={styles.value}>
            {report ? formatETFull(report.started_at * 1000) : 'Never'}
          </div>
        </div>
        <div className={styles.metric}>
          <div className={styles.label}>Issues found (last run)</div>
          <div className={styles.value}>{report ? report.issues_found : '—'}</div>
        </div>
      </div>

      <div className={styles.actions}>
        <button onClick={() => runAudit('priority')} disabled={running}>
          {running ? 'Running…' : 'Audit priority charts (UCT 20 and watchlists)'}
        </button>
        <button onClick={() => runAudit('universe')} disabled={running}>
          {running ? 'Running…' : 'Audit every ticker, all timeframes'}
        </button>
        <button onClick={runSmokeAudit} disabled={running}>
          Quick check (20 tickers)
        </button>
      </div>

      {report && (
        <div className={styles.reportCard}>
          <h2 className={styles.subheading}>Last audit</h2>
          <div className={styles.kv}>
            <div>Tickers scanned</div><div>{report.tickers_scanned}</div>
            <div>Bars scanned</div><div>{report.bars_scanned}</div>
            <div>Issues found</div><div>{report.issues_found}</div>
          </div>
          <h3 className={styles.sectionHeading}>Failure type breakdown</h3>
          <table className={styles.table}>
            <thead><tr><th>Reason</th><th>Count</th></tr></thead>
            <tbody>
              {Object.entries(report.by_failure_type || {})
                .sort((a, b) => b[1] - a[1])
                .map(([reason, n]) => (
                  <tr key={reason}><td>{reason}</td><td>{n}</td></tr>
                ))}
            </tbody>
          </table>
          <h3 className={styles.sectionHeading}>Sample issues (first 50)</h3>
          <table className={styles.table}>
            <thead>
              <tr><th>Ticker</th><th>Timeframe</th><th>Bar time</th><th>Reason</th></tr>
            </thead>
            <tbody>
              {(report.issues || []).slice(0, 50).map((i, idx) => (
                <tr key={idx}>
                  <td>{i.ticker}</td>
                  <td>{i.tf}</td>
                  <td>{i.bar_time ? new Date(i.bar_time * 1000).toISOString() : '—'}</td>
                  <td>{i.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className={styles.livenessSection}>
        <h2 className={styles.subheading}>Live feed freshness</h2>
        <p className={styles.muted}>The 50 stalest subscribed tickers. Red means older than 60s (a possible stall during market hours).</p>
        {Object.keys(liveness).length === 0 ? (
          <p className={styles.muted}>No tickers subscribed yet.</p>
        ) : (
          <table className={styles.table}>
            <thead><tr><th>Ticker</th><th>Last Tick (s ago)</th></tr></thead>
            <tbody>
              {Object.entries(liveness)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 50)
                .map(([sym, age]) => (
                  <tr key={sym} className={age > 60 ? styles.staleRow : undefined}>
                    <td>{sym}</td>
                    <td>{age}s</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </div>

      <div className={styles.livenessSection}>
        <h2 className={styles.subheading}>Data sources</h2>
        <p className={styles.muted}>Pass rate per source over the last hour. Below 95% with 20 or more attempts counts as degraded.</p>
        {Object.keys(sourceHealth.sources).length === 0 ? (
          <p className={styles.muted}>No source attempts recorded yet.</p>
        ) : (
          <table className={styles.table}>
            <thead><tr><th>Source</th><th>State</th><th>Attempts</th><th>Pass Rate</th><th>Bars Cached</th></tr></thead>
            <tbody>
              {Object.entries(sourceHealth.sources).map(([source, info]) => (
                <tr key={source} className={info.state === 'degraded' ? styles.staleRow : undefined}>
                  <td>{source}</td>
                  <td>{info.state}</td>
                  <td>{info.attempts}</td>
                  <td>{(info.pass_rate * 100).toFixed(1)}%</td>
                  <td>{sourceHealth.by_source[source] || 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className={styles.livenessSection}>
        <h2 className={styles.subheading}>Where a bar came from</h2>
        <p className={styles.muted}>Find the source that produced a specific cached bar.</p>
        <form onSubmit={lookupProvenance} className={styles.provForm}>
          <Input aria-label="Ticker"
            type="text"
            placeholder="Ticker"
            value={provLookup.ticker}
            onChange={e => setProvLookup({...provLookup, ticker: e.target.value.toUpperCase()})}
          />
          <Select aria-label="Timeframe" value={provLookup.tf} onChange={e => setProvLookup({...provLookup, tf: e.target.value})}>
            <option value="1">1m</option>
            <option value="5">5m</option>
            <option value="15">15m</option>
            <option value="30">30m</option>
            <option value="60">1h</option>
            <option value="D">D</option>
            <option value="W">W</option>
            <option value="M">M</option>
          </Select>
          <Input aria-label="Bar time (epoch seconds)"
            type="number"
            placeholder="Bar time (epoch s)"
            value={provLookup.barTime}
            onChange={e => setProvLookup({...provLookup, barTime: e.target.value})}
          />
          <button type="submit">Lookup</button>
        </form>
        {provError && <p className={styles.error}>{provError}</p>}
        {provResult === null && !provError && <p className={styles.muted}>No record yet.</p>}
        {provResult && (
          <div className={styles.kv}>
            <div>Source</div><div>{provResult.source}</div>
            <div>Validated at</div><div>{formatETFull(provResult.validated_at * 1000)}</div>
            <div>Verified at</div><div>{provResult.verified_at ? formatETFull(provResult.verified_at * 1000) : 'not yet reconciled'}</div>
          </div>
        )}
      </div>

      {/* Quality Heatmap */}
      <div className={styles.livenessSection}>
        <h2 className={styles.subheading}>Quality score by ticker</h2>
        <p className={styles.muted}>A 0-100 composite: red under 50, amber 50-69, pale green 70-89, green 90 and up.</p>
        {Object.keys(quality).length === 0 ? (
          <p className={styles.muted}>No quality data yet — run an audit to populate.</p>
        ) : (
          <div className={styles.heatmap}>
            {Object.entries(quality).sort((a, b) => a[1] - b[1]).map(([sym, score]) => (
              <div key={sym} className={styles.qualityCell} style={{
                background: score >= 90 ? 'rgba(63,191,154,0.24)'
                          : score >= 70 ? 'rgba(63,191,154,0.1)'
                          : score >= 50 ? 'rgba(224,168,78,0.18)'
                          : 'rgba(232,102,90,0.22)',
              }}>
                <div>{sym}</div>
                <div className={styles.qualityScore}>{score}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Alerts Feed */}
      <div className={styles.livenessSection}>
        <h2 className={styles.subheading}>Recent alerts</h2>
        <p className={styles.muted}>In-memory queue of operator alerts (10min throttle per key).</p>
        {alerts.length === 0 ? (
          <p className={styles.muted}>No alerts.</p>
        ) : (
          <table className={styles.table}>
            <thead><tr><th>Time</th><th>Severity</th><th>Key</th><th>Message</th></tr></thead>
            <tbody>
              {alerts.slice(0, 25).map((a, idx) => {
                const mark = severityTreatment(a.severity)
                return (
                  <tr key={idx} className={mark.className} style={mark.style}>
                    <td>{formatETFull(a.emitted_at * 1000)}</td>
                    <td>{mark.note ? `${a.severity || '(none)'} — ${mark.note}` : a.severity}</td>
                    <td>{a.alert_key}</td>
                    <td>{a.message}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Hot Tier Status */}
      <div className={styles.livenessSection}>
        <h2 className={styles.subheading}>Hot cache</h2>
        <p className={styles.muted}>Top-priority tickers served from RAM (LRU, capacity 500).</p>
        <div className={styles.kv}>
          <div>Size</div><div>{hotTier.size}</div>
          <div>Capacity</div><div>{hotTier.capacity}</div>
          <div>Utilization</div><div>{((hotTier.size / hotTier.capacity) * 100).toFixed(0)}%</div>
        </div>
      </div>
      {confirmDialog}
    </div>
  )
}
