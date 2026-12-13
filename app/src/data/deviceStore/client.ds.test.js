// The switch-speed report's `ds` facts on the page (client.dsOf, 2026-12-08): what the leader's worker holds for a
// timeframe, read synchronously from the last answer and asked again at most once a minute. Field data only.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceClient, DS_TTL_MS } from './client'
import { createWorkerCore } from './workerCore'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const AT_ASOF = () => Date.UTC(2026, 10, 18, 23, 0)
const DAY = 86400
const D0 = Date.UTC(2025, 0, 6) / 1000
const ROWS = { AAA: synthBars(350, { seed: 1 }).map((r, i) => ({ ...r, t: D0 + i * DAY })) }
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)) }

async function disk() {
  const pack = seedPackOf(ROWS, { build: '20261119T2200Z' })
  const d = new Map()
  const eng = createDeviceEngine({ now: AT_ASOF, io: memoryIO(d), fetchFn: async () => new Response(pack) })
  await eng.ingest({ tf: 'D', url: 'u', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: '20261119T2200Z' })
  eng.close()
  return d
}
/** The real worker core over `io` (null: a browser with no OPFS sync access). */
function workerOver(io) {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  const core = createWorkerCore({
    tabId: 'T', locks: null, makeChannel: null, makeIO: async () => io, fetchFn: vi.fn(), engineOpts: { now: AT_ASOF },
    post: (m) => queueMicrotask(() => w.onmessage?.({ data: m })),
  })
  w.postMessage = (m) => { w.posted.push(m); core.onMessage(structuredClone(m)) }
  return w
}
/** A worker that answers every `ds` ask with `facts` (the leader's answer, as the real core would send it). */
function answering(facts) {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => {
    w.posted.push(m)
    queueMicrotask(() => w.onmessage?.({ data: { id: m.id, ok: true, res: m.op === 'ds' ? facts() : null } }))
  }
  return w
}
const dsAsks = (w) => w.posted.filter((m) => m.op === 'ds').length

describe('client.dsOf', () => {
  it('the real worker: starting before the first answer, then ready for a held pack and seeding for one not held', async () => {
    const w = workerOver(memoryIO(await disk()))
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    expect(c.dsOf('D')).toBe('starting')
    c.start()
    await flush()
    expect(c.dsOf('D')).toBe('ready')
    expect(c.dsOf('5')).toBe('seeding')
    c.dispose?.()
  })

  it('the real worker with no OPFS sync access: no-opfs', async () => {
    const w = workerOver(null)
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    c.start()
    await flush()
    expect(c.dsOf('D')).toBe('no-opfs')
    expect(c.dsOf('1')).toBe('no-opfs')
    c.dispose?.()
  })

  it('a pack not held for want of room is no-quota; a regular-session hole is gap for intraday packs only', async () => {
    const w = answering(() => ({ supported: true, held: ['D', '5'], noRoom: ['1'], gap: true }))
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    c.start()
    await flush()
    expect(['1', '5', '15', 'D'].map((tf) => c.dsOf(tf))).toEqual(['no-quota', 'gap', 'seeding', 'ready'])
    c.dispose?.()
  })

  it('(P5) a HELD pack whose next build cannot land for want of room is held:no-room, before gap', async () => {
    const w = answering(() => ({ supported: true, held: ['D', '5', '15'], noRoom: ['5', 'D'], gap: true }))
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    c.start()
    await flush()
    expect(['5', 'D', '15', '1'].map((tf) => c.dsOf(tf))).toEqual(['held:no-room', 'held:no-room', 'gap', 'seeding'])
    c.dispose?.()
  })

  it('a read costs no worker question: the facts are asked again only once they are DS_TTL_MS old, one ask at a time', async () => {
    let t = 1_000_000
    let facts = { supported: true, held: [], noRoom: [], gap: false }
    const w = answering(() => facts)
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, now: () => t })
    c.start()
    await flush()
    expect(dsAsks(w)).toBe(1)
    for (let i = 0; i < 50; i++) expect(c.dsOf('5')).toBe('seeding')
    expect(dsAsks(w)).toBe(1)
    facts = { supported: true, held: ['5'], noRoom: [], gap: false }
    t += DS_TTL_MS
    expect(c.dsOf('5')).toBe('seeding')       // the stale answer is read; the ask goes after it
    expect(c.dsOf('5')).toBe('seeding')
    expect(dsAsks(w)).toBe(2)
    await flush()
    expect(c.dsOf('5')).toBe('ready')
    c.dispose?.()
  })
})
