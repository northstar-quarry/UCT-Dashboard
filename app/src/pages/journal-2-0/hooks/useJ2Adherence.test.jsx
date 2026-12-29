import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig, useSWRConfig } from 'swr'
import useJ2Adherence from './useJ2Adherence'

const URL = '/api/j2/trades/t1/adherence'
let stored, held, sent
beforeEach(() => {
  stored = { setup: 'VCP', checkedRuleIds: ['r1'], totalRules: 4, adherencePct: 0.25 }
  held = []; sent = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    if (init.method !== 'PUT') return { ok: true, status: 200, json: async () => stored }
    const body = JSON.parse(init.body)
    sent.push([body.checkedRuleIds, init.keepalive])
    const ok = await new Promise((done) => { held.push(done) })
    if (ok) stored = { ...body, adherencePct: body.checkedRuleIds.length / body.totalRules }
    return { ok, status: ok ? 200 : 500, json: async () => stored }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
const open = async () => {
  const h = renderHook(() => ({ ...useJ2Adherence('t1'), again: useSWRConfig().mutate }), { wrapper })
  await waitFor(() => expect(h.result.current.adherence).not.toBeNull())
  return h
}
const ticks = (h) => h.result.current.adherence.checkedRuleIds
const tick = (h, ids) => { let out; act(() => { out = h.result.current.save({ setup: 'VCP', checkedRuleIds: ids, totalRules: 4 }) }); return out }
const answer = (ok = true) => act(async () => { held.shift()(ok); for (let i = 0; i < 8; i += 1) await Promise.resolve() })

describe('useJ2Adherence', () => {
  it('a tick stands at once, and a read that is older than it does not take it back', async () => {
    const h = await open()
    const saved = tick(h, ['r1', 'r2'])
    expect([ticks(h), h.result.current.adherence.adherencePct]).toEqual([['r1', 'r2'], 0.5])
    await act(async () => { await h.result.current.again(URL) })            // what every save in the Journal does: read again
    expect(stored.checkedRuleIds).toEqual(['r1'])
    expect(ticks(h)).toEqual(['r1', 'r2'])
    await answer()
    expect(await saved).toBe(true)
    expect(ticks(h)).toEqual(['r1', 'r2'])
    expect(sent).toEqual([[['r1', 'r2'], true]])
  })
  it('two quick ticks go one after the other, and the answer to the first does not take back the second', async () => {
    const h = await open()
    tick(h, ['r1', 'r2']); const second = tick(h, ['r1', 'r2', 'r3'])
    expect(sent).toHaveLength(1)
    await answer()
    expect(ticks(h)).toEqual(['r1', 'r2', 'r3'])
    await waitFor(() => expect(sent).toHaveLength(2))
    await answer()
    expect(await second).toBe(true)
    expect(stored.checkedRuleIds).toEqual(['r1', 'r2', 'r3'])
  })
  it('one that is not saved goes back to what the server has, and that is answered', async () => {
    const h = await open()
    const saved = tick(h, ['r1', 'r2'])
    await answer(false)
    expect(await saved).toBe(false)
    await waitFor(() => expect(ticks(h)).toEqual(['r1']))
  })
})
