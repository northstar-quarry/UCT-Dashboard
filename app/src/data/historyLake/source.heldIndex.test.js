// @vitest-environment node
// (2027-01-01) THE INDEX THIS PAGE HAS ALREADY READ, WITHOUT ASKING FOR IT (`heldIndex`; read by barStore/historyFeed lakeFrom).
//   HI1 null before a read and while it is on the way; the index and its hour once it is here; nothing is asked for it
//   HI2 a symbol the lake has not (404), a failed read, another symbol, a forgotten one (`refreshIndex`): null
import { describe, it, expect } from 'vitest'
import { createHistorySource } from './source'

const INDEX = { v: 1, symbol: 'MU', splits: [], splits_as_of: '2026-12-30', series: { 5: {} } }
const of = (answer) => { const calls = []; return { calls, src: createHistorySource({ fetch: async (u) => { calls.push(u); return answer() } }) } }

describe('history-lake source: the index in hand', () => {
  it('HI1 null, then the index and when it came; never a request', async () => {
    const { calls, src } = of(() => new Response(JSON.stringify(INDEX), { status: 200 }))
    expect([src.heldIndex('MU'), calls.length]).toEqual([null, 0])
    const reading = src.loadIndex('MU')
    expect(src.heldIndex('MU')).toBe(null)
    const t0 = Date.now()
    const index = await reading
    const held = src.heldIndex('mu')
    expect(held.index).toBe(index)
    expect(held.at >= t0 - 1000 && held.at <= Date.now()).toBe(true)
    expect([src.heldIndex('OTHER'), calls.length]).toEqual([null, 1])
    src.refreshIndex('MU')
    expect([src.heldIndex('MU'), calls.length]).toEqual([null, 1])
  })

  it('HI2 none there, or a read that failed: null', async () => {
    const none = of(() => new Response('{}', { status: 404 }))
    await none.src.loadIndex('MU')
    expect([none.src.heldIndex('MU'), none.calls.length]).toEqual([null, 1])
    const bad = of(() => new Response('', { status: 503 }))
    await bad.src.loadIndex('MU').catch(() => {})
    expect(bad.src.heldIndex('MU')).toBe(null)
  })
})
