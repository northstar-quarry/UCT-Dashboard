// ⛔ (2026-12-04, production wire) A STREAM ROW BUILT FROM PART OF ITS BUCKET NEVER REPLACES THE SERVER'S ROW, and the
// server's fuller row replaces it (reducer `_wins`). The values are the ones captured: IWM, the 11:30 ET hour.
//   P1 held server row (volume 1,666,081), then the stream's `final` (volume 475,381, with a rev): the server row stays
//   P2 held stream `final` (partial), then the server row: the server row replaces it
//   P3 a stream `final` with MORE volume than the held server row (the server answered mid-bucket) still replaces it
//   P4 equal volumes: decided as before (the frame with a rev replaces the server row)
import { describe, it, expect } from 'vitest'
import { initialState, __mergeRowsForTests } from './reducer'
import { keyOf } from './types'

const T = 1796401800
const server = Object.freeze({ t: T, o: 276.88, h: 277.915, l: 276.55, c: 277.1581, v: 1666081, rev: null, fin: false, src: 'rest' })
const partial = { t: T, o: 277.48, h: 277.66, l: 277.14, c: 277.1581, v: 475381, rev: 1796414824032, fin: true, src: 'final' }
const stateWith = (row) => ({ ...initialState(keyOf({ sym: 'IWM', tf: '60', session: 'rth' })), bars: Object.freeze([row]) })

describe('barStore merge: a stream row built from part of its bucket', () => {
  it('P1 never replaces the server row already held', () => {
    const st = stateWith(server)
    const out = __mergeRowsForTests(st, [{ ...partial }])
    expect(out).toBe(st.bars)
    expect(out[0].o).toBe(276.88)
  })
  it('P1b nor does a pushed or ticked row holding less volume', () => {
    for (const src of ['push', 'tick']) {
      const st = stateWith(server)
      expect(__mergeRowsForTests(st, [{ ...partial, src }])[0].v).toBe(1666081)
    }
  })
  it('P2 is replaced by the server row that arrives after it', () => {
    const st = stateWith(Object.freeze({ ...partial }))
    const out = __mergeRowsForTests(st, [{ ...server }])
    expect(out[0].o).toBe(276.88)
    expect(out[0].v).toBe(1666081)
    expect(out[0].src).toBe('rest')
  })
  it('P3 a stream final holding MORE volume than the held server row replaces it', () => {
    const st = stateWith(Object.freeze({ ...server, v: 900000, h: 277.5 }))
    const whole = { ...partial, o: 276.88, h: 277.915, l: 276.55, v: 1666081 }
    const out = __mergeRowsForTests(st, [whole])
    expect(out[0].v).toBe(1666081)
    expect(out[0].src).toBe('final')
  })
  it('P4 equal volumes are decided as before: the frame with a rev replaces the server row', () => {
    const st = stateWith(server)
    const out = __mergeRowsForTests(st, [{ ...partial, v: 1666081, h: 278 }])
    expect(out[0].h).toBe(278)
  })
})
