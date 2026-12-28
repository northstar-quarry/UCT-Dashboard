// app/src/pages/charts/listSymTracker.js
//
// A LIST WIDGET'S LINKED SYMBOL, OUTSIDE ITS HOST'S RENDER: the tracker useListLinkedSym (WorkspaceContext.jsx) reads, and the
// store form of it a list host hands its Watchlists (useListSymStore / useListSymContext). Kept apart from WorkspaceContext so
// a test that mocks that module still renders a host on its plain path.
import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterPaint } from '../../utils/afterPaint'
import { onPress } from '../../lib/pressClock'
import { createSymStore } from './symStore'

/** (useListLinkedSym's tracker) see WorkspaceContext.jsx useListLinkedSym for the rule. */
export function makeListSymTracker(store, color) {
  const cur = () => store.get()?.[color] ?? null
  let shown = cur()
  let own
  let pending = null
  let offKey = null
  const drop = () => { if (pending) { pending(); pending = null } if (offKey) { offKey(); offKey = null } }
  const take = (cb) => {
    if (pending || offKey) return
    let done = false
    const now = () => { if (done) return; done = true; drop(); shown = cur(); cb() }
    const p = afterPaint(now)   // (a hidden document draws no frame: afterPaint runs it at once)
    if (done) return
    pending = p
    offKey = onPress(() => { flushSync(now) })   // (any press: a key, a pointer press, the wheel)
  }
  return {
    store,
    color,
    own: (s) => { own = s },
    // the store's value once it is this list's own publish (or once the paint after another's has passed), else the last
    getSnapshot: () => { const v = cur(); if (v !== shown && v === own) shown = v; return shown },
    subscribe: (cb) => {
      const off = store.subscribe(() => {
        const v = cur()
        if (v === shown) return
        if (v === own) { cb(); return }
        take(cb)
      })
      // a change made while nothing was subscribed (a re-subscribe dropped the pending one) is taken after the paint too
      if (cur() !== shown && cur() !== own) take(cb)
      return () => { off(); drop() }
    },
  }
}

/**
 * ⭐ (2026-12-26, the input task) A LIST HOST THAT NEVER RENDERS FOR A SWITCH: the scanner family (ScannerResults,
 * ScreenScanResults, HistoryScanResults, PeriodSortResults, EtfHoldingsResults). Each read `groupSyms` off useWorkspace() in
 * its render and handed its Watchlists a NEW ChartsSymContext value per switch, so every switch of ANY colour group rendered
 * each such widget and its whole 5,000-line Watchlists body inside the press's input task, in front of the charts' paint
 * (the board's useWorkspace readers are told synchronously). WatchlistWidget had left that path on 2026-12-18 (`symStore`);
 * these hosts now take the same one: `{ symStore, setSym }`, where `symStore` (pages/charts/symStore.js) holds the colour's
 * symbol on useListLinkedSym's terms (makeListSymTracker): the list's OWN publish (a row click, an arrow) at once, any other
 * switch after the frame that shows the charts (a press before that frame takes it first). The host's render reads neither,
 * so the context value it builds is the same object across a switch; Watchlists follows the store (its rows, its selection
 * effects), as on WatchlistWidget. `setSym` is stable and does nothing without a colour.
 * `ws`: the host's useWorkspace() value. Only its `groupSymsStore` is read on a store host (never `groupSyms`, whose read in
 * a render subscribes the reader to every switch: WorkspaceContext makeSymsReadTracker).
 * A host with no store (a plain `groupSyms`: the Notebook's frozen capture, a test host) answers `symStore: null` and `sym`,
 * the plain value of this render, exactly as before.
 */
export function useListSymStore(ws, color, setGroupSym) {
  const store = ws?.groupSymsStore || null
  const tracker = useMemo(() => (store && color ? makeListSymTracker(store, color) : null), [store, color])
  const [symStore] = useState(() => createSymStore(tracker ? tracker.getSnapshot() : null))
  useLayoutEffect(() => {
    if (!tracker) return undefined
    const take = () => symStore.set(tracker.getSnapshot())
    take()
    return tracker.subscribe(take)
  }, [tracker, symStore])
  // (`opts`: what the caller says of the write, handed on as it is: `{ byPress }` from the list's press handlers,
  // pages/charts/freshenPress.js)
  const setSym = useCallback((s, opts) => { if (!color) return; if (tracker) tracker.own(s); setGroupSym?.(color, s, opts) }, [color, tracker, setGroupSym])
  if (!store) return { symStore: null, sym: color ? (ws?.groupSyms?.[color] ?? null) : null, setSym }
  return { symStore, sym: null, setSym }
}

/** The ChartsSymContext value of such a host (useListSymStore), `tf` the colour's timeframe (read by the host from
 *  `ws.groupTfs`, whose readers hear of a change after the paint: groupTfStore.js). The same object across a
 *  switch on a store host; on a plain host a new one when the plain symbol changes, as before. */
export function useListSymContext(ws, color, setGroupSym, tf) {
  const { symStore, sym, setSym } = useListSymStore(ws, color, setGroupSym)
  return useMemo(() => (symStore
    ? { get sym() { return symStore.get() }, symStore, setSym, tf }
    : { sym, setSym, tf }), [symStore, sym, setSym, tf])
}
