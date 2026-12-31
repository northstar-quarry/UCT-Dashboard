// The setup of a closed trade, picked on its row or in its window: it stands at once in every list, two picks go one after the other, and
// one that was refused gives way to the last one that was saved. The server here answers when the test says so.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LONGEST } from './inLine'
import { saveSetup } from './tradeSetup'

const OPTION = { id: 's 1', isOption: true, setup: 'VCP' }
const SHARE = { id: 's 1', setup: 'VCP' }
let cache, held, again
const mutate = (which, change) => { for (const [key, was] of cache) if (which(key)) { if (change) cache.set(key, change(was)); else again.push(key) } }
const shown = (kind) => [...cache].filter(([k]) => k.startsWith(`/api/j2/${kind}`)).map(([, v]) => Object.values(v)[0].map((t) => t.setup))
const sent = () => held.map((h) => h.sent)
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  const list = (rows) => ({ [rows]: [{ id: 's 1', setup: 'VCP' }, { id: 'other', setup: null }] })
  cache = new Map([['/api/j2/options', list('strategies')], ['/api/j2/options?account_id=a', list('strategies')], ['/api/j2/trades?limit=1', list('trades')], ['/api/j2/trades', list('trades')], ['/api/j2/analytics', { n: 1 }]])
  held = []
  again = []
  globalThis.fetch = vi.fn((url, o) => new Promise((done) => {
    const answer = (ok) => () => { done({ ok, status: ok ? 200 : 500, json: async () => ({ detail: 'boom' }) }); return settle() }
    held.push({ sent: [o.method, url, JSON.parse(o.body).setup], ok: answer(true), no: answer(false) })
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it.each([['option', OPTION, 'options', 'trades', 'PUT'], ['share', SHARE, 'trades', 'options', 'PATCH']])(
  'a pick on an %s trade stands at once in every list of its kind, and in no list of the other', async (_, trade, own, other, method) => {
    const answer = saveSetup(mutate, trade, 'Flag')
    expect(shown(own)).toEqual([['Flag', null], ['Flag', null]])
    expect(shown(other)).toEqual([['VCP', null], ['VCP', null]])      // a share trade and an option trade can carry the same id
    expect(sent()).toEqual([[method, `/api/j2/${own}/s%201`, 'Flag']])
    expect(again).toEqual([])
    await held[0].ok()
    expect(await answer).toEqual({ saved: true, setup: 'Flag' })
    expect(again).toContain('/api/j2/analytics')      // every number by setup
  })

describe('two picks right after each other', () => {
  const two = () => [saveSetup(mutate, OPTION, 'Flag'), saveSetup(mutate, { ...OPTION, setup: 'Flag' }, null)]
  const setups = () => sent().map((x) => x[2])
  it('go one after the other, and nothing is read again in between: it would bring the older one back', async () => {
    const both = two()
    expect(setups()).toEqual(['Flag'])
    await held[0].ok()
    expect([setups(), shown('options')[0][0], again]).toEqual([['Flag', null], null, []])
    await held[1].ok()
    expect(await Promise.all(both)).toEqual([{ saved: true, setup: 'Flag' }, { saved: true, setup: null }])
    expect(again.length).toBeGreaterThan(0)
  })
  it('the first refused: the newer one stands, and nothing is said of the first', async () => {
    const both = two()
    await held[0].no()
    expect(shown('options')[0][0]).toBeNull()
    await held[1].ok()
    expect((await Promise.all(both)).map((x) => x.saved)).toEqual([true, true])
    expect(shown('options')[0][0]).toBeNull()
  })
  it('the newer one refused: back to the last one that was saved, not to the one before both', async () => {
    const both = two()
    await held[0].ok()
    await held[1].no()
    expect(await both[1]).toEqual({ saved: false, setup: 'Flag' })
    expect(shown('options')).toEqual([['Flag', null], ['Flag', null]])
  })
  it('both refused: back to what it was', async () => {
    const both = two()
    await held[0].no()
    await held[1].no()
    expect(await both[1]).toEqual({ saved: false, setup: 'VCP' })
    expect(shown('options')[1][0]).toBe('VCP')
  })
  it('an answer that hangs lets the newer one past; when it comes after all, the newer one is sent once more', async () => {
    const both = two()
    await vi.advanceTimersByTimeAsync(LONGEST)
    expect(setups()).toEqual(['Flag', null])
    await held[1].ok()
    expect(again).toEqual([])
    await held[0].ok()
    expect(setups()).toEqual(['Flag', null, null])
    await held[2].ok()
    expect(await Promise.all(both)).toEqual([{ saved: true, setup: null }, { saved: true, setup: null }])
    expect(shown('options')[0][0]).toBeNull()
  })
})
