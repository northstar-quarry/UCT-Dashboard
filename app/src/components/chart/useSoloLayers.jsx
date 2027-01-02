// app/src/components/chart/useSoloLayers.jsx
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") THE /charts CHART'S DOUBLE BUFFER, FOR A SCREEN WITH A CHART OF ITS OWN: the
// Terminal's price panel, a research page, the screener's Review charts. Two charts stacked, the front shown and one hidden under it
// (chart/useDoubleBuffer, consumed as is): the ticker somebody named next is drawn in the hidden one, and the pick flips to it when it has reported
// exactly the bars, session, settings and view the pick would draw. Any other pick is an ordinary switch.
//
//   const own = useSoloSwitch(sym, tf, extRef)
//   const layers = useSoloLayers({ sym: own.sym, member: own.member, scope: MY_SCOPE, build: true })
//   layers.on ? <SoloLayers layers={layers}>{(at) => <OneChart sym={at.sym} ... />}</SoloLayers> : <OneChart sym={own.sym} />
//
// ⛔ `OneChart` IS A memo COMPONENT OF THE HOST: a flip moves no layer's symbol, so it renders neither chart. It hands its chart either `at.api` and
// `at.onTimeRangeChange` (a StockChart), or `ref={at.pane}` and the same `onTimeRangeChange` (a ChartPane, whose own handle has the same doors),
// and `at.nonce` as `layerRenderNonce`.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SWRConfig } from 'swr'
import useIdleWhen from '../../hooks/useIdleWhen'
import usePreferences from '../../hooks/usePreferences'
import { shadowsHeld } from './doubleBuffer'
import { useDoubleBuffer, doubleBufferEligible } from './useDoubleBuffer'
import { BoardVisibilityContext, boardHiddenNow } from './boardVisibility'
import { boardLayerProps, useLayerFocusFixup, useLayerRest } from './boardLayer'
import { LayerFrontFocusContext, LayerPaintContext } from './layerPaint'
import { LayerChoicesContext, createWidgetChoices } from './widgetChoices'
import { awaitLayer, LAYER_WAIT_MAX_MS } from './layerAhead'
import dbStyles from './doubleBuffer.module.css'
import styles from './SoloLayers.module.css'

const SLOTS = [0, 1]
// the double buffer's link label (doubleBufferEligible asks for one): a screen's own chart is in no colour group
const GROUP = 'solo'
// the settings both layers' charts read (StockChart's own keyed reader): the flip proof compares the ones a layer drew under
const SETTINGS_KEYS = ['chart_settings']

/** May a chart of `scope` be drawn twice on this device (not on the touch tier, nor with the double buffer's switch off)? */
export const soloLayersHere = (scope, vis = null) => doubleBufferEligible({ scope, color: GROUP, parentVis: vis })

// A hidden layer's SWR readers stay quiet while it is hidden (ChartWidget's LayerSwrConfig, the same rule).
function LayerSwr({ vis, children }) {
  const value = useMemo(() => ({
    isVisible: () => !boardHiddenNow(vis) && (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
  }), [vis])
  return <SWRConfig value={value}>{children}</SWRConfig>
}

/**
 * @param {object} o
 * @param {string|null} o.sym     what the front draws (useSoloSwitch `sym`)
 * @param {object} o.member       the identity it paints under (useSoloSwitch `member`)
 * @param {object} o.scope        the screen's own hidden-layer budget (doubleBuffer.acquireShadow): at most MAX_SHADOWS of its charts have one
 * @param {boolean} [o.build]     build the hidden chart ahead of any name, on a ticker of its own (layerAhead.js)
 * @param {boolean} [o.watch]     tell `settled`, for a host that names its own next ticker once this chart is up
 * @param {object|null} [o.vis]   the host's board handle (boardVisibility): the layers are hidden with it, and its hidden layers are counted on it
 * @param {boolean|null} [o.has]  the host lends its hidden layer to one of its charts at a time: has this one it now (null: first come, first served)
 * @param {object} [o.look]       what the host draws its chart with, a new object when any of it changes: a hidden chart that reported under
 *   another one is not flipped to (left out: the member's chart settings alone)
 * @param {(i: number) => boolean} [o.counts]  does what hidden layer `i` just drew count (a host whose hidden chart follows a change later)?
 * @returns {{ on: boolean, settled: boolean }} and what <SoloLayers> needs. `settled`: this chart has drawn its bars and the browser has been idle since,
 *   or its hidden chart is up: a name given sooner is built in front of the first paint (the double buffer does not hold a name for that).
 */
export function useSoloLayers({ sym: shown, member, scope, build = false, watch = false, vis = null, has = null, look = undefined, counts = null }) {
  const [eligible] = useState(() => soloLayersHere(scope, vis))
  // (read only where the layers are: StockChart's own reader asks the same cached key)
  const { prefs } = usePreferences(eligible, { keys: SETTINGS_KEYS })
  // each layer's chart, read by the double buffer as /charts reads its pane's handle: a ChartPane's own (`pane`), or a StockChart's api (onDateNavApi)
  const apiRef = useRef(SLOTS.map(() => null))
  const elRef = useRef(SLOTS.map(() => null))
  const [paneRefs] = useState(() => SLOTS.map(() => ({ current: null })))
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
    return () => SLOTS.map((i) => paneRefs[i].current || list[i])
  })
  const [layerEls] = useState(() => () => elRef.current)
  // ⛔ NO TIMEFRAME (`tf: null`, the hook's own default): these screens' timeframe is the screen's, never a press on the chart, so the hidden layer
  // never holds this chart's own security at the member's habitual next timeframe (tfHabit: a whole hidden chart nobody can flip to here). Both
  // layers draw the screen's timeframe; a flip still needs the hidden chart's REPORTED timeframe to be the front's (flipDecision 'tf').
  const heldBefore = useRef(0)
  useLayoutEffect(() => { heldBefore.current = shadowsHeld(scope) }, [scope])
  // what the member set on this chart is the screen's, on both layers (./widgetChoices.js)
  const [choices] = useState(() => createWidgetChoices(SLOTS.length))
  const db = useDoubleBuffer({
    eligible, sym: shown, tf: null, settings: look !== undefined ? look : prefs?.chart_settings ?? null,
    scope, member, parentVis: vis, panes, layerEls, choices,
  })
  // did this chart get one of the screen's hidden layers? The double buffer takes it at mount, in an effect between these two, and does not say.
  const [gotLayer, setHasLayer] = useState(false)
  const hasLayer = has === null ? gotLayer : has
  const looks = build || watch
  useLayoutEffect(() => { if (looks) setHasLayer(shadowsHeld(scope) > heldBefore.current) }, [scope, looks])
  useLayerFocusFixup(db.on ? db.front : -1, layerEls, db.focusFront)
  useLayerRest(db.on ? db.front : -1, layerEls)
  const viewChangedRef = useRef(db.viewChanged)
  viewChangedRef.current = db.viewChanged
  const [rangeSinks] = useState(() => SLOTS.map((i) => () => { viewChangedRef.current?.(i) }))

  // ⭐ (review of #6682, findings A3 and R4) THE HIDDEN LAYER'S CHART IS BUILT BEFORE ANYBODY NAMES ONE (layerAhead.js), and never in front of this
  // chart's own first paint: once this chart has REPORTED drawing the security shown (its bars in, chart/layerPaint.js) and the browser has been
  // idle after that. The first ticker named then only redraws it.
  const built = db.on && SLOTS.some((i) => i !== db.front && db.syms[i])
  const now = shown ? String(shown).toUpperCase() : null
  const wants = hasLayer && !!now && !built && looks
  const [drew, setDrew] = useState(null)   // the security this chart last reported drawing, while its hidden one is still to be built
  const seesRef = useRef(null)
  seesRef.current = { front: db.front, reporters: db.reporters, listens: looks && !built, counts }
  const [reporters] = useState(() => SLOTS.map((i) => Object.assign((r) => {
    const s = seesRef.current
    if (s.counts && i !== s.front && !s.counts(i)) return
    s.reporters[i](r)
    if (s.listens && i === s.front && r?.bars?.length) setDrew(String(r.sym || '').toUpperCase())
  }, { viewKept: () => seesRef.current.reporters[i].viewKept?.() })))
  const drawn = wants && drew === now
  const [idleOn, setIdleOn] = useState(null)   // the security it was drawn on when the browser was last idle after its paint
  useIdleWhen(drawn, () => setIdleOn(now))
  const [lateOn, setLateOn] = useState(null)   // the security it has not drawn in all this time (no bars, a failed read): the others wait no longer
  useEffect(() => {
    if (!build || !wants || drawn) return undefined
    const t = setTimeout(() => setLateOn(now), LAYER_WAIT_MAX_MS)
    return () => clearTimeout(t)
  }, [build, wants, drawn, now])
  const waits = build && wants && (drawn || lateOn !== now)
  const [self] = useState(() => ({}))
  const ready = drawn && idleOn === now
  useEffect(() => (waits ? awaitLayer(now, self, ready) : undefined), [waits, now, self, ready])

  // (2026-12-31, SCREENS1231: Review charts drew one chart ahead, the first, and none after it) ...or its hidden chart is up already: a list behind this
  // screen had named the rows around the same ticker, so the hidden chart was built on one of them, before the browser was idle, and `idleOn`, which
  // only a chart without one waits for, never came
  return { on: db.on, settled: idleOn !== null || built, db, choices, reporters, apiSinks, elSinks, paneRefs, rangeSinks }
}

/** The two layers, stacked, filling their host's box. `children(at, i)` draws layer `i`: `at` is { sym, nonce, api, pane, onTimeRangeChange, front }. */
export function SoloLayers({ layers, children }) {
  const { db, choices, reporters, apiSinks, elSinks, paneRefs, rangeSinks } = layers
  return (
    <div className={styles.layers}>
      <div className={dbStyles.slot} data-double-buffer="">
        <LayerFrontFocusContext.Provider value={db.focusFront}>
          {SLOTS.map((i) => (db.syms[i] || i === db.front ? (
            <div key={i} ref={elSinks[i]} {...boardLayerProps(i !== db.front, dbStyles.layer, { keepLayout: true })} data-db-layer={i === db.front ? 'front' : 'shadow'}>
              <BoardVisibilityContext.Provider value={db.handles[i]}>
                <LayerSwr vis={db.handles[i]}>
                  <LayerPaintContext.Provider value={reporters[i]}>
                    <LayerChoicesContext.Provider value={choices.layers[i]}>
                      {children({ sym: db.syms[i], nonce: db.renderNonces?.[i] || 0, api: apiSinks[i], pane: paneRefs[i], onTimeRangeChange: rangeSinks[i], front: i === db.front }, i)}
                    </LayerChoicesContext.Provider>
                  </LayerPaintContext.Provider>
                </LayerSwr>
              </BoardVisibilityContext.Provider>
            </div>
          ) : null))}
        </LayerFrontFocusContext.Provider>
      </div>
    </div>
  )
}
