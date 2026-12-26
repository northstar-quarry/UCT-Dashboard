// Top-tier audit round 2, Lane E2: /alerts says a failed read with Retry (the app's one section-error block), and a
// failed delete speaks through the app's one toast (lib/appToast.js), not a line in the page.
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import AlertsCenter from './AlertsCenter'
import { subscribeAppToast, dismissAppToast } from '../lib/appToast'

const ARMED = { id: 'a1', sym: 'NVDA', target_price: 140, direction: 'above', is_active: 1, created_at: '2026-12-18T10:00:00Z' }
let listDown
let deleteDown
beforeEach(() => {
  listDown = false
  deleteDown = false
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    if (init.method === 'DELETE') return new Response('{}', { status: deleteDown ? 500 : 200 })
    if (listDown) return new Response('{"detail":"db locked"}', { status: 503 })
    return new Response(JSON.stringify([ARMED]), { status: 200, headers: { 'content-type': 'application/json' } })
  })
})
afterEach(() => { cleanup(); dismissAppToast(); delete globalThis.fetch })

const ui = () => render(
  <MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><AlertsCenter /></SWRConfig></MemoryRouter>,
)

test('a failed read shows the error with Retry (never "Loading…" or "No price alerts yet"), and Retry asks again', async () => {
  listDown = true
  ui()
  const block = await screen.findByTestId('alerts-error')
  expect(block).toHaveAttribute('role', 'alert')
  expect(block.textContent).toMatch(/Your alerts could not be loaded right now/)
  expect(block.textContent).not.toMatch(/503|db locked/)
  expect(screen.queryByText('Loading…')).toBeNull()
  expect(screen.queryByText(/No price alerts yet/)).toBeNull()
  listDown = false
  const before = globalThis.fetch.mock.calls.length
  fireEvent.click(within(block).getByRole('button', { name: 'Retry' }))
  await screen.findByRole('link', { name: /NVDA: When it goes above/ })
  expect(globalThis.fetch.mock.calls.length).toBeGreaterThan(before)
  expect(screen.queryByTestId('alerts-error')).toBeNull()
})

test('a failed delete says so in the app toast, and the row stays', async () => {
  deleteDown = true
  const seen = []
  const off = subscribeAppToast((t) => seen.push(t))
  try {
    ui()
    fireEvent.click(await screen.findByRole('button', { name: /Delete the NVDA alert/ }))
    await waitFor(() => expect(seen.some((t) => t && /Could not delete it/.test(t.message) && t.tone === 'error' && t.report === true)).toBe(true))
    expect(screen.getByRole('link', { name: /NVDA: When it goes above/ })).toBeTruthy()
    expect(screen.queryByText(/Could not delete it/), 'not a line in the page').toBeNull()
  } finally { off() }
})
