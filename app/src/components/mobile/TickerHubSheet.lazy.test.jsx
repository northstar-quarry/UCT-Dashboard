// The hub's panel opens at once; its contents are their own chunk (tickerHubDoor.js). While they load the named panel
// is up, a failed load says so and retries on a press (never a page reload), and the load starts when the page is idle.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const load = vi.hoisted(() => ({ next: null, calls: 0 }))
vi.mock('./TickerHubBody', () => ({ default: () => null }))
vi.mock('../lazyDoor', async (orig) => {
  const real = await orig()
  return { ...real, lazyDoor: () => real.lazyDoor(() => { load.calls += 1; return load.next() }) }
})

const Body = ({ sym }) => <div data-testid="hub-body">{sym}</div>
let TickerHubSheet, TickerHubProvider, useTickerHub

beforeEach(async () => {
  vi.resetModules()
  load.calls = 0
  vi.useFakeTimers()
  ;({ TickerHubProvider, useTickerHub } = await import('./TickerHubContext'))
  ;({ default: TickerHubSheet } = await import('./TickerHubSheet'))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mount() {
  const Opener = () => { const { openTicker } = useTickerHub(); return <button onClick={() => openTicker('nvda')}>open</button> }
  return render(<MemoryRouter><TickerHubProvider><Opener /><TickerHubSheet /></TickerHubProvider></MemoryRouter>)
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

test('a tap before the contents land opens the named panel at once, then fills it', async () => {
  let land
  load.next = () => new Promise((r) => { land = r })
  mount()
  fireEvent.click(screen.getByText('open'))
  await flush()
  expect(screen.getByRole('dialog', { name: 'NVDA' })).toBeTruthy()
  expect(screen.getByText('Loading…')).toBeTruthy()
  land({ default: Body })
  await flush()
  expect(screen.getByTestId('hub-body').textContent).toBe('NVDA')
  expect(screen.queryByText('Loading…')).toBeNull()
})

test('a failed load says so in the panel, and Try again loads it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  load.next = () => Promise.reject(new Error('offline'))
  mount()
  fireEvent.click(screen.getByText('open'))
  await flush()
  expect(screen.getByText(/NVDA did not load/)).toBeTruthy()
  load.next = () => Promise.resolve({ default: Body })
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await flush()
  expect(screen.getByTestId('hub-body')).toBeTruthy()
})

test('with no ticker open, the contents load once the page is idle, not on mount', async () => {
  let idle
  vi.stubGlobal('requestIdleCallback', (fn) => { idle = fn; return 1 })
  vi.stubGlobal('cancelIdleCallback', () => {})
  load.next = () => Promise.resolve({ default: Body })
  mount()
  await flush()
  expect(idle).toBeUndefined()   // not while the page is still painting
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(load.calls).toBe(0)
  idle()
  await flush()
  expect(load.calls).toBe(1)
})
