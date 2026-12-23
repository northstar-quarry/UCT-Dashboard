// Lane SR: the onboarding watch step searches (round 3 #8), with the search box's own rules, and the UCT 20 preset.
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import OnboardingWatchSearch from './OnboardingWatchSearch'
import { uct20Leaders } from './onboardingLeaders'
import { SYMBOL_SEARCH_DEBOUNCE_MS } from '../search/useSymbolSearch'

let answers
beforeEach(() => {
  answers = {}
  global.fetch = vi.fn((url, opts) => new Promise((resolve, reject) => {
    const q = new URL(String(url), 'http://x').searchParams.get('q')
    opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    const a = answers[q]
    if (a) a.then((rows) => resolve({ ok: true, json: () => Promise.resolve({ results: rows }) }))
  }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function setup() {
  const on = new Set()
  const toggle = vi.fn((s) => { if (on.has(s)) on.delete(s); else on.add(s) })
  const utils = render(<OnboardingWatchSearch isFlagged={(s) => on.has(s)} toggle={toggle} />)
  return { ...utils, toggle, on }
}

test('a Popular name shows on the keystroke; the server joins after the pause; one tap adds it', async () => {
  answers.nvid = Promise.resolve([{ ticker: 'NVDA', name: 'Nvidia Corp' }, { ticker: 'NVDL', name: 'GraniteShares 2x NVDA' }])
  const { toggle } = setup()
  fireEvent.change(screen.getByTestId('onboarding-search'), { target: { value: 'nvid' } })
  expect(screen.getByRole('button', { name: /^NVDA/ })).toBeTruthy()          // local, before any request
  expect(global.fetch).not.toHaveBeenCalled()
  await screen.findByText('GraniteShares 2x NVDA')
  expect(global.fetch).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: /^NVDL/ }))
  expect(toggle).toHaveBeenCalledWith('NVDL')
})

test('typing on cancels the request in flight, and an old answer never shows', async () => {
  let releaseOld
  answers.a = new Promise((r) => { releaseOld = r })
  answers.amd = Promise.resolve([{ ticker: 'AMD', name: 'Advanced Micro Devices' }])
  setup()
  const input = screen.getByTestId('onboarding-search')
  fireEvent.change(input, { target: { value: 'a' } })
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1))
  const firstSignal = global.fetch.mock.calls[0][1].signal
  fireEvent.change(input, { target: { value: 'amd' } })
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2))
  expect(firstSignal.aborted).toBe(true)
  await act(async () => { releaseOld([{ ticker: 'AAPL', name: 'Old answer row' }]) })
  await screen.findByText('Advanced Micro Devices')
  expect(screen.queryByText('Old answer row')).toBeNull()
})

test('nothing is asked until something is typed, and rapid keys make one request', async () => {
  vi.useFakeTimers()
  try {
    setup()
    const input = screen.getByTestId('onboarding-search')
    expect(global.fetch).not.toHaveBeenCalled()
    for (const v of ['t', 'ts', 'tsl', 'tsla']) fireEvent.change(input, { target: { value: v } })
    act(() => { vi.advanceTimersByTime(SYMBOL_SEARCH_DEBOUNCE_MS + 1) })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('q=tsla')
  } finally { vi.useRealTimers() }
})

test('the UCT 20 preset reads the book\'s open positions, once each', async () => {
  const f = vi.fn(async () => ({ ok: true, json: async () => ({ open_positions: [{ symbol: 'nvda' }, { symbol: 'PLTR' }, { symbol: 'NVDA' }] }) }))
  expect(await uct20Leaders(f)).toEqual(['NVDA', 'PLTR'])
  expect(await uct20Leaders(async () => ({ ok: false }))).toEqual([])
  expect(await uct20Leaders(async () => { throw new Error('offline') })).toEqual([])
})
