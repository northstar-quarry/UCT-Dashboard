import { memo, useState } from 'react'
import StockChart from '../../../components/StockChart'
import useOwnChartLook from '../../../components/chart/pane/useOwnChartLook'
import PendingSwitchCue, { usePendingCue } from '../../../components/chart/PendingSwitchCue'
import { PaintMemberContext } from '../../../components/chart/paintLog'
import useSoloSwitch from '../../../components/chart/useSoloSwitch'
import { SoloLayers, soloLayersHere, useSoloLayers } from '../../../components/chart/useSoloLayers'
import useOwnFrame from '../../../components/chart/useOwnFrame'
import useNameNextRows from '../../../components/chart/useNameNextRows'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import { lineToSpare } from '../../../lib/spareLine'
import styles from './ScannerShell.module.css'

// ── ReviewChart — the one chart of "Review charts" (ScreenerReviewOverlay) ──
//
// ⭐ (2026-12-28, the chart-speed sprint) THE NEXT CHART IS DRAWN BEFORE ITS KEY. Every step here is an arrow through a known list, so the next
// ticker is always known: once this chart is up and the browser idle, the list names it, a second chart under this one draws it, and the
// step flips to it (components/chart/useSoloLayers.jsx). It costs one read ahead of the member, the next chart's own days, and none where the device
// holds them. Not on a touch screen, and not on a metered or slow line: one chart, redrawn per step, as before.
// Switch: uct.listPress.review (components/chart/listPressSwitch.js).
//
// ⛔ WHAT A MEMBER SEES DIFFERENTLY, TWO THINGS:
//   the zoom is kept from chart to chart, as on the Charts page (the newest candle at the right). The single chart goes back to its own view at every step.
//   a step whose chart was not drawn ahead KEEPS THE OLD CHART until the new one can be drawn whole (chart/useSoloSwitch.js), with the small "-> TICKER" cue
//   from 250 ms on. The single chart clears at the key and fills as its rows arrive. The hold ends when the rows are in; it is looked at 400 ms in
//   (hooks/useSymbolHandoff.js DAILY_HOLD_MAX_MS) and a request that never settles ends it at 4 s, or 5.5 s when only part of the rows came (hooks/handoffBudget.js HANDOFF_HANG_MS, HANG_COVER_GRACE_MS).

/** Its own hidden-layer budget (doubleBuffer.acquireShadow): it takes none from a board behind the overlay. */
export const REVIEW_SHADOW_SCOPE = Object.freeze({ review: true })
const NO_SESSION = Object.freeze({ current: undefined })   // daily only: no session setting of its own

// memo'd: a flip moves no layer's ticker, so it renders neither chart. `layered`: one of the two; else the only one.
const OneChart = memo(function OneChart({ sym, layered = false, nonce = 0, api, onTimeRangeChange }) {
  // (owner 2026-12-19) the member's main chart: look, indicators, settings (useOwnChartLook)
  const ownLook = useOwnChartLook()
  const chart = (
    <StockChart {...ownLook.look} sym={sym} tf="D"
      showDrawingTools={false} showSavedDrawings
      hideReplay hidePatterns hideCompare hideCountdown disablePatterns
      backgroundWarm={false} liveUpdates volumeSeparatePane
      settingsOverride={ownLook.settingsOverride}
      onSettingsPersist={ownLook.onSettingsPersist}
      viewLockKey={null}
      {...(layered ? { keepPresentOnSymbolChange: true, carryDragPlacement: false, onDateNavApi: api, onTimeRangeChange, layerRenderNonce: nonce || undefined } : null)} />
  )
  return layered ? <div className={styles.reviewLayer}>{chart}</div> : chart
})

function TwoCharts({ symbols, index }) {
  const sym = symbols[index]
  const own = useSoloSwitch(sym, 'D', NO_SESSION)
  const { sym: shown, member } = own
  const cue = usePendingCue(sym, shown)
  const layers = useSoloLayers({ sym: shown, member, scope: REVIEW_SHADOW_SCOPE, watch: true })
  useOwnFrame(own, sym, 'D')
  useNameNextRows({ sym, order: symbols, index, on: layers.settled })
  return (
    <PaintMemberContext.Provider value={member}>
      {layers.on
        ? <SoloLayers layers={layers}>{(at) => <OneChart layered sym={at.sym} nonce={at.nonce} api={at.api} onTimeRangeChange={at.onTimeRangeChange} />}</SoloLayers>
        : <OneChart sym={shown} />}
      {cue ? <PendingSwitchCue sym={cue} /> : null}
    </PaintMemberContext.Provider>
  )
}

/** The chart of `symbols[index]`. Which of the two it is, is decided when the overlay opens. */
export default function ReviewChart({ symbols, index }) {
  const [ahead] = useState(() => listPressOn('review') && lineToSpare() && soloLayersHere(REVIEW_SHADOW_SCOPE))
  return ahead ? <TwoCharts symbols={symbols} index={index} /> : <OneChart sym={symbols[index]} />
}
