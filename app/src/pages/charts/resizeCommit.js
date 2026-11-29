// ⭐ (2026-11-29, chart-speed interactions lane, the resize's "jump on release") A RELEASED RESIZE LANDS, IT NEVER ANIMATES
// THERE. The custom resize writes the dragged widget's pixel box straight to the DOM with `transition: none` (every
// `.react-grid-item` carries react-grid-layout's `transition: all 200ms`). On release the board snaps each moved widget
// to its column box. The release wrote that box and restored the transition IN THE SAME TASK, so the style the browser
// computed next held the new box AND the 200 ms transition: the snap ANIMATED (the ACT-resize pass read the widget
// 714 -> 712 -> 707 -> 705 -> 703 px over ~170 ms after the pointerup), and the board's commit that follows in the same
// task (react-grid-layout's own item styles) could animate too.
//
// So the release writes every box with the transition still off, makes the browser take that style now (one read of the
// node's box: the style and layout are computed with the transition off, so no transition starts from them), and
// restores the transition only after the FIRST FRAME HAS PAINTED: a callback of the frame after the next. The first
// painted frame after the pointerup is the snapped box; later drags and moves animate exactly as before. A resize that
// starts again before the restore keeps its own `transition: none` (`stillOff`).

/**
 * Write each `[node, box]` (left/top/width/height px) with the transition off, commit it, and restore the transition
 * two frames later. `raf`: the frame scheduler (tests inject theirs). `stillOff(node)`: false when the node may have
 * its transition back (a new gesture that owns it again says true and keeps it off).
 * Returns a cancel that restores at once (an unmount).
 */
export function commitResizeBoxes(entries, { raf = (fn) => requestAnimationFrame(fn), stillOff = () => false } = {}) {
  const nodes = []
  for (const [node, box] of entries) {
    if (!node || !box) continue
    node.style.transition = 'none'
    node.style.left = `${box.left}px`; node.style.top = `${box.top}px`
    node.style.width = `${box.width}px`; node.style.height = `${box.height}px`
    node.style.zIndex = ''
    nodes.push(node)
  }
  // the style is computed NOW, with the transition off: no transition can start from this change
  for (const node of nodes) { try { void node.offsetWidth } catch { /* detached */ } }
  let done = false
  const restore = () => {
    if (done) return
    done = true
    for (const node of nodes) { if (!stillOff(node) && node.style.transition === 'none') node.style.transition = '' }
  }
  // the frame after the next: the first frame paints the snapped box, then the transition is back
  raf(() => raf(restore))
  return restore
}
