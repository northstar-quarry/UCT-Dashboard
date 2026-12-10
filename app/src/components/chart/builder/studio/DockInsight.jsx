// app/src/components/chart/builder/studio/DockInsight.jsx
//
// ─── ⭐ "WHY DID IT FIRE?" / "INSPECT A BAR" IN THE CONVERSATION DOCK (2026-12-09) ───────────────────────
//
// The two readers already built for the formula editor (`BuilderSheet.jsx`), offered where the member now builds:
//   • a FORMULA indicator (`compute.kind === 'ast'`): `inspect/WhyFiredPanel.jsx`, the newest bars it fired on (and the
//     newest bar), a bar by its date, and every clause's value on the picked bar (`engine/ast/whyFired.js`);
//   • a PINE script the conversation is about (`workingScript.lane === 'pine'`): `inspect/InspectBarPanel.jsx`, each
//     named variable's value on one bar;
//   • ⭐ a JAVASCRIPT script (`workingScript.lane === 'js'`): `inspect/JsInspectBar.jsx`, each declared output's value
//     on one bar.
//
// ⛔ NOTHING IS LOADED OR COMPUTED UNTIL THE MEMBER ASKS: the panels are separate chunks behind the toggle, and the
// toggle is the only thing rendered before it is pressed.
// ⭐ A BAR CLICKED ON THE CHART IS THE PICKED BAR, while the panel is open: the chart hands a subscribe function
// (`engineChart.onBarClick`, `chart/barClickChannel.js`); this subscribes only while open, so with the panel closed a
// click on the chart reaches nothing here. The panel's own list / date pick still works beside it.
import { Suspense, lazy, useEffect, useId, useState } from 'react'
import { INSIGHT_LABEL } from './insightLane'

const WhyFiredPanel = lazy(() => import('../inspect/WhyFiredPanel'))
const InspectBarPanel = lazy(() => import('../inspect/InspectBarPanel'))
const JsInspectBar = lazy(() => import('../inspect/JsInspectBar'))

export const CLICK_HINT = 'Click a bar on the chart, or pick a date'

/**
 * @param {object} props
 * @param {'formula'|'pine'|'js'|null} props.lane
 * @param {object|null} [props.definition]  the formula indicator (formula lane)
 * @param {string|null} [props.source]      the script (Pine / JavaScript lanes)
 * @param {object[]|null} props.bars        the chart's bars, oldest first
 * @param {((fn: (e: {index: number}) => void) => () => void)|null} [props.onBarClick]  the chart's clicked-bar feed
 */
export default function DockInsight({ lane, definition = null, source = null, bars = null, tf = null, sym = null, onBarClick = null, className = '', buttonClassName = '' }) {
  const [open, setOpen] = useState(false)
  const [clickedBar, setClickedBar] = useState(null)
  const id = useId()
  const listens = open && typeof onBarClick === 'function'
  useEffect(() => {
    if (!listens) return undefined
    let n = 0
    const off = onBarClick((e) => {
      if (!e || !Number.isInteger(e.index)) return
      n += 1
      setClickedBar({ index: e.index, n })
    })
    return () => { setClickedBar(null); if (typeof off === 'function') off() }
  }, [listens, onBarClick])
  if (!lane || !INSIGHT_LABEL[lane] || !Array.isArray(bars) || bars.length === 0) return null
  if (lane === 'formula' && !definition) return null
  if ((lane === 'pine' || lane === 'js') && !source) return null
  const label = INSIGHT_LABEL[lane]
  return (
    <div className={className} data-testid="dock-insight" data-lane={lane}>
      <button type="button" className={buttonClassName} data-testid="dock-insight-toggle" aria-expanded={open}
        aria-controls={id} onClick={() => setOpen((v) => !v)}
        title={lane === 'formula' ? 'See every part of the rule on a bar it fired on'
          : lane === 'js' ? "See each of the script's outputs on one bar" : "See each of the script's values on one bar"}>
        {label}
      </button>
      {open && (
        <div id={id} role="region" aria-label={label} data-testid="dock-insight-panel">
          {typeof onBarClick === 'function' ? <p role="note" data-testid="dock-insight-hint">{CLICK_HINT}</p> : null}
          <Suspense fallback={<p role="status">Loading…</p>}>
            {lane === 'formula'
              ? <WhyFiredPanel definition={definition} bars={bars} defaultOpen pickByDate clickedBar={clickedBar} />
              : lane === 'js'
                ? <JsInspectBar source={source} bars={bars} tf={tf} clickedBar={clickedBar} />
                : <InspectBarPanel source={source} bars={bars} tf={tf} sym={sym} defaultOpen clickedBar={clickedBar} />}
          </Suspense>
        </div>
      )}
    </div>
  )
}
