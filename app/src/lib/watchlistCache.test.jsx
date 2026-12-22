// lib/watchlistCache: a create, an added item and a removed item reach EVERY cached read of the member's lists in the
// same task, shaped as each read is (the full read's items, the slim read's count), with no refetch.
import { render, screen, act } from '@testing-library/react'
import { test, expect, vi, beforeEach } from 'vitest'
import useSWR, { mutate } from 'swr'
import { writeListIntoCaches, addItemInCaches, removeItemInCaches, reorderItemsInCaches, isListsKey } from './watchlistCache'

const FULL = '/api/watchlists'
const SLIM = '/api/watchlists?include_items=0&include_prebuilt=0'
let fetches = 0
const fetcher = async (key) => {
  fetches++
  return key === FULL
    ? [{ id: 'a', name: 'A', items: [{ id: 'x1', sym: 'AAPL' }] }]
    : [{ id: 'a', name: 'A', item_count: 1 }]
}

function Reads() {
  const { data: full } = useSWR(FULL, fetcher, { revalidateOnFocus: false })
  const { data: slim } = useSWR(SLIM, fetcher, { revalidateOnFocus: false })
  const f = (full || []).map((w) => `${w.id}:${(w.items || []).map((i) => i.sym).join(',')}`).join(' ')
  const s = (slim || []).map((w) => `${w.id}:${w.item_count}`).join(' ')
  return <div><span data-testid="full">{f}</span><span data-testid="slim">{s}</span></div>
}

beforeEach(async () => {
  await mutate(() => true, undefined, { revalidate: false })
  fetches = 0
})

async function mount() {
  render(<Reads />)
  await screen.findByText('a:AAPL')
  await screen.findByText('a:1')
  return fetches
}

test('a created list is in the full read (with its items) and the slim read (with its count) at once, no refetch', async () => {
  const before = await mount()
  await act(async () => { await writeListIntoCaches({ id: 'b', name: 'B', items: [{ id: 'y1', sym: 'KO' }] }) })
  expect(screen.getByTestId('full').textContent).toBe('b:KO a:AAPL')
  expect(screen.getByTestId('slim').textContent).toBe('b:1 a:1')
  expect(fetches).toBe(before)
})

// the server answers the lists newest first (updated_at DESC): the cache already holds that order, so the revalidation
// moves nothing on screen. An add bumps updated_at (its list goes first); a removal does not (nothing moves).
test('the server\'s order: a new list first; an add moves its list first; a removal moves nothing', async () => {
  await mount()
  await act(async () => { await writeListIntoCaches({ id: 'b', name: 'B', items: [{ id: 'y1', sym: 'KO' }] }) })
  expect(screen.getByTestId('full').textContent).toBe('b:KO a:AAPL')
  await act(async () => { await addItemInCaches('a', { id: 'x2', sym: 'MSFT' }) })
  expect(screen.getByTestId('full').textContent).toBe('a:AAPL,MSFT b:KO')
  expect(screen.getByTestId('slim').textContent).toBe('a:2 b:1')
  await act(async () => { await removeItemInCaches('b', 'y1') })
  expect(screen.getByTestId('full').textContent).toBe('a:AAPL,MSFT b:')
  expect(screen.getByTestId('slim').textContent).toBe('a:2 b:0')
})

test('an added item (the server\'s answer) and a removed one, everywhere at once; a duplicate answer changes nothing', async () => {
  await mount()
  await act(async () => { await addItemInCaches('a', { id: 'x2', sym: 'msft', notes: '' }) })
  expect(screen.getByTestId('full').textContent).toBe('a:AAPL,MSFT')
  expect(screen.getByTestId('slim').textContent).toBe('a:2')
  await act(async () => { await addItemInCaches('a', { id: 'x1', sym: 'AAPL', duplicate: true }) })
  expect(screen.getByTestId('slim').textContent).toBe('a:2')
  await act(async () => { await removeItemInCaches('a', 'x1') })
  expect(screen.getByTestId('full').textContent).toBe('a:MSFT')
  expect(screen.getByTestId('slim').textContent).toBe('a:1')
  await act(async () => { await removeItemInCaches('a', 'nope') })   // not there: the count does not move
  expect(screen.getByTestId('slim').textContent).toBe('a:1')
})

test('only the reads of the member\'s list of lists: never one list, the public or the prebuilt directory', () => {
  expect(isListsKey(FULL)).toBe(true)
  expect(isListsKey(SLIM)).toBe(true)
  expect(isListsKey('/api/watchlists/public')).toBe(false)
  expect(isListsKey('/api/watchlists/prebuilt?include_items=0')).toBe(false)
  expect(isListsKey('/api/watchlists/abc')).toBe(false)
  expect(isListsKey(null)).toBe(false)
})

test('a write never throws, even when SWR\'s global mutate is not there', async () => {
  vi.resetModules()
  vi.doMock('swr', () => ({ mutate: undefined }))
  const m = await import('./watchlistCache')
  let threw = null
  try { await m.writeListIntoCaches({ id: 'z', name: 'Z' }); await m.addItemInCaches('z', { id: 'q', sym: 'Q' }); await m.removeItemInCaches('z', 'q') } catch (e) { threw = e }
  expect(threw).toBeNull()
  vi.doUnmock('swr')
})

// (2026-11-29) The Terminal MON panel stores `{ body, receivedAt }` under the app shell's key (USER_LISTS_URL), which
// the /charts widget reads too: a write lands in the envelope's `body`, the envelope's other fields kept.
const SHELL = '/api/watchlists?include_prebuilt=0'
function EnvelopeRead() {
  const { data } = useSWR(SHELL, async () => ({ body: [{ id: 'a', name: 'A', items: [{ id: 'x1', sym: 'AAPL' }] }], receivedAt: 7 }),
    { revalidateOnFocus: false })
  const rows = (data && data.body) || []
  return <div><span data-testid="env">{rows.map((w) => `${w.id}:${(w.items || []).map((i) => i.sym).join(',')}`).join(' ')}</span>
    <span data-testid="at">{String(data && data.receivedAt)}</span></div>
}

test('the MON envelope under the shared key: a created list, an added item and a removed one land in its body', async () => {
  render(<EnvelopeRead />)
  await screen.findByText('a:AAPL')
  await act(async () => { await writeListIntoCaches({ id: 'b', name: 'B', items: [{ id: 'y1', sym: 'KO' }] }) })
  expect(screen.getByTestId('env').textContent).toBe('b:KO a:AAPL')
  await act(async () => { await addItemInCaches('a', { id: 'x2', sym: 'MSFT' }) })
  expect(screen.getByTestId('env').textContent).toBe('a:AAPL,MSFT b:KO')
  await act(async () => { await removeItemInCaches('b', 'y1') })
  expect(screen.getByTestId('env').textContent).toBe('a:AAPL,MSFT b:')
  expect(screen.getByTestId('at').textContent).toBe('7')
})

// Top-tier audit #2: the Edit order mode's write puts the list's items in the new order in every full read at once (so
// closing the mode does not flash the old order back), keeps the list's place among the lists (a reorder does not bump
// updated_at), leaves the slim read's count alone, and a second call with the old order is the rollback.
test('a reorder lays the items out in the new order at once, nothing refetched, and the old order puts them back', async () => {
  await mount()
  await act(async () => { await writeListIntoCaches({ id: 'b', name: 'B', items: [{ id: 'y1', sym: 'KO' }] }) })
  await act(async () => { await addItemInCaches('b', { id: 'y2', sym: 'PEP' }) })
  await act(async () => { await addItemInCaches('b', { id: 'y3', sym: 'MNST' }) })
  const before = fetches
  expect(screen.getByTestId('full').textContent).toBe('b:KO,PEP,MNST a:AAPL')
  await act(async () => { await reorderItemsInCaches('b', ['y3', 'y1', 'y2']) })
  expect(screen.getByTestId('full').textContent).toBe('b:MNST,KO,PEP a:AAPL')
  expect(screen.getByTestId('slim').textContent).toBe('b:3 a:1')
  // an id the order does not name keeps its place after the named ones
  await act(async () => { await reorderItemsInCaches('b', ['y2']) })
  expect(screen.getByTestId('full').textContent).toBe('b:PEP,MNST,KO a:AAPL')
  await act(async () => { await reorderItemsInCaches('b', ['y1', 'y2', 'y3']) })
  expect(screen.getByTestId('full').textContent).toBe('b:KO,PEP,MNST a:AAPL')
  expect(fetches).toBe(before)
})
