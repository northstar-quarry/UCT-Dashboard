// app/src/components/chart/soloPrime.js: tell the page's ungrouped charts (chart/useSoloSwitch) which symbol a member is
// about to pick (a row under the pointer, a security named on the Terminal's command line), so each reads its own copy of
// it from the device before the pick. No network: each chart's `fn` is the device read. A leaf, no imports, so a list row
// can call it without pulling a chart in. Nothing registered: nothing happens.
const _charts = new Set()

/** Register one chart's `fn(sym)`; returns the unregister. */
export function registerSoloPrime(fn) {
  _charts.add(fn)
  return () => { _charts.delete(fn) }
}

/** The member is about to pick `sym`. Never throws. */
export function primeSoloCharts(sym) {
  const s = String(sym || '').trim().toUpperCase()
  if (!s) return
  for (const fn of _charts) { try { fn(s) } catch { /* a warm never costs the pick */ } }
}

// ⭐ (2026-12-13) THE SECURITY THE MEMBER IS TYPING ON THE TERMINAL'S COMMAND LINE: its charts' typed lane
// (chart/soloTyped.js: the typed prepare and the double buffer's hidden layer, as /charts runs them for its search). The
// lane registers itself here, so the command line imports no chart. `null`: the text names no security now.
const _typedLanes = new Set()

/** Register a typed lane `fn(sym | null)`; returns the unregister. */
export function registerSoloTypedLane(fn) {
  _typedLanes.add(fn)
  return () => { _typedLanes.delete(fn) }
}

/** The command line's text now names `sym` (or none: null). Never throws. */
export function typedSoloCharts(sym) {
  const s = String(sym || '').trim().toUpperCase() || null
  for (const fn of _typedLanes) { try { fn(s) } catch { /* a warm never costs the line */ } }
}

// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") A LIST'S ROWS AND THE CHART THEY LOAD. A click on a ticker in a
// Terminal list sends it to the list's group, and the group's charts switch to it. A chart's hidden layer can be on that ticker
// already only if somebody named it, so each chart hands its row path here (chart/useRowPress, the watchlist's own) and a list's
// pointer reaches it through `soloRowPath` (components/terminal/useLoadingRows): the list pulls in no chart, and with none on the
// board nothing happens.
// A lane: { asked(): the security its chart was asked for, tf(): its timeframe, path }.
const _rowLanes = new Set()

/** Register a chart's rows lane; returns the unregister. */
export function registerSoloRows(lane) {
  _rowLanes.add(lane)
  return () => { _rowLanes.delete(lane) }
}

const _following = (sym) => (sym ? [..._rowLanes].filter((l) => l.asked() === sym) : [])

/** The timeframes of the charts on `sym` (each needs a row's bars before it can hold the row). */
export function soloRowTfs(sym) { return [...new Set(_following(sym).map((l) => l.tf()))] }

/**
 * A row path (useListPointer's) for the lists of one group: `linked()` is the security the group shows now, so the charts on it are the
 * ones a click would switch. One of them speaks for all (a name is for every chart on that security). A finger does what it did: the
 * device's read of the ticker (primeSoloCharts), nothing more.
 */
export function soloRowPath(linked) {
  const tell = (what) => (sym, x, y) => { _following(linked())[0]?.path[what](sym, x, y) }
  return Object.freeze({
    onRowIntent: () => {}, warmRow: tell('warmRow'), onRowPress: tell('onRowPress'),
    onRowHoverRest: tell('onRowHoverRest'), onRowHoverMove: tell('onRowHoverMove'),
  })
}

/** A row was clicked: the first thing its click does (useRowPress clickCame). */
export function soloRowClicked() { for (const l of _rowLanes) l.path.clickCame() }
