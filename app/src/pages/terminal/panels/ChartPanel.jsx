// GP — the shared StockChart, embedded AS-IS (the chart engine is not touched). Drawing
// toolbar and replay off: a panel is a read, the full workspace is /charts.
// `tf` is the command's timeframe argument (`NVDA GP W`, args.js) — daily when none was typed.
//
// ⭐ (2026-12-23, seen on the real page) A COIN IS DRAWN HERE TOO, BY THE SAME CHART. It had its own component, put in place of
// this one once the server had said "that is a pair": every coin picked waited out that lookup, threw the chart away, built
// it again and asked for its candles twice, and nothing a stock gets ahead of the pick (the hover, the typed security, the
// hidden layer) reached it. A coin is known by its symbol (`useCoin`), per LAYER, so a stock and a coin flip like two stocks.
// It takes no live ticks (the price stream carries stocks) and has no session.
//
// ⭐ (2026-12-09) A STOCK'S CHART SWITCHES ON THE /charts BOARD'S OWN PATH (chart/useSoloSwitch): one chart for the panel's
// life (TerminalShell no longer remounts it per security), the old candles whole until the new ones can paint whole, the
// device's copy read before the pick. The header names what is on screen (usePanelShownSym).
//
// ⭐⭐ (2026-12-13, the sweep: typed Terminal switches 54-79 ms, the bars on the device every time, the chart's own draw of the
// new security 45-55 ms of Enter's task) ...AND THE /charts CHART'S DOUBLE BUFFER (chart/useDoubleBuffer, consumed as is): a
// stock's chart is drawn twice, stacked, the front shown and one hidden layer under it (the same props but the symbol). The
// security typed on the command line is named the hidden layer's next symbol (chart/soloTyped.js, as /charts's search names
// its typed ticker), the layer draws it while the member types, and Enter FLIPS to it when the layer's chart has reported
// exactly the bars, session, settings and view the switch would draw (the double buffer's own proofs); any other press is
// the switch above, unchanged. Not on the touch tier or with the switch killed (doubleBufferEligible), and at most
// MAX_SHADOWS hidden layers on the Terminal (its own budget): those charts draw once, as before.
import { memo, useEffect, useRef } from 'react'
import StockChart from '../../../components/StockChart'
import useOwnChartLook from '../../../components/chart/pane/useOwnChartLook'
import PendingSwitchCue, { usePendingCue } from '../../../components/chart/PendingSwitchCue'
import { PaintMemberContext } from '../../../components/chart/paintLog'
import { registerSoloPrime, registerSoloRows, soloRowTfs } from '../../../components/chart/soloPrime'
import { registerTypedChart } from '../../../components/chart/soloTyped'
import useSoloSwitch from '../../../components/chart/useSoloSwitch'
import { SoloLayers, useSoloLayers } from '../../../components/chart/useSoloLayers'
import useOwnFrame from '../../../components/chart/useOwnFrame'
import { useRowPress } from '../../../components/chart/useRowPress'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import { fetchTf } from '../../../components/chart/timeframes'
import { prefetchBarOnIntent } from '../../../utils/barsWarm'
import { usePanelShownSym } from '../../../components/terminal/terminalPanel'
import { isPairShaped, useCryptoPair } from '../../../lib/cryptoPairs'
import { PairAsOf } from './CurrencyPairPanel'
import { pairChartTf } from './currencyPairModel'
import styles from './ChartPanel.module.css'

/** The Terminal's hidden-layer budget (doubleBuffer.acquireShadow's scope): every Terminal price chart shares it. */
export const TERMINAL_SHADOW_SCOPE = Object.freeze({ terminal: true })
// a list's row under the mouse: its bars. (A coin's are asked for by `primeSym`: every hour of them, which no list's warm asks for.)
const askRow = (sym, tf, o) => { if (!isPairShaped(sym)) prefetchBarOnIntent(sym, tf, o) }

/** Is `sym` a coin, and its name once the server has said it. By its shape at once; a one-letter one (WUSD) reads like a
 *  stock's ticker, so it is one when the server says so. A stock asks nothing (useCryptoPair). */
function useCoin(sym) {
  const pair = useCryptoPair(sym)
  return { on: !!pair || (typeof sym === 'string' && isPairShaped(sym.trim().toUpperCase())), name: pair?.name, source: pair?.source }
}

// One layer's chart: memo'd, so a flip (which moves no layer's symbol) renders neither chart. `nonce` (useDoubleBuffer
// renderNonces): a new value renders the layer's chart again with the row it is committed to (ChartWidget's own rule).
const LayerChart = memo(function LayerChart({ sym, tf, liveUpdates, nonce, onDateNavApi, onTimeRangeChange }) {
  const own = useOwnChartLook()
  const coin = useCoin(sym)
  // (the coin's switches by name, never spread: settingsScope.rail.test.js rule 1)
  return (
    <div className={styles.layerBody}>
      <StockChart {...own.look} settingsOverride={own.settingsOverride} onSettingsPersist={own.onSettingsPersist} viewLockKey={null}
        sym={sym} tf={tf} height="100%" showDrawingTools={false} hideReplay liveUpdates={coin.on ? false : liveUpdates}
        breadthSeries={coin.on || undefined} forceExtendedHours={coin.on || undefined} roundTheClock={coin.on || undefined} watermarkName={coin.name}
        keepPresentOnSymbolChange carryDragPlacement={false}
        onDateNavApi={onDateNavApi} onTimeRangeChange={onTimeRangeChange}
        layerRenderNonce={nonce || undefined} />
    </div>
  )
})

// The chart: the switch, and (eligible) the double buffer.
// memo: a frame render that changes nothing the chart reads (the header taking the name on screen) does not render it.
const ChartBody = memo(function ChartBody({ sym, tf: askedTf, liveUpdates }) {
  const tf = useCoin(sym).on ? pairChartTf(askedTf).tf : askedTf   // (a timeframe the server has no coin bars for: its daily)
  const extRef = useRef(undefined)   // the chart's own session setting is the view-wide one here: none named
  const own = useSoloSwitch(sym, tf, extRef)
  const ownLook = useOwnChartLook()
  const shown = own.sym
  const coin = useCoin(shown)
  usePanelShownSym(shown)
  const cue = usePendingCue(sym, shown)
  const { primeSym, member } = own
  useEffect(() => registerSoloPrime(primeSym), [primeSym])

  // (built ahead of the first row named, layerAhead.js. What the hidden layer holds after that is what the command line names, or the row of a linked list
  // a mouse rests on or presses: no list publishes the rows around it)
  const layers = useSoloLayers({ sym: shown, member, scope: TERMINAL_SHADOW_SCOPE, build: listPressOn('terminal') })
  useOwnFrame(own, sym, tf)

  // the command line's typed security: this chart's typed lane reads what it shows now (chart/soloTyped.js)
  const nowRef = useRef(null)
  nowRef.current = { sym: shown, tf, ext: typeof extRef.current === 'boolean' ? extRef.current : undefined, member }
  useEffect(() => (layers.on ? registerTypedChart({ now: () => nowRef.current }) : undefined), [layers.on])
  // ⭐ (2026-12-28) ...and the row of a linked list a mouse rests on or presses: the hidden layer draws it before the click, by the
  // watchlist's own path and rules (chart/useRowPress; the lists reach it through chart/soloPrime)
  const askedRef = useRef(null)
  askedRef.current = sym ? String(sym).toUpperCase() : null
  const rows = useRowPress({ center: () => nowRef.current.sym, tfs: () => soloRowTfs(askedRef.current), shown: shown || null, ask: askRow })
  useEffect(() => (layers.on && listPressOn('terminal')
    ? registerSoloRows({ asked: () => askedRef.current, tf: () => fetchTf(nowRef.current.tf), path: rows }) : undefined), [layers.on, rows])

  return (
    <div className={styles.chartPanel} data-testid="terminal-chart-panel" data-tf={tf}>
      <PaintMemberContext.Provider value={member}>
        {/* (the chart stays mounted across securities, so it frames a new one as /charts does: the same zoom, the newest
            candle at the right, its own price range) */}
        {layers.on ? (
          <SoloLayers layers={layers}>
            {(at) => <LayerChart sym={at.sym} tf={tf} liveUpdates={liveUpdates} nonce={at.nonce} onDateNavApi={at.api} onTimeRangeChange={at.onTimeRangeChange} />}
          </SoloLayers>
        ) : (
          <StockChart {...ownLook.look} settingsOverride={ownLook.settingsOverride} onSettingsPersist={ownLook.onSettingsPersist} viewLockKey={null}
            sym={shown} tf={tf} height="100%" showDrawingTools={false} hideReplay liveUpdates={coin.on ? false : liveUpdates}
            breadthSeries={coin.on || undefined} forceExtendedHours={coin.on || undefined} roundTheClock={coin.on || undefined} watermarkName={coin.name}
            keepPresentOnSymbolChange carryDragPlacement={false} />
        )}
      </PaintMemberContext.Provider>
      {cue ? <PendingSwitchCue sym={cue} /> : null}
      {coin.on && shown ? <PairAsOf sym={shown} source={coin.source} /> : null}
    </div>
  )
})

export default function ChartPanel({ sym, tf = 'D', liveUpdates = true }) {
  return <ChartBody sym={sym} tf={tf} liveUpdates={liveUpdates} />
}
