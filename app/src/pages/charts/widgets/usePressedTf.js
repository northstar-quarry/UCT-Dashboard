// app/src/pages/charts/widgets/usePressedTf.js
//
// ⭐ A TIMEFRAME PRESS RE-RENDERS ITS OWN CHART, NOT THE BOARD (2026-12-02).
//
// A chart's timeframe is `opts.tf` in the board's layout (an extra chart tab: that tab's `tf`): the one persisted
// authority, restored by a reload, an undo, a version, a board switch and a popped-out window. A press wrote it at once,
// and a layout write is board state: the whole board re-rendered inside the key's task, every widget host under it with
// it (cloud rig census 2026-12-02: about 50 ms of an 83 ms key task).
//
// Here the press is this chart's own state first: the chart (and its timeframe buttons) re-render alone, and the SAME
// layout write follows in the first slot after the frame that shows the new timeframe (utils/afterPaint). Nothing is
// stored twice:
//   * the pressed timeframe is shown only while the layout still holds the timeframe the press was made FROM (`base`).
//     The moment the layout says anything else (the write landed, an undo, a version, "apply to every chart") the
//     layout's value is shown and the press is forgotten;
//   * if another write of this widget's options lands on top of the press's (it spread options from before the press),
//     the layout is back at `base` with the press still shown: the write is made again;
//   * a page being hidden or closed writes at once (the board's own save flush then carries it);
//   * a chart that unmounts inside that one frame DROPS the write: its board is going away, and a late write by widget
//     id could land on another layout's widget of the same id. The layout then keeps the timeframe it had.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { afterPaint } from '../../../utils/afterPaint'
import { patchChartTab } from '../chartTabs'

/** The stored timeframe of `key` ('main' or an extra tab's id) in a chart widget's options. */
export function storedTfOf(opts, extraTabs, key) {
  if (key === 'main') return opts?.tf || 'D'
  const tab = (extraTabs || []).find((t) => t?.id === key)
  return tab?.tf || 'D'
}

/**
 * @param {{opts: object, extraTabs: Array, tfKey: string|null, onOptsChange: Function, defer?: Function}} args
 *   `tfKey`: 'main', the active extra tab's id, or null (no surface to write to)
 * @returns {{tf: string, setTf: (next: string) => boolean}} `setTf` answers whether the timeframe changed
 */
export function usePressedTf({ opts, extraTabs, tfKey, onOptsChange, defer = afterPaint }) {
  const [pressed, setPressed] = useState(null)   // { key, base, tf }
  const stored = storedTfOf(opts, extraTabs, tfKey)
  // the layout moved off the timeframe the press was made from: the layout is the answer (a render-phase reset)
  if (pressed && storedTfOf(opts, extraTabs, pressed.key) !== pressed.base) setPressed(null)
  const live = pressed && pressed.key === tfKey && pressed.base === stored ? pressed : null
  const tf = live ? live.tf : stored

  const latest = useRef({ opts, extraTabs, onOptsChange })
  useLayoutEffect(() => { latest.current = { opts, extraTabs, onOptsChange } })
  // the presses whose layout write is still to come, one write for all of them: { byKey: Map(key -> tf), cancel }
  const waitingRef = useRef(null)
  const flush = useCallback(() => {
    const p = waitingRef.current
    if (!p) return
    waitingRef.current = null
    p.cancel?.()
    const { opts: o, extraTabs: tabs, onOptsChange: emit } = latest.current
    let next = o
    for (const [key, to] of p.byKey) {
      if (storedTfOf(o, tabs, key) === to) continue
      if (key === 'main') next = { ...(next || {}), tf: to }
      else if ((tabs || []).some((t) => t?.id === key)) next = patchChartTab(next, key, { tf: to })
    }
    if (next !== o) emit?.(next)
  }, [])
  const schedule = useCallback((key, to) => {
    let p = waitingRef.current
    if (!p) {
      p = waitingRef.current = { byKey: new Map(), cancel: null }
      const mine = p
      mine.cancel = defer(() => { if (waitingRef.current === mine) flush() })
    }
    p.byKey.set(key, to)
  }, [defer, flush])

  const setTf = useCallback((next) => {
    // (a host that takes no option writes never changed timeframe from a press: still so)
    if (!next || next === tf || tfKey == null || typeof latest.current.onOptsChange !== 'function') return false
    setPressed({ key: tfKey, base: stored, tf: next })
    schedule(tfKey, next)   // (pressed back to the stored timeframe: the write finds nothing to change)
    return true
  }, [tf, tfKey, stored, schedule])

  // another write of this widget's options landed over the press's (the layout is at `base` again): written again
  useEffect(() => {
    if (pressed && !waitingRef.current && storedTfOf(opts, extraTabs, pressed.key) === pressed.base) schedule(pressed.key, pressed.tf)
  }, [opts])   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onHide = () => { if (typeof document === 'undefined' || document.visibilityState === 'hidden') flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHide)
      const p = waitingRef.current
      if (p) { waitingRef.current = null; p.cancel?.() }
    }
  }, [flush])

  return { tf, setTf }
}
