// app/src/components/chart/proof/SignalBacktest.jsx
//
// ⭐⭐ G7 (pillar 4) — "How it did on this chart's history", beside G10's proofs (the legend's About page and the
// Builder). Closed until the member opens it; opening it computes the definition through the chart's ONE output
// path (`headlessCompute.computeHeadless`, loaded on demand behind the member-script gate, `inspect/markCompute`) on
// the bars this chart holds, and reads each signal output through `backtestBaseRate.backtestOf`.
//
// ⛔ Every rate is printed beside its base rate (`rateText`), "too few" is said by name instead of a number, and a
// definition G10 measures as repainting is withheld with the proof's own sentence.
import { useEffect, useMemo, useState } from 'react'
import { proofOf } from '../engine/proofBadges'
import { loadMarkCompute } from '../builder/inspect/markCompute'
import { backtestOf, rateText, MIN_SIGNALS, TRUST, STATUS } from './backtestBaseRate'
import { FIT_BOX, FIT_TABLE, FIT_CELL } from './phoneFit'

const S = {
  box: { marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', fontSize: 11.5, lineHeight: 1.5, ...FIT_BOX },
  summary: { cursor: 'pointer', fontWeight: 600, color: 'var(--chart-panel-text-strong-low, #e2dfd6)' },
  note: { margin: '4px 0', opacity: 0.85 },
  warn: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-warning, #f0b429)', background: 'rgba(240, 180, 41, 0.10)' },
  col: { marginTop: 6 },
  name: { fontWeight: 600 },
  table: { width: '100%', borderCollapse: 'collapse', marginTop: 2, ...FIT_TABLE },
  th: { textAlign: 'left', fontWeight: 500, opacity: 0.7, padding: '2px 4px 2px 0', verticalAlign: 'top', ...FIT_CELL },
  td: { padding: '2px 4px 2px 0', verticalAlign: 'top', ...FIT_CELL },
}

const capital = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t)
const TRUST_WORDS = { [TRUST.TRUSTED]: null, [TRUST.CAUTION]: 'Not proven', [TRUST.WITHHELD]: 'Withheld' }

function Horizon({ row }) {
  if (row.status === STATUS.TOO_FEW) {
    return (
      <tr data-backtest-horizon={row.h} data-backtest-status={row.status}>
        <th style={S.th} scope="row">{row.h} bars</th>
        <td style={S.td} colSpan={3}>Too few signals: {row.count} of {MIN_SIGNALS} needed</td>
      </tr>
    )
  }
  return (
    <tr data-backtest-horizon={row.h} data-backtest-status={row.status}>
      <th style={S.th} scope="row">{row.h} bars</th>
      <td style={S.td} data-backtest-stat="rose">{rateText('rose', row.signal, row.base)}</td>
      <td style={S.td} data-backtest-stat="move">{rateText('move', row.signal, row.base)}</td>
      <td style={S.td} data-backtest-stat="drawdown">{rateText('drawdown', row.signal, row.base)}</td>
    </tr>
  )
}

function Result({ result }) {
  if (result.state === 'computing') return <p style={S.note}>Computing on this chart's bars...</p>
  if (result.state === 'refused') return <p style={S.note} data-backtest-refused="">Not computed here: {result.reason}.</p>
  const r = result.backtest
  if (!r.columns.length) {
    return <p style={S.note} data-backtest-none="">This indicator draws no signal here (a yes/no output, markers, or your marked bars), so there is nothing to test.</p>
  }
  const label = TRUST_WORDS[r.trust]
  return (
    <div data-backtest-trust={r.trust}>
      {label ? <p style={S.warn} data-backtest-why=""><strong>{label}.</strong> {capital(r.why.replace(/^(Withheld|Not proven): /, ''))}</p> : null}
      {r.trust === TRUST.WITHHELD ? null : r.columns.map((c) => (
        <div key={c.key} style={S.col} data-backtest-column={c.key}>
          <div><span style={S.name}>{c.title || c.key}</span>: {c.signals} signal{c.signals === 1 ? '' : 's'} on {result.bars} bars</div>
          <table style={S.table} aria-label={`${c.title || c.key}: after the signal, against every bar`}>
            <thead>
              <tr>
                <th style={S.th} scope="col">After</th>
                <th style={S.th} scope="col">Closed higher</th>
                <th style={S.th} scope="col">Move</th>
                <th style={S.th} scope="col">Drawdown</th>
              </tr>
            </thead>
            <tbody>{c.horizons.map((h) => <Horizon key={h.h} row={h} />)}</tbody>
          </table>
        </div>
      ))}
      {r.trust === TRUST.WITHHELD ? null : (
        <p style={S.note}>Entry at the signal bar's close; only the bars after it are read. "Every bar" is the same measure entering on every bar this indicator answers on.</p>
      )}
    </div>
  )
}

/**
 * @param {object} props
 * @param {object} props.def the definition (as the chart or the Builder draws it)
 * @param {object[]} props.bars the bars this chart holds
 * @param {string} [props.tf]
 * @param {string} [props.sym]
 * @param {Function} [props.compute] `computeHeadless` (tests); loaded on demand otherwise
 */
export default function SignalBacktest({ def, bars, tf = null, sym = null, compute = null, where = "this chart's history", initialOpen = false }) {
  // ⭐ coverage C (2026-12-06): a "backtest" ask opens the card at once (BACKTEST_ASK); otherwise closed until opened
  const [open, setOpen] = useState(Boolean(initialOpen))
  const [result, setResult] = useState(null)
  const proof = useMemo(() => proofOf(def), [def])
  useEffect(() => {
    if (!open || !def) return undefined
    let live = true
    setResult({ state: 'computing' })
    const rows = Array.isArray(bars) ? bars : []
    Promise.resolve(compute || loadMarkCompute()).then((fn) => {
      if (!live) return
      let out
      try {
        out = fn(def, rows, { ...(tf ? { tf } : {}), ...(sym ? { symbol: { ticker: sym } } : {}) })
      } catch (err) {
        setResult({ state: 'refused', reason: String((err && err.message) || err || 'the indicator could not be computed here') })
        return
      }
      if (!out || !Array.isArray(out.outputs)) {
        setResult({ state: 'refused', reason: (out && out.refusal && (out.refusal.message || out.refusal.code)) || 'the indicator could not be computed here' })
        return
      }
      setResult({ state: 'done', bars: rows.length, backtest: backtestOf(def, out.outputs, rows, { proof }) })
    }).catch(() => { if (live) setResult({ state: 'refused', reason: 'the check could not be loaded' }) })
    return () => { live = false }
  }, [open, def, bars, tf, sym, compute, proof])
  if (!def) return null
  return (
    <details style={S.box} data-signal-backtest="" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>How it did on {where}</summary>
      {open && result ? <Result result={result} /> : null}
    </details>
  )
}
