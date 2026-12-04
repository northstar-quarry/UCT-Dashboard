// Breadth Lab (owner 2026-12-04): ask → the count, the change since the open, the stocks behind it → Keep as card.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import LabModule from './LabModule'
import { setCustomDefs } from './intradayPanels'

const KEY = 'custom:0123456789ab'
const RULE = { measure: 'count', when: { cmp: [{ field: 'price' }, '>=', { field: 'day_high', pct: -0.25 }] } }
afterEach(() => { vi.unstubAllGlobals(); setCustomDefs([]) })

const ANSWER = {
  ok: true, rule: RULE, name: 'At high of day', source: 'template', date: '2026-12-04',
  readback: "Each minute, the number of stocks where price now is at or above 0.25% below today's high.",
  now: { session: '2026-12-04', value: 412, count: 412, of: 2400 }, open: 380,
  points: [[1, 380], [2, 395], [3, 412]],
  members: { tickers: Array.from({ length: 25 }, (_, i) => `T${i}`), total: 412 },
}

const mount = ({ metrics = [], ask = ANSWER, onChart = vi.fn(), canAddChart = true } = {}) => {
  const fetchMock = vi.fn(async (url, init) => {
    const method = init?.method ?? 'GET'
    let body
    if (url.endsWith('/custom/ask')) body = typeof ask === 'function' ? ask(JSON.parse(init.body).text) : ask
    else if (url.endsWith('/custom') && method === 'POST') body = { id: '0123456789ab', key: KEY, name: 'At high of day' }
    else if (url.includes('/path')) body = { ok: true, date: '2026-12-04', key: KEY, path: { [KEY]: [[1, 10], [2, 14]] }, open: { [KEY]: 10 } }
    else body = { metrics, max: 12 }
    return { ok: true, status: 200, json: async () => body, headers: new Headers() }
  })
  vi.stubGlobal('fetch', fetchMock)
  render(
    <MemoryRouter>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <LabModule head={(meta, actions) => <div data-testid="head">{actions}</div>} open onChart={onChart}
                   canAddChart={canAddChart} data={{ live: false }} />
      </SWRConfig>
    </MemoryRouter>,
  )
  return { fetchMock, onChart }
}

describe('LabModule', () => {
  it('answers a question with the count, the change since the open and the stocks behind it', async () => {
    mount()
    fireEvent.change(screen.getByTestId('lab-ask'), { target: { value: 'how many stocks are at their high of the day?' } })
    fireEvent.submit(screen.getByRole('search'))
    const a = await screen.findByTestId('lab-answer')
    expect(a).toHaveTextContent('At high of day')
    expect(a).toHaveTextContent('412')
    expect(a).toHaveTextContent('+32 since the open')
    expect(a).toHaveTextContent("0.25% below today's high")
    const links = within(a).getAllByRole('link')
    expect(links).toHaveLength(18)                                     // the first 18, then "+ 7 more"
    expect(links[0]).toHaveAttribute('href', expect.stringContaining('T0'))
    fireEvent.click(within(a).getByRole('button', { name: '+ 7 more' }))
    expect(within(a).getAllByRole('link')).toHaveLength(25)
    expect(a).toHaveTextContent('and 387 more')                        // the server lists 60 at most
  })

  it('Keep as card saves the answer and charts it', async () => {
    const { fetchMock, onChart } = mount()
    fireEvent.change(screen.getByTestId('lab-ask'), { target: { value: 'at the high of the day' } })
    fireEvent.submit(screen.getByRole('search'))
    fireEvent.click(await screen.findByTestId('lab-keep'))
    await waitFor(() => expect(onChart).toHaveBeenCalledWith(KEY))
    expect(screen.getByTestId('lab-kept')).toHaveTextContent('Added to your charts')
    const saved = fetchMock.mock.calls.find(([u, i]) => u.endsWith('/custom') && i?.method === 'POST')
    expect(JSON.parse(saved[1].body)).toMatchObject({ name: 'At high of day', rule: RULE })
  })

  it('says why when a question cannot be measured; a Try line asks for you when you have no metrics', async () => {
    mount({ ask: text => (text.includes('news') ? { ok: false, reason: "News isn't something we can count." } : ANSWER) })
    fireEvent.change(screen.getByTestId('lab-ask'), { target: { value: 'stocks with good news' } })
    fireEvent.submit(screen.getByRole('search'))
    expect(await screen.findByRole('alert')).toHaveTextContent("News isn't")
    fireEvent.click(screen.getByRole('button', { name: 'Stocks up 3% from the open' }))
    expect(await screen.findByTestId('lab-answer')).toBeInTheDocument()
  })

  it("lists the member's metrics live; a row charts it", async () => {
    const { onChart } = mount({ metrics: [{ id: '0123456789ab', key: KEY, name: 'HOD', measure: 'count', readback: 'r' }] })
    const row = await screen.findByRole('button', { name: 'HOD: chart it' })
    await waitFor(() => expect(row).toHaveTextContent('14'))
    expect(row).toHaveTextContent('+4')
    fireEvent.click(row)
    expect(onChart).toHaveBeenCalledWith(KEY)
  })
})
