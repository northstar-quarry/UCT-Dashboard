// Pull to refresh (Dashboard, Morning Wire, UCT 20) on a phone, and the haptic tick the phone app gives when a pull
// arms (uct-ios lane N: the site asks through the bridge by capability; a browser gets a short vibrate or nothing).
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
  return { PullToRefresh: mod.default, scrolledAncestor: mod.scrolledAncestor, light: haptics.light }
}

function mount(PullToRefresh, onRefresh) {
  render(
    <div data-testid="main">
      <PullToRefresh onRefresh={onRefresh}>
        <div data-testid="tile"><p>content</p></div>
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

const start = (el, y) => fireEvent.touchStart(el, { touches: [{ clientY: y }] })
const move = (el, y) => fireEvent.touchMove(el, { touches: [{ clientY: y }] })
const end = async (el) => { await act(async () => { fireEvent.touchEnd(el) }) }

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { delete window.ontouchstart })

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

describe('PullToRefresh without touch', () => {
  it('renders the page as is: no container, no handlers, no haptic', async () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true })
    const { PullToRefresh, light } = await load({ touch: false })
    render(<PullToRefresh onRefresh={vi.fn()}><p>desk</p></PullToRefresh>)
    expect(screen.getByText('desk').closest('[data-pull-to-refresh]')).toBeNull()
    expect(light).not.toHaveBeenCalled()
  })
})
