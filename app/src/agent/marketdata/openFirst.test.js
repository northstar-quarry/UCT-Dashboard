// A read the server holds nothing for is filled by its panel's own request, then read again (openFirst.js).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const reads = vi.hoisted(() => ({ answers: [], calls: 0 }))
vi.mock('../agentClient', () => ({
  serverServesData: () => true,
  agentDataRead: vi.fn(async () => { reads.calls += 1; return reads.answers.shift() || { ok: false, error: 'no more' } }),
}))
import { readData } from './client'
import { OPENS, opensFor } from './openFirst'

const env = (status, note = null, data = null) => ({ ok: true, data: { status, data, notes: note ? [note] : [] } })
const NONE = "no short interest answer for GME is held on the server (one is kept 6 hours after the Short interest panel reads that stock), and this read never starts a vendor read"
let asked
beforeEach(() => {
  vi.useFakeTimers(); reads.calls = 0; reads.answers = []; asked = []
  globalThis.fetch = vi.fn(async (u) => { asked.push(u); return new Response('{"secret":1}', { status: 200 }) })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const ask = async (kind = 'short.interest', params = { symbol: 'gme' }) => {
  const p = readData(kind, params, { turnId: 't1' })
  await vi.runAllTimersAsync()
  return p
}

describe('open first, then read', () => {
  it('"how shorted is GME" with nothing held: the panel route is asked once and the second read is the answer', async () => {
    reads.answers = [env('unavailable', NONE), env('ok', null, { v: 21 })]
    expect(await ask()).toMatchObject({ status: 'ok', data: { v: 21 } })
    expect(asked).toEqual(['/api/research/short-data/GME'])
    expect(reads.calls).toBe(2)
  })
  it('an answer that is held asks for nothing else', async () => {
    reads.answers = [env('ok', null, { v: 1 })]
    await ask()
    expect(asked).toEqual([]); expect(reads.calls).toBe(1)
  })
  it('a panel that builds in the background is asked once more, then the honest answer stands', async () => {
    reads.answers = [env('unavailable', NONE), env('unavailable', NONE), env('unavailable', NONE), env('ok')]
    expect((await ask()).status).toBe('unavailable')
    expect(asked).toHaveLength(2); expect(reads.calls).toBe(3)
  })
  it('a failed request, a refused second read, or a kind with no panel keeps the first answer', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 402 }))
    reads.answers = [env('unavailable', NONE)]
    expect((await ask()).notes).toEqual([NONE]); expect(reads.calls).toBe(1)
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    reads.answers = [env('unavailable', NONE), env('refused', 'this turn already made 8 data reads')]
    expect((await ask()).notes).toEqual([NONE])
    reads.answers = [env('unavailable', 'nothing is held for it')]
    expect((await ask('uct20.list', {})).status).toBe('unavailable')
  })
  it('only a missing answer opens anything: a refusal, a failure or a bad ticker never does', () => {
    const gone = { status: 'unavailable', notes: [NONE] }
    expect(opensFor('short.interest', { symbol: 'GME' }, { status: 'refused', notes: [NONE] })).toEqual([])
    expect(opensFor('short.interest', { symbol: 'GME' }, { status: 'unavailable', notes: ['the read failed'] })).toEqual([])
    expect(opensFor('short.interest', { symbol: '../admin' }, gone)).toEqual([])
    expect(opensFor('congress.trades', { symbol: '../admin' }, gone)).toEqual([])
    expect(opensFor('congress.trades', {}, gone)).toEqual(['/api/research/congress-latest'])
    expect(opensFor('market.periodChange', { start: 'x', end: 'y' }, gone)).toEqual([])
    for (const f of Object.values(OPENS)) for (const u of f({ symbol: 'NVDA', start: '2026-12-01', end: '2026-12-24' })) expect(u).toMatch(/^\/api\/[a-z]/)
  })
})
