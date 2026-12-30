import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import NoteConnectorsTrustStrip from './NoteConnectorsTrustStrip'

function mockFetch(body) {
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => body }))
}

describe('NoteConnectorsTrustStrip', () => {
  afterEach(() => vi.restoreAllMocks())

  it('renders nothing when no source exists on any provider', async () => {
    mockFetch({ providers: { roam: { configured: true, sources: [] } } })
    const { container } = render(<NoteConnectorsTrustStrip />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  const minutesAgo = (n) => new Date(Date.now() - n * 60 * 1000).toISOString()
  const source = (id, provider, over = {}) => ({ id, provider, displayName: id, status: 'ok', syncEnabled: true, lastSyncAt: minutesAgo(5), counts: {}, ...over })
  const of = (sources) => ({ configured: true, connected: true, sources })

  it('says the app and its conflicts, and links to Settings', async () => {
    mockFetch({
      providers: {
        roam: {
          configured: true,
          sources: [{
            id: 's1', provider: 'roam', displayName: 'Roam',
            lastSyncAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
            counts: { conflicts: 2 },
          }],
        },
      },
    })
    render(<NoteConnectorsTrustStrip />)
    const link = await screen.findByRole('link')
    expect(link).toHaveAttribute('href', '/settings?section=connections')
    expect(link).toHaveTextContent('Roam Research · 2 conflicts')
  })

  it('with nothing wrong it is one line for all the apps, with the sync that is longest ago', async () => {
    mockFetch({ providers: { roam: of([source('r', 'roam')]), notion: of([source('Work', 'notion', { lastSyncAt: minutesAgo(40) }), source('Home', 'notion')]) } })
    render(<NoteConnectorsTrustStrip />)
    const link = await screen.findByRole('link')
    expect(link).toHaveTextContent('Roam Research and Notion · synced 40 minutes ago')
    expect(link).toHaveAttribute('href', '/settings?section=connections')
  })

  it('a source that is switched off is not taken for one that is behind', async () => {
    mockFetch({ providers: { roam: of([source('r', 'roam')]), notion: of([source('Work', 'notion', { syncEnabled: false, lastSyncAt: minutesAgo(9000) })]) } })
    render(<NoteConnectorsTrustStrip />)
    expect(await screen.findByRole('link')).toHaveTextContent('Roam Research · synced 5 minutes ago')
  })

  it('and with all of them switched off it says that', async () => {
    mockFetch({ providers: { roam: of([source('r', 'roam', { syncEnabled: false })]) } })
    render(<NoteConnectorsTrustStrip />)
    expect(await screen.findByRole('link')).toHaveTextContent('Roam Research · syncing is turned off')
  })

  it('names only the sources that need the member; two of one app by their own names', async () => {
    mockFetch({ providers: { roam: of([source('r', 'roam')]), notion: of([source('Work', 'notion', { status: 'broken' }), source('Home', 'notion', { counts: { conflicts: 1 } })]) } })
    render(<NoteConnectorsTrustStrip />)
    await screen.findAllByRole('link')
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual(['Notion, Work · connect it again: new notes are not coming in', 'Notion, Home · 1 conflict'])
  })

  // "synced 5m ago" over a connection that is gone is true and helps nobody.
  it('a connection that is gone says so', async () => {
    mockFetch({ providers: { notion: { configured: true, connected: true, sources: [{ id: 's1', provider: 'notion', displayName: 'Work', status: 'broken', lastSyncAt: new Date().toISOString(), counts: {} }] } } })
    render(<NoteConnectorsTrustStrip />)
    expect(await screen.findByText('connect it again: new notes are not coming in')).toHaveAttribute('data-level', '3')
    expect(screen.queryByText(/synced/i)).toBeNull()
  })
})
