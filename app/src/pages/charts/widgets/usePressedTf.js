// app/src/pages/charts/widgets/usePressedTf.js
//
// ⭐ A TIMEFRAME PRESS RE-RENDERS ITS OWN CHART, NOT THE BOARD (2026-12-02).
//
// A chart's timeframe is `opts.tf` in the board's layout (an extra chart tab: that tab's `tf`): the one persisted
// authority, restored by a reload, an undo, a version, a board switch and a popped-out window. A press wrote it at once,
// and a layout write is board state: the whole board re-rendered inside the key's task, every widget host under it with
// it (cloud rig census 2026-12-02: about 50 ms of an 83 ms key task).
//
// Here the press is this chart's own state first: the chart (and its timeframe buttons) re-render alone, and the layout
// write follows in the first slot after the frame that shows the new timeframe. ⛔ THE WRITE IS THE BOARD'S
// (tfPressQueue.js, the workspace's `pressChartTf`), never this hook's: the board patches `tf` alone into the layout as
// it then stands, only if the layout still holds the timeframe the press was made from, and it flushes the queue before
// it swaps the layout and when the page is hidden. Nothing is stored twice:
//   * the pressed timeframe is shown only while the layout still holds the timeframe the press was made FROM (`base`).
//     The moment the layout says anything else (the write landed, an undo, a version, "apply to every chart") the
//     layout's value is shown and the press is forgotten;
//   * if a write of this widget's options made from before the press lands on top of the press's, the layout is back at
//     `base` with the press still shown: the press is handed to the board again.
// A host with no such queue (the notebook's frozen charts, the breadth drill, a hidden board slot) writes at once
// through `onOptsChange`, as every press did before.
import { useCallback, useEffect, useState } from 'react'
import { patchChartTab } from '../chartTabs'
import { storedTfOf } from '../tfPressQueue'

/**
 * @param {{opts: object, tfKey: string|null, chartId: string|null, onOptsChange: Function, pressChartTf: Function|null}} args
 *   `tfKey`: 'main', the active extra chart tab's id, or null (no surface to write to)
 *   `pressChartTf(chartId, key, base, tf)`: the board's queue; answers false when it does not take the press, 'merged'
 *   when an earlier press of this chart was still waiting in it
 * @returns {{tf: string, setTf: (next: string) => boolean}} `setTf` answers whether the timeframe changed
 */
export function usePressedTf({ opts, tfKey, chartId = null, onOptsChange, pressChartTf = null }) {
  const [pressed, setPressed] = useState(null)   // { key, base, via, tf }
  const stored = (tfKey != null && storedTfOf(opts, tfKey)) || 'D'
  // the layout moved off the timeframe the press was made from: the layout is the answer (a render-phase reset)
  // ...unless it moved to the timeframe this chart's OWN earlier press asked for (`via`: a second press made while the
  // first one's write was still on its way, review of #3669 N3): the later press now stands on that one
  if (pressed) {
    const now = storedTfOf(opts, pressed.key)
    if (now !== pressed.base) {
      setPressed(pressed.via != null && now === pressed.via ? { key: pressed.key, base: now, via: null, tf: pressed.tf } : null)
    }
  }
  const live = pressed && pressed.key === tfKey && pressed.base === stored ? pressed : null
  const tf = live ? live.tf : stored

  const setTf = useCallback((next) => {
    // (a host that takes no option writes never changed timeframe from a press: still so)
    if (!next || next === tf || tfKey == null || typeof onOptsChange !== 'function') return false
    // ⛔ (N3) the base handed to the board is the timeframe SHOWN, not the stored one this render closed over: with an
    // earlier press still waiting the board keeps that press's base, and with its write already applied (and not yet
    // rendered here) the layout holds the timeframe shown. The stored one would make the board drop this press.
    const took = chartId != null && typeof pressChartTf === 'function' ? pressChartTf(chartId, tfKey, tf, next) : false
    if (took !== false) {
      // ⛔ (third review, R2) `via` only when the earlier press has LEFT the board's queue (its write is on its way to
      // this chart's render). While it still waits ('merged') the two presses are one write from the stored timeframe,
      // and remembering the first would let this chart later take another writer's move to that timeframe for its own.
      const via = live && took !== 'merged' ? live.tf : null
      setPressed(via == null && next === stored ? null : { key: tfKey, base: stored, via, tf: next })
      return true
    }
    onOptsChange(tfKey === 'main' ? { ...(opts || {}), tf: next } : patchChartTab(opts, tfKey, { tf: next }))
    return true
  }, [tf, live, tfKey, stored, chartId, pressChartTf, onOptsChange, opts])

  // a write of this widget's options landed while the press still shows (the layout is at `base`): the board is told
  // again (the same press twice is one entry in its queue)
  useEffect(() => {
    if (pressed && pressed.tf !== pressed.base && chartId != null && typeof pressChartTf === 'function' && storedTfOf(opts, pressed.key) === pressed.base) {
      pressChartTf(chartId, pressed.key, pressed.base, pressed.tf)
    }
  }, [opts])   // eslint-disable-line react-hooks/exhaustive-deps

  return { tf, setTf }
}
