// (2027-01-02, `uct.press.handScale`) THE PREPARED CHART UNDER A PRICE SCALE THE MEMBER DRAGGED (chart/doubleBuffer: scaleStands).
// A press that changes the symbol or the timeframe lets go of the dragged range and keeps its proportions (the view lock's top / bottom), so
// the front's own scale is not asked; the hidden chart's must stand as that press leaves it. Every other rule is asked as before.
//   H1 a symbol press: 'ok' with the front dragged, the hidden chart on autoScale between the lock's margins
//   H2 each way the hidden chart's scale can be off: refused
//   H3 another lock on the hidden chart: 'view-lock' (not framed yet), whatever its scale
//   H4 the mirror asks for the scale (`vert`) when it does not stand, and only then
//   H5 a timeframe press, the same: lockedTfParity and tfMirrorFrameFor
//   H6 a scale that was never dragged: the same answers and the same frames with the key on and off
//   H7 the key at '0', the server's kill, or a chart that does not say how its scale stands: as before
//   H8 a date press keeps the dragged range: refused as before
//   H9 at a date (a symbol press): the scale is asked there too
import { describe, it, expect, afterEach } from 'vitest'
import { viewParity, mirrorFrameFor, tfViewParity, tfMirrorFrameFor, dateViewParity, viewDetail, mirrorStillFits } from './doubleBuffer'
import { __setPressHandScaleForTests, PRESS_HAND_SCALE_KEY } from './pressSwitch'
import { __resetChartSpeedForTests, CHART_SPEED_COOKIE } from '../../lib/chartSpeed'

afterEach(() => {
  __setPressHandScaleForTests(null)
  localStorage.removeItem(PRESS_HAND_SCALE_KEY)
  document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`
  __resetChartSpeedForTests()
})

const M = { top: 0.3, bottom: 0.25 }                  // the proportions the drag left
const DEF = { top: 0.1, bottom: 0.18 }                // the chart's own
const stand = (held, real = held || DEF, next = held) => ({ auto: true, pinned: false, held: held ? { ...held } : null, top: real.top, bottom: real.bottom, next: next ? { ...next } : null })
const dragged = (next, held = null) => ({ auto: false, pinned: true, held, top: DEF.top, bottom: DEF.bottom, next })
const meta = (frame, vert, extra = {}) => ({ frame: { locked: false, lock: null, ...frame }, activeRange: null,
  priceAuto: !!vert && vert.auto && !vert.pinned && vert.held == null, vert, replay: { on: false }, plotWidthPx: 1000, pinReserve: 0, rows: 6000, replayLock: null, ...extra })
// the newest bar at the right margin, 160 bars wide (a 1000 px plot: gap 5 %)
const PIN = { fromRight: 152, toRight: -8 }
// the drag's lock: the price axis alone, the time axis untouched
const vLock = (m = M) => ({ locked: true, lock: { anchorFrac: null, width: null, tf: null, top: m.top, bottom: m.bottom } })
// ...and with a zoom of the member's own, on 5m
const hvLock = (m = M) => ({ locked: true, lock: { anchorFrac: 0.95, width: 160, tf: '5', top: m.top, bottom: m.bottom } })

describe('a symbol press under a dragged price scale', () => {
  it('H1 the hidden chart between the lock\'s margins is what the switch draws: ok', () => {
    expect(viewParity(meta({ ...PIN, ...vLock() }, dragged(M)), meta({ ...PIN, ...vLock() }, stand(M)), { tf: '5' })).toBe('ok')
    expect(viewParity(meta({ ...PIN, ...hvLock() }, dragged(M)), meta({ ...PIN, ...hvLock() }, stand(M)), { tf: '5' })).toBe('ok')
    // after a reload: no pin on the front, its margins the lock's
    expect(viewParity(meta({ ...PIN, ...vLock() }, stand(M)), meta({ ...PIN, ...vLock() }, stand(M)), { tf: '5' })).toBe('ok')
    // dragged by less than the lock keeps (no lock): the switch fits the next chart between the chart's own margins
    expect(viewParity(meta(PIN, dragged(null)), meta(PIN, stand(null)), { tf: '5' })).toBe('ok')
  })
  it.each([
    ['its own margins still', stand(null, DEF, M)],
    ['the margins of another drag', stand({ top: 0.1, bottom: 0.5 })],
    ['the margins known, not yet the library\'s', stand(M, DEF)],
    ['not on autoScale', { ...stand(M), auto: false }],
    ['pinned to its last symbol\'s range', { ...stand(M), pinned: true }],
  ])('H2 the hidden chart\'s scale: %s: refused', (_, v) => {
    expect(viewParity(meta({ ...PIN, ...vLock() }, dragged(M)), meta({ ...PIN, ...vLock() }, v), { tf: '5' })).toBe('view-price')
  })
  it('H2b the front not dragged, the hidden chart still between a lock\'s margins (the scale was set back a moment ago): refused', () => {
    expect(viewParity(meta(PIN, stand(null)), meta({ ...PIN, ...vLock() }, stand(M)), { tf: '5' })).toBe('view-lock')
    expect(viewParity(meta(PIN, stand(null)), meta(PIN, stand(M)), { tf: '5' })).toBe('view-price')
  })
  it('H3 the hidden chart does not hold the front\'s lock yet: view-lock', () => {
    expect(viewParity(meta({ ...PIN, ...vLock() }, dragged(M)), meta(PIN, stand(null)), { tf: '5' })).toBe('view-lock')
    expect(viewParity(meta({ ...PIN, ...vLock() }, dragged(M)), meta({ ...PIN, ...vLock({ top: 0.1, bottom: 0.5 }) }, stand({ top: 0.1, bottom: 0.5 })), { tf: '5' })).toBe('view-lock')
  })
  it('H4 the mirror puts the hidden chart\'s scale with the lock, once', () => {
    const front = meta({ ...PIN, ...vLock() }, dragged(M))
    const f = mirrorFrameFor(front, meta(PIN, stand(null)), { tf: '5' })
    expect(f).toEqual({ fromRight: PIN.fromRight, toRight: PIN.toRight, activeRange: null, locked: true, lock: vLock().lock, replayLock: null, vert: true })
    expect(mirrorStillFits(f, front)).toBe(true)
    // the lock is there, the scale is not
    for (const v of [stand(M, DEF), { ...stand(M), auto: false }, { ...stand(M), pinned: true }]) {
      expect(mirrorFrameFor(front, meta({ ...PIN, ...vLock() }, v), { tf: '5' })?.vert, JSON.stringify(v)).toBe(true)
    }
    // the scale stands, the frame does not: framed, the scale not touched
    const moved = mirrorFrameFor(front, meta({ fromRight: 140, toRight: -20, ...vLock() }, stand(M)), { tf: '5' })
    expect(moved.fromRight).toBeCloseTo(152, 6); expect(moved.toRight).toBeCloseTo(-8, 6)
    expect('vert' in moved).toBe(false)
    // both stand
    expect(mirrorFrameFor(front, meta({ ...PIN, ...vLock() }, stand(M)), { tf: '5' })).toBe(null)
    // ...under a lock that frames the time axis too
    const wide = meta({ ...PIN, ...hvLock() }, dragged(M))
    expect(mirrorFrameFor(wide, meta({ ...PIN, ...hvLock() }, { ...stand(M), pinned: true }), { tf: '5' })).toMatchObject({ locked: true, lock: hvLock().lock, vert: true })
    expect(mirrorFrameFor(wide, meta({ ...PIN, ...hvLock() }, stand(M)), { tf: '5' })).toBe(null)
  })
})

describe('H5 a timeframe press under a dragged price scale', () => {
  const ctx = { tf: '15', fromTf: '5' }
  const front = () => meta({ ...PIN, ...hvLock() }, dragged(M))
  it('the hidden chart at the switch\'s pin, between the lock\'s margins: ok; anything less is refused', () => {
    expect(tfViewParity(front(), meta({ ...PIN, ...hvLock() }, stand(M)), ctx)).toBe('ok')
    expect(tfViewParity(front(), meta({ ...PIN, ...hvLock() }, stand(M, DEF)), ctx)).toBe('view-price')
    expect(tfViewParity(front(), meta({ ...PIN, ...hvLock() }, { ...stand(M), pinned: true }), ctx)).toBe('view-price')
    expect(tfViewParity(front(), meta(PIN, stand(null)), ctx)).toBe('view-lock')
  })
  it('the mirror: the lock, the pin and the scale; then nothing', () => {
    const f = tfMirrorFrameFor(front(), meta(PIN, stand(null)), ctx)
    expect(f).toMatchObject({ locked: true, lock: hvLock().lock, activeRange: null, replayLock: null, vert: true })
    expect(f.fromRight).toBeCloseTo(152, 6); expect(f.toRight).toBeCloseTo(-8, 6)
    expect(tfMirrorFrameFor(front(), meta({ ...PIN, ...hvLock() }, { ...stand(M), pinned: true }), ctx)?.vert).toBe(true)
    expect(tfMirrorFrameFor(front(), meta({ ...PIN, ...hvLock() }, stand(M)), ctx)).toBe(null)
  })
})

describe('everything else as before', () => {
  const lockH = { locked: true, lock: { anchorFrac: 0.95, width: 160, tf: '5', top: null, bottom: null } }
  const CASES = [
    ['alike', meta(PIN, stand(null)), meta(PIN, stand(null))],
    ['another width', meta({ fromRight: 76, toRight: -4 }, stand(null)), meta(PIN, stand(null))],
    ['a lock of the time axis alone', meta({ ...PIN, ...lockH }, stand(null)), meta({ ...PIN, ...lockH }, stand(null))],
    ['that lock only on the front', meta({ ...PIN, ...lockH }, stand(null)), meta(PIN, stand(null))],
    ['a replay on the front', meta(PIN, stand(null), { replay: { on: true } }), meta(PIN, stand(null))],
    ['short of the view', meta(PIN, stand(null)), meta(PIN, stand(null), { rows: 100 })],
  ]
  it.each(CASES)('H6 a scale that was never dragged, %s: the key changes nothing', (_, f, s) => {
    const all = () => JSON.stringify([viewParity(f, s, { tf: '5' }), mirrorFrameFor(f, s, { tf: '5' }), mirrorFrameFor(f, s, { tf: '5', restate: true }),
      tfViewParity(f, s, { tf: '15', fromTf: '5' }), tfMirrorFrameFor(f, s, { tf: '15', fromTf: '5' })])
    __setPressHandScaleForTests(true); const on = all()
    __setPressHandScaleForTests(false); const off = all()
    expect(on).toBe(off)
    expect(on).not.toContain('vert')
  })
  it('H7 the key at 0, the server\'s kill, a chart that does not say how its scale stands: refused, and nothing mirrored', () => {
    const f = meta({ ...PIN, ...vLock() }, dragged(M)), s = meta({ ...PIN, ...vLock() }, stand(M)), far = meta(PIN, stand(null))
    const before = (a, b, c) => { expect(viewParity(a, b, { tf: '5' })).toBe('view-price'); expect(mirrorFrameFor(a, c, { tf: '5' })).toBe(null) }
    expect(viewParity(f, s, { tf: '5' }), 'NON-VACUITY: on by itself').toBe('ok')
    localStorage.setItem(PRESS_HAND_SCALE_KEY, '0'); __setPressHandScaleForTests(null)
    before(f, s, far)
    localStorage.setItem(PRESS_HAND_SCALE_KEY, '1'); __setPressHandScaleForTests(null)
    expect(viewParity(f, s, { tf: '5' })).toBe('ok')
    document.cookie = `${CHART_SPEED_COOKIE}=0; path=/`; __resetChartSpeedForTests()
    before(f, s, far)
    document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`; __resetChartSpeedForTests()
    before({ ...f, vert: undefined }, s, far)
    before(f, { ...s, vert: undefined }, { ...far, vert: undefined })
  })
  it('H8 a date press keeps the symbol, the timeframe and the dragged range: refused', () => {
    const want = { date: '2020-03-20', width: 160 }
    const at = { anchor: want, anchorFrame: { fromRight: 3152, toRight: 2992 }, anchorEarliest: false }
    const s = (v, extra = {}) => meta({ fromRight: 3152, toRight: 2992, ...vLock() }, v, { ...at, ...extra })
    expect(dateViewParity(meta({ ...PIN, ...vLock() }, dragged(M)), s(stand(M)), want)).toBe('view-price')
    expect(dateViewParity(meta(PIN, stand(null)), meta({ fromRight: 3152, toRight: 2992 }, stand(null), at), want), 'NON-VACUITY').toBe('ok')
  })
  it('H9 at a date the next symbol is framed by it, and its scale as everywhere', () => {
    const at = { anchor: { date: '2020-03-20', width: 160 }, anchorFrame: { fromRight: 3152, toRight: 2992 }, anchorEarliest: false }
    const f = meta({ fromRight: 3152, toRight: 2992, ...vLock() }, dragged(M), at)
    // (the locks frame nothing at a date: a lock only the front holds is no bar there, its margins are)
    expect(viewParity(f, meta({ fromRight: 3152, toRight: 2992, ...vLock() }, stand(M), at), { tf: 'D' })).toBe('ok')
    expect(viewParity(f, meta({ fromRight: 3152, toRight: 2992 }, stand(null), at), { tf: 'D' })).toBe('view-price')
    expect(mirrorFrameFor(f, meta({ fromRight: 3152, toRight: 2992 }, stand(null), at), { tf: 'D' }), 'never over a date').toBe(null)
  })
  it('what a refusal compared names the scales', () => {
    const d = viewDetail(meta({ ...PIN, ...vLock() }, dragged(M)), meta(PIN, stand(null)), { tf: '5' })
    expect(d.front.vert).toMatchObject({ pinned: true, next: M })
    expect(d.shadow.vert).toMatchObject({ auto: true, held: null })
  })
})
