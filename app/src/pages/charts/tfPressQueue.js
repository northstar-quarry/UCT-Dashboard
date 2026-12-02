// app/src/pages/charts/tfPressQueue.js
//
// ⭐ THE BOARD'S QUEUE OF TIMEFRAME PRESSES WHOSE LAYOUT WRITE IS STILL TO COME (2026-12-02, review of #3669).
//
// A chart's timeframe is `opts.tf` in the board's layout (an extra chart tab: that tab's `tf`): the one persisted
// authority. A press shows on its own chart at once (widgets/usePressedTf.js) and its layout write follows in the first
// slot after the frame that shows it, so the board does not re-render inside the key's task.
//
// The write is the BOARD's, not the chart's, because only the board can keep it honest:
//   * it is a PATCH OF `tf` ALONE against the layout as it stands when it is applied (`applyTfPresses`), found by the
//     chart's id. Nothing else of the widget is restated, so an options / colour / tab change made in the same frame is
//     never written over;
//   * it applies only while the layout still holds the timeframe the press was made FROM (`base`). Anything that moved
//     the timeframe meanwhile (period sort's "apply to every chart", a version, an adopted save, an agent's commit) wins
//     and the press is forgotten;
//   * the board flushes the queue, synchronously, BEFORE it swaps the layout (a board switch, a version, an apply) and
//     when the page is hidden or closed, so a press is never written into another layout's widget of the same id and
//     never lost to a switch or a reload.
import { patchChartTab, sanitizeChartTabs } from './chartTabs'

/** The stored timeframe of `key` ('main' or an extra chart tab's id) in a chart's options. */
export function storedTfOf(opts, key) {
  if (key === 'main') return opts?.tf || 'D'
  const tab = sanitizeChartTabs(opts).tabs.find((t) => t?.id === key)
  return tab ? (tab.tf || 'D') : null
}

function patchOpts(opts, key, base, tf) {
  if (storedTfOf(opts, key) !== base) return opts   // the layout moved off the press's timeframe (or the tab is gone)
  return key === 'main' ? { ...(opts || {}), tf } : patchChartTab(opts, key, { tf })
}

/**
 * `layout` with every press applied that still stands. `presses`: [{ chartId, key, base, tf }], `chartId` as WidgetHost
 * names a chart (`<widget id>`, or `<widget id>:<widget tab id>` for a chart in a widget tab). Returns `layout` ITSELF
 * when nothing changes. Pure.
 */
export function applyTfPresses(layout, presses) {
  if (!layout || !Array.isArray(layout.widgets) || !presses?.length) return layout
  let widgets = layout.widgets
  for (const p of presses) {
    if (!p || p.chartId == null || !p.tf || p.tf === p.base) continue
    const id = String(p.chartId)
    widgets = widgets.map((w) => {
      const wid = String(w?.id)
      if (wid === id) {
        if (w.type !== 'chart') return w
        const opts = patchOpts(w.opts, p.key, p.base, p.tf)
        return opts === w.opts ? w : { ...w, opts }
      }
      if (!id.startsWith(`${wid}:`) || !Array.isArray(w.wtabs)) return w
      let hit = false
      const wtabs = w.wtabs.map((t) => {
        if (`${wid}:${t?.id}` !== id || t?.type !== 'chart') return t
        const opts = patchOpts(t.opts, p.key, p.base, p.tf)
        if (opts === t.opts) return t
        hit = true
        return { ...t, opts }
      })
      return hit ? { ...w, wtabs } : w
    })
  }
  return widgets === layout.widgets || widgets.every((w, i) => w === layout.widgets[i]) ? layout : { ...layout, widgets }
}

/**
 * The queue. `defer(fn)` runs `fn` after the next paint and returns its cancel (utils/afterPaint); `write(presses,
 * { now })` is the board's: it applies them to its layout (`now`: synchronously, the layout is about to be swapped, saved
 * or left, and the CALLER owns the save: `write` answers whether the layout changed and `flush` hands that back).
 */
export function createTfPressQueue({ defer, write }) {
  let waiting = new Map()   // `${chartId}\u0000${key}` -> press (the FIRST base of a run of presses, the LAST tf)
  let cancel = null
  let scheduled = false
  const flush = ({ now = false } = {}) => {
    scheduled = false
    if (cancel) { try { cancel() } catch { /* already ran */ } cancel = null }
    if (!waiting.size) return false
    const presses = [...waiting.values()]
    waiting = new Map()
    return write(presses, { now }) === true
  }
  return {
    /**
     * A chart was pressed from `base` to `tf`. Answers false (not taken), 'merged' (an earlier press of this chart was
     * still waiting: it keeps that press's base, so the two are one write) or true.
     */
    press(chartId, key, base, tf) {
      if (chartId == null || !key || !tf) return false
      const k = `${chartId}\u0000${key}`
      const had = waiting.get(k)
      waiting.set(k, { chartId, key, base: had ? had.base : base, tf })
      if (!scheduled) {
        scheduled = true
        // (a hidden page runs `defer`'s callback at once, inside this call: `scheduled` is then already false)
        const stop = defer(() => { cancel = null; flush() })
        if (scheduled) cancel = stop
      }
      return had ? 'merged' : true
    },
    flush,
    pending: () => waiting.size,
  }
}
