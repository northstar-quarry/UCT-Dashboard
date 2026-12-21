// saveFile (iOS app program PR-11): the app's share sheet when the shell has `saveFile`, the anchor
// download everywhere else, and a sentence instead of a silent failure past the size cap.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveFile, saveUrl, blobToBase64, NATIVE_MAX_BYTES, TOO_BIG } from './saveFile'

function ios(extra = {}) {
  return { platform: 'ios', bridgeVersion: 3, capabilities: ['saveFile'], saveFile: vi.fn(async () => {}), ...extra }
}

function spyAnchor() {
  const clicks = []
  const real = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
    const el = real(tag, ...rest)
    if (tag === 'a') el.click = () => clicks.push({ href: el.href, download: el.download })
    return el
  })
  return clicks
}

afterEach(() => { delete window.uctNative; vi.restoreAllMocks() })

describe('saveFile', () => {
  it('a browser gets the anchor download with the file name', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const clicks = spyAnchor()
    expect(await saveFile(new Blob(['a,b\n'], { type: 'text/csv' }), 'list.csv')).toBe('download')
    expect(clicks).toEqual([{ href: 'blob:x', download: 'list.csv' }])
  })

  it('the app gets the share sheet with name, type and the exact bytes; no anchor', async () => {
    window.uctNative = ios()
    const clicks = spyAnchor()
    expect(await saveFile(new Blob(['héllo'], { type: 'text/plain' }), 'note.txt')).toBe('native')
    const [arg] = window.uctNative.saveFile.mock.calls[0]
    expect(arg.name).toBe('note.txt')
    expect(arg.mime).toBe('text/plain')
    expect(new TextDecoder().decode(Uint8Array.from(atob(arg.base64), (c) => c.charCodeAt(0)))).toBe('héllo')
    expect(clicks).toEqual([])
  })

  it('base64 of a file larger than one chunk is whole', async () => {
    const bytes = new Uint8Array(70000).map((_, i) => i % 251)
    const b64 = await blobToBase64(new Blob([bytes]))
    const back = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    expect(back.length).toBe(70000)
    expect(back[69999]).toBe(69999 % 251)
  })

  it('past the cap the app refuses in words and saves nothing', async () => {
    window.uctNative = ios()
    const big = { size: NATIVE_MAX_BYTES + 1, type: 'image/png' }
    await expect(saveFile(big, 'huge.png')).rejects.toThrow(TOO_BIG)
    expect(window.uctNative.saveFile).not.toHaveBeenCalled()
  })

  it('a shell that fails falls back to the anchor', async () => {
    window.uctNative = ios({ saveFile: vi.fn(async () => { throw new Error('no') }) })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:y')
    const clicks = spyAnchor()
    expect(await saveFile(new Blob(['x']), 'x.txt')).toBe('download')
    expect(clicks).toHaveLength(1)
  })

  it('saveUrl: an anchor in a browser, fetched to the share sheet in the app', async () => {
    const clicks = spyAnchor()
    expect(await saveUrl('/api/doc/1', 'doc.pdf')).toBe('download')
    expect(clicks[0].download).toBe('doc.pdf')
    window.uctNative = ios()
    // Not `new Response(new Blob(...))`: under jsdom `Blob` is jsdom's and `Response` is Node's, and Node 20's undici
    // calls `.stream()` on the body, which a jsdom Blob lacks ("object.stream is not a function" on the Node 20
    // remote shards; Node 24 reads it another way and passed). saveUrl reads only `ok`, `status` and `blob()`.
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, blob: async () => pdf })
    expect(await saveUrl('/api/doc/1', 'doc.pdf')).toBe('native')
    expect(window.uctNative.saveFile.mock.calls[0][0].name).toBe('doc.pdf')
    expect(window.uctNative.saveFile.mock.calls[0][0].mime).toBe('application/pdf')
    expect(atob(window.uctNative.saveFile.mock.calls[0][0].base64)).toBe('%PDF')
  })
})
