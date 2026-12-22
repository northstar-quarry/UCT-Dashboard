// useKeyedState: per-key state that resets in the render that changes the key (never through an effect and a second
// render), and whose writes behave as useState's do. useQuietState: useState whose setter does not call React for the
// value already written. Both: a write that changes nothing never renders the host, even when the host has another
// update pending (where React itself cannot drop it without rendering).
import { describe, it, expect } from 'vitest'
import { useState } from 'react'
import { renderHook, act } from '@testing-library/react'
import { useKeyedState, useQuietState } from './useKeyedState'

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

  it('a value does not come back when the key returns, with no write in between (the armed tool: AAA -> BBB -> AAA)', () => {
    const { view, seen } = mount()
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    seen.length = 0
    act(() => { view.rerender({ k: 'AAA|D' }) })
    expect(seen).toEqual([['AAA|D', null]])
    act(() => { view.result.current.set('box') })
    expect(view.result.current.v).toBe('box')
    act(() => { view.rerender({ k: 'AAA|D' }) })          // the same key again: the value stays
    expect(view.result.current.v).toBe('box')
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

describe('a write that changes nothing calls React not at all', () => {
  // Right after one of its own updates, a component's next state write cannot be dropped early by React (the fiber's
  // alternate still carries that update's lane): React renders the component and finds nothing changed. In the chart
  // that render is the whole body. Counted here: the host's renders after such an update.
  function host(useIt) {
    let renders = 0
    const view = renderHook(() => {
      renders++
      const [other, setOther] = useState(0)
      const [v, set] = useIt()
      return { other, setOther, v, set }
    })
    return { view, count: () => renders }
  }
  const afterOwnUpdate = (view) => act(() => { view.result.current.setOther((x) => x + 1) })

  it('control: plain useState renders the host for an equal write made right after another update', () => {
    const { view, count } = host(() => useState(null))
    afterOwnUpdate(view)
    const n0 = count()
    act(() => { view.result.current.set((prev) => (prev === null ? prev : null)) })
    expect(count() - n0).toBe(1)
    expect(view.result.current.v).toBe(null)
  })

  it('useQuietState: the equal write is never handed to React, and a real write still lands', () => {
    const { view, count } = host(() => useQuietState(null))
    afterOwnUpdate(view)
    const n0 = count()
    act(() => { view.result.current.set((prev) => (prev === null ? prev : null)) })
    act(() => { view.result.current.set(null) })
    expect(count()).toBe(n0)
    act(() => { view.result.current.set('x') })
    expect(view.result.current.v).toBe('x')
    act(() => { view.result.current.set('y'); view.result.current.set((p) => p + 'z') })
    expect(view.result.current.v).toBe('yz')         // writes of one batch compose in order
    act(() => { view.result.current.set(null) })
    expect(view.result.current.v).toBe(null)
  })

  it('useQuietState compares with the value WRITTEN, not the value rendered: a write back is not dropped', () => {
    const { view } = host(() => useQuietState('a'))
    act(() => {
      view.result.current.set('b')     // written, not rendered yet
      view.result.current.set('a')     // equal to what is on screen, NOT to what was written: it must land
    })
    expect(view.result.current.v).toBe('a')
    act(() => { view.result.current.set('b') })
    expect(view.result.current.v).toBe('b')
  })

  it('useQuietState takes a lazy initial value once', () => {
    let made = 0
    const view = renderHook(() => useQuietState(() => { made++; return { n: 1 } }))
    const first = view.result.current[0]
    view.rerender()
    expect(made).toBe(1)
    expect(view.result.current[0]).toBe(first)
    act(() => { view.result.current[1](first) })     // the object already held: nothing to do
    expect(view.result.current[0]).toBe(first)
  })

  it('useKeyedState: clearing what is already clear renders nothing right after another update', () => {
    let renders = 0
    const view = renderHook(({ k }) => {
      renders++
      const [other, setOther] = useState(0)
      const [v, set] = useKeyedState(k, null)
      return { other, setOther, v, set }
    }, { initialProps: { k: 'AAA|D' } })
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    afterOwnUpdate(view)
    const n0 = renders
    act(() => { view.result.current.set(null) })
    act(() => { view.result.current.set((prev) => (prev === null ? prev : null)) })
    expect(renders).toBe(n0)
    expect(view.result.current.v).toBe(null)
  })
})
