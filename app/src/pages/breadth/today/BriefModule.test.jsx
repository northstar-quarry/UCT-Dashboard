// Today's brief (owner 2026-12-02): the server's verdict headline and up to three bullets, refreshed while live.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import BriefModule from './BriefModule'

const head = meta => <div data-testid="head">{meta}</div>
// the module brings its own fetcher (jsonFetcher): answer at the network instead
const mount = (answer, data = { live: false }) => {
  vi.stubGlobal('fetch', vi.fn(async () => {
    const body = await answer()
    return { ok: true, status: 200, json: async () => body, headers: new Headers() }
  }))
  return render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <BriefModule data={data} head={head} open />
  </SWRConfig>,
  )
}
afterEach(() => vi.unstubAllGlobals())

describe('BriefModule', () => {
  it('the verdict as a pill, the paragraph, the Watch line, the live chips, and when it was written', async () => {
    mount(async () => ({
      verdict: 'Narrow rally', tone: 'loss', live: true, as_of: '1:00 PM', source: 'claude',
      story: 'The S&P gained 1.0% but only 40% of stocks rose.', watch: 'A Follow-Through Day needs QQQ up 1.25%.',
      chips: [{ id: 'share', label: 'Stocks up', value: '40%', tone: 'loss' }, { id: 'spy', label: 'S&P 500', value: '+1.0%', tone: 'gain' }],
      checkpoint: { cp: '1300', label: '1:00' }, history: [{ cp: '1130', label: '11:30' }, { cp: '1300', label: '1:00' }],
    }))
    expect(await screen.findByTestId('brief-verdict')).toHaveTextContent('Narrow rally')
    expect(screen.getByTestId('brief-verdict')).toHaveAttribute('data-tone', 'loss')
    expect(screen.getByTestId('brief-story')).toHaveTextContent('only 40% of stocks rose')
    expect(screen.getByTestId('brief-watch')).toHaveTextContent('WatchA Follow-Through Day needs QQQ up 1.25%.')
    expect(screen.getByTestId('brief-chip-spy')).toHaveTextContent('S&P 500+1.0%')
    expect(screen.getByTestId('head')).toHaveTextContent('Updated 1:00 PM')
    expect(screen.getByRole('button', { name: '1:00' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('brief')).toHaveAttribute('data-source', 'claude')
  })

  it('a finished session says "At the close"; no Watch line and no history when there is none', async () => {
    mount(async () => ({ verdict: 'A mixed, quiet session', tone: 'flat', live: false, story: 'A normal, mixed session.', watch: null, chips: [], history: [] }))
    expect(await screen.findByTestId('brief-story')).toHaveTextContent('A normal, mixed session.')
    expect(screen.getByTestId('head')).toHaveTextContent('At the close')
    expect(screen.queryByTestId('brief-watch')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Earlier briefs today' })).toBeNull()
  })

  it('puts the story first, then the verdict line with the chips, then Watch', async () => {
    mount(async () => ({
      verdict: 'Washout', tone: 'loss', live: false, story: 'New lows piled up.', watch: 'Look for an upside reversal.',
      chips: [{ id: 'share', label: 'Stocks up', value: '0.4%', tone: 'loss' }], history: [],
    }))
    const verdict = await screen.findByTestId('brief-verdict')
    // (owner 2026-12-04, option B) the paragraph opens the card; the numbers sit on the verdict's line under it
    expect(verdict.parentElement).toContainElement(screen.getByTestId('brief-chip-share'))
    expect(screen.getByTestId('brief-story').compareDocumentPosition(screen.getByTestId('brief-chip-share'))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('brief-chip-share').compareDocumentPosition(screen.getByTestId('brief-watch'))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('brief-watch')).toHaveTextContent('Look for an upside reversal.')
  })

  it('switched off (404): the section is not there at all, and it is not retried', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not Found' }), headers: new Headers() }))
    vi.stubGlobal('fetch', f)
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <BriefModule data={{ live: false }} head={head} open />
      </SWRConfig>,
    )
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(container.querySelector('[data-testid="brief"]')).toBeNull())
    expect(screen.queryByTestId('head')).toBeNull()
    await new Promise(r => setTimeout(r, 50))
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('says so quietly when the brief cannot be read', async () => {
    mount(async () => { throw new Error('503') })
    expect(await screen.findByText('The brief isn’t available right now.')).toBeInTheDocument()
  })
})

describe('BriefModule · ?briefDate= opens a past day', () => {
  it('asks for that session and labels the header with its date; no live refresh', async () => {
    window.history.replaceState(null, '', '/breadth?tab=overview&briefDate=2025-03-03')
    try {
      mount(async () => ({ verdict: 'Washout', tone: 'loss', live: false, story: 'Nearly everything sold.', chips: [], history: [] }), { live: true })
      expect(await screen.findByTestId('brief-verdict')).toHaveTextContent('Washout')
      expect(fetch.mock.calls[0][0]).toBe('/api/breadth-monitor/brief?date=2025-03-03')
      expect(screen.getByTestId('head')).toHaveTextContent('Mar 3, 2025')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('ignores a malformed date', async () => {
    window.history.replaceState(null, '', '/breadth?briefDate=03-03-2025')
    try {
      mount(async () => ({ verdict: 'Broad rally', tone: 'gain', live: false, story: 'x', chips: [], history: [] }))
      await screen.findByTestId('brief-verdict')
      expect(fetch.mock.calls[0][0]).toBe('/api/breadth-monitor/brief')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })
})
