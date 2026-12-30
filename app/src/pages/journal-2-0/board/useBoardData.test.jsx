// What a board knows about a read that failed: whether an answer came at all, and whether it said why.
import { describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

const run = vi.hoisted(() => vi.fn())
vi.mock('../lib/builtWidgets', async (real) => ({ ...(await real()), runBoard: run }))
import useBoardData from './useBoardData'

const WIDGETS = [{ id: 'w-1', type: 'net-pnl', x: 0, y: 0, w: 3, h: 3 }]
const VIEW = { range: 'last_90d', accountId: 'acc-1', scope: null }
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>

describe('a board whose one request failed', () => {
  it.each([
    ['a plain failure', { code: 'failed', message: 'boom', status: 500 }, { status: 500, reason: '', lost: false }],
    ['no answer', { code: 'failed', message: '' }, { status: undefined, reason: '', lost: true }],
    ['offline', { code: 'offline', message: 'x' }, { status: undefined, reason: '', lost: true }],
    ['a refusal that says why', { code: 'busy', message: 'x', status: 503 }, { status: 503, reason: 'Busy right now. Try again in a moment.', lost: false }],
  ])('%s', async (_, got, want) => {
    run.mockResolvedValue({ ok: false, ...got })
    const { result } = renderHook(() => useBoardData(WIDGETS, VIEW), { wrapper })
    await waitFor(() => expect(result.current.error).toBeTruthy())
    const e = result.current.error
    expect({ status: e.status, reason: e.reason, lost: e instanceof TypeError }).toEqual(want)
    expect(result.current.cards).toEqual({})
  })
})
