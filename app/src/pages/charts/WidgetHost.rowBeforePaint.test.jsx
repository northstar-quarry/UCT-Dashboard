// (2026-11-29, zero shifts: rig 46313061437, a watchlist's body moved y -36 / h +36 after every open) a widget's title-row
// content (useUctHeaderSlot) is IN the frame's title row at the widget's first committed layout, before the browser can
// paint: the first fit is read in WidgetHost's layout effect, not left to its ResizeObserver's callback. Rendered with
// flushSync and no act(): layout effects run inside the commit, passive effects and observer callbacks do not.
import React from 'react'
import { createPortal, flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import { useUctHeaderSlot } from './uctHeaderSlot'

vi.mock('./widgets/ChartWidget', () => ({ default: () => null }))
vi.mock('./widgets/WatchlistWidget', () => ({
  default: function RowWidget() {
    const slot = useUctHeaderSlot('rows')
    const row = <div data-testid="the-row">tabs</div>
    return slot ? createPortal(row, slot) : <div data-testid="in-body">{row}</div>
  },
}))
const { default: WidgetHost } = await import('./WidgetHost')
const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }

describe('a widget\'s title row is in the header at its first paint', () => {
  let host, root, prevAct, desc
  beforeEach(() => {
    prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    // a laid-out header, wide enough for one row; an observer that never calls back (as before the paint)
    desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 600 } })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    host = document.createElement('div'); document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    flushSync(() => root.unmount()); host.remove()
    if (desc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', desc)
    vi.unstubAllGlobals()
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
  })

  it('the row is in the UCT title-row slot in the same task as the mount', () => {
    flushSync(() => root.render(
      <WorkspaceContext.Provider value={ws}>
        <WidgetHost widget={{ id: 'w-wl', type: 'watchlist', color: 'A', opts: {} }} uctFrame onRemove={() => {}} onColorChange={() => {}} />
      </WorkspaceContext.Provider>,
    ))
    const row = host.querySelector('[data-testid="the-row"]')
    expect(row).not.toBeNull()
    expect(row.closest('[data-uct-slot]')).not.toBeNull()
    expect(host.querySelector('[data-testid="in-body"]')).toBeNull()
  })
})
