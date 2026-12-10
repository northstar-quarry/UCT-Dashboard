// app/src/components/chart/builder/inspect/WhyFiredPanel.jsx
//
// ⭐⭐ H6 (2026-11-29) — "WHY DID IT FIRE HERE", for a FORMULA condition, on the chart the builder was opened over.
// Lists the most recent bars the condition held on (and the newest bar, so "why not now" is one tap); picking one shows
// every clause with its value on that bar (`engine/ast/whyFired.js`). Closed until opened: nothing is computed before.
// ⛔ Only for a yes/no formula: a number has no "fired".
// ⭐⭐ H5 (2026-11-29) — and where the member MARKS a bar: "should fire here" / "should not fire here"
// (`onMark`), keyed by the host to the bar's own time, the symbol and the timeframe. Any bar can be picked
// by its date, so a bar it did NOT fire on can be marked too.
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
 * @param {boolean} [props.defaultOpen]   open on mount (a host that already asked behind its own toggle: the dock)
 * @param {boolean} [props.pickByDate]    offer "a bar by its date" without marking (the dock has no marks)
 * @param {{index: number, n: number}|null} [props.clickedBar]  a bar clicked on the chart (the dock, `DockInsight`)
 */
export default function WhyFiredPanel({ definition, bars, onMark = null, markOf = null, defaultOpen = false, pickByDate = false, clickedBar = null }) {
  const [open, setOpen] = useState(!!defaultOpen)
  const [picked, setPicked] = useState(null)
  const [dateText, setDateText] = useState('')
  const [dateMiss, setDateMiss] = useState(false)
  // (2026-12-09) a bar clicked on the chart becomes the picked bar (adjusted while rendering, not in an effect)
  const [seenClick, setSeenClick] = useState(null)
  if (clickedBar !== seenClick) {
    setSeenClick(clickedBar)
    if (clickedBar && Number.isInteger(clickedBar.index)) { setPicked(clickedBar.index); setDateMiss(false) }
  }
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
  const findByDate = () => {
    const want = dateText.trim()
    if (!want) return
    let at = -1
    for (let i = bars.length - 1; i >= 0; i--) if (dateOf(i).startsWith(want)) { at = i; break }
    setDateMiss(at < 0)
    if (at >= 0) setPicked(at)
  }
  const marked = picked !== null && typeof markOf === 'function' ? markOf(picked) : null
  return (
    <details data-testid="why-fired" open={defaultOpen ? true : undefined} onToggle={(e) => setOpen(e.currentTarget.open)}>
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
          {typeof onMark === 'function' || pickByDate ? (
            <div role="group" aria-label="Pick a bar by its date">
              <input type="text" value={dateText} placeholder="A bar by date, e.g. 2026-03-05" aria-label="Bar date"
                data-testid="why-fired-date" onChange={(e) => { setDateText(e.target.value); setDateMiss(false) }}
                onKeyDown={(e) => { if (e.key === 'Enter') findByDate() }} />
              <button type="button" data-testid="why-fired-date-go" onClick={findByDate}>Show</button>
              {dateMiss ? <span data-testid="why-fired-date-miss"> This chart does not hold a bar on {dateText.trim()}.</span> : null}
            </div>
          ) : null}
          {lines ? (
            <ul data-testid="why-fired-lines">
              {lines.map((l, k) => <li key={k} style={{ whiteSpace: 'pre' }}>{l}</li>)}
            </ul>
          ) : null}
          {lines && typeof onMark === 'function' ? (
            <div role="group" aria-label="Mark this bar" data-testid="why-fired-mark">
              <span>{dateOf(picked)}: </span>
              <button type="button" data-testid="mark-should-fire" aria-pressed={!!marked && marked.expect === true}
                onClick={() => onMark(picked, true)}>Should fire here</button>
              <button type="button" data-testid="mark-should-not-fire" aria-pressed={!!marked && marked.expect === false}
                onClick={() => onMark(picked, false)}>Should not fire here</button>
              {marked ? <span data-testid="why-fired-marked"> Marked: {marked.expect ? 'should fire here' : 'should not fire here'}.</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </details>
  )
}
