// @vitest-environment node
// (2026-12-19, READS_URGENT_FIRST) THIS TAB'S READS ARE SERVED URGENT FIRST (workerCore onMessage):
//   WU1 background reads A, B and an urgent read C arriving together: C is served (answered) first, then A, then B
//   WU2 CONTROL: no urgent read, the order they came; every read is answered once, other ops at once
import { describe, it, expect } from 'vitest'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'

const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
function tab() {
  const posted = []
  const core = createWorkerCore({ tabId: 'A', locks: null, makeChannel: null, makeIO: async () => memoryIO(new Map()), fetchFn: async () => new Response('', { status: 404 }), post: (m) => posted.push(m) })
  return { core, posted }
}
const read = (id, sym, urgent = false) => ({ id, op: 'read', sym, tf: '5', ...(urgent ? { urgent: true } : {}) })

describe('the worker serves this tab\'s urgent read first', () => {
  it('WU1 an urgent read that arrives behind two background reads is answered first', async () => {
    const { core, posted } = tab()
    await settle()
    const ps = [core.onMessage(read(1, 'AAA')), core.onMessage(read(2, 'BBB')), core.onMessage(read(3, 'CCC', true))]
    await Promise.all(ps)
    expect(posted.filter((m) => m.id != null).map((m) => m.id)).toEqual([3, 1, 2])
  })
  it('WU2 CONTROL: with no urgent read the order they came; every read answered once; other ops at once', async () => {
    const { core, posted } = tab()
    await settle()
    const ps = [core.onMessage(read(1, 'AAA')), core.onMessage(read(2, 'BBB')), core.onMessage({ id: 9, op: 'nope' })]
    const ids = () => posted.filter((m) => m.id != null).map((m) => m.id)
    expect(ids(), 'another op is served at once').toEqual([9])
    await Promise.all(ps)
    expect(ids()).toEqual([9, 1, 2])
  })
})
