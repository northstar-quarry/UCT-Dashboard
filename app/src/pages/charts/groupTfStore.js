// app/src/pages/charts/groupTfStore.js
//
// ⭐ THE COLOUR GROUPS' TIMEFRAMES, OUTSIDE THE BOARD'S RENDER (the timeframe press, 2026-12-02).
//
// `groupTfs` (the timeframe each group's chart shows) and `groupTfSets` (every chart's, groupTfRegistry.js) were
// ChartsWorkspaceBoard STATE inside the workspace value. A chart publishes its timeframe from an effect, so a timeframe
// press set board state inside the key's own task: the whole board re-rendered, and with a new workspace value every
// workspace reader with it (cloud rig census 2026-12-02: about 50 ms of an 83 ms key task, in LayoutDock, Options Flow,
// news and notebook modules that show no timeframe).
//
// The board owns this store instead (as it does `groupSymsStore.js` for the symbols) and `useWorkspace()` subscribes a
// reader to it: a component whose render reads `groupTfs` / `groupTfSets` re-renders when they change, nobody else does.
// ⛔ EPHEMERAL, a derived mirror: `opts.tf` on the chart widget stays the one persisted authority.
// ⛔ READERS ARE TOLD AFTER THE PAINT. The mirror exists so lists warm the bars key the chart will read; none of that
// draws the pressed chart, so `get()` answers the new value at once and the subscribers hear of it in the first slot
// after the frame that shows the chart's new timeframe (utils/afterPaint: at once on a hidden page).
import { useCallback, useRef, useSyncExternalStore } from 'react'
import { afterPaint } from '../../utils/afterPaint'

/**
 * ⭐ (2026-12-03, the timeframe press's after-paint task) THE LONGEST A TIMEFRAME READER WAITS FOR ITS TRANSITION. The
 * groups' timeframes reach the components whose render reads them as a TRANSITION (WorkspaceContext.useWorkspace): time-sliced,
 * and a key press pre-empts it. React expires a starved transition only after seconds, and during the session a stream
 * of updates (ticks, every frame) can keep pre-empting one whose render is longer than the gap between them. Past this
 * many ms the reader takes the value as an ordinary (default-lane) update: one render, never a key's task.
 */
export const TF_READER_MAX_LAG_MS = 250

const START_TFS = Object.freeze({ A: 'D', B: 'D', C: 'D', D: 'D' })

export function createGroupTfStore({ defer = afterPaint } = {}) {
  let snap = { tfs: START_TFS, sets: {} }
  const subs = new Set()
  let waiting = false
  const tell = () => { waiting = false; for (const fn of [...subs]) fn() }
  const changed = (next) => { snap = next; if (!waiting) { waiting = true; defer(tell) } }
  return {
    get: () => snap,
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn) } },
    /** The timeframe `color`'s chart shows now (an unchanged value is no write). */
    setTf: (color, tf) => {
      if (!color || !tf || snap.tfs[color] === tf) return
      changed({ ...snap, tfs: { ...snap.tfs, [color]: tf } })
    },
    /** Every chart's timeframe per colour (groupTfRegistry's onChange: called only when it changed). */
    setSets: (sets) => { if (sets !== snap.sets) changed({ ...snap, sets }) },
  }
}

const NO_SUBSCRIPTION = () => () => {}

/**
 * ⭐ (review of #3669, F6) ONE colour's timeframe set, for a component that must not re-render for another colour's. The
 * registry republishes every colour's array on any change, so the answer is held by CONTENT: the same timeframes are the
 * same array, and a chart re-renders only when its own group's set changed. `ws`: the workspace value (useWorkspace()).
 * On a host with no store the plain `groupTfSets` is read as it is. ⛔ Never destructure `groupTfSets` off the board's
 * workspace value in a render: that subscribes the component to EVERY timeframe change (WorkspaceContext's reader).
 */
export function useGroupTfSet(ws, color) {
  const store = ws?.groupTfStore || null
  const held = useRef(null)
  const snap = () => {
    const next = (store && color && store.get().sets?.[color]) || null
    const prev = held.current
    if (prev && next && prev.length === next.length && prev.every((t, i) => t === next[i])) return prev
    held.current = next
    return next
  }
  const mine = useSyncExternalStore(store ? store.subscribe : NO_SUBSCRIPTION, snap)
  return store ? mine : ((color && ws?.groupTfSets?.[color]) || null)
}

/**
 * ⭐ (2026-12-03, the tf press's after-paint work) ONE colour's timeframe set as a GETTER, for code that reads it when it
 * runs (a warm), never in a render: no subscription, so the set changing re-renders nothing. `useGroupTfSet` re-rendered
 * every chart of the colour after each press (the pressed one a second time) for a value no chart draws. The getter is
 * stable for a store and colour, so a memoized child handed it keeps its props. On a host with no store it reads the
 * host's latest `groupTfSets` (held in a ref, never read in the render here).
 */
export function useGroupTfSetGetter(ws, color) {
  const store = ws?.groupTfStore || null
  const wsRef = useRef(ws)
  wsRef.current = ws
  return useCallback(() => {
    if (!color) return null
    if (store) return store.get().sets?.[color] || null
    return wsRef.current?.groupTfSets?.[color] || null
  }, [store, color])
}
