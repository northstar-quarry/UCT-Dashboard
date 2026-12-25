// (2026-12-23, R3) THE PAINTED SLOT: a double-buffered slot's hidden layer stays painted (opacity 0, its own composited layer,
// under the front) so a flip is a compositor change, not the first paint of the incoming chart (slow-device profile 12-23 §3:
// paint 9-17 + layerize 6-8 + prepaint 4-5 ms of every prepared flip's frame were the hidden layer's first paint).
// jsdom paints nothing: these rails hold the CSS contract and the GPU-memory budget. The paint saving itself is measured in
// a browser (the PR's synthetic trace; the slow rig's --trace A/B).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useState } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import {
  boardLayerProps, swapLayerDom, SLOT_HIDDEN_CLASS, PAINTED_SLOT_CLASS, PAINTED_SLOTS_MAX, PAINTED_SLOT_KEY,
  PAINTED_SLOT_MIN_DEVICE_GB, paintedSlotAllowed, paintedSlotMeasuredSlow, acquirePaintedSlot, paintedSlotCount, paintedSlotWaiting, usePaintedSlot,
  __resetPaintedSlotsForTests, useLayerRest, LAYER_REST_MS, LAYER_REST_ATTR, restLayersNow, __resetLayerRestForTests,
} from './boardLayer'
import { noteBoardInput, __resetKeptCatchUpForTests, notePressRenderCost, __resetPressRenderForTests } from './boardVisibility'
import { slowPressDevice, PRESS_RENDER_SLOW_MS } from './pressBoard'
import { createLegendInk } from './engine/legendInk'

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
const CSS = rules('./boardLayer.module.css')
const INHERITED = ['visibility', 'pointer-events', 'color', 'cursor', 'font', 'font-size', 'line-height', 'user-select', 'white-space']
const MARKS = '[data-layer-overlay], [aria-modal="true"], [data-escape-layer], [data-sheet-panel]'
const GATE = `.paintedSlot:not(:has(${MARKS}))`
const BOTH = `${GATE} > *`
const HIDDEN = `${GATE} > .slotLayerHidden`
const fakeStorage = (v) => ({ getItem: (k) => (k === PAINTED_SLOT_KEY ? v : null) })

beforeEach(() => { __resetPressRenderForTests(); __resetPaintedSlotsForTests() })
afterEach(() => { cleanup(); __resetPressRenderForTests(); __resetPaintedSlotsForTests() })

describe('the painted slot CSS', () => {
  it('C1 exactly two rules name the painted slot, both only while the slot holds no open in-place overlay', () => {
    const sels = Object.keys(CSS).filter((s) => s.includes('paintedSlot'))
    expect(sels.sort()).toEqual([BOTH, HIDDEN].sort())
  })
  it('C6 (negative, review of #6232 F2) hover and focus never change a painted slot: no painted rule names :hover or :focus', () => {
    for (const sel of Object.keys(CSS).filter((s) => s.includes('paintedSlot'))) expect(sel).not.toMatch(/:hover|:focus/)
  })
  it('C7 the gate names every open-layer mark of lib/topLayer.js, plus data-layer-overlay', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../lib/topLayer.js'), 'utf8')
    const layers = /const LAYERS = '([^']+)'/.exec(src)[1].split(',').map((x) => x.trim())
    expect(layers.length).toBeGreaterThan(0)
    for (const m of [...layers, '[data-layer-overlay]']) expect(MARKS.split(', ')).toContain(m)
  })
  it('C8 a slot matches the painted gate with no overlay, stops matching while one is open, matches again once it closes', () => {
    const slot = document.createElement('div'); slot.className = 'paintedSlot'
    const layer = document.createElement('div'); slot.append(layer); document.body.append(slot)
    const gate = GATE
    expect(slot.matches(gate)).toBe(true)
    for (const [k, v] of [['data-layer-overlay', ''], ['aria-modal', 'true'], ['data-escape-layer', ''], ['data-sheet-panel', '']]) {
      const ov = document.createElement('div'); ov.setAttribute(k, v); layer.append(ov)
      expect(slot.matches(gate), `${k} open`).toBe(false)
      ov.remove()
      expect(slot.matches(gate), `${k} closed`).toBe(true)
    }
    const other = document.createElement('div'); other.setAttribute('aria-modal', 'false'); layer.append(other)
    expect(slot.matches(gate), 'aria-modal="false" is no open overlay').toBe(true)
    slot.remove()
  })
  it('C9 the in-place overlays carry a mark (pattern panel, drawing menu + text editor, keyboard help, IPO tag)', () => {
    const read = (f) => fs.readFileSync(path.resolve(__dirname, f), 'utf8')
    expect(read('./PatternSidePanel.jsx')).toMatch(/className=\{styles\.backdrop\} onClick=\{onClose\} data-layer-overlay=""/)
    expect(read('./ChartDrawingOverlay.jsx').match(/data-layer-overlay=""/g)?.length).toBe(2)
    expect(read('./KeyboardHelpOverlay.jsx')).toMatch(/aria-modal="true"/)
    expect(read('./IpoFirstTradeTag.jsx')).toMatch(/data-escape-layer=""/)
  })
  it('C2 BOTH layers carry the compositing (never toggled by a flip): will-change opacity + z-index, nothing else', () => {
    expect(CSS[BOTH]).toEqual({ 'will-change': 'opacity', 'z-index': '1' })
  })
  it('C3 the hidden layer is painted but invisible and UNDER the front (hit testing goes to the front)', () => {
    expect(CSS[HIDDEN]).toEqual({ 'clip-path': 'none', opacity: '0', 'z-index': '0' })
    expect(Number(CSS[HIDDEN]['z-index'])).toBeLessThan(Number(CSS[BOTH]['z-index']))
  })
  it('C4 (negative) no painted rule declares an inherited or custom property: a flip still restyles two elements', () => {
    for (const sel of [BOTH, HIDDEN]) {
      for (const p of Object.keys(CSS[sel])) {
        expect(INHERITED, `${sel} ${p}`).not.toContain(p)
        expect(p.startsWith('--')).toBe(false)
      }
    }
  })
  it('C5 (negative) a slot that is not painted keeps the clip, and the rest still hides a painted one', () => {
    expect(CSS['.slotLayerHidden']).toEqual({ 'clip-path': 'inset(50%)' })
    expect(CSS['.slotLayerHidden[data-layer-rest]']).toEqual({ visibility: 'hidden', 'pointer-events': 'none' })
  })
})

describe('the painted class lives on the slot, never on a layer', () => {
  it('L1 boardLayerProps never renders it, shown or hidden', () => {
    for (const hidden of [true, false]) {
      expect(String(boardLayerProps(hidden, 'layer', { keepLayout: true }).className).split(' ')).not.toContain(PAINTED_SLOT_CLASS)
    }
  })
  it('L2 a flip (swapLayerDom) toggles only the hidden class on the layers and leaves the slot\'s class alone', () => {
    const slot = document.createElement('div')
    slot.className = `slot ${PAINTED_SLOT_CLASS}`
    const a = document.createElement('div'); a.className = `layer ${SLOT_HIDDEN_CLASS}`
    const b = document.createElement('div'); b.className = 'layer'
    slot.append(a, b); document.body.append(slot)
    swapLayerDom(b, a)
    expect(slot.className).toBe(`slot ${PAINTED_SLOT_CLASS}`)
    expect(a.className).toBe('layer')
    expect(b.className).toBe(`layer ${SLOT_HIDDEN_CLASS}`)
    slot.remove()
  })
})

describe('the GPU-memory budget', () => {
  it('B1 at most PAINTED_SLOTS_MAX slots a page; a release frees one; the same owner is counted once', () => {
    const owners = Array.from({ length: PAINTED_SLOTS_MAX + 1 }, () => ({}))
    const rel = owners.slice(0, PAINTED_SLOTS_MAX).map((o) => acquirePaintedSlot(o, { nav: {}, storage: null }))
    expect(rel.every((r) => typeof r === 'function')).toBe(true)
    expect(acquirePaintedSlot(owners[PAINTED_SLOTS_MAX], { nav: {}, storage: null })).toBe(null)
    expect(typeof acquirePaintedSlot(owners[0], { nav: {}, storage: null })).toBe('function')
    expect(paintedSlotCount()).toBe(PAINTED_SLOTS_MAX)
    rel[0]()
    expect(paintedSlotCount()).toBe(PAINTED_SLOTS_MAX - 1)
    expect(typeof acquirePaintedSlot(owners[PAINTED_SLOTS_MAX], { nav: {}, storage: null })).toBe('function')
  })
  it('B2 the kill / A-B switch: localStorage uct.paintedSlot = "0" paints none; any other value does not stop it', () => {
    expect(paintedSlotAllowed({}, fakeStorage('0'))).toBe(false)
    expect(acquirePaintedSlot({}, { nav: {}, storage: fakeStorage('0') })).toBe(null)
    expect(paintedSlotAllowed({}, fakeStorage('1'))).toBe(true)
    expect(paintedSlotAllowed({}, fakeStorage(null))).toBe(true)
  })
  it('B3 a device reporting less than PAINTED_SLOT_MIN_DEVICE_GB paints none; at the floor, above it or unreported it does', () => {
    expect(paintedSlotAllowed({ deviceMemory: PAINTED_SLOT_MIN_DEVICE_GB / 2 }, null)).toBe(false)
    expect(paintedSlotAllowed({ deviceMemory: PAINTED_SLOT_MIN_DEVICE_GB }, null)).toBe(true)
    expect(paintedSlotAllowed({ deviceMemory: 8 }, null)).toBe(true)
    expect(paintedSlotAllowed({}, null)).toBe(true)
  })
  it('B3b (2026-12-24, cloud A/B c-r3g) the slow device class (4 GB, the rig\'s slow tier) keeps the clip', () => {
    expect(PAINTED_SLOT_MIN_DEVICE_GB).toBe(8)
    expect(paintedSlotAllowed({ deviceMemory: 4 }, null)).toBe(false)
    expect(acquirePaintedSlot({}, { nav: { deviceMemory: 4 }, storage: null })).toBe(null)
  })
  it('B4 a page that MEASURES slow paints none from then on, even if the measure dips back (latched until reload)', () => {
    let slow = false
    const probe = () => slow
    expect(paintedSlotAllowed({}, null, probe)).toBe(true)
    slow = true
    expect(paintedSlotAllowed({}, null, probe)).toBe(false)
    expect(acquirePaintedSlot({}, { nav: {}, storage: null, probe })).toBe(null)
    slow = false
    expect(paintedSlotAllowed({}, null, probe)).toBe(false)
    expect(paintedSlotMeasuredSlow(probe)).toBe(true)
  })
  it('B5 the default probe is pressBoard.slowPressDevice (the hidden pre-renders\' median over PRESS_RENDER_SLOW_MS)', () => {
    expect(paintedSlotAllowed({}, null)).toBe(true)
    for (let i = 0; i < 3; i++) notePressRenderCost(PRESS_RENDER_SLOW_MS + 30)
    expect(slowPressDevice()).toBe(true)
    expect(paintedSlotAllowed({}, null)).toBe(false)
  })
})

function Slot({ on }) {
  const cls = usePaintedSlot(on)
  return <div data-slot="" className={cls || undefined} />
}

describe('usePaintedSlot', () => {
  it('H1 a double-buffered slot gets the class and holds a token; unmount releases it', () => {
    const r = render(<Slot on />)
    expect(r.container.querySelector('[data-slot]').className).toBe(PAINTED_SLOT_CLASS)
    expect(paintedSlotCount()).toBe(1)
    r.unmount()
    expect(paintedSlotCount()).toBe(0)
  })
  it('H2 (negative) a slot with the double buffer off gets no class and takes no token', () => {
    const r = render(<Slot on={false} />)
    expect(r.container.querySelector('[data-slot]').className).toBe('')
    expect(paintedSlotCount()).toBe(0)
  })
  it('H4 (review of #6232 F6) a slot refused for want of a token takes the next one released', () => {
    function Board({ n }) { return <div>{Array.from({ length: n }, (_, i) => <Slot key={i} on />)}</div> }
    function Host() { const [first, setFirst] = useState(true); Host.drop = () => setFirst(false); return <div>{first ? <Slot on /> : null}<Board n={PAINTED_SLOTS_MAX} /></div> }
    const r = render(<Host />)
    const cls = () => [...r.container.querySelectorAll('[data-slot]')].map((e) => e.className)
    expect(cls().filter((c) => c === PAINTED_SLOT_CLASS).length).toBe(PAINTED_SLOTS_MAX)
    expect(cls()[PAINTED_SLOTS_MAX]).toBe('')
    expect(paintedSlotWaiting()).toBe(1)
    act(() => { Host.drop() })
    expect(cls().length).toBe(PAINTED_SLOTS_MAX)
    expect(cls().every((c) => c === PAINTED_SLOT_CLASS)).toBe(true)
    expect(paintedSlotWaiting()).toBe(0)
    expect(globalThis.__uctPaintedSlots).toMatchObject({ count: PAINTED_SLOTS_MAX, max: PAINTED_SLOTS_MAX, waiting: 0, allowed: true })
  })
  it('H5 (F7) the A/B readout window.__uctPaintedSlots follows the tokens', () => {
    const r = render(<Slot on />)
    expect(globalThis.__uctPaintedSlots).toMatchObject({ count: 1, waiting: 0 })
    expect('deviceMemory' in globalThis.__uctPaintedSlots).toBe(true)
    r.unmount()
    expect(globalThis.__uctPaintedSlots.count).toBe(0)
  })
  it('H6 a page that measures slow drops the class and the token at the slot\'s next render (the clip again)', () => {
    const r = render(<Slot on />)
    const slot = () => r.container.querySelector('[data-slot]').className
    expect(slot()).toBe(PAINTED_SLOT_CLASS)
    expect(paintedSlotCount()).toBe(1)
    for (let i = 0; i < 3; i++) notePressRenderCost(PRESS_RENDER_SLOW_MS + 30)
    act(() => { r.rerender(<Slot on />) })
    expect(slot()).toBe('')
    expect(paintedSlotCount()).toBe(0)
    expect(globalThis.__uctPaintedSlots).toMatchObject({ count: 0, allowed: false, measuredSlow: true })
    // a fresh slot on the same page is refused too
    const r2 = render(<Slot on />)
    expect(r2.container.querySelector('[data-slot]').className).toBe('')
  })
  it('H3 (negative) past the budget a slot stays clipped (no class); turning the buffer off drops class and token', () => {
    const r = render(<div>{Array.from({ length: PAINTED_SLOTS_MAX + 1 }, (_, i) => <Slot key={i} on />)}</div>)
    const cls = [...r.container.querySelectorAll('[data-slot]')].map((e) => e.className)
    expect(cls.filter((c) => c === PAINTED_SLOT_CLASS).length).toBe(PAINTED_SLOTS_MAX)
    expect(cls[PAINTED_SLOTS_MAX]).toBe('')
    act(() => { r.rerender(<div>{Array.from({ length: PAINTED_SLOTS_MAX + 1 }, (_, i) => <Slot key={i} on={false} />)}</div>) })
    expect([...r.container.querySelectorAll('[data-slot]')].every((e) => e.className === '')).toBe(true)
    expect(paintedSlotCount()).toBe(0)
  })
})

// ── F3: a painted slot's hidden layer is never rested by the timer (it stays painted through a pause) ─────────────────────
function RestSlot({ front, painted }) {
  const [els] = useState(() => [])
  const [fns] = useState(() => [0, 1].map((i) => (el) => { els[i] = el }))
  useLayerRest(front, () => els)
  return <div className={painted ? PAINTED_SLOT_CLASS : undefined}>{[0, 1].map((i) => (
    <div key={i} ref={fns[i]} data-l={i} {...boardLayerProps(i !== front, 'layer', { keepLayout: true })} />
  ))}</div>
}
describe('the rest in a painted slot (review of #6232 F3)', () => {
  const T0 = 1_800_000_000_000
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); __resetKeptCatchUpForTests(); __resetLayerRestForTests() })
  afterEach(() => { vi.useRealTimers(); __resetLayerRestForTests() })
  const tick = (ms) => act(() => { vi.advanceTimersByTime(ms) })
  const rested = (c, i) => c.querySelector(`[data-l="${i}"]`).hasAttribute(LAYER_REST_ATTR)
  it('R1 the timer never rests a painted slot\'s hidden layer; a blur (the find bar) still does at once', () => {
    noteBoardInput(T0)
    const r = render(<RestSlot front={0} painted />)
    tick(LAYER_REST_MS * 3)
    expect(rested(r.container, 1)).toBe(false)
    act(() => { restLayersNow() })
    expect(rested(r.container, 1)).toBe(true)
  })
  it('R2 (negative, the control) the same slot unpainted rests on the timer as before', () => {
    noteBoardInput(T0)
    const r = render(<RestSlot front={0} painted={false} />)
    tick(LAYER_REST_MS * 3)
    expect(rested(r.container, 1)).toBe(true)
  })
  it('R3 a flip in a painted slot: the layer that hid is not rested on the timer either, and the shown one leaves the at-once set', () => {
    noteBoardInput(T0)
    const r = render(<RestSlot front={0} painted />)
    noteBoardInput(Date.now()); r.rerender(<RestSlot front={1} painted />)
    tick(LAYER_REST_MS * 3)
    expect(rested(r.container, 0)).toBe(false)
    expect(rested(r.container, 1)).toBe(false)
    act(() => { restLayersNow() })
    expect(rested(r.container, 0)).toBe(true)
    expect(rested(r.container, 1), 'the front is never rested').toBe(false)
  })
})

// ── F1: the legend ink of a chart flipped in is re-read (the flip changes only the layer's attributes) ────────────────────
describe('legend ink follows the layer (review of #6232 F1)', () => {
  const flush = () => new Promise((res) => setTimeout(res, 0))
  function build() {
    const slot = document.createElement('div')
    const a = document.createElement('div'); a.setAttribute('data-db-layer', 'front'); a.className = 'layer'
    const b = document.createElement('div'); b.setAttribute('data-db-layer', 'shadow'); b.className = `layer ${SLOT_HIDDEN_CLASS}`
    const legend = document.createElement('div'); legend.textContent = 'AAPL D'; b.append(legend)
    const pane = document.createElement('div'); b.append(pane)
    slot.append(a, b); document.body.append(slot)
    const ink = createLegendInk(() => [legend])
    ink.linesIn(pane)
    const heard = vi.fn()
    ink.listen(heard)
    return { slot, a, b, ink, heard }
  }
  it('I1 a flip that shows the legend\'s layer makes its ink stale', async () => {
    const t = build()
    swapLayerDom(t.a, t.b)
    await flush()
    expect(t.heard).toHaveBeenCalled()
    t.ink.dispose(); t.slot.remove()
  })
  it('I2 the layer resting (or leaving the rest) makes it stale too: the rested-layer case', async () => {
    const t = build()
    t.b.setAttribute(LAYER_REST_ATTR, '')
    await flush()
    expect(t.heard).toHaveBeenCalledTimes(1)
    t.ink.dispose(); t.slot.remove()
  })
  it('I3 (negative) an unrelated attribute on the layer does not', async () => {
    const t = build()
    t.b.setAttribute('data-unrelated', '1')
    t.b.setAttribute('title', 'x')
    await flush()
    expect(t.heard).not.toHaveBeenCalled()
    t.ink.dispose(); t.slot.remove()
  })
})
