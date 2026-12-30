// Settings → Browser Capture: disconnecting a browser asks first, and what did not work is said with what is true now.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BrowserCaptureCard from './BrowserCaptureCard'

const URL = '/api/j2/capture/connections'
const MAC = { id: 'c1', label: 'Chrome on MacBook', createdAt: '2026-09-19T15:00:00Z', lastUsedAt: null, expiresAt: '2026-10-19T15:00:00Z', expired: false }
const OLD = { id: 'c2', label: 'Chrome on desktop', createdAt: '2026-08-19T15:00:00Z', lastUsedAt: '2026-08-20T15:00:00Z', expiresAt: '2026-09-19T15:00:00Z', expired: true }
const json = (status, body) => ({ ok: status < 300, status, json: async () => body })

function show(answer) {
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => answer(init.method || 'GET')))
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <BrowserCaptureCard />
    </SWRConfig>,
  )
}
const sent = (method) => fetch.mock.calls.filter(([, init]) => init?.method === method).map(([url]) => url)

afterEach(() => { vi.unstubAllGlobals() })

describe('BrowserCaptureCard', () => {
  it('tells two browsers apart by what a member recognises, and says which one no longer works', async () => {
    show(() => json(200, { connections: [MAC, OLD] }))
    const [mac, old] = await screen.findAllByTestId('browser-capture-connection')
    expect(mac).toHaveTextContent('Chrome on MacBook')
    expect(within(mac).getByText('Not used yet')).toBeInTheDocument()
    expect(within(old).getByText('Expired, connect it again in the extension')).toHaveAttribute('data-level', '2')
  })

  it('Disconnect asks, by name; Cancel sends nothing, Disconnect takes that one away', async () => {
    let connections = [MAC, OLD]
    show((method) => {
      if (method === 'DELETE') { connections = [OLD]; return json(200, { revoked: true }) }
      return json(200, { connections })
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Chrome on MacBook' }))
    let ask = await screen.findByRole('dialog', { name: 'Disconnect Chrome on MacBook?' })
    expect(ask).toHaveTextContent('That browser can no longer save to your Notebook. What it saved stays')
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent('DELETE')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Chrome on MacBook' }))
    ask = await screen.findByRole('dialog', { name: 'Disconnect Chrome on MacBook?' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(screen.queryByText('Chrome on MacBook')).toBeNull())
    expect(sent('DELETE')).toEqual([`${URL}/c1`])
    expect(screen.getByText('Chrome on desktop')).toBeInTheDocument()
  })

  it('a browser that could not be disconnected is said to be connected still', async () => {
    show((method) => (method === 'DELETE' ? json(500, { detail: 'no such table' }) : json(200, { connections: [MAC] })))
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Chrome on MacBook' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t disconnect Chrome on MacBook. It can still save to your Notebook. Try again.')
    expect(screen.queryByText(/no such table/)).toBeNull()
    expect(screen.getByTestId('browser-capture-connection')).toBeInTheDocument()
  })

  it('a list that did not load says so, and does not ask to install what may be there', async () => {
    show(() => json(502, {}))
    expect(await screen.findByText("Couldn't load your browser connections.")).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Install/ })).toBeNull()
  })
})
