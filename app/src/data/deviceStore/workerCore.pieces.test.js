// @vitest-environment node
// ONE SYMBOL'S WINDOW FROM THE EDGE (2026-12-12, piece.js; docs/charts/ROADMAP-100.md class 3 "tickers outside the packs").
// A device that does not hold the file a symbol lives in (no ext pack of the timeframe, the page's ext packs off, or no
// file at all yet) reads that ONE symbol's piece from the edge (`<manifest dir>/<build>/<tf>/sym/<s-SYMBOL>`, the edge's
// seed_piece.js: the main pack first, then the ext pack) on the member's own read, and the engine serves it with every rule
// of a pack's row. Rails:
//   P1  the piece's copy EQUALS the copy a device holding the ext pack builds (the same row, the same rules)
//   P2  off unless the page asked `piece: true`; never for a background read; never for a symbol a held file answers;
//       never for a symbol a HELD ext pack lacks (the build's own word); a 404 is not asked again at once
//   P3  every rule of a pack's row: the split guard reads the piece's own manifest list (none past the as-of day: refused),
//       a body that fails its CRC is refused, a piece is never served over a held pack's row
//   P4  a device with no file yet (a first visit) reads the manifest, then the piece; two reads at once fetch it once
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'fflate'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { encodeSymbol } from '../historyLake/piece'
import { pieceFileOf, pieceUrlOf, PIECE_MAX_INFLIGHT } from './piece'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
/** The manifest a leader reads pieces by before any page asked an ingest (piece.js: the seed's own path). */
const DEFAULT_MANIFEST = '/api/seed/v1/latest.json'
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const STEP = { '5': 300, '15': 900, D: 86400 }
const rowsThrough = (tf, day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = tf === 'D' ? Date.UTC(y, m - 1, d) / 1000 : Date.UTC(y, m - 1, d, 21, 0) / 1000 - STEP[tf]
  return synthBars(n, { step: STEP[tf], seed, t0: last - (n - 1) * STEP[tf] })
}
/** A site whose main packs hold AAA and whose ext packs hold SMALL (and, `extTfs` empty, no ext pack is published). */
function siteOf(build, asof, { tfs = ['5', 'D'], extTfs = ['5', 'D'], splits = null, proven = false } = {}) {
  const site = { manifest: { v: 1, kind: 'ffseed', build, tfs: {} }, packs: {}, edge: {} }
  if (splits) site.manifest.splits = splits
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: rowsThrough(tf, asof, 300, 3) }, { tf, build, asof })
    site.packs[`${build}/${tf}.ffs`] = pack
    site.manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack), ...(proven ? { complete: { proven: true } } : {}) }
  }
  for (const tf of tfs) {
    const pack = seedPackOf({ SMALL: rowsThrough(tf, asof, 300, 7) }, { tf, build, asof })
    // the edge reads the ext pack whether or not the manifest names it (a device asked not to download it)
    site.edge[`${build}/ext/${tf}.ffs`] = pack
    if (extTfs.includes(tf)) {
      site.packs[`${build}/ext/${tf}.ffs`] = pack
      site.manifest.ext = { ...(site.manifest.ext || {}), [tf]: { url: `${build}/ext/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) } }
    }
  }
  return site
}
/** The edge's piece answer for (build, tf, SYM), as seed_piece.js sends it once the browser inflated it, or null. */
function pieceAnswer(site, build, tf, sym, { corrupt = false } = {}) {
  for (const [key, pack] of [[`${build}/${tf}.ffs`, site.packs[`${build}/${tf}.ffs`]], [`${build}/ext/${tf}.ffs`, site.edge[`${build}/ext/${tf}.ffs`]]]) {
    if (!pack) continue
    const n = pack.length
    const tlen = new DataView(pack.buffer, pack.byteOffset).getUint32(n - 16, true)
    const tr = JSON.parse(new TextDecoder().decode(pack.subarray(n - 16 - tlen, n - 16)))
    const row = tr.symbols[sym]
    if (!row) continue
    const blob = pack.subarray(row[0], row[0] + row[1])
    const body = tr.comp === 'gzip' ? gunzipSync(blob) : blob.slice()
    if (corrupt) body[body.length - 1] ^= 0x55
    const e = Object.fromEntries(['off', 'len', 'bars', 'first', 'last', 'asof', 'crc', 'body', 'pscale', 'vscale'].map((k, i) => [k, row[i]]))
    const header = { ...e, sym_asof: e.asof, tf, tunit: tr.tunit, asof: tr.asof, build: tr.build, grid: tr.grid, comp: tr.comp, sym,
      pack: key.includes('/ext/') ? 'ext' : 'main' }
    return new Response(body, { headers: { 'x-ffseed-entry': JSON.stringify(header) } })
  }
  return null
}
function edgeOf(site, { corrupt = false } = {}) {
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST || u === DEFAULT_MANIFEST) return new Response(JSON.stringify(site.manifest))
    const name = u.startsWith(BASE) ? u.slice(BASE.length) : u.slice(DEFAULT_MANIFEST.length - 'latest.json'.length)
    const m = /^(\d{8}T\d{4}Z)\/(1|5|15|30|60|D)\/sym\/s-(.+)$/.exec(name)
    if (m) return pieceAnswer(site, m[1], m[2], m[3], { corrupt }) || new Response('{"error":"symbol_not_in_pack"}', { status: 404 })
    return site.packs[name] ? new Response(site.packs[name]) : new Response('nope', { status: 404 })
  })
  fetchFn.pieces = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/sym/'))
    .map((u) => (u.startsWith(BASE) ? u.slice(BASE.length) : u.slice(DEFAULT_MANIFEST.length - 'latest.json'.length)))
  fetchFn.manifests = () => fetchFn.mock.calls.filter((c) => String(c[0]) === MANIFEST || String(c[0]) === DEFAULT_MANIFEST).length
  return fetchFn
}
function tab(disk, fetchFn, clock) {
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, engineOpts: { now: () => clock.t },
    jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
  })
  let n = 0
  const ask = async (msg) => {
    const id = `A${++n}`
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  const ingest = async (extra = {}) => {
    await ask({ op: 'ingest', manifestUrl: MANIFEST, ...extra })
    await settle()
    for (const w of waits.splice(0)) w.resolve()
    return core.ingesting()
  }
  return { core, ask, ingest }
}
const cols = (c) => c && { t: [...c.t], o: [...c.o], h: [...c.h], l: [...c.l], c: [...c.c], v: [...c.v], through: c.through }
// 21:00 ET on the as-of Friday: the seed alone is complete through its as-of day (no split list needed)
const FRI = () => ({ t: Date.UTC(2026, 10, 28, 2, 0) })
// Sunday 10:00 ET: past the as-of day, before the next session (the split guard needs the manifest's list)
const SUN = () => ({ t: Date.UTC(2026, 10, 29, 15, 0) })
const B1 = '20261128T0131Z'
const ASOF = '2026-11-27'
const URGENT = { op: 'read', urgent: true, piece: true }

describe('one symbol from the edge (piece.js)', () => {
  it('⭐ P1 a device without the ext packs reads SMALL from ONE piece, and its copy equals the ext-pack device\'s', async () => {
    const site = siteOf(B1, ASOF, { extTfs: [] })
    const edge = edgeOf(site)
    const A = tab(new Map(), edge, FRI())
    await A.ingest()
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('no-ext-file')
    const got = await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' })
    expect(edge.pieces()).toEqual([`${B1}/5/sym/${encodeSymbol('SMALL')}`])
    expect(got?.piece).toBe(true)
    expect(got.ext).toBe(true)
    expect(got.build).toBe(B1)
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toMatch(/^piece:/)
    // the control: a device that downloaded the ext pack
    const full = siteOf(B1, ASOF)
    const X = tab(new Map(), edgeOf(full), FRI())
    await X.ingest()
    const held = await X.ask({ op: 'read', sym: 'SMALL', tf: '5' })
    expect(held?.ext).toBe(true)
    expect(cols(got)).toEqual(cols(held))
    // D too (the full-depth daily's tf)
    const d = await A.ask({ ...URGENT, sym: 'SMALL', tf: 'D' })
    expect(cols(d)).toEqual(cols(await X.ask({ op: 'read', sym: 'SMALL', tf: 'D' })))
    // a second read is the held piece: no second fetch
    await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' })
    expect(edge.pieces().length).toBe(2)
    expect((await A.ask({ op: 'info' })).pieces).toMatchObject({ asked: 2, held: 2, miss: 0, failed: 0 })
  })

  it('P2 off unless the page asked piece: true; never for a readMany', async () => {
    const edge = edgeOf(siteOf(B1, ASOF, { extTfs: [] }))
    const A = tab(new Map(), edge, FRI())
    await A.ingest()
    expect(await A.ask({ op: 'read', urgent: true, sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'read', sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'readMany', piece: true, urgent: true, syms: ['SMALL'], tf: '5' })).toEqual([null])
    expect(edge.pieces()).toEqual([])
    expect((await A.ask({ op: 'info' })).pieces).toBeUndefined()
  })

  it('⭐ P5 a BACKGROUND read (a list neighbour, a hovered row) answers null at once and only STARTS the piece; the next urgent read finds it held', async () => {
    const edge = edgeOf(siteOf(B1, ASOF, { extTfs: [] }))
    const A = tab(new Map(), edge, FRI())
    await A.ingest()
    expect(await A.ask({ op: 'read', piece: true, sym: 'SMALL', tf: '5' })).toBeNull()
    await settle()
    expect(edge.pieces()).toEqual([`${B1}/5/sym/${encodeSymbol('SMALL')}`])
    const lowAsked = edge.mock.calls.find((c) => String(c[0]).includes('/sym/'))[1]
    expect(lowAsked.priority).toBe('low')
    const got = await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' })
    expect(got?.piece).toBe(true)
    expect(edge.pieces().length).toBe(1)
    expect((await A.ask({ op: 'info' })).pieces).toMatchObject({ bg: 1, held: 1 })
  })

  it('P2 a symbol a held pack answers never fetches; a symbol a HELD ext pack lacks never fetches', async () => {
    const edge = edgeOf(siteOf(B1, ASOF))
    const A = tab(new Map(), edge, FRI())
    await A.ingest()
    expect((await A.ask({ ...URGENT, sym: 'AAA', tf: '5' }))?.piece).toBeUndefined()
    expect((await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' }))?.piece).toBeUndefined()
    expect(await A.ask({ ...URGENT, sym: 'NOPE', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'why', sym: 'NOPE', tf: '5' })).toBe('missing')
    expect(edge.pieces()).toEqual([])
  })

  it('P2 the page\'s ext packs off: SMALL comes from a piece (the edge reads the ext pack, the device does not)', async () => {
    const edge = edgeOf(siteOf(B1, ASOF))
    const A = tab(new Map(), edge, FRI())
    await A.ingest({ ext: false })
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5', ext: false })).toBe('missing')
    const got = await A.ask({ ...URGENT, ext: false, sym: 'SMALL', tf: '5' })
    expect(got?.piece).toBe(true)
    expect(edge.pieces().length).toBe(1)
  })

  it('P2 a symbol the edge holds in no pack (404) answers null and is not asked again at once', async () => {
    const edge = edgeOf(siteOf(B1, ASOF, { extTfs: [] }))
    const A = tab(new Map(), edge, FRI())
    await A.ingest()
    expect(await A.ask({ ...URGENT, sym: 'NOPE', tf: '5' })).toBeNull()
    expect(await A.ask({ ...URGENT, sym: 'NOPE', tf: '5' })).toBeNull()
    expect(edge.pieces().length).toBe(1)
    expect((await A.ask({ op: 'info' })).pieces).toMatchObject({ asked: 1, miss: 1, held: 0 })
  })

  it('⛔ P3 the split guard reads the piece\'s manifest list: none past the as-of day refuses; a list that clears it serves', async () => {
    const none = edgeOf(siteOf(B1, ASOF, { extTfs: [] }))
    const A = tab(new Map(), none, SUN())
    await A.ingest()
    expect(await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('piece:split')
    const named = edgeOf(siteOf(B1, ASOF, { extTfs: [], splits: { session: '2026-11-30', symbols: { SMALL: 2 } } }))
    const N = tab(new Map(), named, SUN())
    await N.ingest()
    expect(await N.ask({ ...URGENT, sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await N.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('piece:split')
    const clear = edgeOf(siteOf(B1, ASOF, { extTfs: [], splits: { session: '2026-11-30', symbols: { OTHER: 2 } } }))
    const C = tab(new Map(), clear, SUN())
    await C.ingest()
    expect((await C.ask({ ...URGENT, sym: 'SMALL', tf: '5' }))?.piece).toBe(true)
  })

  it('⛔ P3 a piece whose body fails its CRC is never served', async () => {
    const edge = edgeOf(siteOf(B1, ASOF, { extTfs: [] }), { corrupt: true })
    const A = tab(new Map(), edge, FRI())
    await A.ingest()
    expect(await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('piece:bad')
  })

  it('⛔ P3 a piece is never served over a held pack\'s row (the main pack names the symbol: its copy wins)', async () => {
    const site = siteOf(B1, ASOF, { extTfs: [] })
    const A = tab(new Map(), edgeOf(site), FRI())
    await A.ingest()
    const pack = await A.ask({ op: 'read', sym: 'AAA', tf: '5' })
    // hold a piece of AAA built from SMALL's row by hand: the read must still be the pack's
    const ans = pieceAnswer(site, B1, '5', 'SMALL')
    const entry = { ...JSON.parse(ans.headers.get('x-ffseed-entry')), sym: 'AAA' }
    expect(A.core.engine().holdPiece('5', 'AAA', { entry, body: new Uint8Array(await ans.arrayBuffer()) })).toBe(true)
    const again = await A.ask({ op: 'read', sym: 'AAA', tf: '5' })
    expect(again.piece).toBeUndefined()
    expect(cols(again)).toEqual(cols(pack))
  })

  it('P4 a first visit (no file held, no ingest yet) reads the manifest, then the piece; two reads at once fetch once', async () => {
    const edge = edgeOf(siteOf(B1, ASOF))
    const A = tab(new Map(), edge, FRI())
    // the page's ingest names the manifest url; here none has run, so the default path is used: give it this site's
    const core = A.core
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST })   // the ask is made, its downloads wait for the jitter
    await settle()
    const [a, b] = await Promise.all([A.ask({ ...URGENT, sym: 'SMALL', tf: '15' }), A.ask({ ...URGENT, sym: 'SMALL', tf: '15' })])
    expect(core.engine().info().tfs['15']).toBeUndefined()
    expect(edge.pieces()).toEqual([])   // no 15 in this build: the manifest names none, nothing is asked
    expect(a).toBeNull(); expect(b).toBeNull()
    const [c, d] = await Promise.all([A.ask({ ...URGENT, sym: 'SMALL', tf: 'D' }), A.ask({ ...URGENT, sym: 'SMALL', tf: 'D' })])
    expect(c?.piece).toBe(true)
    expect(cols(d)).toEqual(cols(c))
    expect(edge.pieces()).toEqual([`${B1}/D/sym/${encodeSymbol('SMALL')}`])
  })

  it('⛔ P4 a first visit with NO ingest at all: the piece reads its own manifest, and its split list is that manifest one', async () => {
    const clear = edgeOf(siteOf(B1, ASOF, { splits: { session: '2026-11-30', symbols: { OTHER: 2 } } }))
    const A = tab(new Map(), clear, SUN())
    const got = await A.ask({ ...URGENT, sym: 'SMALL', tf: '5' })
    expect(got?.piece).toBe(true)
    expect(clear.manifests()).toBe(1)
    expect(clear.pieces()).toEqual([`${B1}/5/sym/${encodeSymbol('SMALL')}`])
    // the same symbol, split on the next session by that manifest: refused
    const named = edgeOf(siteOf(B1, ASOF, { splits: { session: '2026-11-30', symbols: { SMALL: 2 } } }))
    const N = tab(new Map(), named, SUN())
    expect(await N.ask({ ...URGENT, sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await N.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('piece:split')
  })

  it('pieceFileOf refuses a header that does not describe the body', async () => {
    const site = siteOf(B1, ASOF)
    const ans = pieceAnswer(site, B1, '5', 'SMALL')
    const entry = JSON.parse(ans.headers.get('x-ffseed-entry'))
    const body = new Uint8Array(await ans.arrayBuffer())
    expect(pieceFileOf('5', 'SMALL', { entry, body })).toBeTruthy()
    expect(pieceFileOf('15', 'SMALL', { entry, body })).toBeNull()
    expect(pieceFileOf('5', 'OTHER', { entry, body })).toBeNull()
    expect(pieceFileOf('5', 'SMALL', { entry, body: body.subarray(1) })).toBeNull()
    expect(pieceFileOf('5', 'SMALL', { entry: { ...entry, build: 'x' }, body })).toBeNull()
    expect(pieceFileOf('W', 'SMALL', { entry: { ...entry, tf: 'W' }, body })).toBeNull()
    expect(pieceUrlOf(MANIFEST, B1, '5', 'brk.b')).toBe(`${BASE}${B1}/5/sym/${encodeSymbol('BRK.B')}`)
    expect(PIECE_MAX_INFLIGHT).toBeGreaterThanOrEqual(2)
  })
})
