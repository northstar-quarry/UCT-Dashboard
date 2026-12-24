// A released resize lands, it never animates there (resizeCommit.js).
//   R1 every box is written with the transition off, and the style is taken at once (a read of the node's box)
//   R2 the first frame after the release still has the transition off: the first painted frame is the snapped box
//   R3 the transition is back in the frame after it
//   R4 a resize that started again meanwhile keeps its transition off
//   R5 ChartsWorkspace's release goes through it, and restores no transition in its own task
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { commitResizeBoxes } from './resizeCommit'

function frames() {
  let q = []
  return { raf: (fn) => { q.push(fn); return q.length }, step: () => { const due = q; q = []; for (const f of due) f() }, pending: () => q.length }
}
const BOX = { left: 10, top: 20, width: 703, height: 400 }
function node() {
  const el = document.createElement('div')
  el.style.transition = 'none'           // as the drag left it
  el.style.width = '714px'
  el.style.zIndex = '7'
  let reads = 0
  Object.defineProperty(el, 'offsetWidth', { get: () => { reads++; return parseFloat(el.style.width) || 0 } })
  return { el, reads: () => reads }
}

describe('commitResizeBoxes: the snap lands in one frame', () => {
  it('R1 writes the box with the transition off and takes the style at once', () => {
    const f = frames(), a = node()
    commitResizeBoxes([[a.el, BOX]], { raf: f.raf })
    expect(a.el.style.transition).toBe('none')
    expect([a.el.style.left, a.el.style.top, a.el.style.width, a.el.style.height]).toEqual(['10px', '20px', '703px', '400px'])
    expect(a.el.style.zIndex).toBe('')
    expect(a.reads()).toBe(1)
  })

  it('R2 + R3 the first frame keeps the transition off; the next one restores it', () => {
    const f = frames(), a = node(), b = node()
    commitResizeBoxes([[a.el, BOX], [b.el, { ...BOX, left: 720 }]], { raf: f.raf })
    f.step()                                         // the first frame after the release: what it paints is the box
    expect(a.el.style.transition).toBe('none')
    expect(b.el.style.transition).toBe('none')
    expect(a.el.style.width).toBe('703px')
    f.step()
    expect(a.el.style.transition).toBe('')
    expect(b.el.style.transition).toBe('')
    expect(f.pending()).toBe(0)
  })

  it('R4 a resize started again before the restore keeps its own transition off', () => {
    const f = frames(), a = node()
    commitResizeBoxes([[a.el, BOX]], { raf: f.raf, stillOff: () => true })
    f.step(); f.step()
    expect(a.el.style.transition).toBe('none')
  })

  it('a missing node or box is skipped; the cancel restores at once, once', () => {
    const f = frames(), a = node()
    const cancel = commitResizeBoxes([[null, BOX], [a.el, null], [a.el, BOX]], { raf: f.raf })
    cancel()
    expect(a.el.style.transition).toBe('')
    a.el.style.transition = 'none'
    f.step(); f.step()
    expect(a.el.style.transition).toBe('none')     // the frame restore after a cancel does nothing
  })

  it('R5 the resize of the board releases through it and restores no transition in the release task', () => {
    const src = readFileSync(path.resolve(__dirname, 'boardResize.js'), 'utf8')
    const at = src.indexOf('const onUp = (ev) => {')
    expect(at).toBeGreaterThan(0)
    const body = src.slice(at, src.indexOf('resizeRef.current = st', at))
    expect(body).toMatch(/commitResizeBoxes\(landed, \{ stillOff: \(\) => resizeRef\.current != null \}\)/)
    expect(body).not.toMatch(/style\.transition\s*=\s*''/)
  })
})
