import { beforeEach, describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'

let read
vi.mock('./useJ2Settings', () => ({ default: () => read }))
import useCompassOff from './useCompassOff'

const under = (context) => function Page({ children }) {
  return <MemoryRouter><Routes><Route element={<Outlet context={context} />}><Route path="*" element={children} /></Route></Routes></MemoryRouter>
}
beforeEach(() => { read = { settings: { compassEnabled: false }, accountId: 'a1' } })

describe('useCompassOff', () => {
  it('is off when this account’s own settings say so, and hands on the way to them', () => {
    const openSettings = vi.fn()
    const { result } = renderHook(() => useCompassOff('a1'), { wrapper: under({ openSettings }) })
    expect(result.current).toEqual({ off: true, openSettings })
  })

  it.each([
    ['the switch is on', 'a1', { settings: { compassEnabled: true }, accountId: 'a1' }],
    ['the settings are still read', 'a1', { settings: undefined, accountId: 'a1' }],
    ['the settings are those of another account', 'a2', { settings: { compassEnabled: false }, accountId: 'a1' }],
    ['All accounts is chosen', null, { settings: { compassEnabled: false }, accountId: null }],
  ])('is not off when %s', (_, accountId, answer) => {
    read = answer
    expect(renderHook(() => useCompassOff(accountId), { wrapper: under(undefined) }).result.current).toEqual({ off: false, openSettings: null })
  })
})
