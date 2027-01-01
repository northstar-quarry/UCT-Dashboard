// What an option made today, before it can have traded today.
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const SENT = { marks: { o1: { mark: 9, currentValue: 900, prevCloseValue: 600, entryEstimated: false } } }
vi.mock('../../../hooks/useMobileSWR', () => ({ default: (url) => ({ data: url ? SENT : undefined }) }))
vi.mock('./useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1' }) }))
import useJ2OptionMarks from './useJ2OptionMarks'

const at = (iso) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)) }
afterEach(() => { vi.useRealTimers() })

it.each([
  ['at 4:00', '2026-12-18T09:00:00Z', 900], ['at 9:29', '2026-12-18T14:29:59Z', 900], ['at 9:30', '2026-12-18T14:30:00Z', 600],
  ['in the evening', '2026-12-18T23:00:00Z', 600], ['in the night', '2026-12-19T06:00:00Z', 600], ['on Saturday at 8:00', '2026-12-19T13:00:00Z', 600],
])('%s its day starts at the right close', (_, now, before) => {
  at(now)
  expect(renderHook(() => useJ2OptionMarks()).result.current.marks).toEqual({ o1: { ...SENT.marks.o1, prevCloseValue: before } })
})
it('on a page left open it changes at 9:30, and in between the marks stay the same object', () => {
  at('2026-12-18T14:00:00Z')
  const { result, rerender } = renderHook(() => useJ2OptionMarks()), first = result.current.marks
  rerender()
  expect(result.current.marks).toBe(first)
  vi.setSystemTime(new Date('2026-12-18T14:31:00Z')); rerender()
  expect(result.current.marks).toBe(SENT.marks)
})
it('without an open option there is nothing to ask for', () => {
  at('2026-12-18T14:00:00Z')
  expect(renderHook(() => useJ2OptionMarks({ enabled: false })).result.current.marks).toBeNull()
})
