/**
 * When the first import of a broker is done, what it brought appears by itself, and nothing goes blank meanwhile. (Until 2026-12-31 the
 * lists were emptied first, and the options, the calendar and Insights were not read again at all.)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import useSWR, { SWRConfig } from 'swr'
import useBrokerWarming from './useBrokerWarming'

const read = (url) => fetch(url).then((r) => r.json())
const SEEN = ['/api/j2/trades', '/api/j2/options?status=ended', '/api/j2/analytics?range=all']

function Page() {
  const { warming, broker, refresh } = useBrokerWarming()
  const all = SEEN.map((url) => [url, useSWR(url, read).data])      // eslint-disable-line react-hooks/rules-of-hooks -- a fixed list
  return (
    <>
      <button type="button" onClick={refresh}>Ask</button>
      <p>{warming ? `Importing from ${broker}` : 'Settled'}</p>
      {all.map(([url, data]) => <p key={url} data-testid={url}>{data ? data.n : 'nothing'}</p>)}
    </>
  )
}

let answers, held
beforeEach(() => {
  held = null
  answers = { '/api/j2/broker/status': { accounts: [{ warming: true, brokerageName: 'Schwab' }] }, ...Object.fromEntries(SEEN.map((u) => [u, { n: 1 }])) }
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (held && SEEN.includes(url)) await held.promise
    return { ok: true, json: async () => answers[url] }
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const shown = () => SEEN.map((u) => screen.getByTestId(u).textContent)

describe('the first import of a broker is done', () => {
  it('everything made of trades is read again, and what is on screen stays until then', async () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>)
    expect(await screen.findByText('Importing from Schwab')).toBeInTheDocument()
    expect(shown()).toEqual(['1', '1', '1'])

    let open
    held = { promise: new Promise((r) => { open = r }) }
    answers = { '/api/j2/broker/status': { accounts: [{ warming: false, brokerageName: 'Schwab' }] }, ...Object.fromEntries(SEEN.map((u) => [u, { n: 40 }])) }
    fetch.mockClear()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask' })) })
    expect(await screen.findByText('Settled')).toBeInTheDocument()
    expect(shown()).toEqual(['1', '1', '1'])
    expect(SEEN.filter((u) => !fetch.mock.calls.some(([asked]) => asked === u))).toEqual([])

    await act(async () => { open() })
    expect(shown()).toEqual(['40', '40', '40'])
  })
})
