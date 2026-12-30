import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import useKeptRoom, { ROOM_KEY, SETTLED_MS, forgetRooms, keepRoom, roomOf } from './keptRoom'

let own = 0        // the piece's own height, as the page would lay it out: never less than a minimum height in force
const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
beforeEach(() => {
  window.localStorage.removeItem(ROOM_KEY); forgetRooms(); vi.useFakeTimers()
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return Math.max(own, parseInt(this.style.minHeight, 10) || 0) } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); Object.defineProperty(HTMLElement.prototype, 'offsetHeight', real) })

let settleNow
function Piece({ id }) {
  const [ref, held, settle] = useKeptRoom(id)
  useEffect(() => { settleNow = settle })
  return <div ref={ref} data-testid="p" style={held ? { minHeight: held } : undefined} />
}
const min = () => screen.getByTestId('p').style.minHeight

describe('the room a piece took last time', () => {
  it('a first visit holds nothing and learns the height; the next one holds it from the first paint', () => {
    own = 640
    const a = render(<Piece id="card:w-1" />)
    expect(min()).toBe('')
    act(() => vi.advanceTimersByTime(SETTLED_MS))
    a.unmount(); forgetRooms()                     // a new visit reads it from the device
    own = 200                                      // the piece has no data yet
    render(<Piece id="card:w-1" />)
    expect(min()).toBe('640px')
  })
  it('lets go once the piece is complete, and remembers its own height, not the height it was held at', () => {
    keepRoom('card:w-1', 640); own = 300
    render(<Piece id="card:w-1" />)
    act(() => vi.advanceTimersByTime(SETTLED_MS))
    expect(min()).toBe('')
    expect(roomOf('card:w-1')).toBe(300)
  })
  it('can be let go early by the piece itself; a piece with nothing to say is forgotten', () => {
    keepRoom('lead', 112); own = 0
    render(<Piece id="lead" />)
    expect(min()).toBe('112px')
    act(() => settleNow())
    expect(min()).toBe('')
    expect(roomOf('lead')).toBe(0)
    expect(JSON.parse(window.localStorage.getItem(ROOM_KEY))).toEqual({})
  })
  it('a piece that shows a failure keeps the height it had when it last loaded', () => {
    keepRoom('card:w-1', 640); own = 36
    render(<Piece id="card:w-1" />)
    screen.getByTestId('p').append(Object.assign(document.createElement('p'), { textContent: "Couldn't load." }))
    screen.getByTestId('p').firstChild.setAttribute('data-load-failed', '')
    act(() => settleNow())
    expect([min(), roomOf('card:w-1')]).toEqual(['', 640])
  })
  it('another tab in the same slot is never held at the first one\'s height', () => {
    keepRoom('card:a', 640); keepRoom('card:b', 90)
    const v = render(<Piece id="card:a" />)
    v.rerender(<Piece id="card:b" />)
    expect(min()).toBe('')
  })
  it('remembers a bounded number of pieces, and reads nothing out of a damaged store', () => {
    for (let i = 0; i < 200; i++) keepRoom(`card:${i}`, 100 + i)
    expect(Object.keys(JSON.parse(window.localStorage.getItem(ROOM_KEY)))).toHaveLength(120)
    expect(roomOf('card:199')).toBe(299)
    expect(roomOf('card:0')).toBe(0)
    for (const bad of ['{', '[1]', '"x"', '{"card:1":"9e9"}', '{"card:1":1e9}']) {
      window.localStorage.setItem(ROOM_KEY, bad); forgetRooms()
      expect(roomOf('card:1')).toBe(0)
    }
  })
})
