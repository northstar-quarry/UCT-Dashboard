// Is there room above the report panel's text box (2026-12-26)? Always in the card and the modal; in a sheet only
// while no soft keyboard is over the page. Read from the visual viewport, and followed as it changes.
import { describe, it, expect, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import useRoomAbove, { ROOMY_HEIGHT } from './useRoomAbove'

const realViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
const realInner = Object.getOwnPropertyDescriptor(window, 'innerHeight')

/** A stand-in visual viewport whose height can change, telling its listeners like the real one. */
function viewportOf(height) {
  const listeners = new Set()
  const vv = {
    height,
    addEventListener: (type, fn) => { if (type === 'resize') listeners.add(fn) },
    removeEventListener: (type, fn) => { if (type === 'resize') listeners.delete(fn) },
    resizeTo(h) { vv.height = h; listeners.forEach((fn) => fn()) },
    listeners,
  }
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  return vv
}
afterEach(() => {
  if (realViewport) Object.defineProperty(window, 'visualViewport', realViewport)
  else delete window.visualViewport
  if (realInner) Object.defineProperty(window, 'innerHeight', realInner)
})

function Room({ layout }) {
  return <output data-testid="room">{useRoomAbove(layout) ? 'room' : 'none'}</output>
}
const room = () => screen.getByTestId('room').textContent

describe('useRoomAbove', () => {
  it.each(['card', 'modal'])('the %s always has room, even over a short viewport', (layout) => {
    viewportOf(300)
    render(<Room layout={layout} />)
    expect(room()).toBe('room')
  })

  it('a sheet has room while no keyboard is over the page, and none once one is', () => {
    const vv = viewportOf(ROOMY_HEIGHT + 200)
    render(<Room layout="sheet" />)
    expect(room()).toBe('room')
    act(() => vv.resizeTo(ROOMY_HEIGHT - 200))      // the keyboard comes up
    expect(room()).toBe('none')
    act(() => vv.resizeTo(ROOMY_HEIGHT))            // and goes: exactly the floor counts as room
    expect(room()).toBe('room')
  })

  it('stops listening when the panel closes', () => {
    const vv = viewportOf(800)
    const { unmount } = render(<Room layout="sheet" />)
    expect(vv.listeners.size).toBe(1)
    unmount()
    expect(vv.listeners.size).toBe(0)
  })

  it('with no visual viewport, the window height is read instead', () => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 400 })
    const first = render(<Room layout="sheet" />)
    expect(room()).toBe('none')
    first.unmount()
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
    render(<Room layout="sheet" />)
    expect(room()).toBe('room')
  })

  it('a height that cannot be read is treated as room: the answers are never hidden on a guess', () => {
    viewportOf(0)
    render(<Room layout="sheet" />)
    expect(room()).toBe('room')
  })
})
