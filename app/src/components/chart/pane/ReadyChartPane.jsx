// app/src/components/chart/pane/ReadyChartPane.jsx
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") ChartPane, FOR A HOST THAT BUILDS ITS CHART AT A CLICK (a dark pool row, a
// ticker's popup). The chart's code is a chunk of its own, 2.3 MB compressed with what it brings, so the host's page never waits for it.
//
// ⛔ A CHART WHOSE CODE IS HERE IS DRAWN BY THE CLICK ITSELF. React's `lazy` cannot do that: the first time it is drawn it suspends, code here or
// not, the stand-in is committed, and React then keeps whatever replaces a stand-in off the screen until 300 ms after it. So the first ticker popup
// of every page load took 300 ms more than the next one, on a page that had long had the code (MLTX, live site: the click's work 34 ms, the
// chart built by React's timer at 313, shown at 383; three of three first popups, SCREENS1228 / SCREENS1228B). Here the code is remembered when
// it lands: a chart opened after that is an ordinary child, and one opened before it takes its stand-in's place the moment it lands.
//
// ⛔ A CODE THAT CANNOT BE FETCHED NEVER RELOADS THE PAGE. The host says what is shown instead (`failed`), and asking again is a press.
import { useEffect, useState } from 'react'
import { lazyDeferrable } from '../../../utils/lazyWithRetry'
import { fetchOnly } from '../../../lib/fetchOnly'

let here = null   // ChartPane, once its code has landed
let asking = null
/** The chart's code, asked for once however many want it. A failed load may be asked for again. */
export const loadChartPane = () => (asking ??= import('./ChartPane')
  .then((m) => { here = m.default; return m }, (e) => { asking = null; throw e }))
export const chartPaneHere = () => !!here

const idleMoment = () => new Promise((go) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => go()); else setTimeout(go, 2500) })
/** The code for a click that has not come yet: its files fetched, then, in a moment when the browser is idle, RUN. (Run where the last file
 *  happened to arrive, that one task, 40 to 60 ms, 127 to 259 on a slow PC, lands on whatever the member is doing by then.) */
export async function prepareChartPane() {
  if (here) return
  await fetchOnly(() => import('./chartPaneFiles'))
  await idleMoment()
  await loadChartPane()
}

const PlainChartPane = lazyDeferrable(loadChartPane)
/**
 * ChartPane's own props, and:
 *   standIn   what is shown while its code is on its way
 *   failed    (again, tries) => what is shown when its code cannot be fetched; `again` asks once more, `tries` counts the loads that failed here. None: the
 *             nearest error boundary's. ⛔ Chromium remembers a failed `import()` and refuses the same address without a request (measured:
 *             pages/journal-2-0/lib/lazyChunk.js), and a new address is no way round it here: the built file does not export `default`, its loader maps it.
 *             So from the second failure on, only loading the page again is sure to help: say that
 *   plain     React's own `lazy`, as it was (a host whose switch is off): give it a <Suspense>
 */
export default function ReadyChartPane({ plain = false, standIn = null, failed = null, ...props }) {
  const [Pane, setPane] = useState(() => (plain ? PlainChartPane : here))
  const [lost, setLost] = useState(false)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (Pane || lost) return undefined
    let gone = false
    loadChartPane().then(() => { if (!gone) setPane(() => here) }, () => { if (!gone) { if (failed) { setLost(true); setTries((n) => n + 1) } else setPane(() => PlainChartPane) } })
    return () => { gone = true }
  }, [Pane, lost])   // eslint-disable-line react-hooks/exhaustive-deps -- `failed` is read when the load fails, never a reason to load
  if (Pane) return <Pane {...props} />
  return lost ? failed(() => setLost(false), tries) : standIn
}
