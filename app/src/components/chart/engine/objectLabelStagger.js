// app/src/components/chart/engine/objectLabelStagger.js
//
// ⭐⭐ (2026-12-21, rig asks capability N076 on 12 builds: "labels for levels at nearly the same price are drawn on top of each
// other, so some levels have no readable label") LABELS AT ONE BAR AND NEARLY ONE PRICE DO NOT LIE ON EACH OTHER.
// `objectLabelSpread.js` keeps apart the labels that stand above or below a bar. A label at a price of its own, beside its
// point or on it (a level's name at the right edge, a text with no body), had no such pass: two levels 0.3% apart printed
// one name over the other. Here the labels that overlap are set one above the other, in the order of their prices, each
// moved as little as the others allow.
// ⛔ A label that overlaps nothing does not move at all, and nothing is hidden, shortened or moved sideways.
// ⛔ Never a Pine script's (its labels stand where TradingView stands them): the caller asks only for a JavaScript
// indicator's (`objectLabelSpread.js::labelSpacingOn`).
// Pure: boxes in, distances out.

import { MOST_PX } from './objectLabelSpread.js'

/** px kept between two labels once set apart. */
export const STAGGER_GAP = 2
/** The newest this many labels are set apart; older ones stay where they are. A paint is not held up by a script that
 *  writes thousands of labels: the pass is a sort and a short scan of each label's neighbours. */
export const STAGGER_CAP = 400
/** A group is settled in at most this many rounds (a group set apart can reach a label that stood clear of it). */
const ROUNDS = 4

const across = (a, b) => a.x0 < b.x1 && a.x1 > b.x0

/** Tops for one group, in order, each `sizes[i]` tall with a gap after it: as near to `wanted` as the order allows
 *  (least squares: the labels that need not move do not). */
function nearest(wanted, sizes, gap) {
  // with `offset[i]` the heights above it, the tops are in order exactly when `wanted[i] - offset[i]` never falls
  const blocks = []
  let offset = 0
  wanted.forEach((t, i) => {
    blocks.push({ sum: t - offset, n: 1, from: i })
    offset += sizes[i] + gap
    while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) {
      const b = blocks.pop()
      blocks[blocks.length - 1].sum += b.sum
      blocks[blocks.length - 1].n += b.n
    }
  })
  const out = new Array(wanted.length)
  offset = 0
  let k = 0
  wanted.forEach((_, i) => {
    if (k + 1 < blocks.length && blocks[k + 1].from <= i) k += 1
    out[i] = blocks[k].sum / blocks[k].n + offset
    offset += sizes[i] + gap
  })
  return out
}

/**
 * @param boxes  `{x0, x1, y0, y1, away?}` in the order drawn (oldest first). `away`: -1 where the label stands over the upper
 *               half of its bar's candle (it gives way upward), 1 over the lower half (downward), 0 or absent where there
 *               is no candle at its bar
 * @param top, bottom  where the labels' pane starts and ends: a group is not pushed out of it
 * @returns {number[]} how far each label moves down the screen (negative: up); 0 for every label that overlaps nothing
 */
export function staggerLabels(boxes, { top = -Infinity, bottom = Infinity, gap = STAGGER_GAP, cap = STAGGER_CAP } = {}) {
  const n = boxes.length
  const out = new Array(n).fill(0)
  const first = Math.max(0, n - cap)
  if (n - first < 2) return out
  const now = boxes.map((b) => ({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 }))
  const group = boxes.map((_, i) => i)
  const of = (i) => { while (group[i] !== i) { group[i] = group[group[i]]; i = group[i] } return i }
  const left = new Set()                              // groups too large to set apart near their prices: left as they stand
  for (let round = 0; round < ROUNDS; round += 1) {
    // every pair that overlaps as they now stand: from the top down, each against the ones that start before it ends
    // (so the two share some height) and stand across it
    const order = []
    for (let i = first; i < n; i += 1) if (!left.has(of(i))) order.push(i)
    order.sort((a, b) => now[a].y0 - now[b].y0 || a - b)
    let joined = false
    for (let a = 0; a < order.length; a += 1) {
      for (let b = a + 1; b < order.length && now[order[b]].y0 < now[order[a]].y1; b += 1) {
        const [i, j] = [of(order[a]), of(order[b])]
        if (i !== j && across(now[order[a]], now[order[b]])) { group[Math.max(i, j)] = Math.min(i, j); joined = true }
      }
    }
    if (!joined) break
    const groups = new Map()
    for (let i = first; i < n; i += 1) {
      const g = of(i)
      if (!left.has(g)) groups.set(g, [...(groups.get(g) || []), i])
    }
    for (const [g, members] of groups) {
      if (members.length < 2) continue
      // in the order of their prices; between equals, in the order drawn
      members.sort((a, b) => (boxes[a].y0 + boxes[a].y1) - (boxes[b].y0 + boxes[b].y1) || a - b)
      const wanted = members.map((i) => boxes[i].y0)
      const sizes = members.map((i) => boxes[i].y1 - boxes[i].y0)
      const away = members.every((i) => boxes[i].away === -1) ? -1 : members.every((i) => boxes[i].away === 1) ? 1 : 0
      let tops
      if (away < 0) {
        // over the candle's upper half: the lowest keeps its place and the others stand above it, away from the body
        tops = wanted.slice()
        for (let k = members.length - 2; k >= 0; k -= 1) tops[k] = Math.min(wanted[k], tops[k + 1] - gap - sizes[k])
      } else if (away > 0) {
        tops = wanted.slice()
        for (let k = 1; k < members.length; k += 1) tops[k] = Math.max(wanted[k], tops[k - 1] + sizes[k - 1] + gap)
      } else {
        tops = nearest(wanted, sizes, gap)
      }
      // inside the pane, whole (a group taller than the pane starts at its top)
      const last = members.length - 1
      const over = tops[last] + sizes[last] - bottom
      if (over > 0) tops = tops.map((t) => t - over)
      if (tops[0] < top) { const under = top - tops[0]; tops = tops.map((t) => t + under) }
      if (tops.some((t, k) => Math.abs(t - wanted[k]) > MOST_PX)) {
        // so far from its price a label no longer reads as that price's: this group stays as the script placed it
        left.add(g)
        members.forEach((i) => { now[i].y0 = boxes[i].y0; now[i].y1 = boxes[i].y1 })
        continue
      }
      members.forEach((i, k) => { const t = Math.round(tops[k] - wanted[k]) + wanted[k]; now[i].y0 = t; now[i].y1 = t + sizes[k] })
    }
  }
  for (let i = first; i < n; i += 1) out[i] = left.has(of(i)) ? 0 : Math.round(now[i].y0 - boxes[i].y0)
  return out
}
