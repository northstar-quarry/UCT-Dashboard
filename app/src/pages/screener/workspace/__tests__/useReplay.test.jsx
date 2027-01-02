import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { reloadHolds, __resetReloadHoldsForTests } from '../../../../lib/reloadHolds'
import useReplay from '../useReplay'

afterEach(() => { __resetReloadHoldsForTests() })

// The day a replay stands at is kept in the page alone, so the page must not reload by itself while one runs.
it('a running replay holds the quiet reload from its start, through its steps, to its end', () => {
  const { result } = renderHook(() => useReplay(() => {}))
  expect(reloadHolds()).toEqual([])
  act(() => { result.current.start('2026-12-01') })
  expect(result.current.cutoff).toBe('2026-12-01')
  expect(reloadHolds()).toEqual(['a bar replay'])
  act(() => { result.current.values.stepReplayTo('2026-12-02') })
  expect(result.current.cutoff).toBe('2026-12-02')
  expect(reloadHolds()).toEqual(['a bar replay'])
  act(() => { result.current.exit() })
  expect(result.current.cutoff).toBe(null)
  expect(reloadHolds()).toEqual([])
})
it('the board is left while a replay runs: the hold goes with it', () => {
  const { result, unmount } = renderHook(() => useReplay(() => {}))
  act(() => { result.current.start('2026-12-01') })
  unmount()
  expect(reloadHolds()).toEqual([])
})
