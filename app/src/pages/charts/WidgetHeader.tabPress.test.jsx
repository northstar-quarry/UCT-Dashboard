// ⚡ (2026-12-04, the owner's board: a tab press 40-112 ms, its click handler 17-55 ms) A TAB PRESS DOES NOT MEASURE THE STRIP
// AND DOES NOT RENDER THE HEADER TWICE. The strip is measured when its tabs change; its chevron state is stored only when it
// changed.
//   P1 a press (activeIndex changes, the tabs array is a NEW array with the same tabs): no scrollWidth read
//   P2 CONTROL: a tab added is measured (the chevrons still learn about overflow)
//   P3 a measure that finds the same chevron state stores nothing (no extra render)
// Mutation proof: deps back to [showTabs, tabs, activeIndex] -> P1 red; the same-value guard in setScroll removed -> P3 red;
// the measure dropped from the effect -> P2 red.
import { Profiler } from 'react'
import { render, act } from '@testing-library/react'
import { vi, afterEach } from 'vitest'
import WidgetHeader from './WidgetHeader'

let reads = 0
const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')
Object.defineProperty(Element.prototype, 'scrollWidth', { configurable: true, get() { reads += 1; return 0 } })
afterEach(() => { reads = 0 })
const T = (n) => Array.from({ length: n }, (_, i) => ({ id: i ? `t${i}` : 'base', label: `Tab ${i}` }))
const el = (tabs, activeIndex, onRender = () => {}) => (
  <Profiler id="h" onRender={onRender}>
    <WidgetHeader label="W" color="A" onColorChange={() => {}} onRemove={() => {}} tabs={tabs} activeIndex={activeIndex} onSelectTab={() => {}} />
  </Profiler>
)

test('P1 a tab press reads no scrollWidth', () => {
  const r = render(el(T(3), 0))
  reads = 0
  r.rerender(el(T(3), 1))
  r.rerender(el(T(3), 2))
  expect(reads).toBe(0)
})

test('P2 control: a tab added is measured', () => {
  const r = render(el(T(3), 0))
  reads = 0
  r.rerender(el(T(4), 0))
  expect(reads).toBeGreaterThan(0)
})

test('P3 a measure that finds the same chevron state commits nothing', () => {
  const onRender = vi.fn()
  const r = render(el(T(3), 0, onRender))
  onRender.mockClear()
  const strip = [...r.container.querySelectorAll('*')].find((n) => n.scrollLeft !== undefined && n.getAttribute('role') === 'tablist') || r.container.querySelector('[class*="tabStrip"], [class*="tabs"]')
  expect(strip, 'NON-VACUITY: the strip').toBeTruthy()
  act(() => { strip.dispatchEvent(new Event('scroll')) })
  expect(onRender, 'the same chevron state: no commit').toHaveBeenCalledTimes(0)
})

afterAll(() => { if (desc) Object.defineProperty(Element.prototype, 'scrollWidth', desc) })
