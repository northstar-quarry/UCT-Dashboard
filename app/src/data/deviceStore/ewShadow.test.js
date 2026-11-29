// @vitest-environment node
// The edge-window shadow week (ewShadow.js): compare the edge's seed window with the painted /api/bars answer, count,
// and NEVER touch the chart. Pieces are cut from the Python-encoded fixture packs the Worker's own rails use
// (edge/bars-edge-router/__fixtures__/ffseed.json), so a decode here is the decode the browser will run.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createEwShadow, compareWindow, buildFor, pieceRows, SEED_TFS, OUTCOMES } from './ewShadow'
import { encodeSymbol } from '../historyLake/piece'

// vitest runs from app/ (the network.lakeAwaited.test.js idiom: jsdom's URL is not a file: URL)
const FIX = JSON.parse(readFileSync(path.resolve(process.cwd(), '../edge/bars-edge-router/__fixtures__/ffseed.json'), 'utf8'))
const FIELDS = ['off', 'len', 'bars', 'first', 'last', 'asof', 'crc', 'body', 'pscale', 'vscale']

function trailerOf(bytes) {
  const n = bytes.length
  const tlen = Number(new DataView(bytes.buffer, bytes.byteOffset, n).getBigUint64(n - 16, true))
  return JSON.parse(new TextDecoder().decode(bytes.subarray(n - 16 - tlen, n - 16)))
}
const PACKS = Object.fromEntries(Object.entries(FIX.packs).map(([tf, b64]) => [tf, new Uint8Array(Buffer.from(b64, 'base64'))]))

async function gunzip(blob) {
  const s = new Blob([blob]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}

/** The edge as the browser sees it: the manifest, and one piece per symbol (inflated, as the HTTP layer hands it). */
function edge({ status = 200, corrupt = false } = {}) {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    if (url === '/api/seed/v1/latest.json') {
      return new Response(JSON.stringify({ build: FIX.build, asof: FIX.asof,
        tfs: Object.fromEntries(Object.keys(PACKS).map((tf) => [tf, { url: `/api/seed/v1/${FIX.build}/${tf}.ffs` }])) }), { status: 200 })
    }
    const m = /^\/api\/seed\/v1\/([^/]+)\/([^/]+)\/sym\/(s-[A-Z0-9_]+)$/.exec(url)
    if (!m || status !== 200) return new Response('{}', { status: m ? status : 404 })
    const tf = m[2]
    const tr = trailerOf(PACKS[tf])
    const sym = Object.keys(tr.symbols).find((s) => encodeSymbol(s) === m[3])
    if (!sym) return new Response('{}', { status: 404 })
    const e = Object.fromEntries(FIELDS.map((k, i) => [k, tr.symbols[sym][i]]))
    let body = await gunzip(PACKS[tf].subarray(e.off, e.off + e.len))
    if (corrupt) { body = body.slice(); body[body.length - 1] ^= 1 }
    return new Response(body, { status: 200, headers: { 'x-ffseed-entry': JSON.stringify({ ...e, tf, tunit: tr.tunit, asof: tr.asof, sym }) } })
  }
  return { calls, fetchImpl }
}

const key = (sym, tf) => `${sym}_${tf}`
// waits until every check this test started has settled (decode is async: the inflate is a stream)
let _live = []
const flush = async () => {
  for (let i = 0; i < 200; i++) {
    if (_live.every((sh) => sh._state().inflight === 0)) break
    await new Promise((r) => setTimeout(r, 10))
  }
  await new Promise((r) => setTimeout(r, 5))
}
const track = (sh) => { _live.push(sh); return sh }

describe('ewShadow', () => {
  it('⭐ the painted answer IS the window: every fixture symbol x tf counts ok', async () => {
    const e = edge()
    const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => true, win: null }))
    let n = 0
    for (const tf of Object.keys(FIX.expected)) {
      for (const [sym, bars] of Object.entries(FIX.expected[tf])) {
        sh.observe(key(sym, tf), { bars: bars.map((b) => ({ ...b })) })
        n++
        await flush()
      }
    }
    const c = sh.report().counts
    expect(Object.values(c).reduce((a, b) => a + b, 0)).toBe(n)
    for (const [k, v] of Object.entries(c)) expect(k.endsWith(':ok') ? v : 0).toBe(v)
  })

  it('a changed value is a MISMATCH, a dropped bar MISSING, an added regular-session bar EXTRA', async () => {
    const [sym, bars] = Object.entries(FIX.expected.D)[0]
    for (const [mutate, outcome] of [
      [(b) => { b[1] = { ...b[1], c: b[1].c + 0.01 } }, 'mismatch'],
      [(b) => { b.splice(1, 1) }, 'missing'],
    ]) {
      const e = edge()
      const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => true, win: null }))
      const rows = bars.map((b) => ({ ...b }))
      mutate(rows)
      sh.observe(key(sym, 'D'), { bars: rows })
      await flush()
      expect(sh.report().counts).toEqual({ [`D:${outcome}`]: 1 })
    }
    // extra: a D row inside the window's span the window lacks
    const rows = compareWindow([{ t: '2026-01-02', o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: '2026-01-06', o: 1, h: 1, l: 1, c: 1, v: 1 }],
      [{ t: '2026-01-02', o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: '2026-01-05', o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: '2026-01-06', o: 1, h: 1, l: 1, c: 1, v: 1 }], 'D')
    expect(rows.outcome).toBe('extra')
  })

  it('an intraday answer\'s extended-hours bars are NOT extra (the window is the regular-session view)', () => {
    // a window from 2026-11-24 15:55 ET (20:55Z) to 2026-11-25 09:30 ET (14:30Z): the 17:00 ET after-hours bar and the
    // 08:00 ET pre-market bar INSIDE that span are not differences; a missing 09:35-style regular bar is
    const a = Date.UTC(2026, 10, 24, 20, 55) / 1000
    const b = Date.UTC(2026, 10, 25, 14, 30) / 1000
    const bar = (t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })
    const w = [bar(a), bar(b)]
    expect(compareWindow(w, [...w, bar(Date.UTC(2026, 10, 24, 22, 0) / 1000), bar(Date.UTC(2026, 10, 25, 13, 0) / 1000)], '5').outcome).toBe('ok')
    // a REGULAR bar inside the span the window lacks (15:55 ET, with the window starting 15:45 ET) is extra
    const w3 = [bar(Date.UTC(2026, 10, 24, 20, 45) / 1000), bar(b)]
    expect(compareWindow(w3, [...w3, bar(a)], '5').outcome).toBe('extra')
  })

  it('⛔⛔ NEVER touches the answer, and observe returns before any read', async () => {
    const e = edge()
    const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => true, win: null }))
    const [sym, bars] = Object.entries(FIX.expected.D)[0]
    const answer = { bars: bars.map((b) => ({ ...b })) }
    const snapshot = JSON.stringify(answer)
    expect(sh.observe(key(sym, 'D'), answer)).toBeUndefined()
    expect(e.calls.length).toBe(0)                     // nothing ran inside the dispatch
    await flush()
    expect(JSON.stringify(answer)).toBe(snapshot)
  })

  it('off: nothing is fetched', async () => {
    const e = edge()
    const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => false, win: null }))
    sh.observe(key('ZZA', 'D'), { bars: FIX.expected.D.ZZA })
    await flush()
    expect(e.calls).toEqual([])
  })

  it('a delta, a window (@to=), the clock-hour 60e grid, W/M and an empty answer are never compared', async () => {
    const e = edge()
    const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => true, win: null }))
    const bars = FIX.expected.D.ZZA
    sh.observe(key('ZZA', 'D'), { bars, delta: true })
    sh.observe('ZZA_D@to=1795700000', { bars })
    sh.observe('ZZA_60e', { bars })
    sh.observe('ZZA_W', { bars })
    sh.observe(key('ZZA', 'D'), { bars: [] })
    await flush()
    expect(e.calls).toEqual([])
  })

  it('once per key per page, and at most MAX_INFLIGHT at once', async () => {
    const once = track(createEwShadow({ fetchImpl: edge().fetchImpl, enabled: () => true, win: null }))
    for (let i = 0; i < 3; i++) { once.observe(key('ZZA', 'D'), { bars: FIX.expected.D.ZZA }); await flush() }
    expect(once.report().counts).toEqual({ 'D:ok': 1 })
    const e = edge()
    const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => true, win: null }))
    for (let i = 0; i < 3; i++) sh.observe(key('ZZA', 'D'), { bars: FIX.expected.D.ZZA })
    sh.observe(key('ZZC', 'D'), { bars: FIX.expected.D.ZZC })
    sh.observe(key('ZZA', '5'), { bars: FIX.expected['5'].ZZA })     // a third at once: skipped
    expect(sh._state().inflight).toBe(2)
    await flush()
    expect(Object.values(sh.report().counts).reduce((a, b) => a + b, 0)).toBe(2)
  })

  it('a symbol the pack lacks is ABSENT, a 409 REFUSED, a corrupt body an ERROR (never a crash)', async () => {
    for (const [opts, outcome, sym] of [[{}, 'absent', 'NOPE'], [{ status: 409 }, 'refused', 'ZZA'], [{ corrupt: true }, 'error', 'ZZA']]) {
      const e = edge(opts)
      const sh = track(createEwShadow({ fetchImpl: e.fetchImpl, enabled: () => true, win: null }))
      sh.observe(key(sym, 'D'), { bars: FIX.expected.D.ZZA })
      await flush()
      expect(sh.report().counts).toEqual({ [`D:${outcome}`]: 1 })
    }
  })

  it('buildFor reads the per-timeframe url, and refuses a mismatched tf', () => {
    expect(buildFor({ tfs: { D: { url: '/api/seed/v1/20261119T0131Z/D.ffs' } } }, 'D')).toBe('20261119T0131Z')
    expect(buildFor({ tfs: { D: { url: '/api/seed/v1/20261119T0131Z/5.ffs' } } }, 'D')).toBe(null)
    expect(buildFor(null, 'D')).toBe(null)
  })

  it('the lists the beacon validates', () => {
    expect(SEED_TFS).toEqual(['1', '5', '15', '30', '60', 'D'])
    expect(OUTCOMES).toContain('ok')
    expect(typeof pieceRows).toBe('function')
    expect(vi).toBeTruthy()
  })
})
