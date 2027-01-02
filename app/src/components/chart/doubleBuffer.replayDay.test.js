// (2027-01-02, `uct.press.replayDay`) A TICKER PRESS WHILE A DATE REPLAY STANDS (chart/doubleBuffer). Change-date mode was made instant on
// 2026-11-27; the step bar of 2026-12-08 reports it as a running replay (`replay.mode`), and every press in it was the full redraw again.
//   R1 a standing replay refuses nothing by itself; ▶ (playing) does
//   R2 the key at '0', or the server's kill: refused as before, nothing mirrored
//   R3 the hidden chart is framed as anywhere else: the front's width, its replay lock
//   R4 a step moved the hidden chart's newest candle off the switch's pin: 'view-frame', and the mirror puts it back
//   R5 CONTROL: the same two charts outside a replay: as before
//   R6 flipDecision: another day shown (the step bar moved on since the hidden chart drew) is 'cutoff', whatever the bars say
//   R7 CONTROL: outside a replay the day shown is not asked
import { describe, it, expect, afterEach } from 'vitest'
import { viewParity, mirrorFrameFor, flipDecision } from './doubleBuffer'
import { __setPressReplayDayForTests, PRESS_REPLAY_DAY_KEY } from './pressSwitch'
import { __resetChartSpeedForTests, CHART_SPEED_COOKIE } from '../../lib/chartSpeed'

const clean = () => {
  __setPressReplayDayForTests(null)
  localStorage.removeItem(PRESS_REPLAY_DAY_KEY)
  document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`
  __resetChartSpeedForTests()
}
afterEach(clean)

// what the two charts say of themselves (StockChart replayMeta): the front holds the step bar, the hidden one never does
const STANDS = { can: true, mode: true, playing: false }
const PLAYS = { can: true, mode: true, playing: true }
const HIDDEN = { can: false, mode: false, playing: false }
// 160 candles on a 1000 px plot, the newest at the right margin (gap 5 %)
const PIN = { fromRight: 152, toRight: -8 }
const meta = (frame, replay, extra = {}) => ({ frame: { locked: false, lock: null, ...frame }, activeRange: null, priceAuto: true, replay,
  plotWidthPx: 1000, pinReserve: 0, rows: 6000, replayLock: null, ...extra })
const D = { tf: 'D' }

describe('a ticker press while a date replay stands', () => {
  it('R1 standing: the prepared chart; playing: the full redraw', () => {
    expect(viewParity(meta(PIN, STANDS), meta(PIN, HIDDEN), D)).toBe('ok')
    expect(viewParity(meta(PIN, PLAYS), meta(PIN, HIDDEN), D)).toBe('replay')
    expect(viewParity(meta(PIN, { mode: true, on: true }), meta(PIN, HIDDEN), D)).toBe('replay')
    expect(mirrorFrameFor(meta({ fromRight: 76, toRight: -4 }, PLAYS), meta(PIN, HIDDEN), D)).toBe(null)
    // every other rule is asked as before
    expect(viewParity(meta(PIN, STANDS, { priceAuto: false }), meta(PIN, HIDDEN), D)).toBe('view-price')
    expect(viewParity(meta(PIN, STANDS), meta({ fromRight: 76, toRight: -4 }, HIDDEN), D)).toBe('view-zoom')
    expect(viewParity(meta(PIN, STANDS), meta(PIN, HIDDEN, { rows: 100 }), D)).toBe('view-short')
  })

  it('R2 the key at 0, or the server\'s kill: refused, and nothing is mirrored', () => {
    const f = meta({ fromRight: 76, toRight: -4 }, STANDS), s = meta(PIN, HIDDEN)
    const before = () => { expect(viewParity(meta(PIN, STANDS), s, D)).toBe('replay'); expect(mirrorFrameFor(f, s, D)).toBe(null) }
    expect(viewParity(meta(PIN, STANDS), s, D), 'NON-VACUITY: on by itself').toBe('ok')
    localStorage.setItem(PRESS_REPLAY_DAY_KEY, '0'); __setPressReplayDayForTests(null)
    before()
    localStorage.setItem(PRESS_REPLAY_DAY_KEY, '1'); __setPressReplayDayForTests(null)
    expect(viewParity(meta(PIN, STANDS), s, D)).toBe('ok')
    document.cookie = `${CHART_SPEED_COOKIE}=0; path=/`; __resetChartSpeedForTests()
    before()
  })

  it('R3 the hidden chart is framed for it: the front\'s width, and its replay lock', () => {
    const wide = mirrorFrameFor(meta({ fromRight: 304, toRight: -16 }, STANDS), meta(PIN, HIDDEN), D)
    expect(wide).toMatchObject({ activeRange: null, locked: false, lock: null, replayLock: null })
    expect(wide.fromRight).toBeCloseTo(304, 6); expect(wide.toRight).toBeCloseTo(-16, 6)
    // a pan in the replay: the lock counts from the newest candle SHOWN, on both
    const rl = { barsFromRight: 1, width: 120 }
    const front = meta({ fromRight: 120, toRight: 0 }, STANDS, { replayLock: rl })
    expect(viewParity(front, meta(PIN, HIDDEN), D)).toBe('view-lock')
    const f = mirrorFrameFor(front, meta(PIN, HIDDEN), D)
    expect(f.replayLock).toEqual(rl)
    expect(viewParity(front, meta({ fromRight: f.fromRight, toRight: f.toRight }, HIDDEN, { replayLock: { ...rl } }), D)).toBe('ok')
  })

  it('R4 after a step the hidden chart stands off the pin: view-frame, and the mirror gives the pin', () => {
    // one more candle shown, the view kept: the newest candle is one nearer the edge, on both charts
    const stepped = { fromRight: 153, toRight: -7 }
    expect(viewParity(meta(stepped, STANDS), meta(stepped, HIDDEN), D)).toBe('view-frame')
    const f = mirrorFrameFor(meta(stepped, STANDS), meta(stepped, HIDDEN), D)
    expect(f.fromRight).toBeCloseTo(152, 6); expect(f.toRight).toBeCloseTo(-8, 6)
    expect(viewParity(meta(stepped, STANDS), meta({ fromRight: f.fromRight, toRight: f.toRight }, HIDDEN), D)).toBe('ok')
    // ...and ten steps, where the newest candle has walked to the edge itself
    const ten = { fromRight: 160, toRight: 0 }
    expect(viewParity(meta(ten, STANDS), meta(ten, HIDDEN), D)).toBe('view-frame')
    // the pin not known (a chart that does not say its plot or its reserve): as without a replay
    expect(viewParity(meta(stepped, STANDS), meta(stepped, HIDDEN, { pinReserve: null }), D)).toBe('ok')
  })

  it('R5 CONTROL: outside a replay the same two charts answer as before', () => {
    const stepped = { fromRight: 153, toRight: -7 }
    expect(viewParity(meta(stepped, HIDDEN), meta(stepped, HIDDEN), D)).toBe('ok')
    expect(viewParity(meta(PIN, HIDDEN), meta(PIN, HIDDEN), D)).toBe('ok')
  })
})

describe('the day the bars are cut at', () => {
  const settings = { look: 1 }
  const bars = [{ t: 1, o: 1, h: 2, l: 0, c: 1, v: 10 }, { t: 2, o: 1, h: 2, l: 0, c: 1, v: 10 }, { t: 3, o: 1, h: 2, l: 0, c: 1, v: 10 }]
  const want = (o) => ({ sym: 'BBB', tf: 'D', ext: false, settings, ...o })
  const report = (o) => ({ sym: 'BBB', tf: 'D', ext: false, settings, bars, ...o })
  const ask = (w, r) => flipDecision(want(w), report(r), () => bars, () => 'ok')
  const LOAD = '2026-03-20'
  it('R6 the same day shown: a flip; another one: cutoff, though the bars are the very same array', () => {
    expect(ask({ cutoff: LOAD, shown: '2026-03-02' }, { cutoff: LOAD, shown: '2026-03-02' })).toEqual({ flip: true, why: 'flip' })
    expect(ask({ cutoff: LOAD, shown: '2026-03-03' }, { cutoff: LOAD, shown: '2026-03-02' })).toEqual({ flip: false, why: 'cutoff' })
    expect(ask({ cutoff: LOAD, shown: '2026-03-02' }, { cutoff: LOAD, shown: '2026-03-03' })).toEqual({ flip: false, why: 'cutoff' })
    // the day shown not said: it is the load day (the replay as it starts)
    expect(ask({ cutoff: LOAD }, { cutoff: LOAD, shown: LOAD })).toEqual({ flip: true, why: 'flip' })
    expect(ask({ cutoff: LOAD, shown: LOAD }, { cutoff: LOAD })).toEqual({ flip: true, why: 'flip' })
    expect(ask({ cutoff: LOAD, shown: '2026-03-02' }, { cutoff: LOAD })).toEqual({ flip: false, why: 'cutoff' })
    // the day loaded to still comes first
    expect(ask({ cutoff: LOAD, shown: '2026-03-02' }, { cutoff: '2026-03-27', shown: '2026-03-02' })).toEqual({ flip: false, why: 'cutoff' })
  })
  it('R7 CONTROL: no replay, nothing asked', () => {
    expect(ask({}, {})).toEqual({ flip: true, why: 'flip' })
    expect(ask({ cutoff: null, shown: null }, { cutoff: null, shown: '2026-03-02' })).toEqual({ flip: true, why: 'flip' })
  })
})
