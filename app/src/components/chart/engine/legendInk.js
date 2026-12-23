// ⭐ (2026-12-22, flag-top) WHERE THE LEGEND'S INK IS: the boxes of its rendered lines, ragged per line.
//
// A Deepvue program's `location: 'top'` flags stand in one row about 10 px under the pane's top (`markerPrimitive.edgeRowY`).
// The chart's legend is drawn over the same corner, so a flag whose x falls under the legend's INK drops to just below it
// (`markerPrimitive.underInkY`); every other flag keeps the row. The single chart's drawing toolbar sits on the pane too, and
// its icons are ink the same way. The ink is each line's text and swatches, never the legend
// box: on the real Multi Chart AMD cell the box is 377 px wide, and its last lines are a third of that.
//
// Read once per change of the legend (a mutation or a resize marks it stale), never per frame.

/** A text node's or a leaf element's rect counts only if it is shown. */
const shown = (el) => !el || typeof el.checkVisibility !== 'function'
  || el.checkVisibility({ visibilityProperty: true, opacityProperty: true })

/** Rects into lines: rects that share most of their height are one line; a line's box is their union. */
export function linesOf(rects) {
  const lines = []
  for (const r of [...rects].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const h = r.bottom - r.top
    const line = lines.find((l) => Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) >= 0.5 * Math.min(h, l.bottom - l.top))
    if (line) {
      line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right)
      line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom)
    } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
  }
  return lines
}

/** The legend's ink as lines, in client coordinates: its text, and its small leaf marks (a swatch, an icon). */
export function inkLinesOf(root) {
  if (!root || !root.isConnected || !shown(root)) return []
  const doc = root.ownerDocument
  const box = root.getBoundingClientRect()
  if (!(box.width > 0 && box.height > 0)) return []
  const rects = []
  const keep = (b) => {
    // a row the legend clips away (overflow) is not ink
    const left = Math.max(b.left, box.left), right = Math.min(b.right, box.right)
    const top = Math.max(b.top, box.top), bottom = Math.min(b.bottom, box.bottom)
    if (right > left && bottom > top) rects.push({ left, right, top, bottom })
  }
  const walker = doc.createTreeWalker(root, 0x1 | 0x4)   // elements and text
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 3) {
      if (!n.nodeValue.trim() || !shown(n.parentElement)) continue
      const range = doc.createRange()
      range.selectNodeContents(n)
      for (const b of range.getClientRects()) if (b.width > 0 && b.height > 0) keep(b)
    } else if (!n.firstElementChild && !n.textContent.trim() && shown(n)) {
      const b = n.getBoundingClientRect()
      if (b.width > 0 && b.height > 0 && b.width <= 40 && b.height <= 40) keep(b)
    }
  }
  return linesOf(rects)
}

/**
 * The chart's legend ink, kept until the legend changes.
 * @param {() => Element[]} rootsOf what is drawn over the chart's panes: the main legend, each pane's own, and the drawing
 *   toolbar where it sits on the pane
 * @returns {{ linesIn(paneEl): object[], listen(cb): () => void, dispose(): void }} `linesIn` answers the lines over one
 *   pane, in that pane's own coordinates; `listen` hears each change (a chart repaints its flags).
 */
export function createLegendInk(rootsOf) {
  let lines = null
  const watched = new Map()
  const listeners = new Set()
  const stale = () => {
    lines = null
    for (const cb of listeners) { try { cb() } catch { /* a listener's failure is its own */ } }
  }
  const watch = (el) => {
    if (watched.has(el)) return
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(stale) : null
    if (mo) mo.observe(el, { subtree: true, childList: true, characterData: true, attributes: true })
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(stale) : null
    if (ro) ro.observe(el)
    // ⛔ (2026-12-23, review of #6232 F1) THE LAYER'S OWN STATE IS PART OF THE INK. A legend in a double buffer's hidden layer
    // reads as not shown (`shown`: opacity 0 in a painted slot, `visibility: hidden` at rest), so its ink is []. A flip changes
    // only the LAYER's attributes (boardLayer swapLayerDom: `data-db-layer`, the rest mark), which the legend's own observers
    // never see: the flags of the chart flipped in stayed laid out as if no legend were there. So the layer's flip and rest
    // marks make the ink stale too (no subtree: two attributes of one element).
    const layer = typeof el.closest === 'function' ? el.closest('[data-db-layer]') : null
    const lmo = layer && typeof MutationObserver === 'function' ? new MutationObserver(stale) : null
    if (lmo) lmo.observe(layer, { attributes: true, attributeFilter: ['data-db-layer', 'data-layer-rest'] })
    watched.set(el, { mo, ro, lmo })
  }
  const unwatch = (el) => {
    const o = watched.get(el)
    if (o) { o.mo?.disconnect(); o.ro?.disconnect(); o.lmo?.disconnect(); watched.delete(el) }
  }
  return {
    linesIn(paneEl) {
      if (!paneEl || typeof paneEl.getBoundingClientRect !== 'function') return []
      const roots = (rootsOf() || []).filter((n) => n && typeof n.getBoundingClientRect === 'function')
      for (const el of [...watched.keys()]) if (!roots.includes(el)) { unwatch(el); lines = null }
      roots.forEach(watch)
      if (!lines) lines = roots.flatMap(inkLinesOf)
      const p = paneEl.getBoundingClientRect()
      return lines.filter((l) => l.bottom > p.top && l.top < p.top + p.height)
        .map((l) => ({ left: l.left - p.left, right: l.right - p.left, top: l.top - p.top, bottom: l.bottom - p.top }))
    },
    listen(cb) { listeners.add(cb); return () => listeners.delete(cb) },
    dispose() { for (const el of [...watched.keys()]) unwatch(el); listeners.clear(); lines = null },
  }
}
