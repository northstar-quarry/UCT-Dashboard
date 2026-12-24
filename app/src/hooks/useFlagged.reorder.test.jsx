// Lane R1 #5 (2026-12-22): Flagged has an order of its own ("Edit order"), and it reaches every device.
//
// A fake server keeps the account's flags as an ORDERED list with the real route's `sort_order` rule (0 until the
// member reorders; then 1-based, new flags at the end). Each "device" is its own localStorage and a fresh page.
import React from 'react'
import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { AuthContext } from '../context/AuthContext'
import { useFlagged, reorderFlagged, __resetFlaggedSyncForTests } from './useFlagged'
import { FLAGGED_OWNER_KEY, applyServerFlagged, reorderFlaggedCache, holdFlaggedOrder, readFlagged,
  __resetFlaggedStoreForTests } from './flaggedStore'

const USER = { id: 'u1', display_name: 'Pat' }
let server      // [{ sym, sort_order }] in the server's read order
let refuseReorder
let reorderBodies

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const answer = () => json({ name: 'Flagged', is_public: 0, items: server.map((i) => ({ ...i })) })

function fakeFetch(url, init = {}) {
  if (url === '/api/watchlists/flagged' && !init.method) return Promise.resolve(answer())
  if (url === '/api/watchlists/flagged/sync') {
    const body = JSON.parse(init.body)
    server = server.filter((i) => !(body.remove || []).includes(i.sym))
    const top = Math.max(0, ...server.map((i) => i.sort_order))
    let next = top > 0 ? top + 1 : 0
    for (const s of body.add || []) {
      if (server.some((i) => i.sym === s)) continue
      server.push({ sym: s, sort_order: next })
      if (next) next += 1
    }
    return Promise.resolve(answer())
  }
  if (url === '/api/watchlists/flagged/reorder' && init.method === 'PUT') {
    const { symbols } = JSON.parse(init.body)
    reorderBodies.push(symbols)
    if (refuseReorder) return Promise.resolve(json({ detail: 'no' }, 500))
    const named = symbols.map((s) => server.find((i) => i.sym === s)).filter(Boolean)
    server = [...named, ...server.filter((i) => !symbols.includes(i.sym))].map((i, n) => ({ ...i, sort_order: n + 1 }))
    return Promise.resolve(answer())
  }
  return Promise.resolve(json({}, 404))
}

const wrapper = ({ children }) => <AuthContext.Provider value={{ user: USER }}>{children}</AuthContext.Provider>
const devices = {}
function useDevice(name) {
  __resetFlaggedSyncForTests()
  __resetFlaggedStoreForTests()
  localStorage.clear()
  for (const [k, v] of Object.entries(devices[name] || {})) localStorage.setItem(k, v)
}
function saveDevice(name) {
  const snap = {}
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); snap[k] = localStorage.getItem(k) }
  devices[name] = snap
}
async function loadPage() {
  const view = renderHook(() => useFlagged(), { wrapper })
  await waitFor(() => expect(localStorage.getItem(FLAGGED_OWNER_KEY)).toBe(USER.id))
  await waitFor(() => expect(view.result.current.flagged.length).toBeGreaterThan(0))
  return view
}

beforeEach(() => {
  for (const k of Object.keys(devices)) delete devices[k]
  server = [{ sym: 'NVDA', sort_order: 0 }, { sym: 'AAPL', sort_order: 0 }, { sym: 'MSFT', sort_order: 0 }]
  refuseReorder = false
  reorderBodies = []
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})
afterEach(() => { vi.unstubAllGlobals() })

it('a reorder on one device is the order every other device shows, and a new flag joins at the end', async () => {
  useDevice('phone')
  const phone = await loadPage()
  expect(phone.result.current.flagged).toEqual(['NVDA', 'AAPL', 'MSFT'])
  let ok
  await act(async () => { ok = await reorderFlagged(['MSFT', 'NVDA', 'AAPL']) })
  expect(ok).toBe(true)
  expect(reorderBodies).toEqual([['MSFT', 'NVDA', 'AAPL']])
  expect(phone.result.current.flagged).toEqual(['MSFT', 'NVDA', 'AAPL'])   // every star on this page at once
  phone.unmount()
  saveDevice('phone')

  // the desktop had its own copy in the OLD order: its next sync takes the member's order
  useDevice('desk')
  localStorage.setItem('uct_flagged', JSON.stringify(['NVDA', 'AAPL', 'MSFT']))
  localStorage.setItem(FLAGGED_OWNER_KEY, USER.id)
  const desk = await loadPage()
  await waitFor(() => expect(desk.result.current.flagged).toEqual(['MSFT', 'NVDA', 'AAPL']))
  act(() => { desk.result.current.toggle('AMD') })
  await waitFor(() => expect(server.map((i) => i.sym)).toEqual(['MSFT', 'NVDA', 'AAPL', 'AMD']))
  expect(desk.result.current.flagged).toEqual(['MSFT', 'NVDA', 'AAPL', 'AMD'])
})

it('a refused reorder puts this page back in the order it had', async () => {
  useDevice('phone')
  const phone = await loadPage()
  refuseReorder = true
  let ok
  await act(async () => { ok = await reorderFlagged(['MSFT', 'NVDA', 'AAPL']) })
  expect(ok).toBe(false)
  expect(phone.result.current.flagged).toEqual(['NVDA', 'AAPL', 'MSFT'])
})

it('an order is never a set: a list that is not the flags held is refused and writes nothing', async () => {
  useDevice('phone')
  await loadPage()
  let ok
  await act(async () => { ok = await reorderFlagged(['MSFT', 'NVDA']) })          // drops AAPL
  expect(ok).toBe(false)
  await act(async () => { ok = await reorderFlagged(['MSFT', 'NVDA', 'TSLA']) })  // a flag the account lacks
  expect(ok).toBe(false)
  expect(reorderBodies).toEqual([])
  expect(readFlagged()).toEqual(['NVDA', 'AAPL', 'MSFT'])
})

it('CONTROL: a list never reordered keeps each device\'s own order, as before', () => {
  useDevice('x')
  localStorage.setItem('uct_flagged', JSON.stringify(['MSFT', 'NVDA']))
  applyServerFlagged(['NVDA', 'MSFT'], USER.id)
  expect(readFlagged()).toEqual(['MSFT', 'NVDA'])
  applyServerFlagged(['NVDA', 'MSFT'], USER.id, { serverOrder: true })
  expect(readFlagged()).toEqual(['NVDA', 'MSFT'])
})

it('a sync answer that lands while a reorder is out never puts the rows back', () => {
  useDevice('x')
  localStorage.setItem('uct_flagged', JSON.stringify(['NVDA', 'MSFT']))
  expect(reorderFlaggedCache(['MSFT', 'NVDA'])).toBe(true)
  const release = holdFlaggedOrder()
  applyServerFlagged(['NVDA', 'MSFT'], USER.id, { serverOrder: true })   // the OLD order, answered mid-write
  expect(readFlagged()).toEqual(['MSFT', 'NVDA'])
  release()
})
