// How a board asks for its screens: together, shared when they are the same screen, never more than the
// server takes, and one screen's failure is that screen's only.
import { afterEach, expect, it, vi } from 'vitest'
import { createScanBatcher } from '../scanBatch'

const spec = n => ({ filters: [{ key: 'price', op: 'gte', min: n }], page: 1 })
const answer = s => ({ rows: [{ ticker: `T${s.filters[0].min}` }], total: 1 })
const make = (over = {}) => {
  const one = vi.fn(async s => answer(s)), many = vi.fn(async list => list.map(answer))
  return { one, many, ask: createScanBatcher({ one, many, ...over }) }
}
afterEach(() => { vi.unstubAllGlobals() })

it('one screen is the plain scan', async () => {
  const { one, many, ask } = make()
  expect(await ask(spec(1))).toEqual(answer(spec(1)))
  expect(one).toHaveBeenCalledTimes(1)
  expect(many).not.toHaveBeenCalled()
})
it('screens asked in the same moment go as one request, and each gets its own answer', async () => {
  const { one, many, ask } = make()
  const got = await Promise.all([ask(spec(1)), ask(spec(2)), ask(spec(3))])
  expect(got.map(r => r.rows[0].ticker)).toEqual(['T1', 'T2', 'T3'])
  expect(many.mock.calls).toEqual([[[spec(1), spec(2), spec(3)]]])
  expect(one).not.toHaveBeenCalled()
})
it('two widgets on the same screen share one answer', async () => {
  const { one, many, ask } = make()
  const [a, b] = await Promise.all([ask(spec(1)), ask(spec(1))])
  expect(a).toBe(b)
  expect(one).toHaveBeenCalledTimes(1)
  expect(many).not.toHaveBeenCalled()
})
it('asked at different moments, they are different requests', async () => {
  const { one, ask } = make()
  await ask(spec(1))
  await ask(spec(1))
  expect(one).toHaveBeenCalledTimes(2)
})
it('more than the server takes are split, in order, and a left-over one goes on its own', async () => {
  const { one, many, ask } = make({ max: 2 })
  const got = await Promise.all([1, 2, 3, 4, 5].map(n => ask(spec(n))))
  expect(got.map(r => r.rows[0].ticker)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5'])
  expect(many.mock.calls.map(c => c[0].length)).toEqual([2, 2])
  expect(one).toHaveBeenCalledTimes(1)
})
it('one screen refused says so and empties nobody else; "scan failed" is the server\'s own fault', async () => {
  const { ask } = make({ many: async list => [answer(list[0]), { error: 'unknown filter' }, { error: 'scan failed' }] })
  const got = await Promise.allSettled([ask(spec(1)), ask(spec(2)), ask(spec(3))])
  expect(got.map(g => g.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
  expect([got[1].reason.message, got[1].reason.status, got[2].reason.status]).toEqual(['unknown filter', 400, 500])
})
it('a request that fails fails every screen in it, with its status, and the next one is asked afresh', async () => {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, o) => {
    calls.push([url, JSON.parse(o.body).specs?.length])
    return calls.length === 1 ? { ok: false, status: 503 } : { ok: true, json: async () => ({ scans: [answer(spec(1)), answer(spec(2))] }) }
  }))
  const ask = createScanBatcher()
  const bad = await Promise.allSettled([ask(spec(1)), ask(spec(2))])
  expect(bad.map(b => b.reason?.status)).toEqual([503, 503])
  const good = await Promise.all([ask(spec(1)), ask(spec(2))])
  expect(good.map(r => r.total)).toEqual([1, 1])
  expect(calls).toEqual([['/api/screener/scan/batch', 2], ['/api/screener/scan/batch', 2]])
})
it('answers that do not match what was asked are nobody\'s', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ scans: [answer(spec(1))] }) })))
  const ask = createScanBatcher()
  const got = await Promise.allSettled([ask(spec(1)), ask(spec(2))])
  expect(got.map(g => g.status)).toEqual(['rejected', 'rejected'])
})
