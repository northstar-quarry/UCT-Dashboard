// @vitest-environment node
// DUAL-PUBLISH (2026-12-19, api/services/ffseed.py V2_DIR; engine.v2Overlay). A D / W / M pack holding a series from before
// 1970 is published twice: format version 1 (clipped at 1970, the symbol PARTIAL) at the old key, named under `tfs` as
// always, for a tab still running the version 1 reader; format version 2 (whole, codec.tBaseOf) at `<build>/v2/`, named
// under the manifest's `v2` field. This reader takes version 2; on a 404 there, the version 1 file of the same manifest
// (never the network); with no `v2` field, the manifest is read as before.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine, v2Overlay } from './engine'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const DAY = 86400
const ORIGIN = 'https://x.test'
const BUILD = '20261119T0131Z'
const row = (day, px) => ({ t: day * DAY, o: px, h: px + 1, l: px - 1, c: px + 0.5, v: 100 + day % 7 })
const ASOF_DAY = Date.UTC(2026, 10, 18) / (DAY * 1000)                    // the as-of session, the last bar
const RECENT = Array.from({ length: 40 }, (_, i) => row(ASOF_DAY - 39 + i, 50 + i / 4))
const OLDER = [row(-1_000, 9), row(-400, 9.5), row(-3, 10)]               // 1967 .. 1969-12-29
const NEW = Array.from({ length: 40 }, (_, i) => row(ASOF_DAY - 39 + i, 20 + i / 8))
const V1 = seedPackOf({ OLD: RECENT, NEW }, { build: BUILD, whole: { partial: ['OLD'] } })   // clipped at 1970: partial
const V2 = seedPackOf({ OLD: [...OLDER, ...RECENT], NEW }, { build: BUILD, whole: { partial: [] } })
const URL1 = `/api/seed/v1/${BUILD}/D.ffs`
const URL2 = `/api/seed/v1/${BUILD}/v2/D.ffs`
const entry = (url, data) => ({ key: `ffseed${url.slice('/api/seed/v1'.length)}`, url, bytes: data.length, sha256: sha(data), tunit: DAY })
const manifestOf = (v2 = true) => ({
  v: 1, kind: 'ffseed', build: BUILD, asof: '2026-11-18', tfs: { D: entry(URL1, V1) }, splits: { session: '2026-11-19', symbols: {} },
  ...(v2 ? { v2: { tfs: { D: entry(URL2, V2) } } } : {}),
})

function harness(answer) {
  const calls = []
  const fetchFn = async (url) => {
    const path = String(url).slice(ORIGIN.length)
    calls.push(path)
    const st = answer(path)
    if (st !== 200) return new Response('no', { status: st })
    return new Response(path === URL2 ? V2 : V1)
  }
  const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 19, 23, 0), io: memoryIO(new Map()), fetchFn })
  return { eng, calls, ingest: (m) => eng.ingestAll(m, { base: `${ORIGIN}/api/seed/v1/latest.json`, ext: false }) }
}

describe('dual-publish: the version 2 reader', () => {
  it('fixture: version 1 is a version 1 pack, version 2 holds the series before 1970', () => {
    const tr = (p) => {
      const n = p.length
      const tlen = new DataView(p.buffer, p.byteOffset + n - 16, 8).getUint32(0, true)
      return JSON.parse(new TextDecoder().decode(p.subarray(n - 16 - tlen, n - 16)))
    }
    expect(tr(V1).v).toBe(1)
    expect(tr(V1).t_base).toBeUndefined()
    expect(tr(V2).v).toBe(2)
    expect(Object.keys(tr(V2).t_base)).toEqual(['OLD'])
  })

  it('prefers version 2: only its file is asked, and the copy is the whole series', async () => {
    const h = harness(() => 200)
    const out = await h.ingest(manifestOf())
    expect(out).toEqual([expect.objectContaining({ tf: 'D', status: 'ingested' })])
    expect(out[0].v1).toBeUndefined()
    expect(h.calls).toEqual([URL2])
    const old = h.eng.read('OLD', 'D')
    expect(old.whole).toBe(true)
    expect(old.t[0]).toBe(-1_000 * DAY)
    expect(h.eng.read('NEW', 'D').t.length).toBe(40)
  })

  it('a 404 at the version 2 key takes the version 1 file of the same manifest, never the network', async () => {
    const h = harness((p) => (p === URL2 ? 404 : 200))
    const out = await h.ingest(manifestOf())
    expect(out).toEqual([expect.objectContaining({ tf: 'D', status: 'ingested', v1: true })])
    expect(h.calls).toEqual([URL2, URL1])
    const old = h.eng.read('OLD', 'D')
    expect(old.whole).not.toBe(true)                                    // version 1: partial, joins its history
    expect(old.t[0]).toBe((ASOF_DAY - 39) * DAY)
    expect(h.eng.read('NEW', 'D').t.length).toBe(40)
  })

  it('any other failure there is that failure (no second download)', async () => {
    const h = harness((p) => (p === URL2 ? 500 : 200))
    const out = await h.ingest(manifestOf())
    expect(out).toEqual([expect.objectContaining({ tf: 'D', status: 'error' })])
    expect(h.calls).toEqual([URL2])
  })

  it('a manifest with no `v2` field is read as before', async () => {
    const m = manifestOf(false)
    expect(v2Overlay(m)).toBe(m)
    const h = harness(() => 200)
    const out = await h.ingest(m)
    expect(out).toEqual([expect.objectContaining({ tf: 'D', status: 'ingested' })])
    expect(h.calls).toEqual([URL1])
  })

  it('the overlay: version 2 over its timeframe, version 1 kept on it; the manifest itself untouched', () => {
    const m = manifestOf()
    const before = JSON.stringify(m)
    const o = v2Overlay(m)
    expect(o.tfs.D).toEqual({ ...m.v2.tfs.D, v1: m.tfs.D })
    expect(JSON.stringify(m)).toBe(before)
    const held = harness(() => 200).eng
    expect(held.due(m, { ext: false })).toEqual(['D'])
  })
})
