// Pull to refresh (Today, Dashboard, Morning Wire, UCT 20, Alerts, Breadth) on a phone, and the haptic tick the phone
// app gives when a pull arms (uct-ios lane N: the site asks through the bridge by capability; a browser gets a short
// vibrate or nothing). Lane A1 (2026-12-22): rubber band, axis lock, chart and opt-out exclusions, the spinner held
// open until the refresh finishes, and the gesture taken from the page while a pull is live.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./mobile/haptics', () => ({ light: vi.fn(), default: {} }))

// The component decides "is this a touch device" once, at import: each test loads it fresh.
async function load({ touch = true } = {}) {
  vi.resetModules()
  if (touch) window.ontouchstart = null
  else delete window.ontouchstart
  const mod = await import('./PullToRefresh')
  const haptics = await import('./mobile/haptics')
  return { ...mod, PullToRefresh: mod.default, light: haptics.light }
}

function mount(PullToRefresh, onRefresh, props = {}) {
  render(
    <div data-testid="main">
      <PullToRefresh onRefresh={onRefresh} {...props}>
        <div data-testid="tile"><p>content</p></div>
        <div data-no-pull-refresh=""><p>own gesture</p></div>
        <canvas data-testid="chart" />
      </PullToRefresh>
    </div>,
  )
  return {
    main: screen.getByTestId('main'),
    tile: screen.getByTestId('tile'),
    ptr: screen.getByText('content').closest('[data-pull-to-refresh]'),
    target: screen.getByText('content'),
  }
}

const start = (el, y, x = 0) => fireEvent.touchStart(el, { touches: [{ clientY: y, clientX: x }] })
const move = (el, y, x = 0) => fireEvent.touchMove(el, { touches: [{ clientY: y, clientX: x }] })
// Release, and let the spinner's minimum time run out.
const end = async (el, ms = 1000) => {
  await act(async () => { fireEvent.touchEnd(el) })
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}
const indicator = (ptr) => ptr.firstElementChild
const content = (ptr) => ptr.lastElementChild

beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); delete window.ontouchstart })

describe('PullToRefresh on a touch device', () => {
  it('a pull past the threshold at the top ticks ONCE when it arms, and refreshes on release', async () => {
    const { PullToRefresh, light } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { ptr, target } = mount(PullToRefresh, onRefresh)
    start(target, 100)
    move(target, 180)                       // 80 px of finger = 40 px of pull: not armed yet
    expect(light).not.toHaveBeenCalled()
    expect(ptr.textContent).toContain('Pull')
    move(target, 230)                       // 65 px of pull: armed
    expect(light).toHaveBeenCalledTimes(1)
    expect(ptr.textContent).toContain('Release')
    move(target, 300)                       // further, back under, and over again: still one tick for this pull
    move(target, 150)
    move(target, 320)
    expect(light).toHaveBeenCalledTimes(1)
    await end(target)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('a short pull neither ticks nor refreshes, and the next pull can tick again', async () => {
    const { PullToRefresh, light } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { target } = mount(PullToRefresh, onRefresh)
    start(target, 100)
    move(target, 200)
    await end(target)
    expect(light).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
    start(target, 100)
    move(target, 260)
    await end(target)
    expect(light).toHaveBeenCalledTimes(1)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    start(target, 100)
    move(target, 260)
    expect(light).toHaveBeenCalledTimes(2)
  })

  it('does NOT pull while the page is scrolled: the scroller is an ancestor, not this container', async () => {
    const { PullToRefresh, light } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { main, ptr, target } = mount(PullToRefresh, onRefresh)
    main.scrollTop = 400                    // Layout's .main, scrolled into the page
    expect(ptr.scrollTop).toBe(0)           // the container itself never scrolls: reading it said "at the top"
    start(target, 100)
    move(target, 400)
    expect(ptr.textContent).toContain('Pull')
    expect(ptr.textContent).not.toContain('Release')
    await end(target)
    expect(light).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
    main.scrollTop = 0                      // back at the top: the same gesture pulls
    start(target, 100)
    move(target, 400)
    await end(target)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('does NOT pull while a scrollable tile under the finger is scrolled', async () => {
    const { PullToRefresh, light } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { tile, target } = mount(PullToRefresh, onRefresh)
    tile.scrollTop = 120
    start(target, 100)
    move(target, 400)
    await end(target)
    expect(light).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('scrolledAncestor names what is scrolled, and allows a few pixels of rest', async () => {
    const { PullToRefresh, scrolledAncestor } = await load()
    const { main, tile, target } = mount(PullToRefresh, vi.fn())
    expect(scrolledAncestor(target)).toBeNull()
    main.scrollTop = 5
    expect(scrolledAncestor(target)).toBeNull()
    main.scrollTop = 6
    expect(scrolledAncestor(target)).toBe(main)
    tile.scrollTop = 50
    expect(scrolledAncestor(target)).toBe(tile)
    expect(scrolledAncestor(null)).toBeNull()
  })

  it('a refresh that throws still lets go of the page', async () => {
    const { PullToRefresh } = await load()
    const onRefresh = vi.fn(() => Promise.reject(new Error('offline')))
    const { ptr, target } = mount(PullToRefresh, onRefresh)
    start(target, 100)
    move(target, 400)
    await end(target)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(ptr.textContent).toContain('Pull')
  })
})

describe('PullToRefresh feels native (lane A1)', () => {
  it('rubber band: half speed to the threshold, then resistance that never reaches the cap', async () => {
    const { pullFor, THRESHOLD, MAX_PULL } = await load()
    expect(pullFor(0)).toBe(0)
    expect(pullFor(-40)).toBe(0)
    expect(pullFor(80)).toBe(40)
    expect(pullFor(THRESHOLD * 2)).toBe(THRESHOLD)
    let prev = 0
    for (let f = 0; f <= 2000; f += 10) {
      const p = pullFor(f)
      expect(p).toBeGreaterThanOrEqual(prev)
      expect(p).toBeLessThan(MAX_PULL)
      prev = p
    }
    // past the threshold each extra finger pixel moves the page less than half a pixel
    expect(pullFor(300) - pullFor(200)).toBeLessThan(50)
    expect(pullFor(2000)).toBeGreaterThan(MAX_PULL - 5)
  })

  it('a sideways drag (a chart pan, a swipeable row) never pulls, even if it later turns downward', async () => {
    const { PullToRefresh, light } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { ptr, target } = mount(PullToRefresh, onRefresh)
    start(target, 100, 100)
    expect(move(target, 104, 130)).toBe(true) // sideways first: not prevented, the gesture is not ours
    move(target, 400, 130)
    expect(indicator(ptr).style.height).toBe('0px')
    await end(target)
    expect(light).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('an upward drag is a scroll, never a pull', async () => {
    const { PullToRefresh } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { target } = mount(PullToRefresh, onRefresh)
    start(target, 300)
    move(target, 280)
    move(target, 600)
    await end(target)
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('never starts on a chart canvas or a surface that opted out', async () => {
    const { PullToRefresh, refusesPull } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { ptr } = mount(PullToRefresh, onRefresh)
    for (const el of [screen.getByTestId('chart'), screen.getByText('own gesture')]) {
      expect(refusesPull(el)).toBe(true)
      start(el, 100)
      move(el, 400)
      expect(indicator(ptr).style.height).toBe('0px')
      await end(el)
    }
    expect(onRefresh).not.toHaveBeenCalled()
    expect(refusesPull(screen.getByText('content'))).toBe(false)
  })

  it('takes the gesture from the page only while it pulls (no bounce underneath)', async () => {
    const { PullToRefresh } = await load()
    const { target } = mount(PullToRefresh, vi.fn(() => Promise.resolve()))
    start(target, 100)
    expect(move(target, 104)).toBe(true)      // inside the axis slop: undecided, the page keeps it
    expect(move(target, 160)).toBe(false)     // a pull: default prevented
    expect(move(target, 220)).toBe(false)
    await end(target)
  })

  it('holds the spinner open until the refresh finishes, says so, and never less than MIN_SPIN_MS', async () => {
    const { PullToRefresh, THRESHOLD, MIN_SPIN_MS } = await load()
    let finish
    const onRefresh = vi.fn(() => new Promise((r) => { finish = r }))
    const { ptr, target } = mount(PullToRefresh, onRefresh)
    start(target, 100)
    move(target, 400)
    await act(async () => { fireEvent.touchEnd(target) })
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(ptr.hasAttribute('data-refreshing')).toBe(true)
    expect(indicator(ptr).style.height).toBe(`${THRESHOLD}px`)
    expect(content(ptr).style.transform).toContain(`${THRESHOLD}px`)
    expect(screen.getByRole('status').textContent).toBe('Refreshing')
    // a second pull while it refreshes does nothing
    start(target, 100)
    move(target, 400)
    await act(async () => { fireEvent.touchEnd(target) })
    expect(onRefresh).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(ptr.hasAttribute('data-refreshing')).toBe(true) // the data is not back yet
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    expect(ptr.hasAttribute('data-refreshing')).toBe(false)
    expect(screen.getByRole('status').textContent).toBe('Updated')
    expect(content(ptr).style.transform).toBe('none') // at rest: no transform (it would trap fixed children)

    // an instant refresh still shows the spinner for MIN_SPIN_MS
    onRefresh.mockImplementation(() => Promise.resolve())
    start(target, 100)
    move(target, 400)
    await act(async () => { fireEvent.touchEnd(target) })
    await act(async () => { await vi.advanceTimersByTimeAsync(MIN_SPIN_MS - 50) })
    expect(ptr.hasAttribute('data-refreshing')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(ptr.hasAttribute('data-refreshing')).toBe(false)
  })

  it('a refresh that never answers lets go of the page after MAX_SPIN_MS', async () => {
    const { PullToRefresh, MAX_SPIN_MS } = await load()
    const onRefresh = vi.fn(() => new Promise(() => {}))
    const { ptr, target } = mount(PullToRefresh, onRefresh)
    start(target, 100)
    move(target, 400)
    await end(target, MAX_SPIN_MS - 100)
    expect(ptr.hasAttribute('data-refreshing')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(ptr.hasAttribute('data-refreshing')).toBe(false)
  })

  it('a pinch is not a pull, and `disabled` turns it off', async () => {
    const { PullToRefresh } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { target } = mount(PullToRefresh, onRefresh, { disabled: true })
    start(target, 100)
    move(target, 400)
    await end(target)
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('two fingers never pull', async () => {
    const { PullToRefresh } = await load()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { target } = mount(PullToRefresh, onRefresh)
    fireEvent.touchStart(target, { touches: [{ clientY: 100, clientX: 0 }, { clientY: 200, clientX: 50 }] })
    move(target, 400)
    await end(target)
    expect(onRefresh).not.toHaveBeenCalled()
  })
})

describe('PullToRefresh without touch', () => {
  it('renders the page as is: no container, no handlers, no haptic', async () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true })
    const { PullToRefresh, light } = await load({ touch: false })
    render(<PullToRefresh onRefresh={vi.fn()}><p>desk</p></PullToRefresh>)
    expect(screen.getByText('desk').closest('[data-pull-to-refresh]')).toBeNull()
    expect(light).not.toHaveBeenCalled()
  })
})
