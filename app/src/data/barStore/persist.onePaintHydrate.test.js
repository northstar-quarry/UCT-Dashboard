// ONE PAINT (2026-12-06): a saved intraday series is two records (the tail, the deep history). Read one after the
// other, a chart drew the tail and then the deep rows a read later (production: 1,275 bars, then 10,986 ~70 ms on),
// and on a hidden next chart that second draw landed after the click.
//   OP1 the deep read leaves while the tail read is still open
//   OP2 the tail answered, the deep read still open: nothing is applied yet
//   OP3 both answered: tail then history, applied with no task between them
//   OP4 the control: a daily key has no deep record, the tail is applied as it answers
import { describe, it, expect } from 'vitest'
import { createPersist } from './persist'
import { ACTION } from './types'

const t0 = 1_780_000_000 - (1_780_000_000 % 300)
const row = (i) => Object.freeze({ t: t0 + i * 300, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 })
const deep = Array.from({ length: 300 }, (_, i) => row(i))
const tail = Array.from({ length: 100 }, (_, i) => row(300 + i))
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function make() {
  const log = []
  const blank = Object.freeze({ gen: 1, bars: [] })
  const registry = { peek: () => null, getSnapshot: () => blank, subscribe: () => () => {}, has: () => true, dispatch: (_k, a) => { log.push(a) } }
  const d = { tail: null, hist: null, histAsked: false }
  const io = {
    memPeekEntry: () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => null, idbPutHistory: async () => null,
    idbGet: () => new Promise((r) => { d.tail = r }),
    idbGetHistoryEntry: () => { d.histAsked = true; return new Promise((r) => { d.hist = r }) },
  }
  return { p: createPersist({ registry, io, device: null }), log, d }
}

describe('a saved intraday series is applied whole, in one task', () => {
  it('OP1-OP3 the two reads leave together and land together', async () => {
    const { p, log, d } = make()
    const done = p.hydrate('OPA_5')
    await flush()
    expect(d.histAsked, 'the deep read waited for the tail read').toBe(true)
    d.tail({ bars: tail, savedAt: 1, meta: null })
    await flush()
    expect(log.filter((a) => a.type === ACTION.IDB_HIT).length, 'the tail was applied alone: a chart draws twice').toBe(0)
    d.hist({ bars: deep, meta: null })
    await flush()
    const hits = log.filter((a) => a.type === ACTION.IDB_HIT)
    expect(hits.length).toBe(2)
    expect(!!hits[0].payload.history).toBe(false)
    expect(hits[1].payload.history).toBe(true)
    await done
  })

  it('OP4 the control: a daily key applies its one record as it answers', async () => {
    const { p, log, d } = make()
    const done = p.hydrate('OPA_D')
    await flush()
    expect(d.histAsked).toBe(false)
    d.tail({ bars: tail.map((r, i) => ({ ...r, t: t0 + i * 86400 })), savedAt: 1, meta: null })
    await flush()
    expect(log.filter((a) => a.type === ACTION.IDB_HIT).length).toBe(1)
    await done
  })
})
