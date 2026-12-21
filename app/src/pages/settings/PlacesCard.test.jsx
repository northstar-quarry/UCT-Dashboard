// Lane Y4 (D5, 2026-12-20): Settings > Privacy & data > Pick up where you left off.
import { render, screen, waitFor, act, cleanup } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import PlacesCard from './PlacesCard'
import { placeRecordingStopped, resumePlaceRecording, PLACES_SETTINGS_URL } from '../../lib/places'

let state
let puts
beforeEach(() => {
  state = { enabled: true, retention_days: 30 }
  puts = []
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init?.method === 'PUT') { const b = JSON.parse(init.body); puts.push([String(url), b]); state = { ...state, ...b } }
    return new Response(JSON.stringify(state), { status: 200 })
  })
})
afterEach(() => { cleanup(); resumePlaceRecording() })

test('on by default; off saves, says the places are deleted, and stops this page recording; on resumes', async () => {
  render(<PlacesCard />)
  const row = await screen.findByRole('checkbox', { name: /Show what I was viewing on my other devices/ })
  expect(row).toHaveAttribute('aria-checked', 'true')
  expect(document.body.textContent).toMatch(/for 30 days/)
  await act(async () => { row.click() })
  await waitFor(() => expect(row).toHaveAttribute('aria-checked', 'false'))
  expect(puts).toEqual([[PLACES_SETTINGS_URL, { enabled: false }]])
  expect(screen.getByRole('status').textContent).toMatch(/deleted/)
  expect(placeRecordingStopped()).toBe(true)
  await act(async () => { row.click() })
  await waitFor(() => expect(row).toHaveAttribute('aria-checked', 'true'))
  expect(placeRecordingStopped()).toBe(false)
})

test('a failed save says so and keeps the switch as it was', async () => {
  render(<PlacesCard />)
  const row = await screen.findByRole('checkbox')
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 503 }))
  await act(async () => { row.click() })
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Could not save/))
  expect(row).toHaveAttribute('aria-checked', 'true')
})
