// app/src/components/chart/builder/studio/DockInsight.jsx
//
// ─── ⭐ "WHY DID IT FIRE?" / "INSPECT A BAR" IN THE CONVERSATION DOCK (2026-12-09) ───────────────────────
//
// The two readers already built for the formula editor (`BuilderSheet.jsx`), offered where the member now builds:
//   • a FORMULA indicator (`compute.kind === 'ast'`): `inspect/WhyFiredPanel.jsx`, the newest bars it fired on (and the
//     newest bar), a bar by its date, and every clause's value on the picked bar (`engine/ast/whyFired.js`);
//   • a JAVASCRIPT program (`compute.kind === 'script'`, 2026-12-30): `inspect/WhyProgramPanel.jsx`, the same question,
//     answered from the program's own conditions (`inspect/whyProgram.js`);
//   • a PINE script the conversation is about (`workingScript.lane === 'pine'`): `inspect/InspectBarPanel.jsx`, each
//     named variable's value on one bar.
//
// ⛔ NOTHING IS LOADED OR COMPUTED UNTIL THE MEMBER ASKS: the panels are separate chunks behind the toggle, and the
// toggle is the only thing rendered before it is pressed.
// ⛔ THE BAR IS PICKED IN THE PANEL (from its list, or by date). The chart's click subscription is private to
// `StockChart.jsx` (the dock is handed `engineChart`: bars, context and what is drawn, never a click feed), so a bar
// clicked on the chart does not reach here.
import { Suspense, lazy, useId, useState } from 'react'
import { INSIGHT_LABEL } from './insightLane'

const WhyFiredPanel = lazy(() => import('../inspect/WhyFiredPanel'))
const WhyProgramPanel = lazy(() => import('../inspect/WhyProgramPanel'))
const InspectBarPanel = lazy(() => import('../inspect/InspectBarPanel'))

/**
 * @param {object} props
 * @param {'formula'|'script'|'pine'|null} props.lane
 * @param {(source: string) => Promise<object>} [props.look]  runs a program on this chart (the Code tab's own look: script lane)
 * @param {object|null} [props.definition]  the formula indicator (formula lane)
 * @param {string|null} [props.source]      the Pine script (Pine lane), or the program (script lane)
 * @param {object[]|null} props.bars        the chart's bars, oldest first
 */
export default function DockInsight({ lane, definition = null, source = null, bars = null, tf = null, sym = null, look = null, className = '', buttonClassName = '' }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (!lane || !INSIGHT_LABEL[lane] || !Array.isArray(bars) || bars.length === 0) return null
  if (lane === 'formula' && !definition) return null
  if (lane === 'pine' && !source) return null
  if (lane === 'script' && (!source || typeof look !== 'function')) return null
  const label = INSIGHT_LABEL[lane]
  return (
    <div className={className} data-testid="dock-insight" data-lane={lane}>
      <button type="button" className={buttonClassName} data-testid="dock-insight-toggle" aria-expanded={open}
        aria-controls={id} onClick={() => setOpen((v) => !v)}
        title={lane !== 'pine' ? 'See every part of the rule on a bar it fired on' : "See each of the script's values on one bar"}>
        {label}
      </button>
      {open && (
        <div id={id} role="region" aria-label={label} data-testid="dock-insight-panel">
          <Suspense fallback={<p role="status">Loading…</p>}>
            {lane === 'formula'
              ? <WhyFiredPanel definition={definition} bars={bars} defaultOpen pickByDate />
              : lane === 'script' ? <WhyProgramPanel source={source} look={look} tf={tf || 'D'} />
              : <InspectBarPanel source={source} bars={bars} tf={tf} sym={sym} defaultOpen />}
          </Suspense>
        </div>
      )}
    </div>
  )
}
