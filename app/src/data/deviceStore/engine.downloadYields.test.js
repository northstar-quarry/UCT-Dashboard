// @vitest-environment node
// A PACK DOWNLOAD HANDS THE WORKER BACK (2026-12-05). A body that is already buffered resolves reader.read() in
// microtasks: with no macrotask turn in the loop, a chart's READ message queued behind the download waited for the
// whole file (cloud rig first-seed A/B: the slowest switch of a pass +350 ms to +2.8 s while a pack downloaded).
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
/** The pack as a body whose every chunk is buffered before the first read. */
const buffered = (pack, size) => new Response(new ReadableStream({
  start(c) { for (let i = 0; i < pack.length; i += size) c.enqueue(pack.subarray(i, i + size)); c.close() },
}))
/** Macrotask turns that ran while `p` was pending (MessageChannel turns, as the worker's messages are). */
async function turnsDuring(p) {
  let done = false
  let turns = 0
  p.then(() => { done = true }, () => { done = true })
  while (!done) {
    await new Promise((resolve) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); resolve() }; port2.postMessage(0) })
    if (!done) turns++
  }
  return turns
}
const syms = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`S${i}`, synthBars(300, { step: 300, seed: i + 1, t0: 1_700_000_100 })]))

describe('a pack download hands the worker back', () => {
  it('a buffered body: queued messages run between its chunks', async () => {
    const pack = seedPackOf(syms, { tf: '5', build: 'b1' })
    const chunks = Math.ceil(pack.length / 1024)
    expect(chunks).toBeGreaterThan(20)
    const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async () => buffered(pack, 1024), deltaSliceMs: 0 })
    const p = eng.ingest({ tf: '5', url: 'u', bytes: pack.length, sha256: sha(pack), build: 'b1' })
    const turns = await turnsDuring(p)
    expect((await p).status).toBe('ingested')
    expect(turns).toBeGreaterThanOrEqual(chunks - 2)     // about one turn a chunk at a 0 ms slice
    eng.close()
  })

  it('CONTROL: a slice longer than the download takes no turn for its chunks (the turns counted above are the loop\'s)', async () => {
    const pack = seedPackOf(syms, { tf: '5', build: 'b1' })
    const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async () => buffered(pack, 1024), deltaSliceMs: 60_000 })
    const p = eng.ingest({ tf: '5', url: 'u', bytes: pack.length, sha256: sha(pack), build: 'b1' })
    const turns = await turnsDuring(p)
    expect((await p).status).toBe('ingested')
    expect(turns).toBeLessThan(10)
    eng.close()
  })
})
