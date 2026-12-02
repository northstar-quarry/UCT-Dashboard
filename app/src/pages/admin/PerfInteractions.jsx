import { useEffect, useMemo, useState } from 'react'
import { formatNumber } from '../../lib/presentation/presentationPrimitives'
import styles from './AiSpend.module.css'

// Admin: what members FEEL on every interaction (zero-network design C1). Reads `interactions` of GET /api/admin/perf
// (api/services/perf_beacon.py interaction_summary), counted in each member's own page by lib/interactionSpeed.js:
// p50 / p95 / p100 and the share at or under 40 ms per type x board shape x device class x cohort x build, and the
// long-animation-frame scripts that cost the most, with their source line where this server holds the build's map.
// (2026-12-02) `buffer`: how often the chart's double buffer showed its prepared layer on a press, and why it did not.
// Cohort `rig` is an automated browser (the speed rig): "Members only" reads every table without it.

const DAY_OPTIONS = [1, 7, 30]
const RIG = 'rig'
const WHO = { all: 'Everyone', members: 'Members only', rig: 'Rig only' }
const n = (v) => formatNumber(v, { decimals: 0 })
const ms = (v) => (v === null || v === undefined ? '—' : `${n(v)} ms`)
const pct = (v) => (v === null || v === undefined ? '—' : `${formatNumber(v, { decimals: 1 })}%`)

function boardLabel(b) {
  if (!b || !b.charts) return b && b.widgets && b.widgets.length ? `no chart · ${b.widgets.length} widget types` : 'no board'
  return `${b.charts} chart${b.charts === 1 ? '' : 's'} · ${b.widgets.length} widget types · ${b.groups} linked · max ${b.max_per_group}/group · ${b.tf}`
}
function deviceLabel(d) {
  return d ? `${d.memory} GB · ${d.cores} cores · ${d.dpr} · ${d.viewport} px` : '—'
}

function useJson(url) {
  // the answer is kept with the url it answers: a new url reads as loading until its own answer lands
  const [state, setState] = useState({ url: null, data: null, error: null })
  useEffect(() => {
    let cancelled = false
    fetch(url, { credentials: 'include' })
      .then(async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
      .then((data) => { if (!cancelled) setState({ url, data, error: null }) })
      .catch((e) => { if (!cancelled) setState({ url, data: null, error: String(e) }) })
    return () => { cancelled = true }
  }, [url])
  const current = state.url === url
  return { data: current ? state.data : null, loading: !current, error: current ? state.error : null }
}

function Share({ value }) {
  if (value === null || value === undefined) return '—'
  return (
    <span>
      <span className={styles.share}><div style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>
      {pct(value)}
    </span>
  )
}

function Select({ label, value, options, onChange }) {
  return (
    <label className={styles.note} style={{ marginRight: 12 }}>
      {label}{' '}
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        <option value="">all</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  )
}

export default function PerfInteractions() {
  const [days, setDays] = useState(7)
  const [filter, setFilter] = useState({ measure: '', type: '', build: '', client: '' })
  const [who, setWho] = useState('all')
  const keepRig = (isRig) => who === 'all' || (who === 'rig') === !!isRig
  const { data, loading, error } = useJson(`/api/admin/perf?interaction_days=${days}`)
  const it = data?.interactions
  const options = useMemo(() => {
    const cells = it?.cells || []
    const uniq = (f) => [...new Set(cells.map(f))].filter(Boolean).sort()
    return { measure: uniq((c) => c.measure), type: uniq((c) => c.type), build: uniq((c) => c.build), client: uniq((c) => c.client) }
  }, [it])
  const cells = useMemo(() => (it?.cells || []).filter((c) => (who === 'all' || (who === 'rig') === c.cohort.includes(RIG))
    && Object.entries(filter).every(([k, v]) => !v || c[k] === v)), [it, filter, who])
  // the rollup the server pooled: everyone, or without the rig's cells (rig alone has no rollup: read its rows below)
  const byType = who === 'members' ? (it?.by_type_members || []) : who === 'rig' ? [] : (it?.by_type || [])
  const buffer = (it?.buffer || []).filter((b) => keepRig(b.rig))
  const set = (k) => (v) => setFilter((f) => ({ ...f, [k]: v }))

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div>
          <h1 className={styles.h1}>Interaction speed</h1>
          <p className={styles.sub}>
            Every member interaction, timed by the member&apos;s own browser (Event Timing: input to the next paint), the
            chart-switch samples (press to every linked chart drawn), and the scripts behind long frames. Counts only: no
            symbol, text or member is in any of it.
          </p>
        </div>
        <label className={styles.note}>
          Who{' '}
          <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Who">
            {Object.entries(WHO).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        <div className={styles.daysRow} role="group" aria-label="Days">
          {DAY_OPTIONS.map((d) => (
            <button key={d} type="button" className={`${styles.dayBtn} ${d === days ? styles.dayBtnActive : ''}`} onClick={() => setDays(d)}>
              {d === 1 ? 'Today' : `${d} days`}
            </button>
          ))}
        </div>
      </div>

      {loading && <div className={styles.note}>Loading…</div>}
      {error && <div className={styles.note} role="alert">Could not load: {error}</div>}
      {it && (
        <>
          <h2 className={styles.h2}>By type</h2>
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead><tr><th>Measure</th><th>Type</th><th>Samples</th><th>p50</th><th>p95</th><th>p100</th><th>At or under 40 ms</th></tr></thead>
              <tbody>
                {byType.map((r) => (
                  <tr key={`${r.measure}:${r.type}`} data-testid="rum-type-row">
                    <td>{r.measure}</td><td>{r.type}</td><td>{n(r.samples)}</td>
                    <td>{ms(r.p50)}</td><td>{ms(r.p95)}</td><td>{ms(r.p100)}</td><td><Share value={r.le_40_pct} /></td>
                  </tr>
                ))}
                {!byType.length && <tr><td colSpan={7} className={styles.note}>{who === 'rig' ? 'The rig has no rollup: its rows are in the table below.' : 'Nothing reported in this window yet.'}</td></tr>}
              </tbody>
            </table>
          </div>

          <h2 className={styles.h2}>Chart double buffer</h2>
          <p className={styles.note}>
            Per chart, per press: did the chart show the layer it had already drawn (a flip), or take the full switch, and why.
          </p>
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead><tr><th>Press</th><th>Client</th><th>Who</th><th>Decisions</th><th>Flips</th><th>Full switches</th><th>Hit rate</th><th>Why not</th></tr></thead>
              <tbody>
                {buffer.map((b) => (
                  <tr key={`${b.client}:${b.type}:${b.rig}`} data-testid="rum-buffer-row">
                    <td>{b.type}</td><td>{b.client}</td><td>{b.rig ? 'rig' : 'members'}</td>
                    <td>{n(b.decisions)}</td><td>{n(b.flips)}</td><td>{n(b.full)}</td><td><Share value={b.hit_pct} /></td>
                    <td><span className={styles.surface}>{Object.entries(b.reasons).map(([k, v]) => `${k} ${n(v)}`).join(' · ') || '—'}</span></td>
                  </tr>
                ))}
                {!buffer.length && <tr><td colSpan={8} className={styles.note}>No decision reported in this window yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <h2 className={styles.h2}>By board, device, cohort and build</h2>
          <div>
            <Select label="Measure" value={filter.measure} options={options.measure} onChange={set('measure')} />
            <Select label="Type" value={filter.type} options={options.type} onChange={set('type')} />
            <Select label="Build" value={filter.build} options={options.build} onChange={set('build')} />
            <Select label="Client" value={filter.client} options={options.client} onChange={set('client')} />
            <span className={styles.note}>{n(cells.length)} of {n(it.cells_total)} rows</span>
          </div>
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead>
                <tr><th>Type</th><th>Board</th><th>Device</th><th>Cohort</th><th>Build</th><th>Samples</th><th>p50</th><th>p95</th><th>p100</th><th>≤ 40 ms</th><th>Reports</th></tr>
              </thead>
              <tbody>
                {cells.map((c, i) => (
                  <tr key={i} data-testid="rum-cell-row">
                    <td><span className={styles.feature}>{c.type}</span><span className={styles.surface}>{c.measure} · {c.client}</span></td>
                    <td><span className={styles.surface}>{boardLabel(c.board)}</span></td>
                    <td><span className={styles.surface}>{deviceLabel(c.device)}</span></td>
                    <td><span className={styles.surface}>{c.cohort.length ? c.cohort.join(', ') : '—'}</span></td>
                    <td><span className={styles.path}>{c.build || '—'}{c.build && c.build === it.serving_build ? ' (serving)' : ''}</span></td>
                    <td>{n(c.samples)}</td><td>{ms(c.p50)}</td><td>{ms(c.p95)}</td><td>{ms(c.p100)}</td>
                    <td><Share value={c.le_40_pct} /></td><td>{n(c.reports)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 className={styles.h2}>Long-frame scripts</h2>
          <p className={styles.note}>
            Kept for {n(it.detail_pct)}% of pages (PERF_RUM_DETAIL_PCT) and for every browser with detail switched on.
            Source lines are shown for the build this server serves{it.serving_build ? ` (${it.serving_build})` : ''}.
          </p>
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead><tr><th>Chunk</th><th>Function</th><th>Source</th><th>Count</th><th>Total</th><th>Longest</th><th>Forced layout</th><th>Reports</th><th>Build</th></tr></thead>
              <tbody>
                {it.loaf.map((s, i) => (
                  <tr key={i} data-testid="rum-loaf-row">
                    <td>{s.chunk}</td><td><span className={styles.path}>{s.fn || '—'}{s.pos ? ` @${s.pos}` : ''}</span></td>
                    <td><span className={styles.path}>{s.source || '—'}</span></td>
                    <td>{n(s.count)}</td><td>{ms(s.total_ms)}</td><td>{ms(s.max_ms)}</td><td>{ms(s.forced_ms)}</td><td>{n(s.reports)}</td>
                    <td><span className={styles.path}>{s.build || '—'}</span></td>
                  </tr>
                ))}
                {!it.loaf.length && <tr><td colSpan={9} className={styles.note}>No long frames kept in this window.</td></tr>}
              </tbody>
            </table>
          </div>

          {it.counters.length > 0 && (
            <>
              <h3 className={styles.h3}>Counters</h3>
              <div className={styles.note}>
                {it.counters.map((c) => (
                  <div key={c.day}>{c.day}: {Object.entries(c).filter(([k]) => k !== 'day').map(([k, v]) => `${k} ${n(v)}`).join(' · ')}</div>
                ))}
              </div>
            </>
          )}

          <h3 className={styles.h3}>What the numbers mean</h3>
          <div className={styles.note}>
            <p>{it.legend.input}</p>
            <p>{it.legend.content}</p>
            <p>{it.legend.percentiles}</p>
            <p>{it.legend.board}</p>
            <p>{it.legend.loaf}</p>
            {it.legend.buffer && <p>{it.legend.buffer}</p>}
            {it.legend.rig && <p>{it.legend.rig}</p>}
          </div>
        </>
      )}
    </div>
  )
}
