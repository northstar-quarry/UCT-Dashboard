import { memo, useEffect, useRef, useState } from 'react'
import ChartPane from '../../components/chart/pane/ChartPane'
import PendingSwitchCue, { usePendingCue } from '../../components/chart/PendingSwitchCue'
import { PaintMemberContext } from '../../components/chart/paintLog'
import { usePickAhead } from '../../components/chart/pickAhead'
import { registerSoloPrime } from '../../components/chart/soloPrime'
import { registerTypedChart } from '../../components/chart/soloTyped'
import useSoloSwitch from '../../components/chart/useSoloSwitch'
import { SoloLayers, soloLayersHere, useSoloLayers } from '../../components/chart/useSoloLayers'
import useOwnFrame from '../../components/chart/useOwnFrame'
import { useOnePage } from '../../lib/routePageKey'
import { OVERVIEW_CHART } from './overviewChart'
import { researchOnePageOn } from './researchAhead'
import styles from './ResearchPage.module.css'

// ── ResearchChart — the research page's chart, its next ticker drawn while it is typed ──
//
// ⭐ (2026-12-28, the chart-speed sprint) Two charts stacked, one hidden (components/chart/useSoloLayers.jsx), as the Terminal's price panel has them.
// The ticker typed in the page's header is named to the hidden one (components/chart/soloTyped.js), and Enter reaches this chart before the page
// (components/chart/pickAhead.js): it flips in the key's own task, and the page follows after that frame.
// For that moment the chart's own name row is ahead of the page's header. It is the chart's name, so the candles are never under a wrong one.
// ⭐ (2026-12-31, SCREENS1231: 5 of 6 typed tickers were drawn more than once) AND THE PAGE THAT FOLLOWS KEEPS THESE CHARTS. Every ticker is an address of its own,
// and a page is built anew per address (lib/routePageKey.js): both charts were thrown away right after the flip and drawn again, first at the drawing
// library's own zoom. While they are up, every address of the page is one page; what else it shows is built anew per ticker (ResearchPage.jsx,
// OverviewTab.jsx). Switch: uct.research.onePage (researchAhead.js).
// Asked for by OverviewTab only with uct.listPress.research on, a mouse and a line to spare (researchAhead.js); without them, on a phone too, this file is not
// loaded and the page has its one chart, as before.

/** Its own hidden-layer budget (doubleBuffer.acquireShadow). */
export const RESEARCH_SHADOW_SCOPE = Object.freeze({ research: true })
const NO_SESSION = Object.freeze({ current: undefined })   // daily only: no session setting of its own

// memo'd: a flip moves no layer's ticker, so it renders neither chart
const OneLayer = memo(function OneLayer({ sym, pane, nonce, onTimeRangeChange }) {
  return (
    <div className={styles.ovLayer}>
      <ChartPane ref={pane} sym={sym} tf="D" stored={null} showTfBar={false}
        stockChartProps={{ ...OVERVIEW_CHART, onTimeRangeChange, ...(nonce ? { layerRenderNonce: nonce } : null) }} />
    </div>
  )
})

function TwoCharts({ sym, pick }) {
  const asked = usePickAhead(pick, sym)
  const own = useSoloSwitch(asked, 'D', NO_SESSION)
  const { sym: shown, member, primeSym } = own
  const cue = usePendingCue(asked, shown)
  const layers = useSoloLayers({ sym: shown, member, scope: RESEARCH_SHADOW_SCOPE, build: true })
  useOwnFrame(own, asked, 'D')
  useOnePage('/research', researchOnePageOn())
  useEffect(() => registerSoloPrime(primeSym), [primeSym])
  const nowRef = useRef(null)
  nowRef.current = { sym: shown, tf: 'D', ext: undefined, member }
  useEffect(() => (layers.on ? registerTypedChart({ now: () => nowRef.current }) : undefined), [layers.on])
  return (
    <PaintMemberContext.Provider value={member}>
      <SoloLayers layers={layers}>{(at) => <OneLayer sym={at.sym} pane={at.pane} nonce={at.nonce} onTimeRangeChange={at.onTimeRangeChange} />}</SoloLayers>
      {cue ? <PendingSwitchCue sym={cue} /> : null}
    </PaintMemberContext.Provider>
  )
}

export default function ResearchChart({ sym, pick }) {
  const [twice] = useState(() => soloLayersHere(RESEARCH_SHADOW_SCOPE))
  return twice ? <TwoCharts sym={sym} pick={pick} /> : <ChartPane sym={sym} tf="D" stored={null} showTfBar={false} stockChartProps={OVERVIEW_CHART} />
}
