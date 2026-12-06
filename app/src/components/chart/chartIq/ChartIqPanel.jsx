// app/src/components/chart/chartIq/ChartIqPanel.jsx — Chart IQ's read of the chart, beside the drawing.
//
// Collapsed (the default) it is one line: the first sentence of the thesis. Open: the thesis and plan, the context line (RS,
// group, weekly), what is setting up (trigger / stop), the read box and one switch per drawing layer. It sits top-right,
// clear of the OHLC legend (top-left) and the lookback bar (bottom-left), and scrolls inside itself.
import { useEffect, useState } from 'react'
import { mutate } from 'swr'
import { LAYERS } from './chartIqPlan'
import { setChartIqEngine, chartIqKey, getChartIqEngine, getChartIqStyle, setChartIqStyle, CHART_IQ_STYLES } from '../../../hooks/useChartIq'

export const VOTES = [['useful', 'Useful'], ['partly', 'Partly'], ['noise', 'Noise']]

// One vote and a note per member, per chart, per day (POST /api/chart-iq/{sym}/feedback). The note is the most valuable part,
// so it is a real box, not a one-line field. Saving updates the cached read so reopening the chart shows the saved vote.
export function ChartIqFeedback({ data }) {
  const [vote, setVote] = useState(data?.my_feedback?.vote || '')
  const [note, setNote] = useState(data?.my_feedback?.note || '')
  const [state, setState] = useState('')
  useEffect(() => {
    setVote(data?.my_feedback?.vote || ''); setNote(data?.my_feedback?.note || ''); setState('')
  }, [data?.ticker, data?.asof]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (v) => {
    const pick = v || vote
    if (!pick) { setState('Pick Useful, Partly or Noise first'); return }
    setVote(pick); setState('Saving...')
    try {
      const r = await fetch(`/api/chart-iq/${encodeURIComponent(data.ticker)}/feedback`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asof: data.asof, vote: pick, note, version: data.version || '' }),
      })
      if (!r.ok) throw new Error(r.status === 429 ? 'Daily limit reached' : `HTTP ${r.status}`)
      const saved = await r.json()
      mutate(chartIqKey(data.ticker, 'D', true, getChartIqEngine(), getChartIqStyle()), (d) => (d ? { ...d, my_feedback: saved } : d), { revalidate: false })
      setState('Saved, thank you')
    } catch (e) {
      setState(`Not saved: ${e.message}`)
    }
  }
  const btn = (on) => ({
    flex: 1, minHeight: 34, borderRadius: 4, cursor: 'pointer', fontSize: 12, fontWeight: 600,
    border: `1px solid ${on ? 'var(--gold, #e3b341)' : 'var(--border, #2a2f36)'}`,
    background: on ? 'rgba(227,179,65,0.15)' : 'transparent', color: on ? 'var(--gold, #e3b341)' : 'inherit',
  })
  return (
    <div data-testid="chart-iq-feedback" style={{ borderTop: '1px solid var(--border, #2a2f36)', margin: '6px 0 0', paddingTop: 6 }}>
      <div style={{ ...tag, fontSize: 11, marginBottom: 4 }}>Was this read right?</div>
      <div style={{ display: 'flex', gap: 6 }}>
        {VOTES.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={vote === id} style={btn(vote === id)} onClick={() => save(id)}>{label}</button>
        ))}
      </div>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} aria-label="What did Chart IQ get wrong or miss?"
        placeholder="What did it get wrong or miss? A level, a candle, the setup, the plan..."
        style={{ width: '100%', boxSizing: 'border-box', marginTop: 6, resize: 'vertical', fontSize: 12, padding: 6, borderRadius: 4,
          background: 'var(--bg, #0d1117)', color: 'inherit', border: '1px solid var(--border, #2a2f36)' }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
        <button type="button" onClick={() => save('')} style={{ ...btn(false), flex: '0 0 auto', padding: '0 12px' }}>Save note</button>
        <span style={sub} role="status">{state}</span>
      </div>
    </div>
  )
}

const box = {
  position: 'absolute', top: 30, right: 72, zIndex: 6, maxWidth: 'min(380px, calc(100% - 80px))', maxHeight: '62%', overflowY: 'auto',
  background: 'var(--bg-elevated, #161a1f)', border: '1px solid var(--border, #2a2f36)', borderRadius: 6,
  color: 'var(--text, #c9d1d9)', fontSize: 12, lineHeight: 1.4, boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
}
const head = { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', cursor: 'pointer', userSelect: 'none' }
// The head's toggle: a real button that looks like the row it replaced. Tier 2 review minor 13: it carries the row's
// own padding and the gap before the close, so every pixel the old div[role=button] toggled on still toggles.
const toggleBtn = {
  display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, padding: '5px 6px 5px 8px', margin: 0, border: 0,
  background: 'none', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
}
// The row around the toggle and the close: no padding or gap of its own (the toggle holds them), 8 px after the close.
const headRow = { display: 'flex', alignItems: 'center', gap: 0, padding: '0 8px 0 0', userSelect: 'none' }
const tag = { fontWeight: 700, color: 'var(--gold, #e3b341)', whiteSpace: 'nowrap' }
const sub = { color: 'var(--text-muted, #8b949e)', fontSize: 11 }

export function firstSentence(s) {
  const t = String(s || '')
  const k = t.search(/\.\s/)
  return k > 0 ? t.slice(0, k + 1) : t
}

// Why a read failed, in plain words. Only the engine's own data reasons are shown as-is; anything else stays generic.
export function errorText(error) {
  if (!error) return ''
  const d = String(error.detail || '')
  if (error.status === 503) return 'Chart IQ is still reading this chart...'   // the hook retries a 503 by itself
  if (/not enough daily bars/i.test(d)) return 'Chart IQ needs about 6 months of daily history; this chart does not have it yet'
  const since = d.match(/no daily bars since (\d{4}-\d{2}-\d{2})/i)
  if (since) return `No recent trading for this symbol (last bar ${since[1]})`
  if (/no daily bars|no bars/i.test(d)) return 'Chart IQ has no daily bars for this symbol'
  return 'Chart IQ could not read this chart'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-10-30" -> "Oct 30 close": every read is built from a completed session, so during market hours it says plainly
 * that it is not today's price action. Pure string work: no Date, no time zone. */
export function closeLabel(asof) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asof || '')
  if (!m) return ''
  return `${MONTHS[Number(m[2]) - 1] || m[2]} ${Number(m[3])} close`
}

// "Chart like XYZ trader" (v5): the style picker, the trade plan and each style's lens. Every value comes from the read
// (read.plan, read.lenses, read.style: api/services/chart_iq/v5/plan.py and styles.py); nothing is computed here.
export function StylePicker({ style }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 6px' }} data-testid="chart-iq-style">
      <span style={{ ...tag, fontSize: 11 }}>Chart like</span>
      <select value={style || ''} onChange={(e) => setChartIqStyle(e.target.value)} aria-label="Chart like"
        style={{ fontSize: 12, padding: '1px 4px', borderRadius: 4, background: 'transparent', color: 'inherit',
          border: '1px solid var(--border, #2a2f36)' }}>
        {CHART_IQ_STYLES.map(([id, label]) => <option key={id || 'all'} value={id}>{label}</option>)}
      </select>
    </label>
  )
}

const pct = (r) => `${Math.round(100 * r)}%`

export function PlanBox({ plan }) {
  if (!plan) return null
  if (plan.entry == null) {
    return <p style={{ ...sub, margin: '0 0 6px' }} data-testid="chart-iq-plan">Trade plan: {plan.why}{plan.weekly?.state ? ` · weekly ${plan.weekly.state}` : ''}</p>
  }
  const row = (k, v, s) => [<dt key={`k${k}`} style={{ color: 'var(--gold, #e3b341)' }}>{k}</dt>,
    <dd key={`v${k}`} style={{ margin: 0 }}>{v}{s ? <span style={sub}> · {s}</span> : null}</dd>]
  return (
    <div style={{ margin: '0 0 6px' }} data-testid="chart-iq-plan">
      <div style={{ ...tag, fontSize: 11 }}>Trade plan</div>
      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 8px', margin: '2px 0 0' }}>
        {row('Entry', plan.entry.toFixed(2), plan.trigger)}
        {row('Stop', `${plan.stop.toFixed(2)} (-${plan.stop_pct}%)`, plan.stop_why)}
        {row('Target', `${plan.target.toFixed(2)} (${plan.rr}R)`, plan.target_why)}
        {row('Size', `${plan.position_pct}% of the account`, `risking ${plan.risk_pct}%`)}
        {row('Weekly', plan.weekly?.state || '-', plan.weekly?.why)}
        {plan.odds ? row('Record', `${pct(plan.odds.rate)} vs ${pct(plan.odds.baseline)} random`, plan.odds.both_halves) : null}
      </dl>
      {plan.flags?.length ? <div style={{ ...sub, marginTop: 2 }}>{plan.flags.join(' · ')}</div> : null}
    </div>
  )
}

const STYLE_NAMES = Object.fromEntries(CHART_IQ_STYLES.filter(([id]) => id))

export function LensBox({ read }) {
  const L = read?.lenses
  if (!L) return null
  const keys = read.style && read.style !== 'all' ? [read.style] : Object.keys(L)
  if (!keys.length) return null
  return (
    <div style={{ margin: '0 0 6px' }} data-testid="chart-iq-lenses">
      <div style={{ ...tag, fontSize: 11 }}>{read.style && read.style !== 'all' ? `Through the eyes of ${STYLE_NAMES[read.style] || read.style}` : 'Through each style'}</div>
      {keys.map((k) => <div key={k} style={{ margin: '2px 0' }}><b>{STYLE_NAMES[k] || k}</b>: {L[k]?.text}</div>)}
    </div>
  )
}

// Which engine draws this chart (shown with the `raw` layer). v5, the rebuild, is the default (owner, 2026-12-05); v4 stays
// one click away to compare.
export function EngineSwitch({ engine, version }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0 0' }} data-testid="chart-iq-engine">
      <span style={sub}>Engine</span>
      {[['v5', 'v5'], ['', 'v4 (old)']].map(([id, label]) => (
        <button key={label} type="button" aria-pressed={engine === id} onClick={() => setChartIqEngine(id)}
          style={{ padding: '1px 8px', minHeight: 24, borderRadius: 4, cursor: 'pointer', fontSize: 11,
            border: `1px solid ${engine === id ? 'var(--gold, #e3b341)' : 'var(--border, #2a2f36)'}`,
            background: engine === id ? 'rgba(227,179,65,0.15)' : 'transparent', color: engine === id ? 'var(--gold, #e3b341)' : 'inherit' }}>
          {label}
        </button>
      ))}
      {version ? <span style={sub}>{version}</span> : null}
    </div>
  )
}

export default function ChartIqPanel({ data, loading, error, layers, onLayer, onClose, notDaily = false, onShowDaily = null, weekly = false }) {
  const [open, setOpen] = useState(false)
  if (notDaily) {
    return (
      <div style={box} data-testid="chart-iq-panel" onPointerDown={(e) => e.stopPropagation()}>
        <div style={{ ...head, cursor: 'default' }}>
          <span style={tag}>Chart IQ</span>
          <span style={{ flex: 1 }} data-testid="chart-iq-not-daily">reads daily charts</span>
          {onShowDaily ? (
            <button type="button" onClick={onShowDaily}
              style={{ background: 'none', border: '1px solid var(--gold, #e3b341)', color: 'var(--gold, #e3b341)', borderRadius: 4,
                cursor: 'pointer', fontSize: 11, fontWeight: 700, padding: '2px 8px', minHeight: 26 }}>Show daily</button>
          ) : null}
          {onClose ? (
            <button type="button" aria-label="Turn Chart IQ off" onClick={onClose}
              style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer', fontSize: 14, padding: '0 2px' }}>×</button>
          ) : null}
        </div>
      </div>
    )
  }
  const status = error ? errorText(error) : loading && !data ? 'Chart IQ is reading the chart...' : ''
  return (
    <div style={box} data-testid="chart-iq-panel" onPointerDown={(e) => e.stopPropagation()}>
      {/* VIS-7 (audit 2026-11-05, axe nested-interactive): the head was a `div[role=button]` holding the
          "Turn Chart IQ off" button. The head is now a plain row; the toggle is a REAL button covering everything
          but the close, so every place a member clicked before still toggles, and the close stays its own button. */}
      <div style={headRow} data-chart-iq-head="">
        <button type="button" style={toggleBtn} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span style={tag}>Chart IQ</span>
          {data?.asof ? <span style={{ ...sub, whiteSpace: 'nowrap' }} data-testid="chart-iq-asof"
            title={`This read uses prices through the ${data.asof} close`}>{closeLabel(data.asof)}</span> : null}
          {weekly ? <span style={{ ...sub, whiteSpace: 'nowrap' }} data-testid="chart-iq-weekly"
            title="The daily read's price levels on the weekly chart. Trendlines and day markers are on the daily chart.">weekly: levels</span> : null}
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: open ? 'normal' : 'nowrap' }}>
            {status || (open ? '' : firstSentence(data?.thesis))}
          </span>
          <span style={sub} aria-hidden="true">{open ? 'less' : 'more'}</span>
        </button>
        {onClose ? (
          <button type="button" aria-label="Turn Chart IQ off" onClick={(e) => { e.stopPropagation(); onClose() }}
            style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer', fontSize: 14, padding: '0 2px' }}>×</button>
        ) : null}
      </div>
      {open && data ? (
        <div style={{ padding: '0 10px 8px' }}>
          {data.engine === 'v5' ? <StylePicker style={data.read?.style === 'all' ? '' : data.read?.style} /> : null}
          <p style={{ margin: '2px 0 6px' }} data-testid="chart-iq-thesis">{data.thesis}</p>
          {data.engine === 'v5' ? <PlanBox plan={data.read?.plan} /> : null}
          {data.engine === 'v5' ? <LensBox read={data.read} /> : null}
          {data.context ? <p style={{ ...sub, margin: '0 0 6px' }}>{data.context}</p> : null}
          {data.watches?.length ? (
            <div style={{ margin: '0 0 6px' }}>
              <div style={{ ...tag, fontSize: 11 }}>Setting up (not a buy until it triggers)</div>
              {data.watches.map((w, k) => (
                <div key={k} style={{ margin: '2px 0' }}>
                  <b>{w.kind}</b>: {w.text}
                  <div style={sub}>trigger {w.trigger} · stop {w.stop} ({w.risk_pct}% risk) · {w.dist_atr} ATR away</div>
                </div>
              ))}
            </div>
          ) : null}
          {data.card?.length ? (
            <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 8px', margin: '0 0 6px' }}>
              {/* v5: the plan and the lenses have their own boxes above; the card keeps every other row */}
              {data.card.filter(([k]) => !(data.engine === 'v5' && (k === 'Plan' || String(k).startsWith('Lens')))).map(([k, v]) => [
                <dt key={`k${k}`} style={{ color: 'var(--gold, #e3b341)' }}>{k}</dt>,
                <dd key={`v${k}`} style={{ margin: 0 }}>{v}</dd>,
              ])}
            </dl>
          ) : null}
          {data.market ? <p style={{ ...sub, margin: '0 0 6px' }}>Market: {data.market}</p> : null}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px' }}>
            {LAYERS.map((l) => (
              <label key={l.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={!!layers[l.id]} onChange={(e) => onLayer(l.id, e.target.checked)} />
                {l.label}
              </label>
            ))}
          </div>
          {weekly ? (
            <p style={{ ...sub, margin: '6px 0 0' }} data-testid="chart-iq-weekly-note">Weekly chart: the daily read's price levels are drawn.
              Trendlines, key candles and buy days are on the daily chart.{onShowDaily ? <> <button type="button" onClick={onShowDaily}
              style={{ background: 'none', border: 0, color: 'var(--gold, #e3b341)', cursor: 'pointer', fontSize: 'inherit', padding: 0,
                textDecoration: 'underline' }}>Show daily</button></> : null}</p>
          ) : null}
          {data.read?.grade?.factors?.length ? (
            <div style={{ margin: '6px 0 0' }} data-testid="chart-iq-grade">
              <div style={{ ...tag, fontSize: 11 }}>{data.read.grade.letter ? `Base grade ${data.read.grade.letter}`
                : `Base checklist: ${data.read.grade.checks || `${data.read.grade.factors.filter((f) => f.ok).length} of ${data.read.grade.factors.length}`} pass`}</div>
              {data.read.grade.factors.map((f) => (
                <div key={f.name} style={{ display: 'flex', gap: 6 }}>
                  <span aria-label={f.ok ? 'passes' : 'misses'} style={{ color: f.ok ? 'var(--up, #34d399)' : 'var(--down, #f87171)', width: 10 }}>{f.ok ? '+' : '-'}</span>
                  <span style={{ minWidth: 92 }}>{f.name}</span><span style={sub}>{f.value}</span>
                </div>
              ))}
            </div>
          ) : null}
          {'raw' in data ? <EngineSwitch engine={data.engine === 'v5' ? 'v5' : ''} version={data.version} /> : null}
          <ChartIqFeedback data={data} />
          <p style={{ ...sub, margin: '6px 0 0' }}>Engine read as of {data.asof}. Automated pattern recognition for education only: not
            investment advice and not a recommendation to buy or sell.</p>
        </div>
      ) : null}
    </div>
  )
}
