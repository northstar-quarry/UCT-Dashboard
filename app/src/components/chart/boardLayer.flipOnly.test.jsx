// (2026-12-01) A DOUBLE-BUFFERED CHART SLOT'S FLIP RESTYLES TWO ELEMENTS, NOT TWO SUBTREES.
// The 4x-throttled invalidation trace of master (cloud rig run 46749700741): the only style roots of an arrow press are
// the two chart layers gaining or losing the hidden-layer class, and 1,504-2,834 elements are restyled for it, 40-95 ms
// of style in the frame that shows the press. Two causes, two steps:
//   1. the class carried the layer's BOX too (`position`, `inset`, `padding: inherit`, `box-sizing`, `contain: strict`):
//      every press turned both layers into, and back out of, a containing block, a stacking context and a paint clip.
//      The box is now the slot's own `.layer` (doubleBuffer.module.css), the same on both layers always.
//   2. the class hid with INHERITED properties (`visibility`, `pointer-events`), and Blink restyles the whole subtree of
//      an element whose inherited property changes. The class a flip toggles (`.slotLayerHidden`) is now a clip, and
//      `visibility: hidden` follows in idle time (THE REST, useLayerRest), so find-in-page still never matches a hidden
//      layer's text once the member has stopped.
// A kept board keeps the whole primitive (visibility, the box, `contain: strict`, `inert`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { createPortal } from 'react-dom'
import fs from 'node:fs'
import path from 'node:path'
import {
  boardLayerProps, BOARD_LAYER_CLASS, SLOT_HIDDEN_CLASS, HIDDEN_LAYER_SELECTOR, useLayerRest, useLayerFocusFixup,
  LAYER_REST_MS, LAYER_REST_ATTR, LAYER_REST_IDLE_TIMEOUT_MS, LAYER_REST_FRAME_TIMEOUT_MS, layerRestStats, restLayersNow, __resetLayerRestForTests,
} from './boardLayer'
import { noteBoardInput, __resetKeptCatchUpForTests } from './boardVisibility'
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

describe('useLayerRest: visibility: hidden follows a flip only once the member has stopped', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    __resetKeptCatchUpForTests()
    __resetLayerRestForTests()
  })
  afterEach(() => { vi.useRealTimers() })
  const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })
  /** a press now, and the flip it makes */
  const press = (r, front, n) => { noteBoardInput(Date.now()); r.rerender(<Slot front={front} n={n} />) }

  it('T1 (red first) the flip itself puts no layer to rest: the layer that hid is only clipped, the one shown carries no mark', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    tick(LAYER_REST_MS + 100)
    expect(atRest(r.container, 1), 'the shadow rests once the member has stopped').toBe(true)
    press(r, 1)
    expect(atRest(r.container, 1), 'the layer shown still carries the rest mark').toBe(false)
    expect(atRest(r.container, 0), 'the flip put the old front to rest: a subtree restyle in the frame of the press').toBe(false)
    expect(layerEl(r.container, 0).className.split(' ')).toContain(SLOT_HIDDEN_CLASS)
    expect(layerEl(r.container, 1).className.split(' ')).not.toContain(SLOT_HIDDEN_CLASS)
  })

  it('T2a (red first at 300 ms) a member walking a list, a press every 1.5 s, never finds the incoming layer at rest', () => {
    // the cloud rig's own dwell: at 300 ms every one of these presses un-rested a whole layer in its frame
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    let front = 0
    for (let i = 0; i < 6; i++) {
      tick(1500)
      expect(atRest(r.container, 1 - front), `press ${i}: the layer about to be shown is at rest`).toBe(false)
      front = 1 - front
      press(r, front)
    }
    expect(layerRestStats().rested).toBe(0)
    tick(LAYER_REST_MS + 100)   // ...and once the member has stopped, it rests
    expect(atRest(r.container, 1 - front)).toBe(true)
  })

  it('T2 (red first) LAYER_REST_MS after the last press the hidden layer rests; not before', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    tick(LAYER_REST_MS + 100)
    press(r, 1)
    tick(LAYER_REST_MS - 20)
    expect(atRest(r.container, 0)).toBe(false)
    tick(60)
    expect(atRest(r.container, 0)).toBe(true)
    expect(atRest(r.container, 1)).toBe(false)
  })

  it('T3 (red first) any press puts the rest off: held and rapid flips never take it', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    tick(LAYER_REST_MS + 100)
    const before = layerRestStats().rested
    let front = 0
    for (let k = 0; k < 20; k++) {
      front = 1 - front
      press(r, front)
      tick(120)
      expect(atRest(r.container, 0) || atRest(r.container, 1), `flip ${k}: a layer rested ${120} ms after a press`).toBe(false)
    }
    expect(layerRestStats().rested).toBe(before)
    // ...and a press that is no flip (a key elsewhere, a pointer press) holds it off too
    tick(150); noteBoardInput(Date.now()); tick(LAYER_REST_MS - 50)
    expect(atRest(r.container, 1 - front)).toBe(false)
    tick(100)
    expect(atRest(r.container, 1 - front)).toBe(true)
  })

  it('T4 a layer that MOUNTS hidden in a quiet spell rests at once; one that mounts within a press\'s spell waits', () => {
    const r = render(<Slot front={0} n={1} />)             // no press yet on this page: quiet
    r.rerender(<Slot front={0} n={2} />)
    expect(atRest(r.container, 1)).toBe(true)
    expect(layerRestStats().atOnce).toBe(1)
    noteBoardInput(Date.now())
    r.rerender(<Slot front={0} n={3} />)
    expect(atRest(r.container, 2)).toBe(false)
    tick(LAYER_REST_MS + 50)
    expect(atRest(r.container, 2)).toBe(true)
  })

  it('T5 (red first) the window losing focus (the find bar takes it) rests every waiting layer at once', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} n={3} />)
    expect(atRest(r.container, 1)).toBe(false)
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(atRest(r.container, 1)).toBe(true)
    expect(atRest(r.container, 2)).toBe(true)
    expect(atRest(r.container, 0)).toBe(false)
    expect(layerRestStats().pending).toBe(0)
  })

  it('T6 one layer per frame: a board of slots never restyles every hidden subtree in one task', () => {
    noteBoardInput(T0)
    const rs = [0, 1, 2, 3].map(() => render(<Slot front={0} />))
    const rested = () => rs.filter((r) => atRest(r.container, 1)).length
    tick(LAYER_REST_MS - 10)
    expect(rested()).toBe(0)
    tick(11)
    expect(rested(), 'the first quiet task rested more than one layer').toBe(1)
    tick(200)
    expect(rested()).toBe(4)
  })

  it('T6b a rest that is due waits for an idle main thread, and a press that comes meanwhile puts it off again', () => {
    const idle = []
    vi.stubGlobal('requestIdleCallback', (fn) => { idle.push(fn); return idle.length })
    try {
      noteBoardInput(T0)
      const r = render(<Slot front={0} />)
      tick(LAYER_REST_MS + 50)
      expect(atRest(r.container, 1), 'the rest ran in the timer task, in front of whatever the main thread was doing').toBe(false)
      expect(idle.length).toBe(1)
      noteBoardInput(Date.now())                            // a press while it waited
      act(() => { idle.shift()() })
      expect(atRest(r.container, 1)).toBe(false)
      tick(LAYER_REST_MS + 50)
      expect(idle.length).toBe(1)
      act(() => { idle.shift()() })
      expect(atRest(r.container, 1)).toBe(true)
    } finally { vi.unstubAllGlobals() }
  })

  it('T7 the shown layer is never marked, even by a rest that was queued for it before it was shown', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    tick(100)
    press(r, 1)                                            // layer 1 was waiting for its rest: now it is the front
    tick(LAYER_REST_MS + 200)
    expect(atRest(r.container, 1)).toBe(false)
    expect(atRest(r.container, 0)).toBe(true)
    restLayersNow()
    expect(atRest(r.container, 1)).toBe(false)
  })

  it('T8 a slot that unmounts leaves nothing waiting', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    expect(layerRestStats().pending).toBe(1)
    r.unmount()
    expect(layerRestStats().pending).toBe(0)
    tick(LAYER_REST_MS + 100)
    expect(layerRestStats().rested).toBe(0)
  })
})

describe('focus never stays in a clipped layer', () => {
  beforeEach(() => { __resetKeptCatchUpForTests(); __resetLayerRestForTests() })
  it('C4 (red first) focus that lands in a hidden layer later (a Tab, a script) moves to the front', () => {
    let host
    const focusFront = vi.fn(() => host.querySelector('[data-b="0"]').focus())
    noteBoardInput(Date.now())                              // within a press's spell: the hidden layer is clipped, not at rest
    const r = render(<Slot front={0} focusFront={focusFront} />)
    host = r.container
    host.querySelector('[data-b="1"]').focus()
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(host.querySelector('[data-b="0"]'))
  })
  it('C5 a focusFront that cannot take the focus still leaves nothing focused in the hidden layer', () => {
    noteBoardInput(Date.now())
    const r = render(<Slot front={0} focusFront={() => {}} />)
    const b1 = r.container.querySelector('[data-b="1"]')
    b1.focus()
    expect(document.activeElement).not.toBe(b1)
  })
  it('C6 focus inside the front is left alone, and after a flip the redirect follows the new front', () => {
    const focusFront = vi.fn()
    noteBoardInput(Date.now())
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
})

// ── (review of #3671) A POPPED-OUT DESK IS ANOTHER WINDOW ─────────────────────────────────────────────────────────────
// popout/PopoutWindow.jsx portals the same widgets into `window.open()`'s document. Its focus is not the main
// document's `activeElement`, its blur and its tab visibility are its own, and its keys never reach the page's input
// clock. Here the other window is an iframe: a second document with its own `defaultView`.
describe('a popped-out desk: the layer\'s own document and window', () => {
  let frame
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    __resetKeptCatchUpForTests()
    __resetLayerRestForTests()
    frame = document.createElement('iframe')
    document.body.appendChild(frame)
  })
  afterEach(() => { cleanup(); frame.remove(); vi.useRealTimers() })   // the portal leaves its window before the window goes
  const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })
  const pdoc = () => frame.contentDocument
  const Popped = (props) => createPortal(<Slot {...props} />, pdoc().body)
  const pAtRest = (i) => pdoc().querySelector(`[data-l="${i}"]`).hasAttribute(LAYER_REST_ATTR)

  it('P1 (red first) after a flip in a pop-out, focus inside the layer that hid moves to the front', async () => {
    const focusFront = vi.fn(() => pdoc().querySelector('[data-b="1"]').focus())
    noteBoardInput(T0)
    const r = render(<Popped front={0} focusFront={focusFront} />)
    const b0 = pdoc().querySelector('[data-b="0"]')
    b0.focus()
    expect(pdoc().activeElement).toBe(b0)
    expect(document.activeElement).not.toBe(b0)   // the fixture can fail: the main document does not name it
    await act(async () => { r.rerender(<Popped front={1} focusFront={focusFront} />) })
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(pdoc().activeElement).toBe(pdoc().querySelector('[data-b="1"]'))
  })

  it('P2 (red first) the pop-out losing focus rests ITS waiting layers, and only its', () => {
    noteBoardInput(T0)
    const main = render(<Slot front={0} />)
    render(<Popped front={0} />)
    expect(pAtRest(1)).toBe(false)
    act(() => { frame.contentWindow.dispatchEvent(new Event('blur')) })
    expect(pAtRest(1)).toBe(true)
    expect(atRest(main.container, 1)).toBe(false)
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(atRest(main.container, 1)).toBe(true)
  })

  it('P3 (red first) a flip in a pop-out is a press: the layer that hid waits its own quiet spell out', () => {
    const r = render(<Popped front={0} />)        // a quiet mount: layer 1 rests at once
    expect(pAtRest(1)).toBe(true)
    tick(5000)
    r.rerender(<Popped front={1} />)              // the pop-out's arrow key never reached the page's input clock
    tick(200)
    r.rerender(<Popped front={0} />)
    tick(LAYER_REST_MS - 200 + 20)                // the first flip's timer is due: layer 1 hid only 120 ms ago
    expect(pAtRest(1), 'a layer hidden 120 ms ago rested in the middle of the member\'s presses').toBe(false)
    tick(LAYER_REST_MS)
    expect(pAtRest(1)).toBe(true)
  })
})

describe('the rest clock: every way it can stall or be skipped', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    __resetKeptCatchUpForTests()
    __resetLayerRestForTests()
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })
  const hide = (hidden) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })

  it('Q1 the tab hiding rests every waiting layer at once', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} n={3} />)
    try {
      hide(true)
      expect(atRest(r.container, 1)).toBe(false)
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      expect(atRest(r.container, 1)).toBe(true)
      expect(atRest(r.container, 2)).toBe(true)
    } finally { delete document.hidden }
  })

  it('Q1b the tab coming BACK rests nothing by itself', () => {
    noteBoardInput(T0)
    const r = render(<Slot front={0} />)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })   // document.hidden is false
    expect(atRest(r.container, 1)).toBe(false)
  })

  it('Q2 (red first) a frame that never comes (the tab hid after it was asked for) does not stall the queue', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1)   // asked for, never run
    noteBoardInput(T0)
    const rs = [0, 1, 2].map(() => render(<Slot front={0} />))
    const rested = () => rs.filter((r) => atRest(r.container, 1)).length
    tick(LAYER_REST_MS + 1)
    expect(rested()).toBe(1)
    tick(LAYER_REST_FRAME_TIMEOUT_MS + 5)
    expect(rested()).toBe(2)
    tick(LAYER_REST_FRAME_TIMEOUT_MS + 5)
    expect(rested()).toBe(3)
    // ...and a layer queued after that still rests (the pump is not left armed)
    noteBoardInput(Date.now())
    const late = render(<Slot front={0} />)
    tick(LAYER_REST_MS + 1)
    expect(atRest(late.container, 1)).toBe(true)
  })

  it('Q3 in a hidden tab the queue steps on a plain timer (no frame is asked for)', () => {
    const raf = vi.fn(() => 1)
    vi.stubGlobal('requestAnimationFrame', raf)
    noteBoardInput(T0)
    const rs = [0, 1].map(() => render(<Slot front={0} />))
    try {
      hide(true)
      tick(LAYER_REST_MS + 1)
      tick(20)
      expect(rs.filter((r) => atRest(r.container, 1)).length).toBe(2)
      expect(raf).not.toHaveBeenCalled()
    } finally { delete document.hidden }
  })

  it('Q4 a rest that is due waits for idle at most LAYER_REST_IDLE_TIMEOUT_MS', () => {
    const asked = []
    vi.stubGlobal('requestIdleCallback', (fn, opts) => { asked.push(opts); return 1 })
    noteBoardInput(T0)
    render(<Slot front={0} />)
    tick(LAYER_REST_MS + 1)
    expect(asked).toEqual([{ timeout: LAYER_REST_IDLE_TIMEOUT_MS }])
    expect(LAYER_REST_IDLE_TIMEOUT_MS).toBe(2000)
  })

  it('Q5 (red first) focus landing in a clipped layer puts THAT layer to rest at once: the next Tab cannot land there again', () => {
    noteBoardInput(Date.now())
    const r = render(<Slot front={0} n={3} focusFront={() => {}} />)
    expect(atRest(r.container, 1)).toBe(false)
    r.container.querySelector('[data-b="1"]').focus()
    expect(atRest(r.container, 1)).toBe(true)
    expect(atRest(r.container, 2), 'only the layer the focus landed in').toBe(false)
    expect(layerRestStats().atOnce).toBe(1)
  })
})
