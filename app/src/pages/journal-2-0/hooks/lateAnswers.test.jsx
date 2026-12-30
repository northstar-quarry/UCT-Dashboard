// A save that ends after the member has moved on belongs to the trade, account or note it was for. useSWR's own `mutate` writes to
// whatever the hook reads by then: the next trade got the checklist of the one before it, and a note's copy became another note.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

const chosen = vi.hoisted(() => ({ accountId: 'A' }))
vi.mock('./useJ2SelectedAccount', () => ({ default: () => ({ accountId: chosen.accountId, account: null, accounts: [], isLoading: false }) }))
vi.mock('../lib/offline/notebookFlags', async (real) => ({ ...(await real()), notebookFlag: () => true }))

import useJ2Adherence from './useJ2Adherence'
import useJ2Settings from './useJ2Settings'
import useJ2TraderProfile from './useJ2TraderProfile'
import { useJ2Note } from './useJ2Notes'
import usePlanGrade from './usePlanGrade'

const HOOKS = [
  ['the checklist of a trade', useJ2Adherence, (h) => h.adherence, (h) => h.save({ setup: 'VCP', checkedRuleIds: ['r1'], totalRules: 2 })],
  ['the plan of a trade', usePlanGrade, (h) => h.grade, (h) => h.relink({ none: true })],
  ['the settings of an account', useJ2Settings, (h) => h.settings, (h) => h.save({ accountSize: 1 })],
  ['what Compass knows about an account', useJ2TraderProfile, (h) => h.profile, (h) => h.save('new words')],
  ['a note', useJ2Note, (h) => h.note, (h) => h.update({ title: 'new title' })],
  ['the tags of a note', useJ2Note, (h) => h.note, (h) => h.patchTags({ add: ['x'] })],
]

let release
/** Every address answers with a record that names it; a write is answered when the test says so. */
const record = (url, saved = false) => {
  const of = /\/(?:trades|accounts|notes)\/([^/?]+)/.exec(url)?.[1]
  const name = `${of}${saved ? ' saved' : ''}`
  return { id: of, name, profile: name, note: { id: of, title: name, updatedAt: '2026-12-28T00:00:00Z' }, changed: true }
}
beforeEach(() => {
  release = null
  globalThis.fetch = vi.fn((url, init) => (init?.method && init.method !== 'GET'
    ? new Promise((done) => { release = () => done({ ok: true, status: 200, json: async () => record(url, true) }) })
    : Promise.resolve({ ok: true, status: 200, json: async () => record(url) })))
})
const nameOf = (x) => (typeof x === 'string' ? x : x?.name ?? x?.title)

describe.each(HOOKS)('%s', (_what, useIt, read, save) => {
  it('saved late, it is written to the one it was for, not to the one on screen by then', async () => {
    const store = new Map()
    const wrapper = ({ children }) => <SWRConfig value={{ provider: () => store, dedupingInterval: 60_000 }}>{children}</SWRConfig>
    chosen.accountId = 'A'
    const { result, rerender } = renderHook(({ id }) => useIt(id), { wrapper, initialProps: { id: 'A' } })
    const moveTo = (id) => { chosen.accountId = id; rerender({ id }) }
    await waitFor(() => expect(nameOf(read(result.current))).toBe('A'))
    let saving
    act(() => { saving = save(result.current) })
    await waitFor(() => expect(release).toBeTruthy())
    moveTo('B')
    await waitFor(() => expect(nameOf(read(result.current))).toBe('B'))
    await act(async () => { release(); await saving })
    expect(nameOf(read(result.current))).toBe('B')
    moveTo('A')
    await waitFor(() => expect(nameOf(read(result.current))).toBe('A saved'))
  })
})
