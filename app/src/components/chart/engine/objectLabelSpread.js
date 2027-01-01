// app/src/components/chart/engine/objectLabelSpread.js
//
// ⭐⭐ (2026-12-12, lane V; A2m canary volatility_regime-004, multi_part-027) LABELS AT NEIGHBOURING BARS DO NOT LIE ON EACH OTHER.
// A JavaScript indicator's labels are placed at their bars by a writer who never sees the chart, so labels a few bars apart
// covered each other and the candles between them. The body moves on, away from its bar, past what is in the way; the pointer
// stays on the bar, joined to it. The newest label is placed first and moves least. ⛔ Nothing is hidden, shortened or moved
// sideways, and ⛔ never a Pine script's: its labels stand where TradingView stands them. ⛔ Nor (2026-12-22) text with no body
// to be seen (`fitSideways`).
// Pure: boxes in, distances out.

const GAP = 2
/** Further than this from its bar a label no longer reads as that bar's: it keeps its own place instead. */
export const MOST_PX = 96

const RUN = 32
const across = (a, b) => a.x0 < b.x1 && a.x1 > b.x0

/**
 * @param boxes   `{x0, x1, y0, y1, dir, other?}` in the order drawn (oldest first); `dir` -1 a label above its bar, 1 below;
 *                `other` the `{y0, y1}` it would have on the bar's other side; `at` its point's own height
 * @param blocks  `(box) => [{x0, x1, y0, y1}]`, the candles a box would stand over
 * @param top, height  where the labels' pane starts and ends: a label is not pushed out of it
 * @returns {{dy: number, flip: boolean}[]} how far each body moves down the screen (negative: up), and whether it changed side
 */
export function spreadLabels(boxes, { top = 0, height, blocks = () => [] }) {
  // ⛔ where an indicator uses both sides, the side says something (above in an uptrend, below in a downtrend): none changes it
  const oneSided = boxes.every((b) => b.dir === boxes[0].dir)
  const out = boxes.map(() => ({ dy: 0, flip: false }))
  const placed = []
  const runs = []
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    const b = boxes[i]
    // ⚡ (2026-12-22) only what shares its width can be in its way, and moving up or down changes no width: asked once, in the order placed
    // (`runs`: how far left and right each `RUN` of them reaches: labels come in the order of their bars, so most runs are nowhere near)
    const walls = []
    for (let r = 0; r < runs.length; r += 1) {
      if (!across(b, runs[r])) continue
      for (let k = r * RUN; k < Math.min(placed.length, (r + 1) * RUN); k += 1) if (across(b, placed[k])) walls.push(placed[k])
    }
    for (const w of blocks(b)) if (across(b, w)) walls.push(w)
    /** The first free place from `at`, stepping `dir` past whatever is in the way; null when none is near or on the plot. */
    const free = (at, dir) => {
      let dy = 0
      for (let n = 0; n <= walls.length; n += 1) {
        const y0 = at.y0 + dy; const y1 = at.y1 + dy
        if (Math.abs(dy) > MOST_PX || y0 < top || y1 > height) return null
        const hit = walls.find((w) => y0 < w.y1 + GAP && y1 + GAP > w.y0)
        if (!hit) return { now: { x0: b.x0, x1: b.x1, y0, y1 }, dy }
        dy = dir < 0 ? hit.y0 - GAP - at.y1 : hit.y1 + GAP - at.y0
      }
      return null
    }
    // ⭐ (2026-12-22, M002: a 'down' label at the newest bar's high was drawn under it, with room above) THE SIDE ITS SCRIPT GAVE IT
    // FIRST, as far out as `MOST_PX`; its bar's other side only where that one has no free place in reach, or none inside the pane
    const here = free(b, b.dir)
    const there = !here && oneSided && b.other ? free(b.other, -b.dir) : null
    const flip = !!there
    const took = here || there
    // ⭐⭐ (2026-12-30: a bell curve's "Today -2.46%, percentile 17", three lines at the top of its pane, showed its last line only)
    // NO PLACE FREE, AND THE PANE'S EDGE CUTS IT: it moves in by the least that shows all of it, over its point if it must
    const inward = took ? 0 : paneEdgeShift({ y0: b.y0, y1: b.y1, anchorY: b.at, top, bottom: height })
    if (took) out[i] = { dy: took.dy, flip }
    else if (inward) out[i] = { dy: inward, flip: false }
    if (placed.length % RUN === 0) runs.push({ x0: b.x0, x1: b.x1 })
    else { const run = runs[runs.length - 1]; run.x0 = Math.min(run.x0, b.x0); run.x1 = Math.max(run.x1, b.x1) }
    placed.push(took ? took.now : { x0: b.x0, x1: b.x1, y0: b.y0 + inward, y1: b.y1 + inward })
  }
  return out
}

// ⭐⭐ (2026-12-22, scoring run N066: "2U", "1", "3" under each of the last 20 bars, scattered up to 100 px off them) TEXT WITH NO
// BODY TO BE SEEN IS NEVER MOVED OFF ITS BAR. Where it is wider than the room its neighbours leave, it is written smaller.
/** The smallest a text is written to fit beside its neighbours; past that they overlap. */
export const FIT_FLOOR_PX = 7
/**
 * @param texts  `{bar, x, l, r, kl?, kr?, y0, y1, px}`: a text of `px` reaches `l + kl` left of its `x` and `r + kr` right of it;
 *               `l` and `r` shrink with it, `kl` and `kr` do not. Two on one `bar` are the script's own to place.
 * @returns {number[]} what each is written at: its own size, or the one whole size that parts them, for every text of a row where
 *                    two meet (each beside the next, whatever their heights: a row in two sizes reads as two things)
 */
export function fitSideways(texts) {
  const by = texts.map((t, i) => i).sort((a, b) => (texts[a].x - texts[a].l - (texts[a].kl || 0)) - (texts[b].x - texts[b].l - (texts[b].kl || 0)))
  const crowd = texts.map((t, i) => i)
  const fit = texts.map(() => 1)
  const root = (i) => { while (crowd[i] !== i) i = crowd[i]; return i }
  for (let n = 0; n < by.length; n += 1) {
    const p = texts[by[n]]
    for (let k = n + 1; k < by.length; k += 1) {
      const q = texts[by[k]]
      if (q.x - q.l - (q.kl || 0) >= p.x + p.r + (p.kr || 0) + 1) break           // (sorted by their left ends: none further on meets it)
      if (q.bar === p.bar) continue
      const [a, b] = p.x <= q.x ? [p, q] : [q, p]
      const f = p.y0 >= q.y1 || q.y0 >= p.y1 ? 1 : Math.max(0, (b.x - a.x - 1 - (a.kr || 0) - (b.kl || 0)) / ((a.r + b.l) || 1))
      const i = root(by[n]); const j = root(by[k])
      crowd[j] = i
      fit[i] = Math.min(fit[i], fit[j], f)
    }
  }
  return texts.map((t, i) => { const f = fit[root(i)]; return f < 1 ? Math.min(t.px, Math.max(FIT_FLOOR_PX, Math.floor(t.px * f))) : t.px })
}

/** Are this indicator's labels kept apart: a JavaScript indicator's, unless the member turned it off ("Label spacing"). */
export const labelSpacingOn = (def, inst) => !!(def && def.compute && def.compute.kind === 'script')
  && !(inst && inst.presentation && inst.presentation.labelSpacing === false)

// ⭐⭐ (2026-12-19, dev ask M035: "unrequested stage-change labels ... one is cut off at the left edge") ... AND A LABEL IS NOT
// CUT AT THE PLOT'S LEFT EDGE. The one move sideways there is: a label whose bar is in view and whose box would start left
// of the plot starts at the plot's edge instead, whole. ⛔ Not one whose bar is off the plot (the member scrolled it away:
// it leaves with its bar), and, as above, never a Pine script's.
/** px between the plot's left edge and a label moved in from it. */
export const EDGE_PAD = 2

/** How far right a label moves to start inside the plot: 0 where it already does, or where its bar is not in view.
 *  @param x0      where its box starts   @param anchorX  its bar   @param left, right  the plot */
export function leftEdgeShift({ x0, anchorX, left = 0, right = Infinity, pad = EDGE_PAD }) {
  if (!Number.isFinite(x0) || !Number.isFinite(anchorX) || anchorX < left || anchorX > right) return 0
  return x0 < left ? left + pad - x0 : 0
}

/** The same up and down, for texts that share one point: how far they move, together, so that the pane cuts none of them.
 *  0 where it cuts none, or where their point is not in the pane (it was panned or zoomed away, and they leave with it).
 *  Taller than the pane, they start at its top.
 *  @param y0, y1  where the texts start and end   @param anchorY  their point   @param top, bottom  the pane */
export function paneEdgeShift({ y0, y1, anchorY, top, bottom, pad = EDGE_PAD }) {
  if (!Number.isFinite(y0) || !Number.isFinite(y1) || !(anchorY >= top && anchorY <= bottom)) return 0
  const up = y1 > bottom ? bottom - pad - y1 : 0
  return y0 + up < top ? top + pad - y0 : up
}
