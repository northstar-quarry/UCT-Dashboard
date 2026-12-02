// (2026-12-01) A DOUBLE-BUFFERED CHART SLOT'S FLIP CHANGES ONLY `visibility` AND `pointer-events`.
// The 4x-throttled invalidation trace of master (cloud rig run 46749700741): the only style roots of an arrow press are
// the two chart layers gaining or losing `.boardSlotLayer`, and that class carried the layer's BOX too (`position`,
// `inset`, `padding: inherit`, `box-sizing`, `contain: strict`). Toggling `contain` on a layer turns it into (and back
// out of) a containing block, a stacking context and a paint clip, on BOTH layers, in the frame that shows the press.
// Now the box is the slot's own `.layer` (doubleBuffer.module.css), the same on both layers always, and the class a
// flip toggles holds the two inherited "not shown" properties and nothing else. A kept board keeps the whole primitive.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { boardLayerProps, BOARD_LAYER_CLASS } from './boardLayer'

/** class name -> { property: value } of every plain `.name { ... }` rule in a stylesheet (comments dropped) */
function rules(file) {
  const css = fs.readFileSync(path.resolve(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const out = {}
  for (const m of css.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
    const decl = (out[m[1]] ||= {})
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':')
      if (i > 0) decl[d.slice(0, i).trim()] = d.slice(i + 1).trim()
    }
  }
  return out
}
const LAYER_CSS = rules('./boardLayer.module.css')
const SLOT_CSS = rules('./doubleBuffer.module.css')
/** the stylesheet rule a rendered class token names (CSS modules may hash it as `_name_<hash>`) */
const ruleOf = (token) => Object.keys(LAYER_CSS).find((n) => token === n || token.startsWith(`_${n}_`) || token.startsWith(`${n}_`))
const declared = (tokens) => Object.assign({}, ...tokens.map((t) => LAYER_CSS[ruleOf(t)] || {}))

describe('a chart slot flip changes only visibility and pointer-events', () => {
  const hidden = boardLayerProps(true, 'front', { keepLayout: true }).className.split(' ')
  const shown = boardLayerProps(false, 'front', { keepLayout: true }).className.split(' ')
  const toggled = hidden.filter((t) => !shown.includes(t))

  it('S1 (red first) the classes a flip toggles declare visibility and pointer-events, nothing else', () => {
    expect(toggled, 'the hidden layer carries no class the shown one lacks: the scan reads nothing').not.toEqual([])
    expect(toggled.map(ruleOf), 'a toggled class has no rule in boardLayer.module.css').not.toContain(undefined)
    expect(declared(toggled)).toEqual({ visibility: 'hidden', 'pointer-events': 'none' })
  })

  it('S2 the shown layer loses no class in a flip: the hidden layer is the shown one plus the toggled classes', () => {
    expect(shown.filter((t) => !hidden.includes(t))).toEqual([])
    expect(toggled).toEqual([BOARD_LAYER_CLASS])
  })

  it('S3 the box is the slot layer\'s own, on both layers: absolute, inset 0, in the positioned slot', () => {
    expect(SLOT_CSS.layer.position).toBe('absolute')
    expect(SLOT_CSS.layer.inset).toBe('0')
    expect(SLOT_CSS.slot.position).toBe('relative')
    // "padding as today": the hidden layer took the slot's padding (`padding: inherit`), and the slot has none
    expect(Object.keys(SLOT_CSS.slot).filter((p) => p.startsWith('padding'))).toEqual([])
    expect(Object.keys(SLOT_CSS.layer).filter((p) => p.startsWith('padding'))).toEqual([])
  })

  // ⛔ NOT `contain: strict` (or layout / paint / content) ON THE SHOWN LAYER. Layout or paint containment makes the
  // layer the containing block of its `position: fixed` descendants and clips them, and a chart renders several IN
  // PLACE at viewport coordinates, not through a portal: the IPO "First trade" tag (StockChart -> IpoFirstTradeTag),
  // the drawing text editor, the drawing menu and its phone sheet (ChartDrawingOverlay), the keyboard help overlay.
  it('S4 (red first) neither layer of the slot is a containing block: no layout or paint containment on .layer or the toggled class', () => {
    const contains = (decl) => String(decl?.contain || '')
    for (const c of [contains(SLOT_CSS.layer), contains(declared(toggled))]) expect(c).not.toMatch(/strict|content|layout|paint/)
    for (const decl of [SLOT_CSS.layer, declared(toggled)]) {
      for (const p of ['transform', 'filter', 'perspective', 'will-change', 'container-type', 'backdrop-filter', 'content-visibility']) {
        expect(decl[p], `${p} makes the layer a containing block for fixed descendants`).toBeUndefined()
      }
    }
  })
})

describe('a kept board is untouched: its hidden slot is still the whole primitive', () => {
  it('K1 the kept board\'s hidden classes declare the box, the containment and the two "not shown" properties', () => {
    const kept = boardLayerProps(true, 'pinned')
    expect(kept.inert).toBe(true)
    expect(kept.className.split(' ')).toContain(BOARD_LAYER_CLASS)
    expect(kept.className.split(' ')).not.toContain('pinned')
    expect(declared(kept.className.split(' '))).toEqual({
      position: 'absolute', inset: '0', padding: 'inherit', 'box-sizing': 'border-box',
      visibility: 'hidden', 'pointer-events': 'none', contain: 'strict',
    })
  })
  it('K2 keepLayout without a shown class is the bare kept layer', () => {
    expect(boardLayerProps(true, undefined, { keepLayout: true }).className).toBe(boardLayerProps(true).className)
  })
})
