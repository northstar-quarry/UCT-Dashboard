// @vitest-environment node
// (2026-12-02) W and M are answered from THEIR OWN PACKS only (tfs.PACK_TFS): with none held, exactly as below; the
// second test holds a W pack. The original finding:
// P2-L2 (review of #2549): THE WORKER ANSWERS NO W OR M READ. #2549 stopped the page asking the device for W / M
// (tfs.SERVED_TFS), but the leader's worker still derived and served them to whichever tab asked: a tab still running
// the previous client (the deploy overlap) asks the NEW leader. The leader now refuses a timeframe the device does not
// serve, for a read, a many-read and the diagnostics' why ('tf'), and still serves D.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const AT_ASOF = () => Date.UTC(2026, 10, 18, 23, 0)          // 18:00 ET on the pack's as-of day
const D0 = Date.UTC(2025, 0, 6) / 1000
const daily = (n, seed) => synthBars(n, { seed }).map((r, i) => ({ ...r, t: D0 + i * 86400 }))

async function disk() {
  const pack = seedPackOf({ AAA: daily(350, 1), BBB: daily(350, 2) }, { build: '20261119T2200Z' })
  const d = new Map()
  const eng = createDeviceEngine({ now: AT_ASOF, io: memoryIO(d), fetchFn: async () => new Response(pack) })
  await eng.ingest({ tf: 'D', url: 'u', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: '20261119T2200Z' })
  eng.close()
  return d
}

describe('P2-L2 the leader worker never serves W or M', () => {
  it('a read, a many-read and the diagnostics of W / M: null, nulls and "tf"; D is still served', async () => {
    const d = await disk()
    const posted = []
    const core = createWorkerCore({
      tabId: 'T', locks: null, makeChannel: null, makeIO: async () => memoryIO(d), fetchFn: vi.fn(),
      engineOpts: { now: AT_ASOF }, post: (m) => posted.push(m),
    })
    let id = 0
    const ask = async (msg) => { const my = ++id; await core.onMessage({ ...msg, id: my }); return posted.find((p) => p.id === my) }
    await core.whenReady()
    const dRead = await ask({ op: 'read', sym: 'AAA', tf: 'D' })
    expect(dRead.ok).toBe(true)
    expect(dRead.res.t.length).toBe(350)
    for (const tf of ['W', 'M']) {
      expect((await ask({ op: 'read', sym: 'AAA', tf })).res, tf).toBeNull()
      expect((await ask({ op: 'readMany', syms: ['AAA', 'BBB'], tf })).res, tf).toEqual([null, null])
      expect((await ask({ op: 'why', sym: 'AAA', tf })).res, tf).toBe('no-file')
    }
    // CONTROL: the engine itself can still derive a W from that D file; it is the worker that never sends it
    expect(core.engine().read('AAA', 'W')?.t?.length).toBeGreaterThan(0)
    expect(core.engine().read('AAA', 'W')?.pack).toBeUndefined()
    // (18:00 ET on the as-of day, no overlay: the seed alone is the whole daily there is, so 'ok': engine._seedOnlyWhy)
    expect((await ask({ op: 'why', sym: 'AAA', tf: 'D' })).res).toBe('ok')
    expect((await ask({ op: 'readMany', syms: ['AAA', 'BBB'], tf: 'D' })).res.map((c) => c?.t.length)).toEqual([350, 350])
    core.close()
  })

  it('a W pack on the disk: its rows are served as they are, marked `pack` with the as-of session, whole; M stays null', async () => {
    const d = await disk()
    const FRI = Date.UTC(2026, 10, 20) / 1000
    const weeks = synthBars(40, { seed: 9 }).map((r, i) => ({ ...r, t: FRI - (39 - i) * 7 * 86400 }))
    const pack = seedPackOf({ AAA: weeks }, { tf: 'W', build: '20261119T2200Z', asof: '2026-11-18', whole: { partial: [] } })
    const eng = createDeviceEngine({ now: AT_ASOF, io: memoryIO(d), fetchFn: async () => new Response(pack) })
    const entry = { tf: 'W', url: 'w', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: '20261119T2200Z' }
    expect(eng.due({ build: entry.build, tfs: { W: entry } })).toEqual(['W'])
    expect((await eng.ingest(entry)).status).toBe('ingested')
    expect(eng.due({ build: entry.build, tfs: { W: entry } })).toEqual([])
    eng.close()
    const posted = []
    const core = createWorkerCore({
      tabId: 'T', locks: null, makeChannel: null, makeIO: async () => memoryIO(d), fetchFn: vi.fn(),
      engineOpts: { now: AT_ASOF }, post: (m) => posted.push(m),
    })
    let id = 0
    const ask = async (msg) => { const my = ++id; await core.onMessage({ ...msg, id: my }); return posted.find((p) => p.id === my) }
    await core.whenReady()
    const w = (await ask({ op: 'read', sym: 'AAA', tf: 'W' })).res
    expect(w.t.length).toBe(40)
    expect(w.t[39]).toBe(FRI)
    expect(w.c[39]).toBe(weeks[39].c)                                    // the file's own row, no D derivation
    expect(w.pack).toBe(true)
    expect(w.asof).toBe('2026-11-18')
    expect(w.whole).toBe(true)
    expect((await ask({ op: 'why', sym: 'AAA', tf: 'W' })).res).toBe('seed-only:pack')
    expect((await ask({ op: 'why', sym: 'ZZZ', tf: 'W' })).res).toBe('missing')
    expect((await ask({ op: 'read', sym: 'BBB', tf: 'W' })).res).toBeNull()          // not in the W pack: never derived
    expect((await ask({ op: 'read', sym: 'AAA', tf: 'M' })).res).toBeNull()
    expect((await ask({ op: 'read', sym: 'AAA', tf: 'D' })).res.t.length).toBe(350)  // D untouched
    core.close()
  })
})
