// (2026-11-29, zero shifts: rig 46308953737 saw every board widget move x +99 / w +22 after the board painted at
// WidthProvider's default 1280 px) the grid's FIRST committed layout, before the browser can paint, has the real width.
// Rendered with flushSync and no act(): layout effects run inside the commit, passive effects (and any observer callback)
// do not, which is the line between "before the paint" and "after it". The CONTROL is react-grid-layout's own
// WidthProvider, which this test must catch at 1280.
import React from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { WidthProvider } from 'react-grid-layout'
import syncWidthProvider, { DEFAULT_GRID_WIDTH, contentWidthOf } from './syncWidthProvider'

const REAL = 1437
function Grid({ innerRef, width }) {
  return <div ref={innerRef} data-grid="" data-w={width} />
}

describe('the board grid has its real width at its first paint', () => {
  let host, root, desc, prevAct
  beforeEach(() => {
    prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.hasAttribute && this.hasAttribute('data-grid') ? REAL : 0 } })
    host = document.createElement('div'); document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    flushSync(() => root.unmount()); host.remove()
    if (desc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', desc)
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
  })
  const shown = () => Number(host.querySelector('[data-grid]').getAttribute('data-w'))

  it('syncWidthProvider: the measured width is committed in the same task as the mount', () => {
    const G = syncWidthProvider(Grid)
    flushSync(() => root.render(<G />))
    expect(shown()).toBe(REAL)
  })

  it('CONTROL: react-grid-layout\'s WidthProvider commits 1280 first (the board painted at the wrong width)', () => {
    const G = WidthProvider(Grid)
    flushSync(() => root.render(<G />))
    expect(shown()).toBe(DEFAULT_GRID_WIDTH)
  })

  it('no layout (a width of 0): WidthProvider\'s own default, never 0', () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 0 } })
    const G = syncWidthProvider(Grid)
    flushSync(() => root.render(<G />))
    expect(shown()).toBe(DEFAULT_GRID_WIDTH)
  })
})

describe('contentWidthOf', () => {
  it('is the content box: the client width less the horizontal padding', () => {
    const el = document.createElement('div')
    el.style.paddingLeft = '6px'; el.style.paddingRight = '4px'
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 500 })
    expect(contentWidthOf(el)).toBe(490)
    expect(contentWidthOf(null)).toBe(0)
  })
})

// the board uses it, and measures its rows before the paint too (a source rail: jsdom lays nothing out)
import workspaceSrc from '../ChartsWorkspace.jsx?raw'
describe('the /charts board', () => {
  it('wraps its grid in syncWidthProvider, never react-grid-layout\'s WidthProvider', () => {
    expect(workspaceSrc).toMatch(/const ResponsiveGridLayout = syncWidthProvider\(Responsive\)/)
    expect(workspaceSrc).not.toMatch(/(?<!sync)WidthProvider\(/)
  })
  it('measures the row height in a layout effect', () => {
    expect(workspaceSrc).toMatch(/useLayoutEffect\(\(\) => \{\n\s+const el = bodyRef\.current\n\s+if \(!el \|\| typeof ResizeObserver === 'undefined'\) return\n\s+const measure = \(\) => \{/)
  })
})
