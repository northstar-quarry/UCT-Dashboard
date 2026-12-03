// (2026-12-01) a hidden layer's chart subscribes as hidden, and its show / hide is told on (network: the depth a key only
// hidden panes show is owed until one is shown)
//   U1 (red first) a chart on a hidden layer subscribes with `hidden: true`; the show sets it false, the hide true again
//   U2 CONTROL no layer: `hidden: false`
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createElement } from 'react'
import { useBarSnapshot } from './useBarSnapshot'
import { BoardVisibilityContext, createBoardVisibility } from '../../components/chart/boardVisibility'

function fakeStore() {
  const seen = []
  const setHidden = vi.fn()
  return {
    seen, setHidden,
    subscribe: (key, cb, opts) => { seen.push(opts); const off = () => {}; off.setHidden = setHidden; return off },
    getSnapshot: () => null, getBaseSnapshot: () => null,
  }
}
describe('useBarSnapshot and a hidden layer', () => {
  it('U1 (red first) a hidden layer subscribes hidden; its show and hide are told on', () => {
    const store = fakeStore()
    const vis = createBoardVisibility({ layer: true })
    vis.set('hidden')
    const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: vis }, children)
    renderHook(() => useBarSnapshot('SIM|5', { store }), { wrapper })
    expect(store.seen.at(-1).hidden).toBe(true)
    act(() => { vis.set('visible') })
    expect(store.setHidden).toHaveBeenLastCalledWith(false)
    act(() => { vis.set('hidden') })
    expect(store.setHidden).toHaveBeenLastCalledWith(true)
  })
  it('U2 CONTROL no layer: not hidden', () => {
    const store = fakeStore()
    renderHook(() => useBarSnapshot('SIM|5', { store }))
    expect(store.seen.at(-1).hidden).toBe(false)
  })
})
