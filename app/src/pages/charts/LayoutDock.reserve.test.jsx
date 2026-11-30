// (2026-11-30, zero shifts: diag 46404788794) THE DOCK'S LANE HOLDS ITS REMEMBERED WIDTH. The dock painted empty
// while the layout list loaded, then its tabs pushed the toolbar 332-336 px; tabs measured in the fallback font widened
// 2 px each when the page's font loaded (the 4 px nudges).
//   D1 while the list (or the preferences) is loading, the lane holds the remembered width, in the first commit
//   D2 the page's font still loading and the same tabs: the remembered width, not the fallback-font measurement
//   D3 font loaded, list in: the measured width, and it is remembered for the next document
//   D4 other tabs than remembered (font still loading): the measured width (a stale width never stands for other tabs)
//   D5 (review of #3433) per MEMBER: another member's width on this device is never reserved; no member: measured
//   D6 (review of #3433, N2) the newest DOCK_WIDTH_MEMBERS_MAX members are kept BY RECENCY: rewriting an old member keeps it
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LayoutDock from './LayoutDock'
import { DOCK_WIDTH_MEMBERS_MAX, DOCK_WIDTH_STORE_NAME, dockSigHash, writeDockWidth } from './layoutDockWidth'

vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => true, loading: false }),
  parsePref: (raw, fb) => { if (raw == null) return fb; try { return JSON.parse(raw) } catch { return fb } },
}))

const ENTRIES = [{ id: 1, name: 'Main Trading', scope: 'user' }, { id: 2, name: 'Breadth', scope: 'user' }]
const SIG = dockSigHash('1:Main Trading|2:Breadth|1|0')
const TAB_W = 100, NEW_W = 28
const MEASURED = 2 * TAB_W + NEW_W + 10   // LayoutDock's natural (tabs + the + + its gap)

describe('the Layout Dock lane holds its remembered width', () => {
  let host, root, prevAct, saved, fontsDesc
  const setFonts = (status) => {
    Object.defineProperty(document, 'fonts', { configurable: true, value: { status, ready: status === 'loaded' ? Promise.resolve() : new Promise(() => {}) } })
  }
  beforeEach(() => {
    prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    localStorage.clear()
    fontsDesc = Object.getOwnPropertyDescriptor(document, 'fonts')
    saved = { ow: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'), cw: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth') }
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return this.getAttribute('aria-label') === 'New layout' ? NEW_W : (this.parentElement && this.parentElement.getAttribute('aria-hidden') === 'true' ? TAB_W : 0) } })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1000 } })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    host = document.createElement('div'); document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    flushSync(() => root.unmount()); host.remove()
    for (const [k, d] of [['offsetWidth', saved.ow], ['clientWidth', saved.cw]]) if (d) Object.defineProperty(HTMLElement.prototype, k, d)
    if (fontsDesc) Object.defineProperty(document, 'fonts', fontsDesc); else delete document.fonts
    vi.unstubAllGlobals()
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
    localStorage.clear()
  })
  const lane = () => host.querySelector('[aria-label="New layout"]').parentElement
  const draw = (props) => flushSync(() => root.render(<LayoutDock activeId={1} memberId="u1" onOpen={() => {}} {...props} />))
  const remember = (rec, member = 'u1') => localStorage.setItem(DOCK_WIDTH_STORE_NAME, JSON.stringify({ members: [[member, rec]] }))

  it('D1 the list loading: the remembered width, in the first commit', () => {
    setFonts('loaded')
    remember({ sig: SIG, natural: 500 })
    draw({ entries: [], loading: true })
    expect(lane().style.width).toBe('501px')
  })
  it('D2 the font still loading, the same tabs: the remembered width', () => {
    setFonts('loading')
    remember({ sig: SIG, natural: MEASURED + 4 })
    draw({ entries: ENTRIES })
    expect(lane().style.width).toBe(`${MEASURED + 4 + 1}px`)
  })
  it('D3 font loaded and list in: the measured width, remembered for the next document', async () => {
    setFonts('loaded')
    draw({ entries: ENTRIES })
    expect(lane().style.width).toBe(`${MEASURED + 1}px`)
    await new Promise((r) => setTimeout(r, 0))
    expect(JSON.parse(localStorage.getItem(DOCK_WIDTH_STORE_NAME))).toEqual({ members: [['u1', { sig: SIG, natural: MEASURED }]] })
    // (review of #3433, N1) nothing readable: no layout name is stored, the signature is a 16-hex hash
    const raw = localStorage.getItem(DOCK_WIDTH_STORE_NAME)
    expect(raw).not.toMatch(/Main Trading|Breadth/)
    expect(SIG).toMatch(/^[0-9a-f]{16}$/)
  })
  it('D5 another member on this device, or no member: measured (a shared device never reserves another member width)', () => {
    setFonts('loaded')
    remember({ sig: SIG, natural: 500 }, 'u2')
    draw({ entries: [], loading: true })
    expect(lane().style.width).not.toBe('501px')
    flushSync(() => root.render(<LayoutDock activeId={1} memberId={null} entries={[]} loading onOpen={() => {}} />))
    expect(lane().style.width).not.toBe('501px')
    flushSync(() => root.render(<LayoutDock activeId={1} memberId="u2" entries={[]} loading onOpen={() => {}} />))
    expect(lane().style.width, 'NON-VACUITY: the member whose width it is').toBe('501px')
  })

  it('D4 other tabs than remembered: the measured width', () => {
    setFonts('loading')
    remember({ sig: dockSigHash('9:Other|1|0'), natural: 900 })
    draw({ entries: ENTRIES })
    expect(lane().style.width).toBe(`${MEASURED + 1}px`)
  })

  it('D6 the eviction is by recency: a member written again is the newest and is kept', () => {
    for (let i = 0; i < DOCK_WIDTH_MEMBERS_MAX; i++) writeDockWidth(`m${i}`, { sig: SIG, natural: 100 + i })
    writeDockWidth('m0', { sig: SIG, natural: 999 })                  // m0 is the newest now
    writeDockWidth('new', { sig: SIG, natural: 50 })                  // one past the cap: the OLDEST (m1) goes
    const ids = JSON.parse(localStorage.getItem(DOCK_WIDTH_STORE_NAME)).members.map(([id]) => id)
    expect(ids).toHaveLength(DOCK_WIDTH_MEMBERS_MAX)
    expect(ids).not.toContain('m1')
    expect(ids).toContain('m0')
    expect(ids.at(-1)).toBe('new')
  })
})
