// (2026-12-01) A DOUBLE-BUFFERED CHART SLOT'S FLIP RESTYLES TWO ELEMENTS, NOT TWO SUBTREES.
// The 4x-throttled invalidation trace of master (cloud rig run 46749700741): the only style roots of an arrow press are
// the two chart layers gaining or losing the hidden-layer class, and 1,504-2,834 elements are restyled for it, 40-95 ms
// of style in the frame that shows the press. Two causes, two steps:
//   1. the class carried the layer's BOX too (`position`, `inset`, `padding: inherit`, `box-sizing`, `contain: strict`):
//      every press turned both layers into, and back out of, a containing block, a stacking context and a paint clip.
//      The box is now the slot's own `.layer` (doubleBuffer.module.css), the same on both layers always.
//   2. the class hid with INHERITED properties (`visibility`, `pointer-events`), and Blink restyles the whole subtree of
//      an element whose inherited property changes. The class a flip toggles (`.slotLayerHidden`) is now a clip.
//      `visibility: hidden` is THE REST's (useLayerRest): only from a key that could reach the hidden layer (the browser's
//      find, select-all, Tab) until the member is back on the page. Never on a timer, a blur or a hidden tab (2026-12-29):
//      the press that shows a resting layer restyles its whole subtree in its own frame.
// A kept board keeps the whole primitive (visibility, the box, `contain: strict`, `inert`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { createPortal } from 'react-dom'
import fs from 'node:fs'
import path from 'node:path'
import {
  boardLayerProps, BOARD_LAYER_CLASS, SLOT_HIDDEN_CLASS, HIDDEN_LAYER_SELECTOR, useLayerRest, useLayerFocusFixup,
  swapLayerDom, LAYER_REST_ATTR,
} from './boardLayer'
import { msSinceBoardInput, __resetKeptCatchUpForTests } from './boardVisibility'
import { legendContextKey } from './legendInk'

/** selector -> { property: value } of every rule in a stylesheet (comments dropped) */
function rules(file) {
  const css = fs.readFileSync(path.resolve(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const out = {}
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const decl = (out[m[1].trim()] ||= {})
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':')
      if (i > 0) decl[d.slice(0, i).trim()] = d.slice(i + 1).trim()
    }
  }
  return out
}
const LAYER_CSS = rules('./boardLayer.module.css')
const SLOT_CSS = rules('./doubleBuffer.module.css')
/** the stylesheet class a rendered class token names (CSS modules may hash it as `_name_<hash>`) */
const nameOf = (token) => Object.keys(LAYER_CSS).map((sel) => /^\.([\w-]+)$/.exec(sel)?.[1]).filter(Boolean)
  .find((n) => token === n || token.startsWith(`_${n}_`) || token.startsWith(`${n}_`))
const declared = (tokens) => Object.assign({}, ...tokens.map((t) => LAYER_CSS[`.${nameOf(t)}`] || {}))
// every property a chart could inherit: one of these on the toggled class restyles the layer's subtree
const INHERITED = ['visibility', 'pointer-events', 'color', 'cursor', 'direction', 'font', 'font-family', 'font-size', 'font-weight',
  'letter-spacing', 'line-height', 'text-align', 'text-rendering', 'user-select', '-webkit-user-select', 'white-space', 'word-spacing',
  'color-scheme', 'fill', 'stroke', 'list-style', 'text-transform', 'tab-size', 'quotes', 'caret-color', 'accent-color']

describe('a chart slot flip toggles one class of non-inherited properties', () => {
  const hidden = boardLayerProps(true, 'front', { keepLayout: true }).className.split(' ')
  const shown = boardLayerProps(false, 'front', { keepLayout: true }).className.split(' ')
  const toggled = hidden.filter((t) => !shown.includes(t))

  it('S1 (red first) the class a flip toggles declares a clip and nothing else: no inherited property, no box, no containment', () => {
    expect(toggled, 'the hidden layer carries no class the shown one lacks: the scan reads nothing').not.toEqual([])
    expect(toggled.map(nameOf), 'a toggled class has no rule in boardLayer.module.css').not.toContain(undefined)
    const decl = declared(toggled)
    for (const p of Object.keys(decl)) {
      expect(INHERITED, `${p} is inherited: toggling it restyles the layer's whole subtree`).not.toContain(p)
      expect(p.startsWith('--'), `${p}: a custom property is inherited`).toBe(false)
    }
    expect(decl).toEqual({ 'clip-path': 'inset(50%)' })
  })

  it('S2 the shown layer loses no class in a flip: the hidden layer is the shown one plus the one hidden class', () => {
    expect(shown.filter((t) => !hidden.includes(t))).toEqual([])
    expect(toggled).toEqual([SLOT_HIDDEN_CLASS])
    expect(toggled).not.toContain(BOARD_LAYER_CLASS)
    expect(boardLayerProps(true, 'front', { keepLayout: true }).inert).toBe(false)
    expect(boardLayerProps(true, 'front', { keepLayout: true })['aria-hidden']).toBe(true)
  })

  it('S3 the box is the slot layer\'s own, on both layers: absolute, inset 0, in the positioned slot', () => {
    expect(SLOT_CSS['.layer'].position).toBe('absolute')
    expect(SLOT_CSS['.layer'].inset).toBe('0')
    expect(SLOT_CSS['.slot'].position).toBe('relative')
    // "padding as before": the hidden layer took the slot's padding (`padding: inherit`), and the slot has none
    expect(Object.keys(SLOT_CSS['.slot']).filter((p) => p.startsWith('padding'))).toEqual([])
    expect(Object.keys(SLOT_CSS['.layer']).filter((p) => p.startsWith('padding'))).toEqual([])
  })

  // ⛔ NOT `contain: strict` (or layout / paint / content) ON THE SHOWN LAYER. Layout or paint containment makes the
  // layer the containing block of its `position: fixed` descendants and clips them, and a chart renders several IN
  // PLACE at viewport coordinates, not through a portal: the IPO "First trade" tag (StockChart -> IpoFirstTradeTag),
  // the drawing text editor, the drawing menu and its phone sheet (ChartDrawingOverlay), the keyboard help overlay.
  it('S4 (red first) the shown layer is no containing block: no containment, transform or filter on .layer', () => {
    expect(String(SLOT_CSS['.layer'].contain || '')).not.toMatch(/strict|content|layout|paint/)
    for (const p of ['transform', 'filter', 'perspective', 'will-change', 'container-type', 'backdrop-filter', 'content-visibility', 'clip-path', 'z-index', 'opacity']) {
      expect(SLOT_CSS['.layer'][p], `${p} on the shown layer makes it a containing block or a stacking context`).toBeUndefined()
    }
  })

  it('S5 HIDDEN_LAYER_SELECTOR matches a chart slot\'s hidden layer, a kept board\'s, and never the front', () => {
    const { container } = render(<div>
      <div {...boardLayerProps(true, 'layer', { keepLayout: true })}><button data-x="slot" /></div>
      <div {...boardLayerProps(true, 'pinned')}><button data-x="board" /></div>
      <div {...boardLayerProps(false, 'layer', { keepLayout: true })}><button data-x="front" /></div>
    </div>)
    expect(container.querySelector('[data-x="slot"]').closest(HIDDEN_LAYER_SELECTOR)).not.toBeNull()
    expect(container.querySelector('[data-x="board"]').closest(HIDDEN_LAYER_SELECTOR)).not.toBeNull()
    expect(container.querySelector('[data-x="front"]').closest(HIDDEN_LAYER_SELECTOR)).toBeNull()
  })
})

describe('the rest is CSS that can never hide a shown layer', () => {
  it('R1 (red first) visibility: hidden for a chart slot exists only as .slotLayerHidden[data-layer-rest]', () => {
    const restRules = Object.keys(LAYER_CSS).filter((sel) => sel.includes(LAYER_REST_ATTR))
    expect(restRules).toEqual([`.slotLayerHidden[${LAYER_REST_ATTR}]`])
    expect(LAYER_CSS[restRules[0]]).toEqual({ visibility: 'hidden', 'pointer-events': 'none' })
    expect(nameOf(SLOT_HIDDEN_CLASS)).toBe('slotLayerHidden')
  })
})

describe('the rest mark is bookkeeping, not colour', () => {
  // legendInk keys its cached answer on every ancestor attribute that could move a colour; keyed on the rest mark, a
  // layer that rests (or is shown again) would miss the cache and pay the legend probe's forced style recalc
  it('L1 (red first) the legend ink key of a chart is the same whether its layer rests or not', () => {
    const { container } = render(<div {...boardLayerProps(true, 'layer', { keepLayout: true })}><span data-x="legend" /></div>)
    const el = container.querySelector('[data-x="legend"]')
    const before = legendContextKey(el)
    el.parentElement.setAttribute(LAYER_REST_ATTR, '')
    expect(legendContextKey(el)).toBe(before)
    el.parentElement.setAttribute('data-theme', 'x')         // the control: an attribute that can move a colour is in the key
    expect(legendContextKey(el)).not.toBe(before)
  })
})

describe('a kept board is untouched: its hidden slot is still the whole primitive', () => {
  it('K1 the kept board\'s hidden classes declare the box, the containment and the two "not shown" properties', () => {
    const kept = boardLayerProps(true, 'pinned')
    expect(kept.inert).toBe(true)
    expect(kept.className.split(' ')).toContain(BOARD_LAYER_CLASS)
    expect(kept.className.split(' ')).not.toContain('pinned')
    expect(kept.className.split(' ')).not.toContain(SLOT_HIDDEN_CLASS)
    expect(declared(kept.className.split(' '))).toEqual({
      position: 'absolute', inset: '0', padding: 'inherit', 'box-sizing': 'border-box',
      visibility: 'hidden', 'pointer-events': 'none', contain: 'strict',
    })
  })
  it('K2 keepLayout without a shown class is the bare kept layer', () => {
    expect(boardLayerProps(true, undefined, { keepLayout: true }).className).toBe(boardLayerProps(true).className)
  })
})

// ── THE REST ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function useStore() {
  const [s] = useState(() => {
    const arr = []
    return { get: () => arr, fns: [0, 1, 2].map((i) => (el) => { arr[i] = el }) }
  })
  return s
}
// a slot as ChartWidget renders it: stable ref callbacks, a stable layerEls(), both hooks
function Slot({ front, n = 2, focusFront }) {
  const store = useStore()
  useLayerFocusFixup(front, store.get, focusFront)
  useLayerRest(front, store.get)
  return <div>{Array.from({ length: n }, (_, i) => (
    <div key={i} ref={store.fns[i]} data-l={i} {...boardLayerProps(i !== front, 'layer', { keepLayout: true })}><button data-b={i}>b{i}</button></div>
  ))}</div>
}
const layerEl = (c, i) => c.querySelector(`[data-l="${i}"]`)
const atRest = (c, i) => layerEl(c, i).hasAttribute(LAYER_REST_ATTR)
const T0 = 1_800_000_000_000
/** a key press on `el`, and what became of it */
const pressKey = (el, init) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  const after = vi.fn()
  document.addEventListener('keydown', after)
  act(() => { el.dispatchEvent(e) })
  document.removeEventListener('keydown', after)
  return { prevented: e.defaultPrevented, heardAfter: after.mock.calls.length }
}
const FIND = { key: 'f', ctrlKey: true }
const back = (type = 'focus') => act(() => { window.dispatchEvent(new Event(type)) })
// the page's frames, run by hand: `frame()` is one, and the zero timer after it (utils/afterPaint)
let frames = []
const frame = () => act(() => { frames.splice(0).forEach((cb) => cb(0)); vi.advanceTimersByTime(0) })
const holdFrames = () => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  __resetKeptCatchUpForTests()
}
const freeFrames = () => { cleanup(); back(); vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.unstubAllGlobals() }

describe('THE REST: nothing but a key that could reach a hidden layer takes it', () => {
  beforeEach(holdFrames)
  afterEach(freeFrames)
  const hide = (hidden) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })

  it('T1 (red first) reading for ten minutes, leaving the window, hiding the tab and coming back: the next flip finds its layer awake', () => {
    const r = render(<Slot front={0} n={3} />)
    const awake = (when) => expect([1, 2].map((i) => atRest(r.container, i)), when).toEqual([false, false])
    awake('at rest from its first commit')
    act(() => { vi.advanceTimersByTime(10 * 60_000) })
    awake('a timer took it')
    act(() => { window.dispatchEvent(new Event('blur')) })
    awake('the blur took it: the click that brings the focus back is the press')
    try {
      hide(true)
      act(() => { document.dispatchEvent(new Event('visibilitychange')); vi.advanceTimersByTime(60_000) })
      awake('the hidden tab took it')
    } finally { delete document.hidden }
    act(() => { document.dispatchEvent(new Event('visibilitychange')) }); back(); frame()
    awake('coming back took it')
    r.rerender(<Slot front={1} n={3} />)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect([0, 2].map((i) => atRest(r.container, i)), 'the layer the flip hid').toEqual([false, false])
  })

  const TAKERS = [FIND, { key: 'F', metaKey: true }, { key: 'g', ctrlKey: true }, { key: 'G', ctrlKey: true, shiftKey: true },
    { key: 'F3' }, { key: 'F3', shiftKey: true }, { key: 'Tab' }, { key: 'Tab', shiftKey: true }]
  it.each(TAKERS)('T2 (red first) %j rests every hidden layer of every slot at the key itself, never a shown one, and is only heard', (key) => {
    const a = render(<Slot front={0} n={3} />), b = render(<Slot front={1} />)
    const field = document.body.appendChild(document.createElement('input'))
    field.focus()                                                        // from inside a text field too
    try {
      expect(pressKey(field, key)).toEqual({ prevented: false, heardAfter: 1 })
      expect([0, 1, 2].map((i) => atRest(a.container, i))).toEqual([false, true, true])
      expect([0, 1].map((i) => atRest(b.container, i))).toEqual([true, false])
    } finally { field.remove() }
  })

  it.each([{ key: 'a', ctrlKey: true }, { key: 'A', metaKey: true }])('T2b (red first) select-all (%j) rests them from the page, never from a text field: there it takes the field alone', (key) => {
    const r = render(<Slot front={0} />)
    const field = document.body.appendChild(document.createElement('input'))
    field.focus()
    try {
      expect(pressKey(field, key)).toEqual({ prevented: false, heardAfter: 1 })
      expect(atRest(r.container, 1), 'a member who retypes a ticker pays for it at the next switch').toBe(false)
      field.blur()
      expect(pressKey(document.body, key)).toEqual({ prevented: false, heardAfter: 1 })
      expect([0, 1].map((i) => atRest(r.container, i))).toEqual([false, true])
    } finally { field.remove() }
  })

  it('T3 no other key takes it: a list walk, a typed ticker, a find letter alone, another chord', () => {
    const r = render(<Slot front={0} />)
    for (const key of [{ key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: 'f' }, { key: 'g' }, { key: 'a' }, { key: 'F', shiftKey: true }, { key: 'Enter' }, { key: 'Escape' },
      { key: 'Control', ctrlKey: true }, { key: 'k', ctrlKey: true }, { key: 'f', ctrlKey: true, altKey: true }, { key: 'a', ctrlKey: true, altKey: true }, { key: 'Tab', altKey: true }, { key: 'Tab', ctrlKey: true }]) {
      pressKey(document.body, key)
      expect(atRest(r.container, 1), JSON.stringify(key)).toBe(false)
    }
  })

  it.each(['focus', 'pointerdown'])('T4 (red first) the member is back (%s): one layer a frame wakes, none in that task', (type) => {
    const rs = [0, 1, 2].map(() => render(<Slot front={0} />))
    const resting = () => rs.filter((r) => atRest(r.container, 1)).length
    pressKey(document.body, FIND)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(resting(), 'a timer woke one while the find bar may be open').toBe(3)
    back(type)
    expect(resting(), 'a restyle in the very task of the press').toBe(3)
    const seen = [1, 2, 3, 4].map(() => { frame(); return resting() })
    expect(seen).toEqual([2, 1, 0, 0])
  })

  it('T5 a find pressed while they wake rests them all again, until the member is back again', () => {
    const rs = [0, 1, 2].map(() => render(<Slot front={0} />))
    const resting = () => rs.filter((r) => atRest(r.container, 1)).length
    pressKey(document.body, FIND); back(); frame()
    expect(resting()).toBe(2)
    pressKey(document.body, FIND)
    frame(); frame()
    expect(resting(), 'the first return went on waking them under the open find bar').toBe(3)
    back(); frame(); frame(); frame()
    expect(resting()).toBe(0)
  })

  it('T6 a flip while they rest: the layer shown drops the mark in the flip, the one that hid takes none', () => {
    const r = render(<Slot front={0} />)
    pressKey(document.body, FIND)
    r.rerender(<Slot front={1} />)
    expect([atRest(r.container, 0), atRest(r.container, 1)]).toEqual([false, false])
    expect(layerEl(r.container, 0).className.split(' ')).toContain(SLOT_HIDDEN_CLASS)
    expect(layerEl(r.container, 1).className.split(' ')).not.toContain(SLOT_HIDDEN_CLASS)
    pressKey(document.body, FIND)                          // ...and the next find rests the one hidden NOW
    expect([atRest(r.container, 0), atRest(r.container, 1)]).toEqual([true, false])
  })

  it('T7 a layer mounted later rests too, and a slot that unmounted is left alone', () => {
    const r = render(<Slot front={0} n={2} />)
    r.rerender(<Slot front={0} n={3} />)
    const late = layerEl(r.container, 2)
    pressKey(document.body, FIND)
    expect(late.hasAttribute(LAYER_REST_ATTR)).toBe(true)
    late.removeAttribute(LAYER_REST_ATTR)
    r.unmount()
    pressKey(document.body, FIND)
    expect(late.hasAttribute(LAYER_REST_ATTR), 'an unmounted slot is still held').toBe(false)
  })

  it('T8 (red first) a layer the board swapped out before React rendered it rests, the one it swapped in does not', () => {
    const r = render(<Slot front={0} />)
    swapLayerDom(layerEl(r.container, 0), layerEl(r.container, 1))
    pressKey(document.body, FIND)
    expect([0, 1].map((i) => atRest(r.container, i))).toEqual([true, false])
  })
})

describe('focus never stays in a clipped layer', () => {
  beforeEach(() => { __resetKeptCatchUpForTests() })
  it('C4 (red first) focus that lands in a hidden layer later (a Tab, a script) moves to the front', () => {
    let host
    const focusFront = vi.fn(() => host.querySelector('[data-b="0"]').focus())
    const r = render(<Slot front={0} focusFront={focusFront} />)
    host = r.container
    host.querySelector('[data-b="1"]').focus()
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(host.querySelector('[data-b="0"]'))
  })
  it('C5 a focusFront that cannot take the focus still leaves nothing focused in the hidden layer', () => {
    const r = render(<Slot front={0} focusFront={() => {}} />)
    const b1 = r.container.querySelector('[data-b="1"]')
    b1.focus()
    expect(document.activeElement).not.toBe(b1)
  })
  it('C6 focus inside the front is left alone, and after a flip the redirect follows the new front', () => {
    const focusFront = vi.fn()
    const r = render(<Slot front={0} focusFront={focusFront} />)
    r.container.querySelector('[data-b="0"]').focus()
    expect(focusFront).not.toHaveBeenCalled()
    document.activeElement.blur()
    r.rerender(<Slot front={1} focusFront={focusFront} />)
    r.container.querySelector('[data-b="1"]').focus()
    expect(focusFront).not.toHaveBeenCalled()
    r.container.querySelector('[data-b="0"]').focus()
    expect(focusFront).toHaveBeenCalledTimes(1)
  })
  it('C7 (red first) focus landing in a clipped layer puts THAT layer to rest at once: the next Tab cannot land there again', () => {
    const r = render(<Slot front={0} n={3} focusFront={() => {}} />)
    r.container.querySelector('[data-b="1"]').focus()
    expect([1, 2].map((i) => atRest(r.container, i)), 'only the layer the focus landed in').toEqual([true, false])
  })
})

// ── (review of #3671) A POPPED-OUT DESK IS ANOTHER WINDOW ─────────────────────────────────────────────────────────────
// popout/PopoutWindow.jsx portals the same widgets into `window.open()`'s document. Its focus is not the main
// document's `activeElement`, and its keys never reach the page's input clock or the shortcut registry. Here the other window is an iframe: a second document with its own `defaultView`.
describe('a popped-out desk: the layer\'s own document and window', () => {
  let frame
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    __resetKeptCatchUpForTests()
    frame = document.createElement('iframe')
    document.body.appendChild(frame)
  })
  afterEach(() => { cleanup(); frame.remove(); vi.useRealTimers() })   // the portal leaves its window before the window goes
  const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })
  const pdoc = () => frame.contentDocument
  const Popped = (props) => createPortal(<Slot {...props} />, pdoc().body)

  it('P1 (red first) after a flip in a pop-out, focus inside the layer that hid moves to the front', async () => {
    const focusFront = vi.fn(() => pdoc().querySelector('[data-b="1"]').focus())
    const r = render(<Popped front={0} focusFront={focusFront} />)
    const b0 = pdoc().querySelector('[data-b="0"]')
    b0.focus()
    expect(pdoc().activeElement).toBe(b0)
    expect(document.activeElement).not.toBe(b0)   // the fixture can fail: the main document does not name it
    await act(async () => { r.rerender(<Popped front={1} focusFront={focusFront} />) })
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(pdoc().activeElement).toBe(pdoc().querySelector('[data-b="1"]'))
  })

  it('P2 (red first) a flip in a pop-out is a press for the input clock; a mount and a render that flips nothing are none', () => {
    const r = render(<Popped front={0} />)
    r.rerender(<Popped front={0} />)
    tick(5000)
    expect(msSinceBoardInput()).toBe(Infinity)
    r.rerender(<Popped front={1} />)              // the pop-out's arrow key never reached the clock
    tick(200)
    expect(msSinceBoardInput()).toBe(200)
  })

  it('P3 CONTROL: a flip in the main window leaves the clock to its keys', () => {
    const r = render(<Slot front={0} />)
    r.rerender(<Slot front={1} />)
    expect(msSinceBoardInput()).toBe(Infinity)
  })
})
