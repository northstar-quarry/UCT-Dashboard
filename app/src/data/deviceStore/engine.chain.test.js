// @vitest-environment node
// THE EVENING D AND ITS CHAIN (api/services/ffseed_dfirst.py) on the device, against packs, deltas and manifests the SERVER
// built: __fixtures__/ffseed_chain.json is written by tools/ffseed_make_chain_js_fixture.py (ffseed_format, ffseed_delta,
// ffseed_dfirst.compose / chain_onto). A = the build devices hold, B = the evening D (an entry naming its own build in a
// manifest of A), N = the night's build (its D delta from B, and a chain step: B's entry, whose delta is from A).
import { describe, it, expect, vi } from 'vitest'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import FIX from './__fixtures__/ffseed_chain.json'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { trailerLengthOf, parseTrailer, decodeRecord, PACK_TAIL_BYTES } from './codec'
import { successorDue } from './successor'
import { seedPackOf, synthBars } from './testing/fixtures'

const bytesOf = (b64) => new Uint8Array(Buffer.from(b64, 'base64'))
/** 21:00 ET on the evening's session day (2026-11-20): every build's basis holds. */
const NOW = () => Date.UTC(2026, 10, 21, 2, 0)
const ORIGIN = 'https://x.test'
const MANIFEST = `${ORIGIN}/api/seed/v1/latest.json`
const P = { Z: bytesOf(FIX.packs.Z), A: bytesOf(FIX.packs.A), B: bytesOf(FIX.packs.B), N: bytesOf(FIX.packs.N) }
const url = (b, tail) => `${ORIGIN}/api/seed/v1/${b}/${tail}`
const { Z, A, B, N } = FIX.builds
const FILES = {
  [url(Z, 'D.ffs')]: P.Z, [url(A, 'D.ffs')]: P.A, [url(B, 'D.ffs')]: P.B, [url(N, 'D.ffs')]: P.N,
  [url(A, 'D.delta.ffs')]: bytesOf(FIX.deltas.ZA),
  [url(B, 'D.delta.ffs')]: bytesOf(FIX.deltas.AB), [url(N, 'D.delta.ffs')]: bytesOf(FIX.deltas.BN),
}
/** the manifest of Z (a device two builds behind holds it) */
const HELD_Z = { v: 1, kind: 'ffseed', build: Z, asof: '2026-11-18', splits: { session: '2026-11-19', symbols: {} },
  tfs: { D: { url: `/api/seed/v1/${Z}/D.ffs`, bytes: P.Z.length, sha256: createHash('sha256').update(P.Z).digest('hex') } } }

function readAll(pack) {
  const tlen = trailerLengthOf(pack.subarray(pack.length - PACK_TAIL_BYTES), pack.length)
  const dataEnd = pack.length - PACK_TAIL_BYTES - tlen
  const index = parseTrailer(pack.subarray(dataEnd, dataEnd + tlen), dataEnd, { tf: 'D' })
  const out = {}
  for (const [sym, i] of index.row) {
    const c = decodeRecord(index, i, pack.slice(index.off[i], index.off[i] + index.len[i]))
    out[sym] = Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v'].map((k) => [k, Array.from(c[k])]))
  }
  return out
}
const sha = (b) => createHash('sha256').update(b).digest('hex')
/** `pack` with its trailer edited by `fn` (the blobs unchanged): delta.test.js's helper. */
function withTrailer(pack, fn) {
  const tlen = trailerLengthOf(pack.subarray(pack.length - PACK_TAIL_BYTES), pack.length)
  const dataEnd = pack.length - PACK_TAIL_BYTES - tlen
  const tr = JSON.parse(new TextDecoder().decode(pack.subarray(dataEnd, dataEnd + tlen)))
  fn(tr)
  const t = new TextEncoder().encode(JSON.stringify(tr))
  const out = new Uint8Array(dataEnd + t.length + 16)
  out.set(pack.subarray(0, dataEnd), 0)
  out.set(t, dataEnd)
  new DataView(out.buffer).setUint32(dataEnd + t.length, t.length, true)
  out.set(pack.subarray(pack.length - 8), dataEnd + t.length + 8)
  return out
}
const colsOf = (c) => (c ? Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v'].map((k) => [k, Array.from(c[k])])) : null)

function fakeEdge(files) {
  const calls = []
  const fetchFn = vi.fn(async (u) => {
    calls.push(u)
    const bytes = files[u]
    return bytes ? new Response(bytes, { status: 200 }) : new Response('nope', { status: 404 })
  })
  fetchFn.calls = calls
  return fetchFn
}

/** An engine that took `manifest` (a full download of what it names), the edge's calls then cleared. */
async function holding(manifest, files = FILES, now = NOW) {
  const edge = fakeEdge(files)
  const eng = createDeviceEngine({ now, io: memoryIO(), fetchFn: edge })
  const r = await eng.ingestAll(manifest, { base: MANIFEST })
  edge.calls.length = 0
  return { eng, edge, r }
}

describe('the evening D (an entry naming its own build) and the night\'s chain', () => {
  it('the evening manifest: a device on A takes B by its delta, and D is then CURRENT, never due again', async () => {
    const { eng, edge } = await holding(FIX.published)
    expect(eng.info().tfs.D.build).toBe(A)
    const got = await eng.ingestAll(FIX.evening, { base: MANIFEST })
    expect(got.map((r) => [r.tf, r.status, r.via])).toEqual([['D', 'ingested', 'delta']])
    expect(edge.calls).toEqual([url(B, 'D.delta.ffs')])
    expect(eng.info().tfs.D.build).toBe(B)
    expect(colsOf(eng.read('AAA', 'D'))).toEqual(readAll(P.B).AAA)
    // the manifest's own build is A: D is judged at its entry's build B (never "due" forever)
    expect(eng.due(FIX.evening)).toEqual([])
    edge.calls.length = 0
    expect((await eng.ingestAll(FIX.evening, { base: MANIFEST })).map((r) => r.status)).toEqual(['current'])
    expect(edge.calls).toEqual([])
  })

  it('the night: a device on B takes N by its own delta (the chain is not used)', async () => {
    const { eng, edge } = await holding(FIX.published)
    await eng.ingestAll(FIX.evening, { base: MANIFEST })
    edge.calls.length = 0
    const got = await eng.ingestAll(FIX.night, { base: MANIFEST })
    expect(got.map((r) => [r.status, r.via, r.chain])).toEqual([['ingested', 'delta', undefined]])
    expect(edge.calls).toEqual([url(N, 'D.delta.ffs')])
    expect(colsOf(eng.read('AAA', 'D'))).toEqual(readAll(P.N).AAA)
  })

  it('the night: a device still on A takes the chain step (A->B) then N (B->N), two deltas, never a full pack', async () => {
    const { eng, edge } = await holding(FIX.published)
    const got = await eng.ingestAll(FIX.night, { base: MANIFEST })
    expect(got.map((r) => [r.status, r.via, r.chain])).toEqual([['ingested', 'delta', B]])
    expect(edge.calls).toEqual([url(B, 'D.delta.ffs'), url(N, 'D.delta.ffs')])
    expect(eng.info().tfs.D.build).toBe(N)
    const want = readAll(P.N)
    for (const s of Object.keys(want)) expect(colsOf(eng.read(s, 'D'))).toEqual(want[s])
  })

  it('NEGATIVE: a device on ANOTHER build (neither delta is from it) takes the night\'s full pack: no step, no delta', async () => {
    const X = '20261119T0131Z'
    const px = withTrailer(P.A, (tr) => { tr.build = X })
    const held = { v: 1, kind: 'ffseed', build: X, asof: '2026-11-19',
      tfs: { D: { ...FIX.published.tfs.D, url: `/api/seed/v1/${X}/D.ffs`, bytes: px.length, sha256: sha(px) } } }
    const { eng, edge } = await holding(held, { ...FILES, [url(X, 'D.ffs')]: px })
    expect(eng.info().tfs.D.build).toBe(X)
    const got = await eng.ingestAll(FIX.night, { base: MANIFEST })
    expect(got.map((r) => [r.status, r.via, r.delta])).toEqual([['ingested', 'full', 'other-base']])
    expect(edge.calls).toEqual([url(N, 'D.ffs')])
  })

  it('NEGATIVE: a step whose delta fails is NOT taken whole (never B\'s 129 MB pack): the night\'s full pack instead', async () => {
    const files = { ...FILES, [url(B, 'D.delta.ffs')]: new Uint8Array(bytesOf(FIX.deltas.AB).length) }   // right size, wrong bytes
    const { eng, edge } = await holding(FIX.published, files)
    const got = await eng.ingestAll(FIX.night, { base: MANIFEST })
    expect(got.map((r) => [r.status, r.via])).toEqual([['ingested', 'full']])
    expect(edge.calls).toContain(url(N, 'D.ffs'))
    expect(edge.calls).not.toContain(url(B, 'D.ffs'))
    expect(colsOf(eng.read('QUIET', 'D'))).toEqual(readAll(P.N).QUIET)
  })

  it('two builds behind (on Z): the evening D\'s chain step is A (Z->A), then B (A->B): two deltas, never a full pack', async () => {
    const { eng, edge } = await holding(HELD_Z)
    expect(eng.info().tfs.D.build).toBe(Z)
    const got = await eng.ingestAll(FIX.evening, { base: MANIFEST })
    expect(got.map((r) => [r.status, r.via, r.chain])).toEqual([['ingested', 'delta', A]])
    expect(edge.calls).toEqual([url(A, 'D.delta.ffs'), url(B, 'D.delta.ffs')])
    expect(eng.info().tfs.D.build).toBe(B)
    expect(colsOf(eng.read('AAA', 'D'))).toEqual(readAll(P.B).AAA)
  })

  it('after midnight ET the evening D still serves (its OWN split list, the next session\'s); without it, it refuses', async () => {
    const clock = { t: NOW() }
    const { eng } = await holding(FIX.published, FILES, () => clock.t)
    await eng.ingestAll(FIX.evening, { base: MANIFEST })
    clock.t = Date.UTC(2026, 10, 21, 5, 30)                         // 00:30 ET, the day after the session
    expect(colsOf(eng.read('AAA', 'D'))).toEqual(readAll(P.B).AAA)
    // NEGATIVE: the same evening D under the manifest's list (the held build's, of the session itself): 'split'
    const bare = { ...FIX.evening, tfs: { D: { ...FIX.evening.tfs.D } } }
    delete bare.tfs.D.splits
    const c2 = { t: NOW() }
    const { eng: e2 } = await holding(FIX.published, FILES, () => c2.t)
    await e2.ingestAll(bare, { base: MANIFEST })
    c2.t = Date.UTC(2026, 10, 21, 5, 30)
    expect(e2.read('AAA', 'D')).toBeNull()
  })

  it('the look for the night\'s build keeps running while the evening D is held (heldAsof is not the evening D\'s)', async () => {
    const day = Date.UTC(2026, 10, 19, 20, 55) / 1000
    const five = seedPackOf({ AAA: synthBars(300, { step: 300, seed: 3, t0: day - 299 * 300 }) }, { tf: '5', build: A, asof: '2026-11-19' })
    const e5 = { url: `/api/seed/v1/${A}/5.ffs`, bytes: five.length, sha256: sha(five) }
    const files = { ...FILES, [url(A, '5.ffs')]: five }
    const clock = { t: NOW() }
    const { eng } = await holding({ ...FIX.published, tfs: { ...FIX.published.tfs, 5: e5 } }, files, () => clock.t)
    expect(eng.heldAsof()).toBe('2026-11-19')
    await eng.ingestAll({ ...FIX.evening, tfs: { ...FIX.evening.tfs, 5: e5 } }, { base: MANIFEST })
    expect(eng.info().tfs.D.build).toBe(B)
    expect(eng.heldAsof()).toBe('2026-11-19')
    expect(successorDue(eng.heldAsof(), Date.UTC(2026, 10, 21, 3, 0))).toBe(true)        // 22:00 ET of the session
    expect(successorDue(eng.heldAsof(), Date.UTC(2026, 10, 21, 5, 30))).toBe(true)       // 00:30 ET, after midnight
    // the night's build held: its 5 and D both as of the session; the look ends
    const n5 = seedPackOf({ AAA: synthBars(300, { step: 300, seed: 3, t0: day + 86400 - 299 * 300 }) }, { tf: '5', build: N, asof: '2026-11-20' })
    const ne5 = { url: `/api/seed/v1/${N}/5.ffs`, bytes: n5.length, sha256: sha(n5) }
    files[url(N, '5.ffs')] = n5
    await eng.ingestAll({ ...FIX.night, tfs: { ...FIX.night.tfs, 5: ne5 } }, { base: MANIFEST })
    expect(eng.heldAsof()).toBe('2026-11-20')
    expect(successorDue(eng.heldAsof(), Date.UTC(2026, 10, 21, 5, 30))).toBe(false)
  })

  it('NEGATIVE: a step of another build than the delta\'s base, or one carrying a chain of its own, is never taken', async () => {
    const { eng, edge } = await holding(FIX.published)
    const step = FIX.night.tfs.D.chain[0]
    const bad = { ...FIX.night, tfs: { D: { ...FIX.night.tfs.D, chain: [{ ...step, build: '20261121T0126Z' }] } } }
    expect((await eng.ingestAll(bad, { base: MANIFEST })).map((r) => r.via)).toEqual(['full'])
    expect(edge.calls).toEqual([url(N, 'D.ffs')])
    const { eng: e2, edge: g2 } = await holding(FIX.published)
    const nested = { ...FIX.night, tfs: { D: { ...FIX.night.tfs.D, chain: [{ ...step, chain: [step] }] } } }
    expect((await e2.ingestAll(nested, { base: MANIFEST })).map((r) => r.via)).toEqual(['full'])
    expect(g2.calls).toEqual([url(N, 'D.ffs')])
  })
})
