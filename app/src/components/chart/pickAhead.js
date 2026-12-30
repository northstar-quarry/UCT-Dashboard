// app/src/components/chart/pickAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") A CHART HEARS OF A PICK BEFORE ITS PAGE DOES. A research page's ticker is its
// address: Enter changed the address, the whole page rendered again on the new ticker, and the chart learned of it at the end of that. The key's own
// work was 1 to 15 ms and the chart was drawn at 74 to 103 (273 to 464 on a slow PC; SCREENS1228 / SCREENS1228B). So the chart is told in the key's
// own task, and the page follows once the frame that shows it is out, as the Charts page writes a swapped group (pages/charts/groupSymsStore.js
// createAheadWrites).
//
// ⛔ THE LAST MOVE WINS. A second pick drops the first one's address change. So does the page moving by itself meanwhile (Back, a link), and the page
// going away: `arrived()`, called for both.
// For that moment the page still names the old ticker, so the chart must carry its own name.
import { useSyncExternalStore } from 'react'

/** The longest the page waits for its frame (a hidden window runs none). */
export const PICK_BACKSTOP_MS = 250

export function createPickAhead() {
  const subs = new Set()
  let at = null
  let frame = null, task = null, stop = null
  const tell = () => { for (const fn of [...subs]) fn() }
  const cancel = () => {
    if (frame != null) cancelAnimationFrame(frame)
    clearTimeout(task); clearTimeout(stop)
    frame = task = stop = null
  }
  return {
    /** The ticker picked and not yet the page's (null: the page's own is the one to show). */
    get: () => at,
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn) } },
    /** Is there a chart to tell? None: the page changes its address at once. */
    heard: () => subs.size > 0,
    /** Tell the chart now; `send` (the page's own change) runs after the frame that shows it. */
    pick(sym, send) {
      cancel()
      at = sym
      tell()
      const go = () => { cancel(); send() }
      frame = requestAnimationFrame(() => { frame = null; task = setTimeout(go, 0) })
      stop = setTimeout(go, PICK_BACKSTOP_MS)
    },
    /** The page is on its own ticker again, or gone. */
    arrived() {
      cancel()
      if (at === null) return
      at = null
      tell()
    },
  }
}

/** What a chart shows: the ticker picked ahead of the page, else the page's `sym`. */
export function usePickAhead(pick, sym) {
  return useSyncExternalStore(pick.subscribe, pick.get) ?? sym
}
