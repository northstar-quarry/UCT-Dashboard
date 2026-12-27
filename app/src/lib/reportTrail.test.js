// The short trail a report carries (Release 2 spec E3, D4): two rings of 8, pathname only, in memory.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TRAIL_MAX, noteFailedRequest, notePage, pathOnly, readTrail, resetTrail } from './reportTrail'

beforeEach(() => { resetTrail() })

describe('pathOnly: the pathname and nothing else', () => {
  it.each([
    ['/screener?q=my%20private%20search', '/screener'],
    ['/journal/notebook/8f3a#heading', '/journal/notebook/8f3a'],
    ['/reset-password?token=abc123', '/reset-password'],
    ['https://uct.test/api/bars/NVDA?tf=D&bars=5000', '/api/bars/NVDA'],
    ['//cdn.uct.test/assets/a.js?v=2', '/assets/a.js'],
    ['https://uct.test', '/'],
    ['  /support  ', '/support'],
  ])('%s -> %s', (input, want) => { expect(pathOnly(input)).toBe(want) })

  it('reads a Request and a URL object, and still cuts the query', () => {
    expect(pathOnly(new Request('https://uct.test/api/j2/notes?search=tsla'))).toBe('/api/j2/notes')
    expect(pathOnly(new URL('https://uct.test/api/quote?sym=AMD#x'))).toBe('/api/quote')
  })

  it('gives nothing for what is not a path', () => {
    for (const bad of ['', '   ', 'charts', '?q=1', '#top', null, undefined, 42, {}, []]) expect(pathOnly(bad)).toBe('')
  })

  it('caps a very long path at 200 characters', () => {
    expect(pathOnly('/' + 'a'.repeat(500))).toHaveLength(200)
  })
})

describe('the page trail', () => {
  it('keeps the last 8 pages, oldest first, each with the second it was opened', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_766_500_000_999)
    for (let i = 1; i <= 11; i += 1) notePage(`/page-${i}`)
    const { trail } = readTrail()
    expect(TRAIL_MAX).toBe(8)
    expect(trail.map((r) => r.path)).toEqual(['/page-4', '/page-5', '/page-6', '/page-7', '/page-8', '/page-9', '/page-10', '/page-11'])
    expect(trail.every((r) => r.at === 1_766_500_000)).toBe(true)
    vi.restoreAllMocks()
  })

  it('never stores a query string or a fragment', () => {
    notePage('/screener?q=my%20private%20search#row-3')
    notePage('/ai-search?question=should%20i%20sell')
    const json = JSON.stringify(readTrail())
    expect(readTrail().trail.map((r) => r.path)).toEqual(['/screener', '/ai-search'])
    expect(json).not.toMatch(/private|should|[?#]/)
  })

  it('the same page twice in a row is one row; coming back to it later is a new one', () => {
    notePage('/charts')
    notePage('/charts?sym=AMD')
    notePage('/breadth')
    notePage('/charts')
    expect(readTrail().trail.map((r) => r.path)).toEqual(['/charts', '/breadth', '/charts'])
  })

  it('ignores what is not a path', () => {
    notePage('')
    notePage(null)
    notePage('charts')
    expect(readTrail().trail).toEqual([])
  })
})

describe('the failed requests', () => {
  it('notes the pathname and the status, and keeps the last 8', () => {
    for (let i = 1; i <= 10; i += 1) noteFailedRequest(`/api/thing/${i}?secret=${i}`, 500 + (i % 3))
    const { failed } = readTrail()
    expect(failed).toHaveLength(8)
    expect(failed[0]).toMatchObject({ path: '/api/thing/3', status: 500 })
    expect(failed[7]).toMatchObject({ path: '/api/thing/10', status: 501 })
    expect(JSON.stringify(failed)).not.toContain('secret')
  })

  it('a request that never came back is status 0', () => {
    noteFailedRequest('/api/live-prices?tickers=NVDA', 0)
    noteFailedRequest('/api/quote', undefined)
    noteFailedRequest('/api/odd', 'nope')
    expect(readTrail().failed.map((r) => [r.path, r.status])).toEqual([['/api/live-prices', 0], ['/api/quote', 0], ['/api/odd', 0]])
  })

  it("never notes the error reporter's own request or the page counter", () => {
    noteFailedRequest('/api/client-errors', 500)
    noteFailedRequest('/api/client-errors/batch?x=1', 503)
    noteFailedRequest('/api/auth/track', 500)
    noteFailedRequest('https://uct.test/api/auth/track?p=1', 0)
    expect(readTrail().failed).toEqual([])
    // CONTROL: a neighbour that only starts the same is noted
    noteFailedRequest('/api/auth/tracking-prefs', 500)
    expect(readTrail().failed.map((r) => r.path)).toEqual(['/api/auth/tracking-prefs'])
  })
})

describe("⛔ the app's own refusals are not the member's errors", () => {
  it('a 401, a 402 and a 403 are never noted (a member without a plan carried "1 failed request" on every report)', () => {
    noteFailedRequest('/api/rundown', 402)
    noteFailedRequest('/api/auth/me', 401)
    noteFailedRequest('/api/admin/users', 403)
    noteFailedRequest('https://uct.test/api/wire/archive?day=2026-12-22', '403')
    expect(readTrail().failed).toEqual([])
  })

  it('CONTROL: their neighbours are noted (400, 404, 500, and a request that never came back)', () => {
    noteFailedRequest('/api/a', 400)
    noteFailedRequest('/api/b', 404)
    noteFailedRequest('/api/c', 500)
    noteFailedRequest('/api/d', 0)
    expect(readTrail().failed.map((r) => r.status)).toEqual([400, 404, 500, 0])
  })
})

describe('resetTrail: a sign-out forgets where the member went', () => {
  it('empties both rings', () => {
    notePage('/charts')
    noteFailedRequest('/api/x', 500)
    resetTrail()
    expect(readTrail()).toEqual({ trail: [], failed: [] })
  })
})

describe('readTrail', () => {
  it('hands out copies: a caller cannot change the rings', () => {
    notePage('/charts')
    noteFailedRequest('/api/x', 500)
    const a = readTrail()
    a.trail[0].path = '/changed'
    a.failed.length = 0
    expect(readTrail().trail[0].path).toBe('/charts')
    expect(readTrail().failed).toHaveLength(1)
  })
})
