// app/src/components/chart/builder/inspect/WhyFiredPanel.jsx
//
// ⭐⭐ H6 (2026-11-29) — "WHY DID IT FIRE HERE", for a FORMULA condition, on the chart the builder was opened over.
// Lists the most recent bars the condition held on (and the newest bar, so "why not now" is one tap); picking one shows
// every clause with its value on that bar (`engine/ast/whyFired.js`). Closed until opened: nothing is computed before.
// ⛔ Only for a yes/no formula: a number has no "fired".
import { useMemo, useState } from 'react'
import { interpret } from '../../engine/ast/interpret.js'
import { resolveInputs } from '../../engine/knobInputs'
import { explainBar, explainLines } from '../../engine/ast/whyFired.js'

const RECENT = 8

function conditionColumn(ast, bars, inputs) {
  try {
    const col = interpret(ast, bars, inputs, undefined, undefined, undefined)
    for (const v of col) if (Number.isFinite(v) && v !== 0 && v !== 1) return null    // a number, not a yes/no
    return col
  } catch {
    return null
  }
}

/**
 * @param {object} props
 * @param {object|null} props.definition  the draft (`previewDefinition`): `compute.kind === 'ast'`
 * @param {object[]} props.bars           the chart's bars, oldest first
 */
export default function WhyFiredPanel({ definition, bars }) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState(null)
  const ast = definition && definition.compute && definition.compute.kind === 'ast' ? definition.compute.ast : null
  const inputs = useMemo(() => (definition ? resolveInputs(definition, {}) : {}), [definition])
  const col = useMemo(() => (open && ast && Array.isArray(bars) && bars.length ? conditionColumn(ast, bars, inputs) : null),
    [open, ast, bars, inputs])
  const fired = useMemo(() => {
    if (!col) return []
    const out = []
    for (let i = col.length - 1; i >= 0 && out.length < RECENT; i--) if (col[i] === 1) out.push(i)
    return out
  }, [col])
  const lines = useMemo(() => (col && picked !== null ? explainLines(explainBar(ast, bars, picked, { inputs })) : null),
    [col, picked, ast, bars, inputs])
  if (!ast || !Array.isArray(bars) || bars.length === 0) return null
  const dateOf = (i) => String(bars[i].t || '').slice(0, 16).replace('T', ' ')
  const newest = bars.length - 1
  return (
    <details data-testid="why-fired" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Why did it fire here?</summary>
      {open && !col ? <p data-testid="why-fired-number">This formula is a number, not a yes/no, so it does not fire.</p> : null}
      {open && col ? (
        <div>
          <p>{fired.length ? 'Pick a bar it fired on, or the newest bar:' : 'It has not fired on this chart. The newest bar:'}</p>
          <div role="group" aria-label="Bars">
            {fired.map((i) => (
              <button key={i} type="button" data-testid="why-fired-bar" aria-pressed={picked === i} onClick={() => setPicked(i)}>
                {dateOf(i)}
              </button>
            ))}
            {fired[0] !== newest ? (
              <button type="button" data-testid="why-fired-newest" aria-pressed={picked === newest} onClick={() => setPicked(newest)}>
                Newest bar ({dateOf(newest)})
              </button>
            ) : null}
          </div>
          {lines ? (
            <ul data-testid="why-fired-lines">
              {lines.map((l, k) => <li key={k} style={{ whiteSpace: 'pre' }}>{l}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </details>
  )
}
