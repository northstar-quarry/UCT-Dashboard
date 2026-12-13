// @vitest-environment node
// THE LEADER'S PIECE FETCHER, ITS PLACES (2026-12-12, piece.js createPieceFetcher). Over a fake engine and an edge that
// answers only when the test says so:
//   K1 the keystroke's newest guess wins the place: at the cap, an urgent ask aborts the OLDEST fetch of ANOTHER symbol
//      ("N", "NV", "NVD", "NVDA" with Enter on the last: the one Enter opens is fetched, not refused)
//   K2 a fetch of the SAME symbol (its other linked timeframes) is never aborted for it: that ask is refused instead
//   K3 a background ask starts only with no urgent fetch in flight, one at a time, low priority, within its budget
//   K4 an urgent ask takes a background fetch's place first; an urgent ask of a symbol the background is fetching joins
//      it and makes it the member's (never aborted as background afterwards)
import { describe, it, expect } from 'vitest'
import { createPieceFetcher, PIECE_MAX_INFLIGHT, PIECE_BG_BUDGET } from './piece'

const B = '20261128T0131Z'
const MANIFEST = { v: 1, kind: 'ffseed', build: B, tfs: { 1: { url: `${B}/1.ffs` }, 5: { url: `${B}/5.ffs` }, 15: { url: `${B}/15.ffs` }, 30: { url: `${B}/30.ffs` }, 60: { url: `${B}/60.ffs` }, D: { url: `${B}/D.ffs` } } }

function fakeEngine() {
  const held = new Set()
  return { held, pieceWanted: (s, tf) => !held.has(`${tf}|${s.toUpperCase()}`), holdPiece: (tf, s) => { held.add(`${tf}|${s}`); return true }, piecesHeld: () => held.size }
}
/** An edge whose piece answers wait for `answer(i)`; `calls[i]` = {url, opts, aborted()}. */
function slowEdge() {
  const calls = []
  const fetchFn = (url, opts = {}) => {
    const u = String(url)
    if (u.endsWith('latest.json')) return Promise.resolve(new Response(JSON.stringify(MANIFEST)))
    return new Promise((resolve, reject) => {
      const c = { url: u, opts, resolve, aborted: () => opts.signal?.aborted === true }
      opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      calls.push(c)
    })
  }
  const answer = (i) => calls[i].resolve(new Response(new Uint8Array(4), { headers: { 'x-ffseed-entry': JSON.stringify({ build: B, pack: 'ext' }) } }))
  return { calls, fetchFn, answer, syms: () => calls.map((c) => c.url.split('/sym/s-')[1]) }
}
const tick = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const make = (clock = { t: 1_000_000 }) => {
  const engine = fakeEngine()
  const edge = slowEdge()
  const f = createPieceFetcher({ engine, fetchFn: edge.fetchFn, now: () => clock.t, manifestUrl: () => 'https://x.test/api/seed/v1/latest.json' })
  return { engine, edge, f, clock }
}

describe('the piece fetcher: who gets the place', () => {
  it('the cap the cases are written against', () => {
    expect(PIECE_MAX_INFLIGHT).toBe(4)
    expect(PIECE_BG_BUDGET).toBeGreaterThan(0)
  })

  it('⭐ K1 at the cap the newest guess aborts the OLDEST other symbol and is fetched', async () => {
    const { edge, f } = make()
    const asks = ['NV', 'NVD', 'NVDA', 'NVDL'].map((s) => f.want(s, '5'))
    await tick()
    expect(edge.syms()).toEqual(['NV', 'NVD', 'NVDA', 'NVDL'])
    const last = f.want('NVDQ', '5')
    await tick()
    expect(edge.calls[0].aborted()).toBe(true)
    expect(edge.calls.slice(1).every((c) => !c.aborted())).toBe(true)
    expect(edge.syms()).toEqual(['NV', 'NVD', 'NVDA', 'NVDL', 'NVDQ'])
    expect(await asks[0]).toBe(false)
    edge.answer(4)
    expect(await last).toBe(true)
    expect(f.stats()).toMatchObject({ superseded: 1, busy: 0, held: 1 })
  })

  it('K2 a fetch of the SAME symbol is never aborted for it: the ask is refused', async () => {
    const { edge, f } = make()
    for (const tf of ['1', '5', '15', '30']) f.want('ABC', tf)
    await tick()
    expect(await f.want('ABC', '60')).toBe(false)
    expect(edge.calls.every((c) => !c.aborted())).toBe(true)
    expect(f.stats()).toMatchObject({ busy: 1, superseded: 0 })
  })

  it('⭐ K3 a background ask: only with no urgent fetch in flight, one at a time, low priority, within the budget', async () => {
    const { edge, f, clock } = make()
    const u = f.want('URG', '5')
    await tick()
    expect(await f.want('BG1', '5', { background: true })).toBe(false)
    expect(edge.syms()).toEqual(['URG'])
    edge.answer(0); await u
    f.want('BG1', '5', { background: true })
    await tick()
    expect(await f.want('BG2', '5', { background: true })).toBe(false)   // one at a time
    expect(edge.syms()).toEqual(['URG', 'BG1'])
    expect(edge.calls[1].opts.priority).toBe('low')
    expect(edge.calls[0].opts.priority).toBeUndefined()
    edge.answer(1); await tick()
    // the budget: PIECE_BG_BUDGET per window, then nothing until the window moves on
    for (let i = 1; i < PIECE_BG_BUDGET; i++) { const p = f.want(`B${i}`, '5', { background: true }); await tick(); edge.answer(edge.calls.length - 1); await p }
    expect(await f.want('OVER', '5', { background: true })).toBe(false)
    expect(edge.syms()).not.toContain('OVER')
    clock.t += 5 * 60_000 + 1
    f.want('OVER', '5', { background: true })
    await tick()
    expect(edge.syms()).toContain('OVER')
  })

  it('K4 an urgent ask takes a background fetch\'s place first; joining a background fetch makes it the member\'s', async () => {
    const { edge, f } = make()
    f.want('BG', '5', { background: true })
    await tick()
    for (const s of ['A', 'B', 'C']) f.want(s, '5')
    await tick()
    const d = f.want('D', '5')
    await tick()
    expect(edge.calls[0].aborted()).toBe(true)                 // the background one went, not A
    expect(edge.calls.slice(1).every((c) => !c.aborted())).toBe(true)
    expect(f.stats()).toMatchObject({ aborted: 1, superseded: 0 })
    edge.answer(4); expect(await d).toBe(true)
    // join: the background fetch of J becomes the member's, so a later urgent ask of J's other timeframe at the cap takes
    // the place of another symbol (K), never of J's own fetch (as background it would have gone first)
    const { edge: e2, f: f2 } = make()
    f2.want('J', '5', { background: true })
    await tick()
    const joined = f2.want('J', '5')
    for (const s of ['K', 'L', 'M']) f2.want(s, '5')
    await tick()
    f2.want('J', '15')
    await tick()
    expect(e2.calls[0].aborted()).toBe(false)
    expect(e2.calls[1].aborted()).toBe(true)
    e2.answer(0)
    expect(await joined).toBe(true)
  })
})
