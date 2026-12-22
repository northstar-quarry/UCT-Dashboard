// useKeyedState: per-key state that resets in the render that changes the key (never through an effect and a second
// render), and whose writes behave as useState's do.
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useKeyedState } from './useKeyedState'

function mount(initialKey = 'AAA|D') {
  const seen = []
  const view = renderHook(({ k }) => {
    const [v, set] = useKeyedState(k, null)
    seen.push([k, v])
    return { v, set }
  }, { initialProps: { k: initialKey } })
  return { view, seen }
}

describe('useKeyedState', () => {
  it('reads the initial value, takes a write, and keeps the setter for life', () => {
    const { view } = mount()
    const set0 = view.result.current.set
    expect(view.result.current.v).toBe(null)
    act(() => { view.result.current.set('line') })
    expect(view.result.current.v).toBe('line')
    act(() => { view.result.current.set((cur) => (cur === 'line' ? null : 'line')) })
    expect(view.result.current.v).toBe(null)
    expect(view.result.current.set).toBe(set0)
  })

  it('a new key reads the initial value in the SAME render that changed it: one render, never the old value', () => {
    const { view, seen } = mount()
    act(() => { view.result.current.set('ray') })
    seen.length = 0
    act(() => { view.rerender({ k: 'BBB|D' }) })
    expect(seen).toEqual([['BBB|D', null]])
  })

  it('a value does not come back with its key', () => {
    const { view } = mount()
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    act(() => { view.result.current.set('box') })
    expect(view.result.current.v).toBe('box')
    act(() => { view.rerender({ k: 'AAA|D' }) })
    expect(view.result.current.v).toBe(null)
  })

  it('a write of the value already read renders nothing, under the first key and under a later one', () => {
    const { view, seen } = mount()
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    seen.length = 0
    act(() => { view.result.current.set(null) })                  // the box still holds AAA's 'ray': BBB reads null already
    act(() => { view.result.current.set(() => null) })
    expect(seen).toEqual([])
    expect(view.result.current.v).toBe(null)
  })

  it('two writes in one batch apply in order', () => {
    const { view } = mount()
    act(() => { view.result.current.set('a'); view.result.current.set((cur) => cur + 'b') })
    expect(view.result.current.v).toBe('ab')
  })
})
