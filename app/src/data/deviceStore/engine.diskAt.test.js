// @vitest-environment node
// A STALE DISK MEASURE NEVER RESETS WHAT THE ENGINE HAS COUNTED (2026-12-08, engine.js setDisk `at`). The desktop shell
// caches its statfs for 60 s and stamps each answer with its measure time `at`; every window's ingest ask carries it.
// A measure whose `at` is no newer than the one applied (a second window's cached answer, a late one) is ignored, so the
// bytes downloaded since (`spent`) keep counting against the newer measure. A newer `at`, or none: applied as before.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const GIB = 1024 ** 3
const T0 = Date.UTC(2026, 10, 18, 23, 0)
const packOf = (seed, build, tf = '5') => seedPackOf({ [`S${seed}`]: synthBars(200, { step: 300, seed }) }, { tf, build })
function buildOf(build, n) {
  const main = packOf(n, build)
  const ext = packOf(n + 50, build)
  const files = { [`${build}/5`]: main, [`${build}/x5`]: ext }
  const tfs = { 5: { url: `${build}/5`, bytes: main.length, sha256: sha(main) } }
  return { main, ext, files, mainOnly: { v: 1, kind: 'ffseed', build, tfs },
    manifest: { v: 1, kind: 'ffseed', build, tfs, ext: { 5: { url: `${build}/x5`, bytes: ext.length, sha256: sha(ext) } } } }
}
const edgeOf = (files) => vi.fn(async (url) => (files[url] ? new Response(files[url]) : new Response('nope', { status: 404 })))
const big = async () => ({ quota: 100 * GIB, usage: 0 })

function rig() {
  const B = buildOf('b1', 1)
  let t = T0
  const eng = createDeviceEngine({ now: () => t, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
  // room for the main pack and then the ext pack's floor... but not once main's bytes are counted
  const free = 3 * GIB + B.ext.length + B.main.length - 1
  return { B, eng, free, later: () => { t += 1000 } }
}
const extStatus = (out) => out.find((r) => r.ext === true)?.status

describe('setDisk applies only a measure newer than the last one applied', () => {
  it('the same measure again (another window, the shell\'s cached answer): ignored, the main pack\'s bytes still count, ext waits', async () => {
    const { B, eng, free, later } = rig()
    eng.setDisk({ free, total: 128e9, at: 100 })
    expect((await eng.ingestAll(B.mainOnly)).map((r) => r.status)).toEqual(['ingested'])
    expect(eng.space().disk.free).toBe(free - B.main.length)
    later()
    eng.setDisk({ free, total: 128e9, at: 100 })
    expect(eng.space().disk.free).toBe(free - B.main.length)
    expect(eng.space().disk.at).toBe(T0)                    // still the first application
    expect(extStatus(await eng.ingestAll(B.manifest))).toBe('no-room')
  })

  it('an OLDER measure arriving late: ignored too', async () => {
    const { B, eng, free } = rig()
    eng.setDisk({ free, total: 128e9, at: 100 })
    await eng.ingestAll(B.mainOnly)
    eng.setDisk({ free: 50e9, total: 128e9, at: 99 })
    expect(eng.space().disk.free).toBe(free - B.main.length)
  })

  it('CONTROL: a NEWER measure is applied (it already counts what was written), and ext lands', async () => {
    const { B, eng, free, later } = rig()
    eng.setDisk({ free, total: 128e9, at: 100 })
    await eng.ingestAll(B.mainOnly)
    later()
    eng.setDisk({ free, total: 128e9, at: 101 })
    expect(eng.space().disk.free).toBe(free)
    expect(eng.space().disk.at).toBe(T0 + 1000)
    expect(extStatus(await eng.ingestAll(B.manifest))).toBe('ingested')
  })

  it('a measure without `at` (no host time): applied as before #4338', async () => {
    const { B, eng, free } = rig()
    eng.setDisk({ free, total: 128e9, at: 100 })
    await eng.ingestAll(B.mainOnly)
    eng.setDisk({ free, total: 128e9 })
    expect(eng.space().disk.free).toBe(free)
  })

  it('the first measure is applied whatever its `at`, and an unknown disk then a measure: applied', () => {
    const { eng } = rig()
    eng.setDisk({ free: 5 * GIB, total: 128e9, at: 0 })
    expect(eng.space().disk.free).toBe(5 * GIB)
    const { eng: e2 } = rig()
    e2.setDisk({ free: null, total: 128e9, at: 500 })       // unknown
    expect(e2.space().disk).toBeNull()
    e2.setDisk({ free: 6 * GIB, total: 128e9, at: 400 })
    expect(e2.space().disk.free).toBe(6 * GIB)
  })
})
