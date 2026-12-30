import { describe, it, expect, vi, beforeEach } from 'vitest'
import { scanForTickers, addChartEmbed, removeChartEmbeds } from './enrichment'

describe('scanForTickers', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('POSTs the note ids and returns the server response verbatim', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ id: 'n1', title: 'A', tickers: ['NVDA'] }], scanned: 3, truncated: false,
    })))
    vi.stubGlobal('fetch', fetchMock)

    const result = await scanForTickers(['n1', 'n2', 'n3'])

    // Assertion OUTSIDE the mock callback, on the recorded call.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/j2/notes/enrichment/scan')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ noteIds: ['n1', 'n2', 'n3'] })
    expect(result).toEqual({ candidates: [{ id: 'n1', title: 'A', tickers: ['NVDA'] }], scanned: 3, truncated: false })
  })

  it('short-circuits with no request at all when there are no note ids', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const result = await scanForTickers([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toEqual({ candidates: [], scanned: 0, truncated: false })
  })

  it('throws on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })))
    await expect(scanForTickers(['n1'])).rejects.toThrow(/500/)
  })
})

describe('addChartEmbed', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('POSTs a live chart widgetEmbed attrs payload for the given symbol', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      note: { id: 'n1', bodyJson: { type: 'doc', content: [{ type: 'paragraph' }, { type: 'widgetEmbed', attrs: { widgetId: 'chart' } }] } },
    })))
    vi.stubGlobal('fetch', fetchMock)

    const embedId = await addChartEmbed('n1', 'nvda')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/j2/notes/n1/embeds')
    expect(opts.method).toBe('POST')
    const sent = JSON.parse(opts.body)
    expect(sent.attrs.widgetId).toBe('chart')
    expect(sent.attrs.params.symbol).toBe('NVDA') // normalized upper-case by the registry
    expect(sent.attrs.mode).toBe('live')
    // What the undo needs: the id of exactly this chart, as it was sent.
    expect(embedId).toBeTruthy()
    expect(embedId).toBe(sent.attrs.embedId)
  })

  it('throws a readable error, surfacing the server detail, on failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'note not found' }), { status: 404 })))
    await expect(addChartEmbed('missing', 'NVDA')).rejects.toThrow(/note not found/)
  })
})

describe('removeChartEmbeds', () => {
  beforeEach(() => vi.restoreAllMocks())

  const chart = (embedId) => ({ type: 'widgetEmbed', attrs: { widgetId: 'chart', embedId } })
  const line = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  /** One note on a server: GET reads it, PUT writes it and refuses a base that is not its present revision. */
  const server = (content) => {
    const note = { id: 'n1', updatedAt: 'r7', bodyJson: { type: 'doc', content } }
    const fetchMock = vi.fn(async (url, opts = {}) => {
      if (opts.method !== 'PUT') return new Response(JSON.stringify({ note }))
      const sent = JSON.parse(opts.body)
      if (sent.baseUpdatedAt !== note.updatedAt) return new Response('{}', { status: 409 })
      note.bodyJson = sent.bodyJson
      return new Response(JSON.stringify({ note }))
    })
    vi.stubGlobal('fetch', fetchMock)
    return { note, puts: () => fetchMock.mock.calls.filter(([, o]) => o?.method === 'PUT') }
  }

  it('takes both charts of one note out in one write; the member\'s own chart and what was written since stay', async () => {
    const { note, puts } = server([line('Watch it.'), chart('own'), chart('a'), chart('b'), line('Written on the phone.')])
    await removeChartEmbeds('n1', ['a', 'b'])
    expect(puts()).toHaveLength(1)
    expect(puts()[0][0]).toBe('/api/j2/notes/n1')
    expect(note.bodyJson.content).toEqual([line('Watch it.'), chart('own'), line('Written on the phone.')])
  })

  it('a note that is saved elsewhere between the read and the write is not written over', async () => {
    const { note, puts } = server([line('Old.'), chart('a')])
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (url, opts) => {
      const res = await real(url, opts)
      if (opts?.method !== 'PUT') { note.updatedAt = 'r8'; note.bodyJson = { type: 'doc', content: [line('New.'), chart('a')] } }
      return res
    })
    await expect(removeChartEmbeds('n1', ['a'])).rejects.toThrow(/could not undo/)
    expect(puts()).toHaveLength(1)
    expect(note.bodyJson.content[0]).toEqual(line('New.'))
  })

  it('charts the member took out already ask for no write', async () => {
    const { puts } = server([line('Watch it.')])
    await removeChartEmbeds('n1', ['a'])
    expect(puts()).toHaveLength(0)
  })

  it('throws on a failed undo rather than pretending it worked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })))
    await expect(removeChartEmbeds('n1', ['a'])).rejects.toThrow(/could not undo/)
  })
})
