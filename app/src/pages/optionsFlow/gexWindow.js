// The strike band the GEX chart draws.
//
// WHY THIS EXISTS (2026-12-25). The chart filtered to a FIXED +/-12% of spot.
// On IWM at $268 that is $236 to $300: 73 strikes, nearly all of them carrying
// negligible gamma, so every bar became a sliver with the real structure
// squeezed into a few pixels near the middle. A competitor's SPX chart spans
// about 1.4% of spot and reads cleanly for exactly this reason. A fixed
// percentage cannot be right for both a $5 biotech and SPX, so the band is
// derived from where the gamma actually IS.
//
// THE WALLS ARE ALWAYS IN FRAME. A window that hid the call or put wall would
// hide the single most important level on the page, so the band is widened to
// contain them however far out they sit. That beats a tighter, prettier chart.
//
// Pure and side-effect free so it can be tested without rendering.

/** Fraction of total |GEX| the band aims to enclose. */
export const GEX_COVERAGE = 0.9
/** Never show less than this much of spot, so a level always has context. */
export const GEX_MIN_PCT = 0.02
/** Never show more than this. Also the old fixed value, kept as the ceiling. */
export const GEX_MAX_PCT = 0.12

const abs = (s) => Math.abs(Number(s && s.gex) || 0)

/**
 * Pick the strikes to draw.
 *
 * @param {Array} strikes  [{strike, gex, ...}]
 * @param {number} spot
 * @param {object} [opts]  {callWall, putWall, coverage, minPct, maxPct, showAll}
 * @returns {{strikes: Array, pct: number|null, coverage: number|null,
 *            widenedForWall: boolean, total: number}}
 */
export function gexWindow(strikes, spot, opts = {}) {
  const all = Array.isArray(strikes) ? strikes : []
  const s = Number(spot) || 0
  const coverage = opts.coverage == null ? GEX_COVERAGE : opts.coverage
  const minPct = opts.minPct == null ? GEX_MIN_PCT : opts.minPct
  const maxPct = opts.maxPct == null ? GEX_MAX_PCT : opts.maxPct

  // No spot means no "distance from spot": fall back to everything, which is
  // what the old filter did, rather than inventing a centre.
  if (s <= 0 || all.length === 0) {
    return { strikes: all, pct: null, coverage: null, widenedForWall: false, total: 0 }
  }

  // The ceiling still applies: never draw past maxPct, even on request.
  const capped = all.filter((x) => Math.abs(Number(x.strike) - s) / s <= maxPct)
  const pool = capped.length ? capped : all
  if (opts.showAll) {
    return { strikes: pool, pct: maxPct, coverage: 1, widenedForWall: false,
             total: pool.reduce((a, x) => a + abs(x), 0) }
  }

  const total = pool.reduce((a, x) => a + abs(x), 0)
  // Every strike is flat (a dead name, or gex not computable): the gamma-mass
  // walk has nothing to say, so use the minimum band rather than dividing by 0.
  let dist = total > 0 ? null : minPct * s

  if (total > 0) {
    const byNear = pool
      .map((x) => ({ d: Math.abs(Number(x.strike) - s), w: abs(x) }))
      .sort((a, b) => a.d - b.d)
    let acc = 0
    for (const row of byNear) {
      acc += row.w
      if (acc >= coverage * total) { dist = row.d; break }
    }
    if (dist == null) dist = maxPct * s
  }

  dist = Math.max(dist, minPct * s)

  // Widen for the walls. They are the levels people set stops against.
  let widenedForWall = false
  for (const w of [opts.callWall, opts.putWall]) {
    const k = Number(w && w.strike)
    if (!k) continue
    const d = Math.abs(k - s)
    if (d > dist && d / s <= maxPct) { dist = d; widenedForWall = true }
  }

  dist = Math.min(dist, maxPct * s)

  const kept = pool.filter((x) => Math.abs(Number(x.strike) - s) <= dist + 1e-9)
  const keptMass = kept.reduce((a, x) => a + abs(x), 0)
  return {
    strikes: kept.length ? kept : pool,
    pct: dist / s,
    coverage: total > 0 ? keptMass / total : null,
    widenedForWall,
    total,
  }
}

/** The one-line label under the chart title. Honest about what is hidden. */
export function gexWindowLabel(win, hiddenCount) {
  if (!win || win.pct == null) return `${(win && win.strikes.length) || 0} strikes`
  const bits = [`${win.strikes.length} strikes`, `\u00b1${(win.pct * 100).toFixed(1)}% of spot`]
  if (win.coverage != null) bits.push(`${Math.round(win.coverage * 100)}% of gamma`)
  if (win.widenedForWall) bits.push('widened to show a wall')
  if (hiddenCount > 0) bits.push(`${hiddenCount} hidden`)
  return bits.join(' \u00b7 ')
}
