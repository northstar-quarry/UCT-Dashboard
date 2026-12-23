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
//
// ⭐⭐ (2026-12-13, the sweep: typed Terminal switches 54-79 ms, the bars on the device every time, the chart's own draw of the
// new security 45-55 ms of Enter's task) ...AND THE /charts CHART'S DOUBLE BUFFER (chart/useDoubleBuffer, consumed as is): a
// stock's chart is drawn twice, stacked, the front shown and one hidden layer under it (the same props but the symbol). The
// security typed on the command line is named the hidden layer's next symbol (chart/soloTyped.js, as /charts's search names
// its typed ticker), the layer draws it while the member types, and Enter FLIPS to it when the layer's chart has reported
// exactly the bars, session, settings and view the switch would draw (the double buffer's own proofs); any other press is
// the switch above, unchanged. Not on the touch tier or with the switch killed (doubleBufferEligible), and at most
// MAX_SHADOWS hidden layers on the Terminal (its own budget): those charts draw once, as before.
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { SWRConfig } from 'swr'
import StockChart from '../../../components/StockChart'
import useOwnChartLook from '../../../components/chart/pane/useOwnChartLook'
import PendingSwitchCue, { usePendingCue } from '../../../components/chart/PendingSwitchCue'
import { PaintMemberContext } from '../../../components/chart/paintLog'
import { registerSoloPrime } from '../../../components/chart/soloPrime'
import { registerTypedChart } from '../../../components/chart/soloTyped'
import useSoloSwitch from '../../../components/chart/useSoloSwitch'
import { useDoubleBuffer, doubleBufferEligible } from '../../../components/chart/useDoubleBuffer'
import { BoardVisibilityContext, boardHiddenNow } from '../../../components/chart/boardVisibility'
import { boardLayerProps, useLayerFocusFixup, useLayerRest, usePaintedSlot } from '../../../components/chart/boardLayer'
import { LayerFrontFocusContext, LayerPaintContext } from '../../../components/chart/layerPaint'
import dbStyles from '../../../components/chart/doubleBuffer.module.css'
import usePreferences from '../../../hooks/usePreferences'
import { usePanelShownSym } from '../../../components/terminal/terminalPanel'
import styles from './ChartPanel.module.css'

/** The Terminal's hidden-layer budget (doubleBuffer.acquireShadow's scope): every Terminal price chart shares it. */
export const TERMINAL_SHADOW_SCOPE = Object.freeze({ terminal: true })
// the double buffer's link label for a Terminal chart (doubleBufferEligible asks for one): the hidden layer only ever holds
// what the command line names (no list publishes rows around a Terminal chart's symbol)
const TERMINAL_LAYER_GROUP = 'terminal'
const SLOTS = [0, 1]
// the settings both layers' charts read (StockChart's own keyed reader): the flip proof compares the ones a layer drew under
const SETTINGS_KEYS = ['chart_settings']

// A hidden layer's SWR readers stay quiet while it is hidden (ChartWidget's LayerSwrConfig, the same rule).
function LayerSwr({ vis, children }) {
  const value = useMemo(() => ({
    isVisible: () => !boardHiddenNow(vis) && (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
  }), [vis])
  return <SWRConfig value={value}>{children}</SWRConfig>
}

// One layer's chart: memo'd, so a flip (which moves no layer's symbol) renders neither chart. `nonce` (useDoubleBuffer
// renderNonces): a new value renders the layer's chart again with the row it is committed to (ChartWidget's own rule).
const LayerChart = memo(function LayerChart({ sym, tf, liveUpdates, nonce, onDateNavApi, onTimeRangeChange }) {
  const own = useOwnChartLook()
  return (
    <div className={styles.layerBody}>
      <StockChart {...own.look} settingsOverride={own.settingsOverride} onSettingsPersist={own.onSettingsPersist} viewLockKey={null}
        sym={sym} tf={tf} height="100%" showDrawingTools={false} hideReplay liveUpdates={liveUpdates}
        keepPresentOnSymbolChange carryDragPlacement={false}
        onDateNavApi={onDateNavApi} onTimeRangeChange={onTimeRangeChange}
        layerRenderNonce={nonce || undefined} />
    </div>
  )
})

// A stock's chart: the switch, and (eligible) the double buffer.
function StockBody({ sym, tf, liveUpdates }) {
  const extRef = useRef(undefined)   // the chart's own session setting is the view-wide one here: none named
  const own = useSoloSwitch(sym, tf, extRef)
  const ownLook = useOwnChartLook()
  const shown = own.sym
  usePanelShownSym(shown)
  const cue = usePendingCue(sym, shown)
  const { primeSym, member } = own
  useEffect(() => registerSoloPrime(primeSym), [primeSym])

  const [eligible] = useState(() => doubleBufferEligible({ scope: TERMINAL_SHADOW_SCOPE, color: TERMINAL_LAYER_GROUP, parentVis: null }))
  // (read only where the layers are: StockChart's own reader asks the same cached key)
  const { prefs } = usePreferences(eligible, { keys: SETTINGS_KEYS })
  // each layer's chart api (StockChart onDateNavApi) and element, read by the double buffer as /charts reads its pane's handle
  const apiRef = useRef(SLOTS.map(() => null))
  const elRef = useRef(SLOTS.map(() => null))
  const [apiSinks] = useState(() => SLOTS.map((i) => (api) => { apiRef.current[i] = api || null }))
  const [elSinks] = useState(() => SLOTS.map((i) => (el) => { elRef.current[i] = el }))
  const [panes] = useState(() => {
    const list = SLOTS.map((i) => ({
      getDateMeta: (o) => apiRef.current[i]?.getDateMeta?.(o) || null,
      finishSplit: () => apiRef.current[i]?.finishSplit?.() === true,
      viewDo: (op, arg) => {
        const fn = op === 'restoreView' || op === 'applyRange' || op === 'resetView' ? apiRef.current[i]?.[op] : null
        if (typeof fn !== 'function') return false
        fn(arg)
        return true
      },
      focus: () => {
        const el = elRef.current[i]
        const f = el ? el.querySelector('[tabindex]:not([tabindex="-1"])') : null
        try { f?.focus({ preventScroll: true }) } catch { /* focus is best effort */ }
      },
    }))
    return () => list
  })
  const [layerEls] = useState(() => () => elRef.current)
  // ⛔ NO TIMEFRAME (`tf: null`, the hook's own default): a panel's timeframe is its command's, never a press on this chart,
  // so the hidden layer never holds this chart's own security at the member's habitual next timeframe (tfHabit: a whole
  // hidden chart nobody can flip to here). Both layers draw the panel's timeframe; a flip still needs the hidden chart's
  // REPORTED timeframe to be the front's (flipDecision 'tf').
  const db = useDoubleBuffer({
    eligible, sym: shown, tf: null, settings: prefs?.chart_settings ?? null,
    scope: TERMINAL_SHADOW_SCOPE, member, parentVis: null, panes, layerEls,
  })
  useLayerFocusFixup(db.on ? db.front : -1, layerEls, db.focusFront)
  const paintedSlot = usePaintedSlot(db.on)   // (R3) the hidden layer stays painted while a token is held
  useLayerRest(db.on ? db.front : -1, layerEls)
  const viewChangedRef = useRef(db.viewChanged)
  viewChangedRef.current = db.viewChanged
  const [rangeSinks] = useState(() => SLOTS.map((i) => () => { viewChangedRef.current?.(i) }))

  // the command line's typed security: this chart's typed lane reads what it shows now (chart/soloTyped.js)
  const nowRef = useRef(null)
  nowRef.current = { sym: shown, tf, ext: typeof extRef.current === 'boolean' ? extRef.current : undefined, member }
  useEffect(() => (db.on ? registerTypedChart({ now: () => nowRef.current }) : undefined), [db.on])

  return (
    <div className={styles.chartPanel} data-testid="terminal-chart-panel" data-tf={tf}>
      <PaintMemberContext.Provider value={member}>
        {/* (the chart stays mounted across securities, so it frames a new one as /charts does: the same zoom, the newest
            candle at the right, its own price range) */}
        {db.on ? (
          <div className={styles.layers}>
            <div className={paintedSlot ? `${dbStyles.slot} ${paintedSlot}` : dbStyles.slot} data-double-buffer="" data-painted-slot={paintedSlot ? '' : undefined}>
              <LayerFrontFocusContext.Provider value={db.focusFront}>
                {SLOTS.map((i) => (db.syms[i] || i === db.front ? (
                  <div key={i} ref={elSinks[i]} {...boardLayerProps(i !== db.front, dbStyles.layer, { keepLayout: true })} data-db-layer={i === db.front ? 'front' : 'shadow'}>
                    <BoardVisibilityContext.Provider value={db.handles[i]}>
                      <LayerSwr vis={db.handles[i]}>
                        <LayerPaintContext.Provider value={db.reporters[i]}>
                          <LayerChart sym={db.syms[i]} tf={tf} liveUpdates={liveUpdates}
                            nonce={db.renderNonces?.[i] || 0} onDateNavApi={apiSinks[i]} onTimeRangeChange={rangeSinks[i]} />
                        </LayerPaintContext.Provider>
                      </LayerSwr>
                    </BoardVisibilityContext.Provider>
                  </div>
                ) : null))}
              </LayerFrontFocusContext.Provider>
            </div>
          </div>
        ) : (
          <StockChart {...ownLook.look} settingsOverride={ownLook.settingsOverride} onSettingsPersist={ownLook.onSettingsPersist} viewLockKey={null}
            sym={shown} tf={tf} height="100%" showDrawingTools={false} hideReplay liveUpdates={liveUpdates}
            keepPresentOnSymbolChange carryDragPlacement={false} />
        )}
      </PaintMemberContext.Provider>
      {cue ? <PendingSwitchCue sym={cue} /> : null}
    </div>
  )
}

// A frame render that changes nothing the chart reads (the header taking the name on screen) does not render the chart.
const ChartBody = memo(function ChartBody({ sym, tf, liveUpdates, chartProps }) {
  if (chartProps == null) return <StockBody sym={sym} tf={tf} liveUpdates={liveUpdates} />
  // The switches CurrencyPairPanel sets are passed BY NAME, all four of them (2026-12-22: `roundTheClock` and
  // `forceExtendedHours` were left out here, and a small coin's chart read 0.00), never spread: a spread of an object
  // built in another file could carry a settingsOverride with no onSettingsPersist sink, which
  // settingsScope.rail.test.js (rule 1) forbids. An unset switch reaches StockChart as undefined,
  // exactly as when it was absent.
  const { breadthSeries, watermarkName, forceExtendedHours, roundTheClock } = chartProps
  return <SeriesChart sym={sym} tf={tf} liveUpdates={liveUpdates} breadthSeries={breadthSeries} watermarkName={watermarkName}
    forceExtendedHours={forceExtendedHours} roundTheClock={roundTheClock} />
})

// A breadth / currency series in the panel: the member's chart look and settings too (owner 2026-12-19).
function SeriesChart({ sym, tf, liveUpdates, breadthSeries, watermarkName, forceExtendedHours, roundTheClock }) {
  const own = useOwnChartLook()
  return (
    <div className={styles.chartPanel} data-testid="terminal-chart-panel" data-tf={tf}>
      <PaintMemberContext.Provider value={null}>
        <StockChart {...own.look} settingsOverride={own.settingsOverride} onSettingsPersist={own.onSettingsPersist} viewLockKey={null}
          sym={sym} tf={tf} height="100%" showDrawingTools={false} hideReplay liveUpdates={liveUpdates}
          breadthSeries={breadthSeries} watermarkName={watermarkName} forceExtendedHours={forceExtendedHours} roundTheClock={roundTheClock} />
      </PaintMemberContext.Provider>
    </div>
  )
}

export default function ChartPanel({ sym, tf = 'D', liveUpdates = true, chartProps = null }) {
  return <ChartBody sym={sym} tf={tf} liveUpdates={liveUpdates} chartProps={chartProps} />
}
