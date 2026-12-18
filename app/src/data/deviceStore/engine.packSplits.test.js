// app/src/data/deviceStore/engine.packSplits.test.js
//
// (2026-12-18) EACH HELD PACK IS JUDGED BY THE SPLIT LIST OF THE MANIFEST IT CAME FROM (engine _entrySplits / _spOf).
// The nightly build publishes latest.json without W / M; the W / M packs follow about 15 minutes later. In between, the
// engine-wide list was the NEW build's, and every held W / M pack of the previous build answered 'split' (12-18, 03:22 to
// 03:50Z) though its own manifest's list cleared it.
//   PS1  W held from build N, manifest N+1 without W: W is served the evening of N+1's as-of session (master: 'split');
//        after midnight ET the old pack still answers 'split'; a list of its own that NAMES the symbol still refuses it.
//   PS2  the per-pack list survives a persist / restore (a reload reads the marker before any manifest).
//   PS3  a generation committed before packs kept a list (no `splits` in its marker) falls back to the engine's list (the
//        behaviour it had), and takes its own as soon as a manifest of its build is read again.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const DAY = 86400
const dayUnix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
// ET clock (November: EST, UTC-5)
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)
const N_ASOF = '2026-11-18'                                  // build N's as-of (a Wednesday)
const N1_ASOF = '2026-11-19'                                 // build N+1's as-of (Thursday)

const rowsAt = (times, seed = 1) => synthBars(times.length, { seed }).map((r, i) => ({ ...r, t: times[i] }))
const weeks = (last, n) => Array.from({ length: n }, (_, i) => dayUnix(last) - (n - 1 - i) * 7 * DAY)
const months = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'].map(dayUnix)
const days = (last, n) => { const out = []; for (let t = dayUnix(last); out.length < n; t -= DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd && wd !== 6) out.unshift(t) } return out }

const packs = (build, asof) => ({
  D: seedPackOf({ AAA: rowsAt(days(asof, 300), 1) }, { tf: 'D', build, asof }),
  W: seedPackOf({ AAA: rowsAt(weeks('2026-11-20', 40), 2) }, { tf: 'W', build, asof, whole: true }),
  M: seedPackOf({ AAA: rowsAt(months, 3) }, { tf: 'M', build, asof, whole: true }),
})
const manifestOf = (p, build, splits) => ({
  v: 1, kind: 'ffseed', build, splits,
  tfs: Object.fromEntries(Object.entries(p).map(([tf, bytes]) => [tf, { url: `${tf}.pack`, bytes: bytes.length, sha256: sha(bytes) }])),
})
const edgeOf = (p) => vi.fn(async (url) => {
  const tf = /([A-Z0-9]+)\.pack$/.exec(String(url))?.[1]
  return p[tf] ? new Response(p[tf], { status: 200 }) : new Response('nope', { status: 404 })
})
const BASE = 'https://x.test/seed/latest.json'
const LIST_N = { session: N1_ASOF, symbols: {} }             // build N's list: the session after its as-of, AAA not named
const LIST_N1 = { session: '2026-11-20', symbols: {} }       // build N+1's list

/** Build N held whole (D, W, M), then build N+1's FIRST manifest: D only (the W / M step has not run yet). */
async function nightOf({ listN = LIST_N, disk = new Map() } = {}) {
  const at = { t: et(N_ASOF, 21) }
  const pN = packs('bN', N_ASOF)
  const engN = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(pN), estimate: async () => null })
  const first = await engN.ingestAll(manifestOf(pN, 'bN', listN), { base: BASE })
  expect(first.map((r) => [r.tf, r.status])).toEqual([['D', 'ingested'], ['W', 'ingested'], ['M', 'ingested']])
  engN.close()
  const pN1 = packs('bN1', N1_ASOF)
  delete pN1.W
  delete pN1.M
  at.t = et(N1_ASOF, 22, 22)                                 // 03:22Z: N+1 is out, its W / M are not
  const eng = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(pN1), estimate: async () => null })
  const out = await eng.ingestAll(manifestOf(pN1, 'bN1', LIST_N1), { base: BASE })
  expect(out.map((r) => [r.tf, r.status])).toEqual([['D', 'ingested']])
  return { eng, at, disk }
}

describe('PS1 a held pack reads its own manifest\'s split list', () => {
  it('W / M of build N, manifest N+1 without them: served at 22:30 ET of N+1\'s as-of session', async () => {
    const { eng, at } = await nightOf()
    at.t = et(N1_ASOF, 22, 30)
    expect(eng.buildOf('W')).toBe('bN')
    expect(eng.buildOf('D')).toBe('bN1')
    for (const tf of ['W', 'M']) {
      expect(eng.why('AAA', tf), `${tf} of build N refused by build N+1's list`).toBe('seed-only:pack')
      expect(eng.read('AAA', tf)).toMatchObject({ pack: true, asof: N_ASOF })
    }
    expect(eng.expired('W')).toBe(false)
    // CONTROL: N+1's own D, by N+1's own list
    expect(eng.read('AAA', 'D')).not.toBeNull()
  })
  it('CONTROL: after midnight ET the old W / M pack still answers split', async () => {
    const { eng, at } = await nightOf()
    at.t = et('2026-11-20', 0, 30)
    for (const tf of ['W', 'M']) {
      expect(eng.why('AAA', tf)).toBe('split')
      expect(eng.read('AAA', tf)).toBeNull()
    }
    expect(eng.expired('W')).toBe(true)
    expect(eng.why('AAA', 'D')).not.toBe('split')            // (N+1's D still serves on its next session)
  })
  it('CONTROL: its own list NAMES the symbol: refused, though N+1\'s list does not name it', async () => {
    const { eng, at } = await nightOf({ listN: { session: N1_ASOF, symbols: { AAA: 4 } } })
    at.t = et(N1_ASOF, 22, 30)
    expect(eng.why('AAA', 'W')).toBe('split')
    expect(eng.why('AAA', 'M')).toBe('split')
  })
  it('CONTROL: its manifest had a malformed list: no list, fail closed', async () => {
    const { eng, at } = await nightOf({ listN: { session: 'tomorrow', symbols: {} } })
    at.t = et(N1_ASOF, 22, 30)
    expect(eng.why('AAA', 'W')).toBe('split')
  })
})

describe('PS2 the per-pack list survives a reload', () => {
  it('a new engine on the same disk, no manifest read: W of build N is still judged by N\'s list', async () => {
    const { eng, disk } = await nightOf()
    eng.close()
    const at = { t: et(N1_ASOF, 22, 30) }
    const again = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf({}), estimate: async () => null })
    await again.open()
    expect(again.buildOf('W')).toBe('bN')
    expect(again.why('AAA', 'W')).toBe('seed-only:pack')
    expect(again.read('AAA', 'M')).toMatchObject({ pack: true, asof: N_ASOF })
    at.t = et('2026-11-20', 0, 30)                           // CONTROL: past its own next session
    expect(again.why('AAA', 'W')).toBe('split')
  })
})

/** Rewrite every generation marker of `slots` on `disk` without its `splits` field: one committed before packs kept a list. */
function stripMarkers(disk, slots) {
  const dec = new TextDecoder(), enc = new TextEncoder()
  let n = 0
  for (const [name, f] of disk) {
    const m = /^([A-Za-z0-9]+)\.\d+\.ok$/.exec(name)
    if (!m || !slots.includes(m[1])) continue
    const ok = JSON.parse(dec.decode(f.buf.subarray(0, f.size)))
    expect(ok, `${name} kept no list`).toHaveProperty('splits')
    delete ok.splits
    const b = enc.encode(JSON.stringify(ok))
    f.buf = b
    f.size = b.length
    n++
  }
  return n
}

describe('PS3 a generation from before packs kept a list', () => {
  it('falls back to the engine\'s list (the old rule), and takes its own when its build\'s manifest is read again', async () => {
    const disk = new Map()
    const at = { t: et(N_ASOF, 21) }
    const pN = packs('bN', N_ASOF)
    const engN = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(pN), estimate: async () => null })
    await engN.ingestAll(manifestOf(pN, 'bN', LIST_N), { base: BASE })
    engN.close()
    expect(stripMarkers(disk, ['W', 'M'])).toBe(2)
    // the engine-wide list on disk is N+1's (its first manifest was read), the W / M markers carry none
    const pN1 = packs('bN1', N1_ASOF)
    delete pN1.W
    delete pN1.M
    at.t = et(N1_ASOF, 22, 30)
    const legacy = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(pN1), estimate: async () => null })
    await legacy.ingestAll(manifestOf(pN1, 'bN1', LIST_N1), { base: BASE })
    expect(legacy.why('AAA', 'W'), 'a pack without a list of its own: the engine\'s list decides, as before').toBe('split')
    legacy.close()
    // the old build's manifest read again (a page that still had it): the held W / M of that build take its list
    const relist = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(pN), estimate: async () => null })
    const cur = await relist.ingestAll(manifestOf({ W: pN.W, M: pN.M }, 'bN', LIST_N), { base: BASE })
    expect(cur.filter((r) => r.tf === 'W' || r.tf === 'M').map((r) => r.status)).toEqual(['current', 'current'])
    relist.close()
    const after = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(pN1), estimate: async () => null })
    await after.ingestAll(manifestOf(pN1, 'bN1', LIST_N1), { base: BASE })
    expect(after.why('AAA', 'W'), 'the marker took its own build\'s list').toBe('seed-only:pack')
  })
  it("the W marker on disk holds build N's own list, not the newer manifest's", async () => {
    const { eng, disk } = await nightOf()
    eng.close()
    const dec = new TextDecoder()
    const w = [...disk].find(([name]) => /^W\.\d+\.ok$/.test(name))[1]
    expect(JSON.parse(dec.decode(w.buf.subarray(0, w.size))).splits).toEqual({ session: N1_ASOF, symbols: [] })
  })
})
