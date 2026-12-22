// ⭐ (2026-12-22, one pass per press) THE APP'S SIDE OF THE RENDER-CAUSE PROBE: three call sites, nothing else.
//
// A chart switch must render the chart body once. To hold that, a run has to be able to COUNT how often ChartWidget,
// ChartPane and StockChartBody are invoked on a press, including a render React later bails out of (which no commit
// shows). Each of the three calls `noteRender(name, key)` first thing.
//
// ⛔ INERT UNLESS THE RIG ARMED THE PAGE BEFORE THE BUNDLE RAN. `window.__uctRenderCause` is read ONCE, when this
// module evaluates. The rig's init script (app/scripts/render-cause-probe.mjs, never bundled) sets it before any module of the
// app; nothing in the app ever sets it. Unarmed, a call is one comparison with `null`: no allocation, no lookup, no
// record. A flag set later (a console, an extension) arms nothing.
const SINK = (() => {
  try {
    const rc = typeof window !== 'undefined' ? window.__uctRenderCause : null
    return rc && typeof rc.render === 'function' ? rc : null
  } catch { return null }
})()

/** One invocation of a watched component. `key` = what it is showing (its symbol). */
export function noteRender(name, key) {
  if (SINK !== null) SINK.render(name, key)
}

/** Was the page armed when the app booted? (tests, the rig's read-back) */
export const renderCauseArmed = () => SINK !== null
