// app/src/components/chart/priceScaleWatch.js
//
// ⭐⭐ (2026-12-12, lane V) A DRAWING STANDS AT ITS PRICE WHATEVER MOVED THE PRICE SCALE.
// ⚰️ Labels, lines and boxes were painted again when the TIME range moved and never when only the PRICE scale did. After a
// load, an axis drag, an axis reset, a log switch or a new high they stood 8 to 40 px from their prices until the next pan.
// The chart has no "price scale changed" event, so this looks whenever the chart itself paints the series' pane (a
// primitive that draws nothing): nothing can move the scale on screen without that paint, and it costs two reads. The
// call is a microtask: after the chart has painted every pane and before the browser shows it, so the drawing is never a
// frame behind.
// It is the chart's, not the engine's: pattern drawings and Chart IQ marks ask it too, and it draws nothing itself.

const priceKey = (s) => { try { return `${s.coordinateToPrice(0)}|${s.coordinateToPrice(200)}` } catch { return 'gone' } }
const timeKey = (chart) => { try { const r = chart.timeScale().getVisibleLogicalRange(); return r ? `${r.from}|${r.to}` : '' } catch { return '' } }

/** Calls `onMoved` when the price scale of a followed series is no longer the one last painted with.
 *  With `chart`, the time range counts too. ⚰️ A pan that left the price scale alone was painted a frame late: the range
 *  event asks for the NEXT frame, so a label trailed its candle by one step for as long as the member dragged. */
export function createScaleWatch(onMoved, chart = null) {
  const keyOf = (s) => (chart ? `${priceKey(s)}|${timeKey(chart)}` : priceKey(s))
  let at = []
  let owed = false
  const tell = () => {
    if (owed) return
    owed = true
    queueMicrotask(() => { owed = false; if (at.length) onMoved() })
  }
  const drop = (f) => { try { f.series.detachPrimitive(f.primitive) } catch { /* the series is gone, and the primitive with it */ } }
  const watch = (series) => {
    const mine = { series, key: keyOf(series) }
    const look = () => {
      const key = keyOf(series)
      if (key === mine.key) return
      mine.key = key
      tell()
    }
    const views = [{ zOrder: () => 'bottom', renderer: () => ({ draw: look }) }]
    mine.primitive = { paneViews: () => views }
    try { series.attachPrimitive(mine.primitive); return mine } catch { return null }
  }
  return {
    /** The series the drawings were just placed by: their scales as of now are what later paints are compared with. */
    follow(...want) {
      for (const f of at) if (!want.includes(f.series)) drop(f)
      at = want.map((series) => {
        const had = at.find((f) => f.series === series)
        if (had) had.key = keyOf(series)
        return had || watch(series)
      }).filter(Boolean)
    },
    stop() { at.forEach(drop); at = [] },
  }
}
