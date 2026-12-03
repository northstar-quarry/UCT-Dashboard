// (2026-11-29, zero shifts: rig 46313061437, Add widget / Tools moved +336 px and +-40 px after the board painted; cause: the
// Layout Dock's lane width and overflow fit were written from its ResizeObserver's callback, whose update renders after
// the paint) the dock's FIRST committed layout, before the browser can paint, has the lane at its tabs' natural width and
// the final visible count. flushSync without act(): layout effects run in the commit, observer callbacks never do here.
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LayoutDock from './LayoutDock'

vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => true, loading: false }),
  parsePref: (raw, fb) => { if (raw == null) return fb; try { return JSON.parse(raw) } catch { return fb } },
}))

const ENTRIES = [{ id: 1, name: 'Main Trading', scope: 'user' }, { id: 2, name: 'Breadth', scope: 'user' }, { id: 3, name: 'Swing', scope: 'user' }]
const TAB_W = 100, NEW_W = 28

describe('the Layout Dock is fitted before its first paint', () => {
  let host, root, prevAct, saved
  beforeEach(() => {
    prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    saved = { ow: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'), cw: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth') }
    // a laid-out dock: every tab 100 px, the + 28 px; the lane is 1000 px wide (room for every tab)
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return this.getAttribute('aria-label') === 'New layout' ? NEW_W : (this.parentElement && this.parentElement.getAttribute('aria-hidden') === 'true' ? TAB_W : 0) } })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1000 } })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    host = document.createElement('div'); document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    flushSync(() => root.unmount()); host.remove()
    for (const [k, d] of [['offsetWidth', saved.ow], ['clientWidth', saved.cw]]) if (d) Object.defineProperty(HTMLElement.prototype, k, d)
    vi.unstubAllGlobals()
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
  })

  it('the lane has the natural width of its tabs, in the mount\'s own commit', () => {
    flushSync(() => root.render(<LayoutDock entries={ENTRIES} activeId={1} onOpen={() => {}} />))
    const lane = host.querySelector('[aria-label="New layout"]').parentElement
    // 3 tabs + the + (28) + its 10 px gap, +1: LayoutDock's own formula
    expect(lane.style.width).toBe(`${3 * TAB_W + NEW_W + 10 + 1}px`)
  })

  // ⚡ (2026-12-01, scoreboard 46714318726: the fit was 44-188 ms of every timeframe press, a forced layout inside the
  // press's commit) a re-render with EQUAL tabs (a new entries array, as every preference write hands it) reads no layout;
  // a renamed tab or the dirty dot does
  it('re-renders with equal tabs measure nothing; a rename and the dirty dot measure again', () => {
    let reads = 0
    const d = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { reads += 1; return d.get.call(this) } })
    flushSync(() => root.render(<LayoutDock entries={ENTRIES} activeId={1} onOpen={() => {}} />))
    expect(reads).toBeGreaterThan(0)
    reads = 0
    for (let i = 0; i < 5; i++) flushSync(() => root.render(<LayoutDock entries={ENTRIES.map((e) => ({ ...e }))} activeId={1} onOpen={() => {}} />))
    expect(reads).toBe(0)
    flushSync(() => root.render(<LayoutDock entries={ENTRIES.map((e) => ({ ...e }))} activeId={1} dirty onOpen={() => {}} />))
    expect(reads).toBeGreaterThan(0)
    reads = 0
    flushSync(() => root.render(<LayoutDock entries={ENTRIES.map((e) => (e.id === 2 ? { ...e, name: 'Breadth two' } : { ...e }))} activeId={1} dirty onOpen={() => {}} />))
    expect(reads).toBeGreaterThan(0)
  })
})
