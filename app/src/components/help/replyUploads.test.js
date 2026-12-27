// Pictures that go up under a message, one by one (lib/supportThread.js). Since 2026-12-26 the caller is told WHICH
// ones did not go, so the panel can keep them and try them again under the same message. The Support page still
// only counts (uploadAll), and counts what it always did.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { uploadAll, uploadEach } from '../../lib/supportThread'

const picked = (name) => ({ id: name, file: new File(['raw'], name, { type: 'image/png' }), previewUrl: `blob:${name}` })
const ok = () => new Response('{}', { status: 200 })

afterEach(() => { vi.restoreAllMocks() })

describe('uploadEach', () => {
  it('posts each file to its message, one after the other, as the form field "file"', async () => {
    const seen = []
    let inFlight = 0
    let most = 0
    globalThis.fetch = vi.fn(async (url, init) => {
      inFlight += 1
      most = Math.max(most, inFlight)
      await Promise.resolve()
      seen.push([url, init.method, init.body.get('file').name])
      inFlight -= 1
      return ok()
    })
    const files = [picked('one.png'), picked('two.png')]
    expect(await uploadEach('t1', 'm3', files)).toEqual([])
    expect(seen).toEqual([
      ['/api/auth/tickets/t1/messages/m3/attachments', 'POST', 'one.png'],
      ['/api/auth/tickets/t1/messages/m3/attachments', 'POST', 'two.png'],
    ])
    expect(most).toBe(1)
  })

  it('answers with the very entries that did not go: refused by the server, or never answered', async () => {
    const [a, b, c] = [picked('a.png'), picked('b.png'), picked('c.png')]
    let n = 0
    globalThis.fetch = vi.fn(async () => {
      n += 1
      if (n === 1) return new Response('{}', { status: 413 })
      if (n === 2) throw new TypeError('Failed to fetch')
      return ok()
    })
    const failed = await uploadEach('t1', 'm3', [a, b, c])
    expect(failed).toHaveLength(2)
    expect(failed[0]).toBe(a)
    expect(failed[1]).toBe(b)
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)       // one that fails does not stop the ones after it
  })

  it('with nothing to send it asks for nothing', async () => {
    globalThis.fetch = vi.fn()
    expect(await uploadEach('t1', 'm3', [])).toEqual([])
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

describe('uploadAll (the Support page)', () => {
  it('still answers how many failed', async () => {
    let n = 0
    globalThis.fetch = vi.fn(async () => { n += 1; return n === 2 ? new Response('{}', { status: 500 }) : ok() })
    expect(await uploadAll('t1', 'm3', [picked('a.png'), picked('b.png'), picked('c.png')])).toBe(1)
    globalThis.fetch = vi.fn(async () => ok())
    expect(await uploadAll('t1', 'm3', [picked('a.png')])).toBe(0)
  })
})
