// (2026-11-29) THE DOUBLE-BUFFERED CHART SLOT FLIPS WITHOUT `inert`. Blink restyles the whole subtree of an element
// whose `inert` changes, and every arrow press flipped it on both layers: 1,428 elements (~10 ms of style) in the frame
// that showed the press (cloud rig run 46275485414, invalidation tracking: "Attribute inert" on both layers).
// What `inert` gave, and what replaces it:
//   hit-testing, focusability, find-in-page, a11y tree -> `visibility: hidden` on .boardSlotLayer, which only holds
//     while nothing inside a chart sets `visibility: visible` (the CSS rail below);
//     (2026-12-01: visibility is inherited too, so the flip itself is now a clip and `visibility: hidden` follows once
//     the member rests: boardLayer.flipOnly.test.jsx. The CSS rail below still guards the rested layer.)
//   blurring focus in the layer that hid -> useLayerFocusFixup (focus moves to the front);
//   "am I in the hidden layer?" -> HIDDEN_LAYER_SELECTOR (ChartPane's refocus asked `[inert]`).
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { boardLayerProps, useLayerFocusFixup, HIDDEN_LAYER_SELECTOR, BOARD_LAYER_CLASS, SLOT_HIDDEN_CLASS } from './boardLayer'

describe('the chart slot flips without inert', () => {
  it('N1 (red first) a keepLayout flip changes no inert: hidden and shown both carry inert false', () => {
    const hidden = boardLayerProps(true, 'front', { keepLayout: true })
    const shown = boardLayerProps(false, 'front', { keepLayout: true })
    expect(hidden.inert).toBe(false)
    expect(shown.inert).toBe(false)
    expect(hidden['aria-hidden']).toBe(true)
    // (2026-12-01) ...and no inherited property at all: the slot's hidden class is a clip (boardLayer.flipOnly.test.jsx)
    expect(hidden.className.split(' ')).toContain(SLOT_HIDDEN_CLASS)
    expect(hidden.className.split(' ')).not.toContain(BOARD_LAYER_CLASS)
  })

  it('N2 a kept board (no keepLayout) is still inert', () => {
    expect(boardLayerProps(true, 'pinned').inert).toBe(true)
  })

  it('N3 HIDDEN_LAYER_SELECTOR matches inside the slot layer class and inside [inert]', () => {
    const { container } = render(<div>
      <div className={SLOT_HIDDEN_CLASS}><button data-x="slot" /></div>
      <div className={BOARD_LAYER_CLASS}><button data-x="bare" /></div>
      <div inert><button data-x="board" /></div>
      <div><button data-x="front" /></div>
    </div>)
    expect(container.querySelector('[data-x="slot"]').closest(HIDDEN_LAYER_SELECTOR)).not.toBeNull()
    expect(container.querySelector('[data-x="bare"]').closest(HIDDEN_LAYER_SELECTOR)).not.toBeNull()
    expect(container.querySelector('[data-x="board"]').closest(HIDDEN_LAYER_SELECTOR)).not.toBeNull()
    expect(container.querySelector('[data-x="front"]').closest(HIDDEN_LAYER_SELECTOR)).toBeNull()
  })
})

describe('useLayerFocusFixup: focus in the layer a flip hid moves to the front', () => {
  function Slot({ front, focusFront }) {
    const els = []
    const getEls = () => els
    useLayerFocusFixup(front, getEls, focusFront)
    return <div>{[0, 1].map((i) => <div key={i} ref={(el) => { els[i] = el }}><button data-b={i}>b{i}</button></div>)}</div>
  }
  // a stable layerEls callback, as ChartWidget passes it
  function Host({ front, focusFront }) {
    return <Slot front={front} focusFront={focusFront} />
  }

  it('F1 (red first) focus in the old front calls focusFront, which takes it', async () => {
    let host
    const focusFront = vi.fn(() => host.querySelector('[data-b="1"]').focus())
    const r = render(<Host front={0} focusFront={focusFront} />)
    host = r.container
    host.querySelector('[data-b="0"]').focus()
    r.rerender(<Host front={1} focusFront={focusFront} />)
    await Promise.resolve()
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(host.querySelector('[data-b="1"]'))
  })

  it('F4 (2026-12-01, the 9-chart flip) the move is made AFTER the commit, before the task ends: never inside it', async () => {
    let host
    const focusFront = vi.fn(() => host.querySelector('[data-b="1"]').focus())
    const r = render(<Host front={0} focusFront={focusFront} />)
    host = r.container
    host.querySelector('[data-b="0"]').focus()
    r.rerender(<Host front={1} focusFront={focusFront} />)
    expect(focusFront, 'focus() inside the commit forces style and layout of the board').not.toHaveBeenCalled()
    await Promise.resolve()
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(host.querySelector('[data-b="1"]'))
  })

  it('F2 a focusFront that cannot take the focus still leaves nothing focused in the hidden layer', async () => {
    const r = render(<Host front={0} focusFront={() => {}} />)
    const b0 = r.container.querySelector('[data-b="0"]')
    b0.focus()
    r.rerender(<Host front={1} focusFront={() => {}} />)
    await Promise.resolve()
    expect(document.activeElement).not.toBe(b0)
  })

  it('F3 focus outside the layers is left alone', async () => {
    const focusFront = vi.fn()
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    const r = render(<Host front={0} focusFront={focusFront} />)
    outside.focus()
    r.rerender(<Host front={1} focusFront={focusFront} />)
    await Promise.resolve()
    expect(focusFront).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })
})

// THE CSS RAIL: `visibility: hidden` keeps the hidden layer unclickable and unfocusable only while nothing inside a
// chart sets `visibility: visible`. Every rule that does is listed here by file; a NEW one must not be reachable inside
// a chart widget (or the slot needs another way to stay out of hit-testing).
const SRC = path.resolve(__dirname, '../..')
const KNOWN_VISIBLE = new Set([
  'pages/community/Community.module.css',
  'pages/desk/ArticleReader.module.css',
  'pages/journal-2-0/components/notebook/NoteEditorPage.module.css',
  'pages/screener/shell/ScannerShell.module.css',
  'styles/breakpoints.css', // .hoverReveal, coarse pointers; no chart uses the class (checked below)
  'styles/tokens.css', // privacy mode's dots, [data-private]::after only; no chart marks data-private (components/a11y/privacyMode.test.jsx)
])
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) } else out.push(p)
  }
  return out
}
describe('nothing inside a chart sets visibility: visible', () => {
  const files = walk(SRC)
  const rel = (p) => path.relative(SRC, p).split(path.sep).join('/')
  it('V1 every CSS rule with visibility: visible is a known one outside the charts', () => {
    const found = files.filter((p) => p.endsWith('.css') && /(^|[;{\s])visibility\s*:\s*visible/.test(fs.readFileSync(p, 'utf8'))).map(rel)
    expect(found.filter((f) => !KNOWN_VISIBLE.has(f))).toEqual([])
    expect(found.length, 'the scan found none of the known rules: it is not reading the CSS').toBeGreaterThan(0)
  })
  it('V2 no chart component sets visibility visible inline or uses .hoverReveal', () => {
    const chart = files.filter((p) => /\.(jsx?|tsx?)$/.test(p) && !/\.test\./.test(p) && /^(components\/chart|pages\/charts)\//.test(rel(p)))
    expect(chart.length).toBeGreaterThan(20)
    const bad = chart.filter((p) => { const t = fs.readFileSync(p, 'utf8'); return /visibility\s*:\s*['"]visible['"]/.test(t) || /hoverReveal/.test(t) }).map(rel)
    expect(bad).toEqual([])
  })
})
