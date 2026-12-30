import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderWithProviders, screen, fireEvent, act } from '../../test-utils'
import FloatingOrb from './FloatingOrb'

const { connectSpy } = vi.hoisted(() => ({ connectSpy: vi.fn() }))
vi.mock('../../hooks/useRealtimeSession', () => ({
  default: () => ({ connect: connectSpy, disconnect: vi.fn(), isConnected: false }),
}))

describe('FloatingOrb', () => {
  it('renders the main conversation button with an appropriate aria-label', () => {
    renderWithProviders(<FloatingOrb />)
    // FloatingOrb renders a small menu of secondary buttons (settings cog,
    // close, etc.) alongside the main mic button. Scope to the labelled
    // conversation button to avoid the multi-match error.
    const btn = screen.getByRole('button', { name: /conversation/i })
    expect(btn).toBeTruthy()
    expect(btn.getAttribute('aria-label')).toMatch(/conversation/i)
  })

  it('is not on a page anybody can read, so a member sees there what a visitor sees', () => {
    for (const at of ['/share/n/abc', '/p/my-plan', '/p/my-plan/n/7', '/track/abc']) {
      const { container, unmount } = renderWithProviders(<FloatingOrb />, { route: at })
      expect(container.querySelector('button'), at).toBeNull()
      unmount()
    }
    const { container } = renderWithProviders(<FloatingOrb />, { route: '/journal/share' })
    expect(container.querySelector('button')).toBeTruthy()
  })

  it('mounts the orb component', () => {
    const { container } = renderWithProviders(<FloatingOrb />)
    expect(container.querySelector('button')).toBeTruthy()
  })
})

describe('FloatingOrb idle edge-tuck', () => {
  const cluster = (container) => container.querySelector('div[class*="orbCluster"]')

  beforeEach(() => {
    vi.useFakeTimers()
    connectSpy.mockClear()
    // The first-run coachmark blocks tucking — mark it seen.
    localStorage.setItem('voice.orb.coachmarkSeen', '1')
    localStorage.removeItem('voice.orb.position')
    localStorage.removeItem('voice.orb.minimized')
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('tucks into the edge after the idle delay', () => {
    const { container } = renderWithProviders(<FloatingOrb />)
    expect(cluster(container).className).not.toMatch(/tucked/)
    act(() => { vi.advanceTimersByTime(4100) })
    expect(cluster(container).className).toMatch(/tuckedRight/)
  })

  it('hover untucks and prevents re-tuck until the pointer leaves', () => {
    const { container } = renderWithProviders(<FloatingOrb />)
    act(() => { vi.advanceTimersByTime(4100) })
    expect(cluster(container).className).toMatch(/tucked/)
    fireEvent.pointerEnter(cluster(container))
    expect(cluster(container).className).not.toMatch(/tucked/)
    // Still hovered — the idle timer must not re-arm.
    act(() => { vi.advanceTimersByTime(10000) })
    expect(cluster(container).className).not.toMatch(/tucked/)
    // Leave → re-tucks after the delay.
    fireEvent.pointerLeave(cluster(container))
    act(() => { vi.advanceTimersByTime(4100) })
    expect(cluster(container).className).toMatch(/tucked/)
  })

  // Its small buttons leave the page when it tucks. The pointer is in the computer's own file window while a picture is picked, so the
  // field was gone before the picture came, and a reading that took longer than the wait was never seen.
  it('stays out while a picture is picked, read and shown, and while the specialists are open', async () => {
    const { container } = renderWithProviders(<FloatingOrb />)
    const wait = () => act(() => { vi.advanceTimersByTime(20000) })
    const out = () => !/tucked/.test(cluster(container).className)
    fireEvent.pointerEnter(cluster(container))
    fireEvent.click(screen.getByRole('button', { name: /^Attach a chart/ }))
    fireEvent.pointerLeave(cluster(container))
    wait()
    expect(out()).toBe(true)
    // closed without a picture: it goes back
    fireEvent(container.querySelector('input[type="file"]'), new Event('cancel', { bubbles: true }))
    wait()
    expect(out()).toBe(false)

    let answer
    vi.stubGlobal('fetch', vi.fn((url) => (String(url).includes('vision') ? new Promise((yes) => { answer = yes }) : Promise.resolve(new Response('{}')))))
    fireEvent.pointerEnter(cluster(container))
    fireEvent.click(screen.getByRole('button', { name: /^Attach a chart/ }))
    fireEvent.pointerLeave(cluster(container))
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File([new Uint8Array([1])], 'c.png', { type: 'image/png' })] } })
    wait()
    expect(screen.getByRole('dialog', { name: 'Chart vision result' })).toHaveTextContent('Reading the chart…')
    await act(async () => { answer(new Response(JSON.stringify({ pattern: 'Bull flag', recommendation: 'Wait for the close' }))) })
    wait()
    expect(screen.getByRole('dialog', { name: 'Chart vision result' })).toHaveTextContent('Bull flagWait for the close')
    fireEvent.keyDown(document, { key: 'Escape' })
    wait()
    expect(out()).toBe(false)

    fireEvent.pointerEnter(cluster(container))
    fireEvent.click(screen.getByRole('button', { name: /specialist/i }))
    fireEvent.pointerLeave(cluster(container))
    wait()
    expect(out()).toBe(true)
    vi.unstubAllGlobals()
  })

  it('a tap on the tucked sliver wakes the orb without starting a session; the next tap connects', () => {
    const { container } = renderWithProviders(<FloatingOrb />)
    act(() => { vi.advanceTimersByTime(4100) })
    expect(cluster(container).className).toMatch(/tucked/)
    const orbBtn = screen.getByRole('button', { name: /conversation/i })
    fireEvent.pointerDown(cluster(container))
    fireEvent.click(orbBtn)
    expect(connectSpy).not.toHaveBeenCalled()
    expect(cluster(container).className).not.toMatch(/tucked/)
    fireEvent.click(orbBtn)
    expect(connectSpy).toHaveBeenCalledTimes(1)
  })
})
