// (2026-12-19, switch lever 6) A SLOT READ'S FETCHER RUNS IN THE NEXT TASK (ChartsWorkspace slotSwrMiddleware):
//   SN1 SWR's call returns a promise at once and the fetcher does NOT run in the asking task; it runs in the next one, and
//       the promise settles with the fetcher's own answer; fetchedAt is stamped when the request leaves
//   SN2 a fetcher's rejection and a fetcher that throws reach SWR as the same error; a key with no fetcher is untouched
//   SN3 the real next task (slotNextTask): several reads asked in one task leave together, in order, in ONE later task
import { describe, it, expect, vi } from 'vitest'
import { slotSwrMiddleware, slotNextTask } from './ChartsWorkspace'

vi.mock('react', async (orig) => ({ ...(await orig()), useRef: (v) => ({ current: v }), useEffect: () => {} }))

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
function harness() {
  const queued = []
  const nextTask = (fn) => queued.push(fn)
  const hooks = new Set()
  const fetchedAt = new Map()
  let gotFetcher = null
  const useSWRNext = (key, fetcher) => { gotFetcher = fetcher; return { mutate: () => {} } }
  const use = (key, fetcher) => { slotSwrMiddleware(hooks, fetchedAt, nextTask)(useSWRNext)(key, fetcher, {}); return gotFetcher }
  return { queued, fetchedAt, use, runTask: () => { for (const fn of queued.splice(0)) fn() } }
}

describe('a slot read leaves in the next task', () => {
  it('SN1 not in the asking task; in the next, with the fetcher\'s answer; fetchedAt when it leaves', async () => {
    const h = harness()
    const fetcher = vi.fn(async (k) => `answer:${k}`)
    const wrapped = h.use('/api/x', fetcher)
    const p = wrapped('/api/x')
    expect(typeof p.then).toBe('function')
    expect(fetcher, 'nothing in the asking task').not.toHaveBeenCalled()
    expect(h.fetchedAt.size).toBe(0)
    h.runTask()
    expect(fetcher).toHaveBeenCalledWith('/api/x')
    expect(h.fetchedAt.has('/api/x')).toBe(true)
    await expect(p).resolves.toBe('answer:/api/x')
  })
  it('SN2 a rejection and a throw reach SWR as the same error; no fetcher: untouched', async () => {
    const h = harness()
    const e1 = new Error('rejected'); const e2 = new Error('thrown')
    const p1 = h.use('/a', async () => { throw e1 })('/a')
    const p2 = h.use('/b', () => { throw e2 })('/b')
    h.runTask()
    await expect(p1).rejects.toBe(e1)
    await expect(p2).rejects.toBe(e2)
    expect(h.use('/c', null)).toBe(null)
  })
  it('SN3 the real next task: reads asked in one task leave together, in order, after it', async () => {
    const order = []
    slotNextTask(() => order.push(1)); slotNextTask(() => order.push(2))
    order.push('sync')
    await flush()
    expect(order, 'not in a microtask of the asking task').toEqual(['sync'])
    await new Promise((r) => setTimeout(r, 20))
    expect(order).toEqual(['sync', 1, 2])
  })
})
