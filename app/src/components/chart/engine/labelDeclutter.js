// app/src/components/chart/engine/labelDeclutter.js — visual step 16
//
// ⭐ "AVOID LABEL OVERLAP", AN OPT-IN PER INDICATOR (`presentation.avoidLabelOverlap`), OFF BY
// DEFAULT so the default picture stays at TradingView parity (TradingView stacks line-end tags
// where their values put them). When on, the line-end tags of THAT indicator are nudged
// VERTICALLY, never horizontally, off any tag they overlap in the same pane; every other tag
// stays where it is. A nudge moves a box: never a value, an anchor or a bar position.

/** px kept between two tags once separated. */
export const LABEL_GAP_PX = 2

/**
 * The tops the movable tags take. Pure.
 * @param {Array<{key: string, top: number, height: number, movable: boolean}>} items one pane's placed tags
 * @param {{top: number, bottom: number}} band the pane's top and bottom (container px)
 * @returns {Map<string, number>} key -> new top, for each movable tag that moves (nothing when none overlaps)
 */
export function separateLabels(items, band, gap = LABEL_GAP_PX) {
  const out = new Map()
  const list = (Array.isArray(items) ? items : []).filter((it) => it && Number.isFinite(it.top) && Number.isFinite(it.height))
  if (list.length < 2 || !list.some((it) => it.movable)) return out
  // every fixed tag first (it never moves), then the movable ones from the top down
  const sorted = [...list].sort((a, b) => (a.movable === b.movable ? a.top - b.top : a.movable ? 1 : -1))
  const placed = []
  for (const it of sorted) {
    let top = it.top
    if (it.movable) {
      // down past every placed tag it overlaps, in order
      // (repeated until clear: a push can land on a tag placed earlier in the list)
      for (let moved = true, n = 0; moved && n <= placed.length; n += 1) {
        moved = false
        for (const p of placed) if (top < p.top + p.height + gap && top + it.height + gap > p.top) { top = p.top + p.height + gap; moved = true }
      }
      // still inside its pane: if pushed past the bottom, take the free slot above its own top instead
      if (band && Number.isFinite(band.bottom) && top + it.height > band.bottom) {
        let up = it.top
        for (const p of [...placed].reverse()) if (up < p.top + p.height + gap && up + it.height + gap > p.top) up = p.top - gap - it.height
        top = band && Number.isFinite(band.top) ? Math.max(band.top, up) : up
      }
      top = Math.round(top)
      if (top !== it.top) out.set(it.key, top)
    }
    placed.push({ top, height: it.height })
    placed.sort((a, b) => a.top - b.top)
  }
  return out
}

/** The instances whose tags avoid overlap (the opt-in), as a Set of instance ids. */
export function avoidOverlapIdsOf(instances) {
  const ids = new Set()
  for (const i of (Array.isArray(instances) ? instances : [])) {
    if (i && typeof i.instanceId === 'string' && i.presentation && i.presentation.avoidLabelOverlap === true) ids.add(i.instanceId)
  }
  return ids
}

/**
 * The moves for every pane's placed tags. `placed`: Map key(`instanceId::plotKey`) ->
 * `{top, height, pane, bandTop, bandHeight}`. Nothing opted in ⇒ an empty Map (off is exactly today).
 */
export function declutterMoves(placed, avoidIds) {
  const out = new Map()
  if (!avoidIds || !avoidIds.size || !placed || !placed.size) return out
  const panes = new Map()
  for (const [key, p] of placed) {
    if (!p) continue
    const list = panes.get(p.pane) || []
    list.push({ key, top: p.top, height: p.height, movable: avoidIds.has(String(key).split('::')[0]),
      band: { top: p.bandTop, bottom: p.bandTop + p.bandHeight } })
    panes.set(p.pane, list)
  }
  for (const list of panes.values()) {
    for (const [k, t] of separateLabels(list, list[0].band)) out.set(k, t)
  }
  return out
}
