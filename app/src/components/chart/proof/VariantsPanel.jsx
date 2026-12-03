// app/src/components/chart/proof/VariantsPanel.jsx
//
// ⭐⭐ G8 — "Try other values side by side" (the legend's About page and the Create Indicator dock), and H12's
// "keep this one" in the dock. Closed until the member opens it (or says "try 10, 20 and 50" in the dock); nothing is
// made or computed until they press Compare. The rules are `variants.js`; this file only shows them.
// ⭐⭐ G9's walk-forward search sits inside it (`WalkForwardPanel`), closed and uncomputed until its own Search.
//
// ⛔ Every version is drawn in its own colour and labelled by its value; a version that cannot be made or computed
// says why by name and draws nothing; every rate is printed beside its base rate (`rateText`).
import { useEffect, useMemo, useRef, useState } from 'react'
import { proofOf } from '../engine/proofBadges'
import { loadMarkCompute } from '../builder/inspect/markCompute'
import { openAuthoringState } from '../builder/authoring/authoringState'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { conversationEditability, SCRIPT_VARIANTS_TEXT } from '../builder/authoring/memberWords'
import ProofBadges from './ProofBadges'
import { rateText, MIN_SIGNALS, TRUST, STATUS } from './backtestBaseRate'
import { parseTryValues, branchVariants, measureVariants, variantChart, VARIANT } from './variants'
import WalkForwardPanel from './WalkForwardPanel'
import { FIT_BOX } from './phoneFit'

const S = {
  box: { marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', fontSize: 11.5, lineHeight: 1.5, ...FIT_BOX },
  summary: { cursor: 'pointer', fontWeight: 600, color: 'var(--chart-panel-text-strong-low, #e2dfd6)' },
  note: { margin: '4px 0', opacity: 0.85 },
  warn: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-warning, #f0b429)', background: 'rgba(240, 180, 41, 0.10)' },
  form: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', margin: '6px 0' },
  input: { flex: '1 1 120px', minWidth: 0, padding: '3px 6px', fontSize: 11.5, background: 'rgba(0,0,0,0.25)', color: 'inherit', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 4 },
  button: { padding: '3px 10px', fontSize: 11.5, borderRadius: 4, border: '1px solid rgba(201,168,76,0.6)', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  row: { marginTop: 8, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.06)' },
  head: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 },
  swatch: { display: 'inline-block', width: 10, height: 10, borderRadius: 2, flex: '0 0 auto' },
  line: { margin: '2px 0', opacity: 0.9 },
}

const W = 300
const H = 120
const PAD = 4

/** The versions together, one polyline each in its colour, its value written at its right end. */
function VariantChart({ chart }) {
  const span = chart.to - chart.from || 1
  const range = chart.max - chart.min || 1
  const x = (i) => PAD + ((i - chart.from) / span) * (W - PAD * 2 - 34)
  const y = (v) => PAD + (1 - (v - chart.min) / range) * (H - PAD * 2)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" data-variants-chart=""
      aria-label={`${chart.title}, the versions together: ${chart.lines.map((l) => l.label).join(', ')}`}
      style={{ display: 'block', marginTop: 6, background: 'rgba(0,0,0,0.18)', borderRadius: 4 }}>
      {chart.lines.map((l) => {
        const last = l.points[l.points.length - 1]
        return (
          <g key={l.label} data-variants-line={l.value}>
            <polyline fill="none" stroke={l.colour} strokeWidth="1.4" points={l.points.map(([i, v]) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
            <text x={x(last[0]) + 3} y={y(last[1]) + 3} fontSize="9" fill={l.colour}>{l.value}</text>
          </g>
        )
      })}
    </svg>
  )
}

/** G7's figures for one version, every rate beside its base rate. */
function VariantBacktest({ backtest }) {
  if (!backtest) return null
  if (backtest.trust === TRUST.WITHHELD) return <p style={S.warn} data-variant-backtest="withheld">{backtest.why}</p>
  if (!backtest.columns.length) return <p style={S.note} data-variant-backtest="none">No signal to test (a yes/no output, markers, or your marked bars).</p>
  return (
    <div data-variant-backtest={backtest.trust}>
      {backtest.trust === TRUST.CAUTION ? <p style={S.warn}>{backtest.why}</p> : null}
      {backtest.columns.map((c) => (
        <div key={c.key}>
          <p style={S.line}>{c.title || c.key}: {c.signals} signal{c.signals === 1 ? '' : 's'}</p>
          {c.horizons.map((h) => (
            <p key={h.h} style={S.line} data-variant-horizon={h.h} data-variant-status={h.status}>
              After {h.h} bars: {h.status === STATUS.TOO_FEW
                ? `too few signals (${h.count} of ${MIN_SIGNALS} needed)`
                : `${rateText('rose', h.signal, h.base)}; ${rateText('move', h.signal, h.base)}`}
            </p>
          ))}
        </div>
      ))}
    </div>
  )
}

function VariantRow({ row, onKeep, busy }) {
  const drawn = row.status === VARIANT.NOW || row.status === VARIANT.READY
  return (
    <div style={S.row} data-variant={row.value} data-variant-status={row.status}>
      <div style={S.head}>
        <span style={{ ...S.swatch, background: row.colour }} aria-hidden="true" />
        <span>{row.label}</span>
        {onKeep && row.status === VARIANT.READY ? (
          <button type="button" style={{ ...S.button, marginLeft: 'auto' }} disabled={busy}
            data-variant-keep={row.value} onClick={() => onKeep(row)}>Keep {row.value}</button>
        ) : null}
      </div>
      {drawn ? (
        <>
          <ProofBadges compact def={row.def} />
          <VariantBacktest backtest={row.backtest} />
        </>
      ) : (
        <p style={S.note} data-variant-why="">Not shown: {row.reason}</p>
      )}
    </div>
  )
}

/**
 * @param {object} props
 * @param {object} [props.def] the definition (the About page); ignored when `state` is given
 * @param {object} [props.state] the dock's authoring state (the member's own draft)
 * @param {object[]} [props.bars] the chart's bars, or `getBars()` to read them at Compare
 * @param {Function} [props.getBars]
 * @param {string} [props.tf] / props.sym
 * @param {Function} [props.compute] `computeHeadless` (tests); loaded on demand otherwise
 * @param {Function} [props.onKeep] `(row, compared) => {ok, message}` (H12, the dock only)
 * @param {{values: number[], settingId: string|null, text: string, seq: number}} [props.ask] "try 10, 20 and 50"
 */
export default function VariantsPanel({ def = null, state = null, bars = null, getBars = null, tf = null, sym = null, compute = null, onKeep = null, ask = null, busy = false }) {
  const authoring = useMemo(() => state || (def ? openAuthoringState(def) : null), [state, def])
  const working = authoring ? authoring.working : null
  const editability = useMemo(() => (working ? conversationEditability(working) : null), [working])
  const settings = useMemo(() => (working ? settingsOf(working) : []), [working])
  const [open, setOpen] = useState(false)
  const [settingId, setSettingId] = useState(null)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState(null)
  const [result, setResult] = useState(null)
  const [kept, setKept] = useState(null)
  const detailsRef = useRef(null)
  const run = useRef(0)
  const setting = settings.find((s) => s.id === settingId) || (settings.length === 1 ? settings[0] : null)

  const compare = (words = text, chosen = setting) => {
    setKept(null)
    if (!chosen) { setProblem('Pick the setting to try other values of.'); return }
    const parsed = parseTryValues(words)
    if (parsed.refusal) { setProblem(parsed.refusal); return }
    setProblem(null)
    const rows = branchVariants(authoring, chosen, parsed.values, { gateCtx: { ...(tf ? { tf } : {}), ...(sym ? { symbol: sym } : {}) } })
    const list = getBars ? getBars() : bars
    const rowsBars = Array.isArray(list) ? list : []
    const id = (run.current += 1)
    setResult({ state: 'computing' })
    Promise.resolve(compute || loadMarkCompute()).then((fn) => {
      if (run.current !== id) return
      const measured = measureVariants(rows, {
        bars: rowsBars, compute: fn, proofOf,
        ctx: { ...(tf ? { tf } : {}), ...(sym ? { symbol: { ticker: sym } } : {}) },
      })
      setResult({ state: 'done', rows: measured, compared: [chosen.value, ...parsed.values.filter((v) => v !== chosen.value)], chart: variantChart(measured, rowsBars) })
    }).catch(() => { if (run.current === id) setResult({ state: 'refused', reason: 'the check could not be loaded' }) })
  }

  // "try 10, 20 and 50" said in the dock: open, fill in, and compare when it names the setting
  useEffect(() => {
    if (!ask || !Array.isArray(ask.values)) return
    setOpen(true)
    if (detailsRef.current) detailsRef.current.open = true
    const words = ask.values.join(', ')
    setText(words)
    if (ask.settingId) setSettingId(ask.settingId)
    const chosen = settings.find((s) => s.id === ask.settingId) || null
    if (chosen) compare(words, chosen)
    else setProblem('Pick the setting to try other values of.')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask
  }, [ask && ask.seq])

  const keep = (row) => {
    const out = onKeep ? onKeep(row, result && result.compared ? result.compared : [row.value]) : null
    if (out && out.ok) { setResult(null); setKept(out.message || null); setProblem(null) }
    else setProblem((out && out.message) || 'That version could not be kept.')
  }

  if (!working) return null
  return (
    <details ref={detailsRef} style={S.box} data-variants="" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>Try other values side by side</summary>
      {!open ? null : editability && editability.script ? (
        <p style={S.note} data-variants-refused="script">{SCRIPT_VARIANTS_TEXT}</p>
      ) : editability && !editability.editable ? (
        <p style={S.note} data-variants-refused="">{editability.text || 'This indicator cannot be varied here.'}</p>
      ) : !settings.length ? (
        <p style={S.note} data-variants-refused="">This indicator has no length, level or multiple to try other values of.</p>
      ) : (
        <>
          <form style={S.form} onSubmit={(e) => { e.preventDefault(); compare() }}>
            {settings.length > 1 ? (
              <select aria-label="Setting to vary" value={settingId || ''} style={S.input}
                onChange={(e) => setSettingId(e.target.value || null)}>
                <option value="">Pick a setting</option>
                {settings.map((s) => <option key={s.id} value={s.id}>{s.caption} ({s.role} {s.value})</option>)}
              </select>
            ) : (
              <span>{settings[0].caption} ({settings[0].role} {settings[0].value})</span>
            )}
            <input type="text" aria-label="Values to try" placeholder="try 10, 20 and 50" value={text} style={S.input}
              autoComplete="off" spellCheck={false} onChange={(e) => { setText(e.target.value); if (problem) setProblem(null) }} />
            <button type="submit" style={S.button} disabled={busy}>Compare</button>
          </form>
          {problem ? <p style={S.warn} role="alert" data-variants-problem="">{problem}</p> : null}
          {kept ? <p style={S.note} role="status" data-variants-kept="">{kept}</p> : null}
          {result && result.state === 'computing' ? <p style={S.note}>Computing each version on this chart's bars...</p> : null}
          {result && result.state === 'refused' ? <p style={S.note} data-variants-refused="">Not computed here: {result.reason}.</p> : null}
          {result && result.state === 'done' ? (
            <div data-variants-result="">
              {result.chart ? <VariantChart chart={result.chart} /> : <p style={S.note}>No version has a value to draw on this chart.</p>}
              {result.rows.map((r) => <VariantRow key={r.value} row={r} onKeep={onKeep ? keep : null} busy={busy} />)}
              <p style={S.note}>Each version is this indicator with only that number changed, computed the way the chart computes it. Rates read only the bars after each signal, beside the same measure on every bar.</p>
            </div>
          ) : null}
          {/* ⭐⭐ G9 — a search over one or two settings, tested walk-forward (closed until opened, computed on Search) */}
          <WalkForwardPanel state={authoring} settings={settings} readBars={() => (getBars ? getBars() : bars)}
            compute={compute} tf={tf} sym={sym} onKeep={onKeep} busy={busy} />
        </>
      )}
    </details>
  )
}
