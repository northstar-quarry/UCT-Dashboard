// app/src/components/chart/engine/glowPrimitive.js — visual step 15
//
// ⭐ THE NEON LOOK'S GLOW. Lightweight-charts strokes a line series itself, so a glow is a
// series primitive drawn UNDER the line (`zOrder: 'bottom'`): the same column, the same
// coordinates (`timeToCoordinate` / `priceToCoordinate`), stroked once with a canvas shadow.
// ⛔ It never changes a value: it reads the column the series draws and writes nothing back.
// ⛔ CAPPED: at most GLOW_MAX_POINTS on screen (evenly thinned past it, the first and last kept)
// and a blur of GLOW_BLUR px; `glowPerf.test.js` holds the frame's cost to its budget.

export const GLOW_MAX_POINTS = 1500
export const GLOW_BLUR = 8
export const GLOW_ALPHA = 0.55

/**
 * The on-screen points of one column, at most GLOW_MAX_POINTS.
 * @param {ArrayLike<number>} values @param {ArrayLike<*>} times
 * @param {{timeToX(t):number|null, priceToY(p):number|null, width:number}} m
 */
export function glowPoints(values, times, m) {
  const n = Math.min(values ? values.length : 0, times ? times.length : 0)
  const w = Number.isFinite(m.width) ? m.width : Infinity
  // the first and the last bar on screen (x is monotone in the bar index)
  const xAt = (i) => { const x = m.timeToX(times[i]); return x == null || !Number.isFinite(x) ? null : x }
  let lo = 0; let hi = n
  { let a = 0; let b = n; while (a < b) { const mid = (a + b) >> 1; const x = xAt(mid); if (x !== null && x < -2) a = mid + 1; else b = mid } lo = Math.max(0, a - 1) }
  { let a = lo; let b = n; while (a < b) { const mid = (a + b) >> 1; const x = xAt(mid); if (x !== null && x <= w + 2) a = mid + 1; else if (x === null) a = mid + 1; else b = mid } hi = Math.min(n, a + 1) }
  const span = hi - lo
  const step = span > GLOW_MAX_POINTS ? span / GLOW_MAX_POINTS : 1
  const out = []
  for (let k = 0; ; k += 1) {
    const i = step === 1 ? lo + k : Math.min(hi - 1, Math.round(lo + k * step))
    if (i >= hi || out.length >= GLOW_MAX_POINTS) break
    const v = values[i]
    if (!Number.isFinite(v)) { out.push(null); continue }
    const x = xAt(i)
    const y = m.priceToY(v)
    if (x === null || y == null || !Number.isFinite(y)) { out.push(null); continue }
    out.push({ x, y })
    if (step !== 1 && i === hi - 1) break
  }
  return out
}

/** Stroke the glow (a `null` point breaks the path). Returns the points stroked. */
export function paintGlow(ctx, pts, { color, width }) {
  ctx.save()
  ctx.globalAlpha = GLOW_ALPHA
  ctx.strokeStyle = color
  ctx.shadowColor = color
  ctx.shadowBlur = GLOW_BLUR
  ctx.lineWidth = Math.max(1, Math.min(10, Number(width) || 2)) + 2
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let pen = false; let drawn = 0
  for (const p of pts) {
    if (!p) { pen = false; continue }
    if (pen) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y)
    pen = true; drawn += 1
  }
  ctx.stroke()
  ctx.restore()
  return drawn
}

/** The series primitive. `setOptions({values, times, color, width})`. */
export function createGlowPrimitive() {
  let opts = { values: null, times: null, color: '#00f5ff', width: 2 }
  let series = null; let chart = null; let requestUpdate = null
  const paneView = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (target) => {
        if (!series || !chart || !opts.values || !opts.times) return
        const ts = chart.timeScale()
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const pts = glowPoints(opts.values, opts.times, {
            timeToX: (t) => { try { return ts.timeToCoordinate(t) } catch { return null } },
            priceToY: (p) => { try { return series.priceToCoordinate(p) } catch { return null } },
            width: mediaSize ? mediaSize.width : Infinity,
          })
          paintGlow(context, pts, opts)
        })
      },
    }),
  }
  return {
    primitive: {
      paneViews: () => [paneView],
      updateAllViews: () => {},
      attached: (param) => { series = param.series || null; chart = param.chart || null; requestUpdate = param.requestUpdate || null },
      detached: () => { series = null; chart = null; requestUpdate = null },
    },
    setOptions(next) {
      opts = { ...opts, ...next }
      if (requestUpdate) requestUpdate()
    },
    get options() { return opts },
  }
}
