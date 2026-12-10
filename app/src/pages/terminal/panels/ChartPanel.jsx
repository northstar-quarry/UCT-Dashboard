// GP — the shared StockChart, embedded AS-IS (the chart engine is not touched). Drawing
// toolbar and replay off: a panel is a read, the full workspace is /charts.
// `tf` is the command's timeframe argument (`NVDA GP W`, args.js) — daily when none was typed.
// `liveUpdates` and `chartProps` are set by ONE caller, CurrencyPairPanel (a currency pair takes
// no live ticks: the price stream carries stocks). Every registered GP leaves both alone.
//
// ⭐ (2026-12-09) A STOCK'S CHART SWITCHES ON THE /charts BOARD'S OWN PATH (chart/useSoloSwitch): one chart for the panel's
// life (TerminalShell no longer remounts it per security), the old candles whole until the new ones can paint whole, the
// device's copy read before the pick. The header names what is on screen (usePanelShownSym). A currency pair (`chartProps`)
// is untouched: its bars are not the store's.
import { memo, useEffect, useRef } from 'react'
import StockChart from '../../../components/StockChart'
import PendingSwitchCue, { usePendingCue } from '../../../components/chart/PendingSwitchCue'
import { PaintMemberContext } from '../../../components/chart/paintLog'
import { registerSoloPrime } from '../../../components/chart/soloPrime'
import useSoloSwitch from '../../../components/chart/useSoloSwitch'
import { usePanelShownSym } from '../../../components/terminal/terminalPanel'
import styles from './ChartPanel.module.css'

// A frame render that changes nothing the chart reads (the header taking the name on screen) does not render the chart.
const ChartBody = memo(function ChartBody({ sym, tf, liveUpdates, chartProps }) {
  // The two switches CurrencyPairPanel sets are passed BY NAME, never spread: a spread of an object
  // built in another file could carry a settingsOverride with no onSettingsPersist sink, which
  // settingsScope.rail.test.js (rule 1) forbids. An unset switch reaches StockChart as undefined,
  // exactly as when it was absent.
  const { breadthSeries, watermarkName } = chartProps || {}
  const stock = chartProps == null
  const extRef = useRef(undefined)   // the chart's own session setting is the view-wide one here: none named
  const own = useSoloSwitch(stock ? sym : null, tf, extRef)
  const shown = stock ? own.sym : sym
  usePanelShownSym(stock ? shown : null)
  const cue = usePendingCue(stock ? sym : null, shown)
  const { primeSym } = own
  useEffect(() => (stock ? registerSoloPrime(primeSym) : undefined), [stock, primeSym])
  return (
    <div className={styles.chartPanel} data-testid="terminal-chart-panel" data-tf={tf}>
      <PaintMemberContext.Provider value={stock ? own.member : null}>
        {/* (a stock: the chart stays mounted across securities, so it frames a new one as /charts does: the same zoom,
            the newest candle at the right, its own price range) */}
        <StockChart sym={shown} tf={tf} height="100%" showDrawingTools={false} hideReplay liveUpdates={liveUpdates}
          keepPresentOnSymbolChange={stock || undefined} carryDragPlacement={stock ? false : undefined}
          breadthSeries={breadthSeries} watermarkName={watermarkName} />
      </PaintMemberContext.Provider>
      {cue ? <PendingSwitchCue sym={cue} /> : null}
    </div>
  )
})

export default function ChartPanel({ sym, tf = 'D', liveUpdates = true, chartProps = null }) {
  return <ChartBody sym={sym} tf={tf} liveUpdates={liveUpdates} chartProps={chartProps} />
}
