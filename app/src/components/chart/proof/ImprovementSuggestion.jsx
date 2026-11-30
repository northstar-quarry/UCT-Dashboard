// app/src/components/chart/proof/ImprovementSuggestion.jsx
//
// ⭐ H11 — "Suggest a refinement": closed until the member opens it; opened, it reads the indicator and a few nearby
// values of its own settings through the chart's one output path (`computeHeadless`, behind the member-script gate,
// `inspect/markCompute`) and G7's backtest, and proposes ONE change with its before / after numbers, each against the
// base rate (`improvement.suggestImprovement`). It applies nothing: the member's press calls `onApply`.
import { useEffect, useMemo, useState } from 'react'
import { proofOf } from '../engine/proofBadges'
import { loadMarkCompute } from '../builder/inspect/markCompute'
import { suggestImprovement, beforeAfterLines, STATE, HELD } from './improvement'

const S = {
  box: { marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', fontSize: 11.5, lineHeight: 1.5 },
  summary: { cursor: 'pointer', fontWeight: 600 },
  note: { margin: '4px 0', opacity: 0.85 },
  warn: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-warning, #f0b429)', background: 'rgba(240, 180, 41, 0.10)' },
  button: { marginTop: 4 },
}

/**
 * @param {object} props
 * @param {object} props.def the draft as the preview draws it
 * @param {object[]} props.bars the chart's bars
 * @param {(setting: object, value: number) => {ok: boolean, message?: string}} [props.onApply] the member's press
 * @param {object[]} [props.variants] G8's measured rows, when the surface holds them
 * @param {Function} [props.compute] `computeHeadless` (tests)
 */
export default function ImprovementSuggestion({ def, bars, tf = null, sym = null, onApply = null, variants = null, compute = null }) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState(null)
  const [applied, setApplied] = useState(null)
  const proof = useMemo(() => proofOf(def), [def])
  useEffect(() => {
    if (!open || !def) return undefined
    let live = true
    setResult({ state: 'computing' })
    setApplied(null)
    const rows = Array.isArray(bars) ? bars : []
    const ctx = { ...(tf ? { tf } : {}), ...(sym ? { symbol: { ticker: sym } } : {}) }
    Promise.resolve(compute || loadMarkCompute()).then((fn) => {
      if (!live) return
      setResult(suggestImprovement({ def, bars: rows, compute: fn, proof, ctx, variants }))
    }).catch(() => { if (live) setResult({ state: STATE.REFUSED, why: 'The check could not be loaded.' }) })
    return () => { live = false }
  }, [open, def, bars, tf, sym, compute, proof, variants])
  if (!def) return null
  const apply = () => {
    if (!onApply || !result || result.state !== STATE.SUGGEST) return
    const out = onApply(result.setting, result.value) || { ok: false }
    setApplied(out.ok ? { ok: true } : { ok: false, message: out.message || 'That value could not be applied.' })
  }
  return (
    <details style={S.box} data-improvement="" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>Suggest a refinement</summary>
      {open && result ? (
        result.state === 'computing' ? <p style={S.note}>Trying nearby settings on this chart's bars...</p>
          : result.state !== STATE.SUGGEST ? <p style={S.note} data-improvement-none={result.state}>{result.why}</p>
            : (
              <div data-improvement-suggest="" data-improvement-held={result.held}>
                <p style={S.note}>Try {result.label}. Tried {result.tried} nearby setting{result.tried === 1 ? '' : 's'}; measured on this chart only.</p>
                {beforeAfterLines(result).map((l) => <p key={l} style={S.note} data-improvement-line="">{l}</p>)}
                <p style={result.held === HELD.BOTH ? S.note : S.warn} data-improvement-period="">{result.heldWords}</p>
                {result.caution ? <p style={S.warn}>{result.caution}</p> : null}
                {onApply ? (
                  applied && applied.ok ? <p style={S.note} role="status" data-improvement-applied="">Applied to the formula. Nothing is saved until you save.</p> : (
                    <button type="button" style={S.button} data-improvement-apply="" onClick={apply}>Apply {result.label}</button>
                  )
                ) : null}
                {applied && !applied.ok ? <p style={S.warn} role="alert">{applied.message}</p> : null}
              </div>
            )
      ) : null}
    </details>
  )
}
