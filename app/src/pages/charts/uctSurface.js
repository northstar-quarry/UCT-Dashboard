import { useLayoutEffect, useState } from 'react'

// UCT frame (owner 11-13): the title row and the widget's body must read as ONE surface,
// as on the chart widget. Every widget paints its own canvas (its own settings blob, its
// own CSS variable chain: --wl-bg, --tt-bg, --nb-bg, …), and those variables live INSIDE
// the body, where the header (a sibling) cannot read them. So the frame reads the colour
// the body actually painted — the first element near the top of the body with an opaque
// background — and the header wears that. It re-reads when the widget's own inline style
// changes (a settings edit re-points its variables) and when the app theme flips.

const TRANSPARENT = /^(transparent|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))$/i

// The first colour stop of a CSS gradient, when it is fully opaque (`rgb(…)` or `#…`).
// Computed style serialises a `to bottom` gradient as `linear-gradient(rgb(r, g, b) 0%, …)`,
// so the first stop is the TOP of the canvas — the edge the header sits on.
const FIRST_STOP = /gradient\(\s*(?:[^,()]*,\s*)?(rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)|#[0-9a-f]{3,8}\b)/i

/** The first painted canvas on the first-child chain under `el` (≤ 5 levels): an opaque
 *  background colour, or the top stop of a gradient canvas. A layer that is fixed to the
 *  window or not showing (a hidden toast) is not the canvas and is skipped.
 *
 *  ⚰️ 2026-11-27: a gradient canvas has a TRANSPARENT background-color (the gradient is a
 *  background-image), so this used to walk past it and land on the watchlist's hidden
 *  toast (rgba(12,12,12,0.92)) — a teal watchlist under a near-black header. */
export function paintedSurface(el) {
  let node = el?.firstElementChild || null
  for (let depth = 0; node && depth < 5; depth++) {
    const view = node.ownerDocument?.defaultView
    const cs = view ? view.getComputedStyle(node) : null
    if (cs && cs.position !== 'fixed' && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0') {
      const bg = cs.backgroundColor
      if (bg && !TRANSPARENT.test(bg)) return bg
      const img = cs.backgroundImage
      const m = img && img !== 'none' ? FIRST_STOP.exec(img) : null
      if (m) return m[1]
    }
    // ⛔ (2026-12-04, review of #3845) A SUBTREE THAT IS NOT DISPLAYED IS NOT THE CANVAS, NOR ANYTHING IN IT: a widget slot
    // keeps visited tabs mounted, hidden (<Activity>: display:none on the tab's root), and a hidden tab's children report
    // their own computed style, not `none`: descending into one painted the shown tab's header in the hidden tab's colour.
    // Step to the next sibling instead (the shown tab).
    node = cs && cs.display === 'none' ? node.nextElementSibling : node.firstElementChild
  }
  return null
}

/** The colour a widget body paints (null until known, or when it paints none). */
export function useBodySurface(bodyRef, enabled, key) {
  const [surface, setSurface] = useState(null)
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!enabled || !el) return undefined
    const view = el.ownerDocument?.defaultView || window
    let raf = 0
    const read = () => {
      raf = 0
      const next = paintedSurface(el)
      setSurface((prev) => (prev === next ? prev : next))
    }
    const schedule = () => { if (!raf) raf = view.requestAnimationFrame(read) }
    schedule()   // first read on the next frame: the body has painted by then
    // ⚡ (2026-12-01, the owner board's scoreboard 46714318726: paintedSurface was ~3 ms of every watchlist click, and the
    // computed-style reads at the start of each frame forced the style of the whole board) ONLY A CHANGE THAT CAN MOVE THE
    // CANVAS schedules a read: one on the root, the document element, or a node of the first-child chain the read walks
    // (`onChain`, DOM only, no style). A widget's own rows, cells and live values below that chain never do.
    const onChain = (t) => {
      if (t === el || t === el.ownerDocument.documentElement) return true
      let node = el.firstElementChild
      for (let depth = 0; node && depth < 5; depth++) { if (node === t) return true; node = node.firstElementChild }
      return false
    }
    const onMutations = (records) => { for (const r of records) if (onChain(r.target)) { schedule(); return } }
    const MO = view.MutationObserver
    const obs = MO ? new MO(onMutations) : null
    // Inline style / class on the body's own top elements (a settings edit re-points the
    // canvas variables there) and the document root (the app theme flips via data-theme).
    obs?.observe(el, { attributes: true, attributeFilter: ['style', 'class'], subtree: true, childList: true })
    obs?.observe(el.ownerDocument.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] })
    return () => { obs?.disconnect(); if (raf) view.cancelAnimationFrame(raf) }
  }, [bodyRef, enabled, key])
  return enabled ? surface : null
}
