// @vitest-environment node
// ⭐ A RESUMED DOWNLOAD RE-HASHES ITS BYTES ON DISK IN SLICES (2026-12-13). The hasher's state is not persisted, so a resume
// re-reads and re-hashes what arrived before (engine _ingest). That loop held the worker for the whole partial: on a page
// reload mid-download, and now whenever D's first seed yields to a smaller one and resumes (workerCore, tfs.FIRST_SEED_D),
// up to ~147 MB of SHA-256 with every chart read of the leader waiting behind it. It now hands the worker back every
// `deltaSliceMs` of work, as the download and the delta apply already do; the result is the same verified file.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const AT_ASOF = () => Date.UTC(2026, 10, 18, 23, 0)
const rows = (n, seed) => synthBars(n, { step: 86400, seed, t0: Date.UTC(2020, 0, 6) / 1000 })

/** A Range-aware fetch over one file; the first body is cut after `cutAt` bytes (a network cut). */
function edgeOf(url, bytes, cutAt) {
  let cut = cutAt
  return vi.fn(async (_u, init = {}) => {
    const m = /bytes=(\d+)-/.exec(init.headers?.Range || '')
    const start = m ? Number(m[1]) : 0
    const part = bytes.subarray(start)
    const upto = cut != null && cut < part.length ? cut : part.length
    const was = cut
    cut = null
    const chunks = []
    for (let i = 0; i < upto; i += 4096) chunks.push(part.slice(i, Math.min(upto, i + 4096)))
    const body = new ReadableStream({
      pull(ctl) {
        if (chunks.length) ctl.enqueue(chunks.shift())
        else if (was != null && upto < part.length) ctl.error(new Error('network gone'))
        else ctl.close()
      },
    })
    return new Response(body, start ? { status: 206, headers: { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` } } : { status: 200 })
  })
}

describe('a resume re-hashes in slices', () => {
  it('the worker gets a turn before the resume asks the network, and the file is the same verified one', async () => {
    const pack = seedPackOf({ AAA: rows(3000, 1), BBB: rows(3000, 2) }, { build: 'b1' })
    const entry = { tf: 'D', url: 'u', bytes: pack.length, sha256: sha(pack), build: 'b1' }
    const disk = new Map()
    const cutting = edgeOf('u', pack, 20_000)
    const first = createDeviceEngine({ now: AT_ASOF, io: memoryIO(disk), fetchFn: cutting })
    await expect(first.ingest(entry)).rejects.toThrow()
    first.close()
    expect(disk.get('D.1.pack').size).toBe(20_000)
    // the page reloads (or D's first seed resumes): a message queued as the resume starts is answered before its fetch
    const edge = edgeOf('u', pack, null)
    const again = createDeviceEngine({ now: AT_ASOF, io: memoryIO(disk), fetchFn: edge, deltaSliceMs: 0 })
    await again.open()
    let fetchedFirst = null
    const ch = new MessageChannel()
    const turned = new Promise((resolve) => { ch.port1.onmessage = () => { fetchedFirst = edge.mock.calls.length > 0; ch.port1.close(); resolve() } })
    const run = again.ingest(entry)
    ch.port2.postMessage(0)
    await turned
    expect(fetchedFirst).toBe(false)
    expect(await run).toMatchObject({ status: 'ingested' })
    expect(edge.mock.calls.map((c) => c[1]?.headers?.Range ?? null)).toEqual(['bytes=20000-'])
    expect(Array.from(again.read('BBB', 'D').c)).toEqual(rows(3000, 2).map((r) => r.c))
    again.close()
  })
})
