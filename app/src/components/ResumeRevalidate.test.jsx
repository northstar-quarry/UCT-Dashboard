// Lane SP: with real SWR, a return after a minute re-reads Today's key and keeps the old answer on screen while it does;
// a key outside the list is not touched, and a desktop browser does nothing.
import { act, render, screen, waitFor } from '@testing-library/react'
import useSWR, { SWRConfig } from 'swr'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('../lib/nativeBridge', () => ({ isMobileApp: () => false, onAppResume: () => () => {} }))
const { default: ResumeRevalidate } = await import('./ResumeRevalidate')

function Card({ k, fetcher }) {
  const { data } = useSWR(k, fetcher)
  return <p data-k={k}>{data ?? 'loading'}</p>
}

function setTouch(touch) {
  window.matchMedia = (q) => ({ matches: touch && /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
}

afterEach(() => { vi.restoreAllMocks() })

async function scenario({ touch }) {
  setTouch(touch)
  let n = 0
  let release
  const wire = vi.fn(() => (++n === 1 ? Promise.resolve('wire 1') : new Promise((r) => { release = () => r(`wire ${n}`) })))
  const notes = vi.fn(() => Promise.resolve('notes'))
  let now = 5_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false /* as App.jsx SWR_CONFIG */ }}>
      <ResumeRevalidate />
      <Card k="/api/rundown" fetcher={wire} />
      <Card k="/api/j2/notes" fetcher={notes} />
    </SWRConfig>,
  )
  await screen.findByText('wire 1')
  await screen.findByText('notes')
  now += 61_000
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  return { wire, notes, release: () => release?.() }
}

test('touch: a return after a minute re-reads the Wire IN PLACE and leaves other keys alone', async () => {
  const { wire, notes, release } = await scenario({ touch: true })
  await waitFor(() => expect(wire).toHaveBeenCalledTimes(2), { timeout: 2000 })
  expect(screen.getByText('wire 1')).toBeTruthy()         // the old answer stays while the new one loads
  expect(screen.queryByText('loading')).toBe(null)
  act(() => release())
  await screen.findByText('wire 2')
  expect(notes).toHaveBeenCalledTimes(1)
})

test('a desktop browser: nothing re-reads', async () => {
  const { wire } = await scenario({ touch: false })
  await new Promise((r) => setTimeout(r, 700))
  expect(wire).toHaveBeenCalledTimes(1)
})
