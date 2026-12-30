// app/src/components/chart/PlacedPriceHandles.test.jsx: the grip that moves a price set on the chart.
import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import PlacedPriceHandles from './PlacedPriceHandles'
import { placedPricesOf } from './pinePick'

afterEach(cleanup)

// a pane 400 px high, 200 at the top and 100 at the bottom: 4 px a point; a 600 px plot
const chartKit = () => {
  let top = 200
  const pane = { getHeight: () => 400 }
  const series = {
    priceToCoordinate: (p) => (top - p) * 4, coordinateToPrice: (y) => top - y / 4,
    options: () => ({ priceFormat: { minMove: 0.05 } }), priceFormatter: () => ({ format: (v) => v.toFixed(2) }), getPane: () => pane,
  }
  const range = []
  let drawn = true
  const answer = series.priceToCoordinate
  series.priceToCoordinate = (p) => (drawn ? answer(p) : null)
  const scale = { width: () => 600, getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
    subscribeVisibleLogicalRangeChange: (f) => range.push(f), unsubscribeVisibleLogicalRangeChange: () => {} }
  const chart = { timeScale: () => scale, priceScale: () => ({ width: () => 0 }), chartElement: () => null }
  return { chartRef: { current: chart }, seriesRef: { current: series }, moveTo: (t) => { top = t; range.forEach((f) => f()) },
    between: (on) => { drawn = !on; range.forEach((f) => f()) } }
}
const item = (over = {}) => ({ id: 'i1|level', instanceId: 'i1', key: 'level', label: 'Level', name: 'Placed', value: 150, ...over })
const mount = (items = [item()]) => {
  const kit = chartKit()
  const onSet = vi.fn()
  const onUndo = vi.fn()
  const ui = (list) => <PlacedPriceHandles chartRef={kit.chartRef} seriesRef={kit.seriesRef} items={list} onSet={onSet} onUndo={onUndo} />
  const r = render(ui(items))
  return { ...kit, onSet, onUndo, again: (list) => r.rerender(ui(list)), grips: () => [...r.container.querySelectorAll('[data-placed-price]')],
    guide: () => r.container.querySelector('[data-placed-guide]') }
}
const yOf = (el) => Number(/translate\([-\d.]+px, ([-\d.]+)px\)/.exec(el.style.transform)[1])
const xOf = (el) => Number(/translate\(([-\d.]+)px/.exec(el.style.transform)[1])
const at = (y, more = {}) => ({ clientX: 590, clientY: y, pointerId: 7, button: 0, ...more })

describe('a price set on the chart, moved by hand', () => {
  it('PH1 the grip stands at the price, names the setting, and follows the scale; off the pane there is none', () => {
    const t = mount()
    const [g] = t.grips()
    expect(yOf(g)).toBe(200)
    expect(g.getAttribute('aria-label')).toBe('Level, Placed')
    expect(g.textContent).toBe('Level 150.00')
    t.moveTo(160)
    expect(yOf(g)).toBe(40)
    t.moveTo(140)
    expect(g.style.display, 'above the pane').toBe('none')
    t.moveTo(200)
    expect(g.style.display).toBe('flex')
  })

  it('PH2 a drag moves it with a guide, rounds to the scale’s step, and writes once, on release', () => {
    const t = mount()
    const [g] = t.grips()
    fireEvent.pointerDown(g, at(203))
    fireEvent.pointerMove(g, at(180))
    fireEvent.pointerMove(g, at(163.4))
    expect(yOf(g), 'held where it was gripped, 3 px below its middle').toBe(160)
    expect(t.guide().style.display).toBe('block')
    expect(g.textContent).toBe('Level 159.90')
    expect(t.onSet, 'nothing is written while it moves').not.toHaveBeenCalled()
    fireEvent.pointerUp(g, at(163.4))
    expect(t.onSet.mock.calls).toEqual([['i1', 'level', 159.9]])
    expect(t.guide().style.display).toBe('none')
    t.again([item({ value: 159.9 })])
    expect(yOf(g)).toBe(160)
  })

  it('PH3 a press without a move writes nothing; a refused value puts it back', () => {
    const t = mount()
    const [g] = t.grips()
    fireEvent.pointerDown(g, at(200)); fireEvent.pointerMove(g, at(202)); fireEvent.pointerUp(g, at(202))
    expect(t.onSet).not.toHaveBeenCalled()
    fireEvent.pointerDown(g, at(200)); fireEvent.pointerMove(g, at(240)); fireEvent.pointerUp(g, at(240))
    expect(t.onSet).toHaveBeenCalledTimes(1)
    expect(yOf(g), 'the caller kept 150').toBe(200)
  })

  it('PH4 Escape, or a pointer the browser takes away, puts it back without a write', () => {
    const t = mount()
    const [g] = t.grips()
    fireEvent.pointerDown(g, at(200)); fireEvent.pointerMove(g, at(100))
    fireEvent.keyDown(g, { key: 'Escape' })
    expect(yOf(g)).toBe(200)
    fireEvent.pointerUp(g, at(100))
    fireEvent.pointerDown(g, at(200)); fireEvent.pointerMove(g, at(100)); fireEvent.pointerCancel(g, at(100))
    expect(yOf(g)).toBe(200)
    expect(t.onSet).not.toHaveBeenCalled()
  })

  it('PH5 it stays inside the pane, and another finger does not move it', () => {
    const t = mount()
    const [g] = t.grips()
    fireEvent.pointerDown(g, at(200)); fireEvent.pointerMove(g, at(300, { pointerId: 9 }))
    expect(yOf(g)).toBe(200)
    fireEvent.pointerMove(g, at(-500)); fireEvent.pointerUp(g, at(-500))
    expect(t.onSet.mock.calls).toEqual([['i1', 'level', 200]])
  })

  it('PH6 the arrow keys move it a step, ten with Shift, written once when the key is let go; the chart never hears them', () => {
    const t = mount()
    const [g] = t.grips()
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    fireEvent.keyDown(g, { key: 'ArrowUp' }); fireEvent.keyDown(g, { key: 'ArrowUp' })
    fireEvent.keyDown(g, { key: 'ArrowUp', shiftKey: true })
    expect(g.textContent).toBe('Level 150.60')
    expect(t.onSet).not.toHaveBeenCalled()
    fireEvent.keyUp(g, { key: 'ArrowUp' })
    fireEvent.keyDown(g, { key: 'ArrowDown' }); fireEvent.blur(g)
    expect(t.onSet.mock.calls).toEqual([['i1', 'level', 150.6], ['i1', 'level', 149.95]])
    expect(heard).not.toHaveBeenCalled()
    document.removeEventListener('keydown', heard)
  })

  it('PH9 a grip that holds the keyboard keeps it: through a redraw, and while its price is off the pane', () => {
    const t = mount()
    const [g] = t.grips()
    g.focus()
    t.between(true)
    expect(g.style.display, 'the chart answers nothing for a moment').toBe('flex')
    t.between(false); t.moveTo(140)
    expect([g.style.display, g.style.opacity]).toEqual(['flex', '0'])
    t.moveTo(200)
    expect(g.style.opacity).toBe('')
  })

  it('PH10 Ctrl+Z on a grip takes back the indicator change, Ctrl+Y or Shift puts it again; never while it is held', () => {
    const t = mount()
    const [g] = t.grips()
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    fireEvent.keyDown(g, { key: 'z', ctrlKey: true }); fireEvent.keyDown(g, { key: 'y', ctrlKey: true })
    fireEvent.keyDown(g, { key: 'Z', metaKey: true, shiftKey: true }); fireEvent.keyDown(g, { key: 'z' })
    expect(t.onUndo.mock.calls).toEqual([[false], [true], [true]])
    expect(heard, 'only the bare z').toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', heard)
    fireEvent.pointerDown(g, at(200)); fireEvent.pointerMove(g, at(100)); fireEvent.keyDown(g, { key: 'z', ctrlKey: true })
    expect(t.onUndo).toHaveBeenCalledTimes(3)
  })

  it('PH7 two prices close together stand side by side', () => {
    const t = mount([item(), item({ id: 'i1|stop', key: 'stop', label: 'Stop', value: 149 }), item({ id: 'i1|far', key: 'far', label: 'Far', value: 120 })])
    const [a, b, c] = t.grips().map(xOf)
    expect(b).toBeLessThan(a)
    expect(c).toBe(a)
  })
})

describe('which prices have a grip', () => {
  const def = { compute: { kind: 'script' }, meta: { name: 'Plan' }, inputs: [
    { key: 'entry', label: 'Entry', type: 'float', pick: 'price' }, { key: 'stop', label: 'Stop', type: 'float', pick: 'price' },
    { key: 'len', label: 'Length', type: 'int' }] }
  const inst = (over) => ({ instanceId: 'a', defId: 'd', inputs: { entry: 10, len: 5 }, ...over })
  const of = (list, shown) => placedPricesOf(list, () => def, (id) => list.find((i) => i.instanceId === id && !i.removed) || null, shown)

  it('PH8 the ones that are set, on an indicator that is shown', () => {
    expect(of([inst()])).toEqual([{ id: 'a|entry', instanceId: 'a', key: 'entry', clears: true, label: 'Entry', name: 'Plan', value: 10 }])
    expect(of([inst({ inputs: { entry: 10, stop: 9 } })]).map((p) => p.key)).toEqual(['entry', 'stop'])
    expect(of([inst({ hidden: true })])).toEqual([])
    expect(of([inst({ removed: true })])).toEqual([])
    expect(of([inst()], () => false), 'not on this timeframe').toEqual([])
    expect(placedPricesOf([inst()], () => null, () => inst())).toEqual([])
  })

  it('PH11 Delete takes a price that can be off away; one a pasted script waits for stays', () => {
    const t = mount([item({ clears: true })])
    fireEvent.keyDown(t.grips()[0], { key: 'Delete' })
    expect(t.onSet.mock.calls).toEqual([['i1', 'level', null]])
    t.again([item({ clears: false })])
    fireEvent.keyDown(t.grips()[0], { key: 'Delete' })
    expect(t.onSet).toHaveBeenCalledTimes(1)
  })
})
