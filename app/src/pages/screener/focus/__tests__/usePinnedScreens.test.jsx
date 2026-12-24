// One list of pins for every place that shows them, kept in this browser.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import usePinnedScreens from '../usePinnedScreens'

const PREFS = {}, STARTERS = []
const two = () => [renderHook(() => usePinnedScreens(PREFS, STARTERS)), renderHook(() => usePinnedScreens(PREFS, STARTERS))]
beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

it('a pin made in one place is in the other at once, and is stored', () => {
  const [a, b] = two()
  act(() => { a.result.current[1]('leaders') })
  expect(a.result.current[0]).toContain('leaders')
  expect(b.result.current[0]).toEqual(a.result.current[0])
  expect(JSON.parse(localStorage.getItem('uct.screener.pinned'))).toEqual(a.result.current[0])
  act(() => { b.result.current[1]('leaders') })
  expect(a.result.current[0]).not.toContain('leaders')
})
it('a browser that will not store them still keeps this visit\'s, everywhere', () => {
  const [a, b] = two()
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
  act(() => { a.result.current[1]('gaps') })
  expect(b.result.current[0]).toContain('gaps')
  full.mockRestore()
  act(() => { a.result.current[1]('gaps') }) // and it goes back to storing as soon as it can
  expect(JSON.parse(localStorage.getItem('uct.screener.pinned'))).not.toContain('gaps')
})
