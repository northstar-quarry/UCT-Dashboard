// (2026-12-12, lane V) What a table could hide in one pane, for `objectTableCorner.js`: each bar in view of the series drawn
// there, as the pixels it covers. Read from the series themselves, so it is whatever is on screen.

/** @param series  the chart's series in that pane
 *  @param timeScale  the chart's time scale
 *  @param paneTop  the pane's top in the container: a series places a price from its own pane's top */
export function tableMarksOf(series, timeScale, paneTop = 0) {
  const range = timeScale && timeScale.getVisibleRange ? timeScale.getVisibleRange() : null
  if (!range) return []
  const at = new Map()
  for (const s of series) {
    const data = s && s.data ? s.data() : []
    for (let i = data.length - 1; i >= 0; i -= 1) {
      const d = data[i]
      if (before(d.time, range.from)) break
      if (before(range.to, d.time)) continue
      const hi = s.priceToCoordinate(d.high !== undefined ? d.high : d.value)
      const lo = s.priceToCoordinate(d.low !== undefined ? d.low : d.value)
      // ⚰️ (2026-12-30) `Number.isFinite`, not `!== null`: a blank point is placed at NaN, and one line's blank made the whole bar
      // NaN, which hides nothing: a table stood on the newest values of three lines because a fourth had none there
      if (!Number.isFinite(hi) || !Number.isFinite(lo)) continue
      const x = timeScale.timeToCoordinate(d.time)
      if (x === null) continue
      const was = at.get(x)
      const top = paneTop + Math.min(hi, lo); const bottom = paneTop + Math.max(hi, lo)
      // each line's own piece is kept: the room between two lines far apart is room
      at.set(x, was ? { x, top: Math.min(was.top, top), bottom: Math.max(was.bottom, bottom), spans: [...(was.spans || [{ top: was.top, bottom: was.bottom }]), { top, bottom }] }
        : { x, top, bottom })
    }
  }
  return [...at.values()].sort((a, b) => a.x - b.x)
}

const num = (t) => (typeof t === 'number' ? t : typeof t === 'string' ? Date.parse(`${t}T00:00:00Z`) / 1000
  : t && t.year ? Date.UTC(t.year, t.month - 1, t.day) / 1000 : NaN)
const before = (a, b) => num(a) < num(b)
