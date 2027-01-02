// A computer opened at 9:30 PM: the accounts are asked for at once, and so is what stands beside them. Until 2027-01-02 the holdings and the prices of
// the options waited for their next turn, which at night is minutes away.
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, expect, it, vi } from 'vitest'
import { standAt } from '../../../testing/clock'

vi.mock('./useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { id: 'a1' }, accounts: [] }) }))
import useJ2OptionMarks from './useJ2OptionMarks'
import useJ2Positions from './useJ2Positions'

standAt('2026-12-29T02:30:00Z')
afterEach(() => { vi.restoreAllMocks() })

it.each([['the holdings', useJ2Positions], ['the prices of the options', useJ2OptionMarks]])('%s are asked for when the member comes back to the page', async (_, hook) => {
  const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ positions: [], marks: {} }) }))
  const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
  renderHook(() => hook(), { wrapper })
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  vi.setSystemTime(new Date('2026-12-29T02:31:00Z'))
  await act(async () => { window.dispatchEvent(new Event('focus')); await new Promise((r) => setTimeout(r, 30)) })
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(2))
})
