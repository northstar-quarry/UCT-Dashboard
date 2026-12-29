import { beforeEach, describe, it, expect } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import useOutliving, { forgetOutliving } from './useOutliving'

const IDLE = Object.freeze({ busy: false })
const open = (name, empty = null) => renderHook(({ n }) => useOutliving(n, empty), { initialProps: { n: name } })
const value = (h) => h.result.current[0]
const set = (h, v) => act(() => h.result.current[1](v))
beforeEach(() => act(() => forgetOutliving()))

describe('useOutliving', () => {
  it('is there again after the piece that showed it was taken down, and only under its own name', () => {
    const first = open('a')
    set(first, 'my words'); first.unmount()
    expect([value(open('a')), value(open('b'))]).toEqual(['my words', null])
  })
  it('work that ends after its piece is gone is seen by the one that stands there by then', () => {
    const first = open('a', IDLE)
    set(first, { busy: true })
    const end = first.result.current[1]
    first.unmount()
    const again = open('a', IDLE)
    expect(value(again)).toEqual({ busy: true })
    act(() => end(IDLE))
    expect(value(again)).toBe(IDLE)
  })
  it('two pieces that show the same thing agree, and a change can build on what is there', () => {
    const one = open('a'), two = open('a')
    set(one, 'x'); set(two, (was) => `${was}y`)
    expect([value(one), value(two)]).toEqual(['xy', 'xy'])
  })
  it('another name is another value at once, without a draw of the old one', () => {
    const seen = []
    function Piece({ name }) { const [v, put] = useOutliving(name, ''); seen.push(v); return <button onClick={() => put('of a')}>{v || 'none'}</button> }
    const { rerender } = render(<Piece name="a" />)
    act(() => screen.getByRole('button').click())
    seen.length = 0
    rerender(<Piece name="b" />)
    expect(seen).toEqual([''])
  })
  it('nothing of it is left when the member signs out', () => {
    const h = open('a')
    set(h, 'my words')
    act(() => { window.dispatchEvent(new Event('uct:signed-out')) })
    expect(value(h)).toBeNull()
  })
})
