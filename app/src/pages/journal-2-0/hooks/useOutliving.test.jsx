import { beforeEach, describe, it, expect } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import useOutliving, { forgetOutliving } from './useOutliving'
import { reloadHolds } from '../../../lib/reloadHolds'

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
  it('what need not outlive the piece goes with it, and when it turns to another name; what came while it was away is there once', () => {
    const working = (was) => (was.busy ? was : IDLE)
    const piece = (name) => renderHook(({ n }) => useOutliving(n, IDLE, working), { initialProps: { n: name } })
    const first = piece('a')
    set(first, { busy: false, said: 'nothing to do' })
    expect(value(first).said).toBe('nothing to do')
    first.unmount()
    const again = piece('a')
    expect(value(again)).toBe(IDLE)
    set(again, { busy: true })
    const end = again.result.current[1]
    again.rerender({ n: 'b' })
    act(() => end({ busy: false, said: 'it failed' }))
    again.rerender({ n: 'a' })
    expect(value(again).said).toBe('it failed')
    again.rerender({ n: 'b' }); again.rerender({ n: 'a' })
    expect(value(again)).toBe(IDLE)
  })
  // (2027-01-01) In memory only: the page must not reload itself over it (lib/quietReload.js).
  it('the page does not reload itself over what is kept, its piece shown or taken down; over a sentence that was read it may', () => {
    const HELD = ['words or an answer in the journal'], working = (was) => (was.busy ? was : IDLE)
    const words = open('a', '')
    expect(reloadHolds()).toEqual([])
    set(words, 'half a sentence')
    expect(reloadHolds()).toEqual(HELD)
    words.unmount()
    expect(reloadHolds()).toEqual(HELD)
    set(open('a', ''), '')
    expect(reloadHolds()).toEqual([])
    const work = renderHook(() => useOutliving('b', IDLE, working))
    set(work, { busy: true })
    expect(reloadHolds()).toEqual(HELD)
    set(work, { busy: false, said: 'it failed' })
    expect([value(work).said, reloadHolds()]).toEqual(['it failed', []])
  })
  it('a box that was emptied again holds nothing, though it is an object of its own', () => {
    const NOTHING = { request: '', checked: new Set() }, panel = open('a', NOTHING)
    set(panel, { ...NOTHING, request: 'shorter' })
    expect(reloadHolds()).toHaveLength(1)
    set(panel, { ...NOTHING, request: '' })
    expect(value(panel)).not.toBe(NOTHING)
    expect(reloadHolds()).toEqual([])
  })
  it('nothing of it is left when the member signs out', () => {
    const h = open('a')
    set(h, 'my words')
    act(() => { window.dispatchEvent(new Event('uct:signed-out')) })
    expect(value(h)).toBeNull()
  })
})
