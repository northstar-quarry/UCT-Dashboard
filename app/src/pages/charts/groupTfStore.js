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
import { afterPaint } from '../../utils/afterPaint'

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
