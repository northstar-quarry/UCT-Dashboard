// Lane TF (2026-12-23): a Today card that HAS shown its data keeps it when a later re-read fails (a focus refresh, the
// resume refresh, a pull). The Wire and UCT 20 cards tested `if (error)`, so one failed background read swapped a good
// card for its error block; the alerts card did the same when it had fired alerts and nothing watched. The error block
// with Retry is for a card with nothing at all to show (Today.errorStates.test.jsx).
import { act, screen, waitFor } from '@testing-library/react'
import { SWRConfig, useSWRConfig } from 'swr'
import { renderWithProviders } from '../../test-utils'
import Today from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))

let down = new Set()
let globalMutate = null
beforeEach(() => {
  down = new Set()
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    for (const d of down) if (u.includes(d)) return new Response('{"detail":"down"}', { status: 503 })
    if (u.includes('/api/rundown')) return new Response(JSON.stringify({ date: 'Tuesday', html: '<p>The tape held its ground into the close while leaders kept their bids.</p>' }), { status: 200 })
    if (u.includes('/api/leadership')) return new Response(JSON.stringify({ stocks: [{ ticker: 'NVDA' }] }), { status: 200 })
    if (u.includes('/api/watchlist-alerts')) return new Response('[]', { status: 200 })
    if (u.includes('/api/alerts?')) return new Response(JSON.stringify([{ id: 'a', title: 'AKAM crossed', message: 'm', read: true, data: {} }]), { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

function Grab() {
  globalMutate = useSWRConfig().mutate
  return null
}

const ui = () => renderWithProviders(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><Grab /><Today /></SWRConfig>,
)
const card = (id) => document.querySelector(`[data-today-widget="${id}"]`)

// Every read named goes down, then each of its keys is re-read the way a focus / resume / pull re-read does.
async function failReread(...parts) {
  parts.forEach((p) => down.add(p))
  const before = global.fetch.mock.calls.length
  await act(async () => {
    await globalMutate((k) => {
      const url = Array.isArray(k) ? k[0] : k
      return typeof url === 'string' && parts.some((p) => url.includes(p))
    })
  })
  // the re-read really was asked, and really failed
  await waitFor(() => expect(global.fetch.mock.calls.length).toBeGreaterThan(before))
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

describe('Today: a failed re-read keeps the last good card', () => {
  test('the Wire card keeps its lead', async () => {
    ui()
    await waitFor(() => expect(card('wire')?.textContent).toMatch(/The tape held/))
    await failReread('/api/rundown')
    expect(screen.queryByTestId('today-wire-error')).toBeNull()
    expect(card('wire').textContent).toMatch(/The tape held/)
  })

  test('the UCT 20 card keeps its list', async () => {
    ui()
    await waitFor(() => expect(card('uct20')?.querySelector('[data-today-uct20-changes]')).toBeTruthy())
    await failReread('/api/leadership')
    expect(screen.queryByTestId('today-uct20-error')).toBeNull()
    expect(card('uct20').querySelector('[data-today-uct20-changes]')).toBeTruthy()
  })

  test('the alerts card keeps its fired alerts', async () => {
    ui()
    await waitFor(() => expect(card('alerts')?.textContent).toMatch(/AKAM crossed/))
    await failReread('/api/alerts?')
    expect(screen.queryByTestId('today-alerts-error')).toBeNull()
    expect(card('alerts').textContent).toMatch(/AKAM crossed/)
  })

  test('control: the same failed reads with nothing shown yet are the error block', async () => {
    down = new Set(['/api/rundown', '/api/leadership', '/api/alerts?'])
    ui()
    expect(await screen.findByTestId('today-wire-error')).toBeTruthy()
    expect(await screen.findByTestId('today-uct20-error')).toBeTruthy()
    expect(await screen.findByTestId('today-alerts-error')).toBeTruthy()
  })
})
