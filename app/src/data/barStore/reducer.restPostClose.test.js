// ⭐ (2026-12-11) A STREAM FINAL MARKED `rest_post_close` (an ENDED post-market bucket the stream built from the vendor's REST
// minute bars, which carry late closing-price prints for a while) never replaces a final the chart holds; anywhere else
// it is taken as ever. The values are the captured ones: META 60m (extended hours) 16:00, store 119,202, stream 286,780.
//   R1 the original case: a chart that painted the bucket from the server holds it closed: the marked final changes nothing
//   R2 a saved copy (device / lake) or an earlier stream final likewise
//   R3 a reconnect's gap fill: no row for the bucket at all -> the marked final fills it
//   R4 the server's row of the bucket was its FORMING bar (the answer came mid-bucket) -> the marked final closes it
//   R5 a developing bar of the bucket -> the marked final closes it
//   R6 an UNMARKED final over a held server row behaves exactly as before (it replaces it on rev)
import { describe, it, expect } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-12-10'
const T = (m) => etUnix(DAY, m)
const K = keyOf({ sym: 'META', tf: '60', session: 'eth' })
const ctx = { nowMs: T(20 * 60 + 30) * 1000, streamLive: true }
const H15 = T(15 * 60), H16 = T(16 * 60), H17 = T(17 * 60)
const row = (t, v, src = 'rest', extra = {}) => Object.freeze({ t, o: 647.11, h: 648, l: 646.5, c: 647.2, v, rev: null, fin: src === 'final', src, ...extra })
const stateWith = (bars, extra = {}) => ({ ...initialState(K), bars: Object.freeze(bars), ...extra })
const frame = (t, v, mark) => ({
  type: ACTION.PUSH_FINAL, key: K,
  event: { sym: 'META', tf: '60', session: 'eth', rev: 9e12,
    bar: { t: t * 1000, o: 647.11, h: 648, l: 646.5, c: 647.2, v, final: true, ...(mark ? { rest_post_close: true } : {}) } },
})
const at = (st, t) => st.bars.find((b) => b.t === t)

describe('barStore: a stream final marked rest_post_close', () => {
  it('R1 never replaces the closed server row the chart painted (no repaint)', () => {
    const st = stateWith([row(H15, 1000), row(H16, 119202)])
    const out = reduce(st, frame(H16, 286780, true), ctx)
    expect(at(out, H16).v).toBe(119202)
    expect(out.bars).toBe(st.bars)
  })
  it('R2 nor a saved copy, nor a final already held', () => {
    for (const src of ['local', 'final']) {
      const st = stateWith([row(H15, 1000), row(H16, 119202, src)])
      expect(at(reduce(st, frame(H16, 286780, true), ctx), H16).v).toBe(119202)
    }
  })
  it('R3 fills a bucket the chart does not hold (a reconnect gap)', () => {
    const st = stateWith([row(H15, 1000)], { developing: Object.freeze({ t: H17, o: 1, h: 1, l: 1, c: 1, v: 1, rev: 1, src: 'push' }) })
    const got = at(reduce(st, frame(H16, 286780, true), ctx), H16)
    expect(got.v).toBe(286780)
    expect('_rpc' in got).toBe(false)
  })
  it('R4 closes the server row that was the answer\'s forming bar', () => {
    const st = stateWith([row(H15, 1000), row(H16, 50000)], { newestForming: Object.freeze({ t: H16, forming: true }) })
    expect(at(reduce(st, frame(H16, 286780, true), ctx), H16).v).toBe(286780)
  })
  it('R5 closes a developing bar of the bucket', () => {
    const st = stateWith([row(H15, 1000)], { developing: Object.freeze({ t: H16, o: 647.11, h: 647.5, l: 647, c: 647.2, v: 40000, rev: 1, src: 'push' }) })
    const out = reduce(st, frame(H16, 286780, true), ctx)
    expect(at(out, H16).v).toBe(286780)
  })
  it('R6 an unmarked final over a held server row is decided as before', () => {
    const st = stateWith([row(H15, 1000), row(H16, 119202)])
    expect(at(reduce(st, frame(H16, 286780, false), ctx), H16).v).toBe(286780)
  })
})
