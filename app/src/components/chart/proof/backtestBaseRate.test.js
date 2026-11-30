// app/src/components/chart/proof/backtestBaseRate.test.js
//
// G7 (pillar 4): a signal's history against its base rate, on hand-built bars with known answers.
//
//   ZIGZAG  close = 100 + (i % 10), low = close, 200 bars; a signal on every bar with i % 10 == 0 (the bottom).
//     h=5:  every signal rises +5% (100 -> 105), never dips: rose 100%, avg +5%, drawdown 0.
//           every bar: a bar at phase k rises iff k < 5; bars 0..194 hold 100 such bars of 195 => 100/195.
//     h=10: the close 10 bars on is the same close: rose 0% (strictly above), avg 0, base the same.
//     h=20: signals at 0..170 have 20 bars after them: 18 signals.
//   SPARSE a signal every 30 bars: 7 signals, so "too few" by name, never a number.
//   LOOK-AHEAD the bar after the window is crashed to 1: no statistic may move.
//   REPAINT a repainting proof withholds everything; a not-checked proof is computed and labelled.
import { describe, it, expect } from 'vitest'
import {
  backtestColumn, backtestOf, forwardStats, signalOnsets, signalOutputsOf, trustOf, rateText,
  MIN_SIGNALS, TRUST, STATUS,
} from './backtestBaseRate'
import { firedSeries } from '../builder/inspect/expectations'

const N = 200
const zigzag = (n = N) => Array.from({ length: n }, (_, i) => {
  const c = 100 + (i % 10)
  return { t: `2026-01-01T${i}`, o: c, h: c, l: c, c }
})
const every = (period, n = N) => Array.from({ length: n }, (_, i) => (i % period === 0 ? 1 : 0))
const markerCol = (period, n = N) => Array.from({ length: n }, (_, i) => (i % period === 0 ? 101.5 : NaN))
const CLEAN_PROOF = {
  repaint: { mode: 'non-repainting', plots: [], why: '' },
  pointInTime: { state: 'yes', why: 'Every bar reads only bars at or before itself.' },
}

describe('G7 forward statistics against the base rate (zigzag, a signal at every bottom)', () => {
  const r = backtestColumn({ bars: zigzag(), values: every(10) })
  const at = (h) => r.horizons.find((x) => x.h === h)

  it('counts 20 signals, and the exact rates at 5 bars', () => {
    expect(r.signals).toBe(20)
    const h5 = at(5)
    expect(h5.status).toBe(STATUS.OK)
    expect(h5.signal.count).toBe(20)
    expect(h5.signal.hitRate).toBe(1)
    expect(h5.signal.avgMove).toBeCloseTo(0.05, 12)
    expect(h5.signal.avgDrawdown).toBe(0)
    expect(h5.signal.worstDrawdown).toBe(0)
    expect(h5.base.count).toBe(195)
    expect(h5.base.hitRate).toBeCloseTo(100 / 195, 12)
    // the worst entry is the top (109): its next 5 bars reach 100
    expect(h5.base.worstDrawdown).toBeCloseTo(100 / 109 - 1, 12)
  })

  it('a flat outcome is not a rise (10 bars on is the same close)', () => {
    const h10 = at(10)
    expect(h10.signal.hitRate).toBe(0)
    expect(h10.signal.avgMove).toBe(0)
    expect(h10.base.hitRate).toBe(0)
  })

  it('only signals with the whole window after them are counted (20 bars: 18 signals)', () => {
    expect(at(20).signal.count).toBe(18)
  })

  it('a marker column (a value where it draws, nothing elsewhere) gives the same answer', () => {
    const m = backtestColumn({ bars: zigzag(), values: markerCol(10) })
    expect(m.horizons.map((x) => x.signal)).toEqual(r.horizons.map((x) => x.signal))
  })

  it('a run of fired bars is ONE signal (its onset)', () => {
    const run = every(10).map((v, i) => (i % 10 === 1 ? 1 : v))
    expect(signalOnsets(firedSeries(run))).toEqual(signalOnsets(firedSeries(every(10))))
  })

  it('the base rate is only bars the indicator answers on (warm-up excluded)', () => {
    const warm = every(10).map((v, i) => (i < 20 ? NaN : v))
    const w = backtestColumn({ bars: zigzag(), values: warm })
    expect(w.horizons[0].base.count).toBe(175)
  })
})

describe('G7 never looks ahead', () => {
  it('a crash on the bar after every window moves no statistic', () => {
    const bars = zigzag()
    const before = backtestColumn({ bars, values: every(10) })
    // signal bars are 0, 10, ...; at h=5 the window ends at i+5; bar i+6 is after it
    const crashed = bars.map((b, i) => (i % 10 === 6 ? { ...b, l: 1, c: 1, o: 1, h: 1 } : b))
    const fwd = forwardStats(crashed, signalOnsets(firedSeries(every(10))), 5)
    expect(fwd).toEqual(before.horizons[0].signal)
  })

  it('the entry is the signal bar\'s own close (a later bar\'s close is not the entry)', () => {
    const bars = zigzag()
    const lifted = bars.map((b, i) => (i % 10 === 1 ? { ...b, c: 500, o: 500, h: 500, l: 500 } : b))
    // the window now holds a high spike at i+1; with the entry at bar i's close the move is still +5%
    const fwd = forwardStats(lifted, [0, 10, 20], 5)
    expect(fwd.avgMove).toBeCloseTo(0.05, 12)
    expect(fwd.avgDrawdown).toBe(0)
  })

  it('the bars inside the window are read (a dip at i+5 is the drawdown)', () => {
    const bars = zigzag().map((b, i) => (i % 10 === 5 ? { ...b, l: 90 } : b))
    const fwd = forwardStats(bars, [0], 5)
    expect(fwd.worstDrawdown).toBeCloseTo(-0.1, 12)
  })
})

describe('G7 too few signals is said by name, never a number', () => {
  it('7 signals: every horizon refuses', () => {
    const r = backtestColumn({ bars: zigzag(), values: every(30) })
    expect(r.signals).toBe(7)
    for (const h of r.horizons) {
      expect(h.status).toBe(STATUS.TOO_FEW)
      expect(h.signal).toBeUndefined()
      expect(h.base).toBeUndefined()
      expect(h.reason).toMatch(/too few signals/)
      expect(h.reason).toContain(`${MIN_SIGNALS} are needed`)
    }
  })

  it('exactly the floor is a number', () => {
    const r = backtestColumn({ bars: zigzag(100), values: every(10, 100) })
    expect(r.horizons[0].signal.count).toBe(10)
    expect(r.horizons[0].status).toBe(STATUS.OK)
  })
})

describe('G7 a hit rate is never printed without its base rate', () => {
  it('rateText prints both, every kind', () => {
    const r = backtestColumn({ bars: zigzag(), values: every(10) }).horizons[0]
    expect(rateText('rose', r.signal, r.base)).toBe('100.0% rose (every bar: 51.3%)')
    expect(rateText('move', r.signal, r.base)).toMatch(/^\+5\.00% avg \(every bar: /)
    expect(rateText('drawdown', r.signal, r.base)).toMatch(/\(every bar: -.*worst -8\.26%\)$/)
  })
})

describe('G7 trust is read off G10, and a repainting signal is withheld', () => {
  const def = { plots: [{ key: 'sig', style: 'line' }, { key: 'ma', style: 'line' }] }
  const ma = zigzag().map((b) => b.c)
  const outputs = [{ key: 'sig', title: 'Buy', values: every(10) }, { key: 'ma', title: 'MA', values: ma }]

  it('only signal outputs are tested (a moving average is not a signal)', () => {
    expect(signalOutputsOf(def, outputs).map((o) => o.key)).toEqual(['sig'])
    const mk = { plots: [{ key: 'ma', style: 'markers' }] }
    expect(signalOutputsOf(mk, [outputs[1]]).map((o) => o.key)).toEqual(['ma'])
    const marked = { plots: [], meta: { expectations: [{ t: 1, symbol: 'X', tf: 'D', output: 'ma', expect: true }] } }
    expect(signalOutputsOf(marked, [outputs[1]]).map((o) => o.key)).toEqual(['ma'])
  })

  it('a clean proof: trusted, computed', () => {
    const r = backtestOf(def, outputs, zigzag(), { proof: CLEAN_PROOF })
    expect(r.trust).toBe(TRUST.TRUSTED)
    expect(r.columns[0].horizons[0].signal.hitRate).toBe(1)
  })

  it('a FORMING-bar repaint withholds every number, with the reason', () => {
    const proof = {
      repaint: { mode: 'preview-repaints', plots: [{ label: 'Buy' }], why: 'reads the forming bar' },
      pointInTime: { state: 'no', why: 'Buy reads bars after the one it is drawn on, so on a past bar it shows information that was not public yet.' },
    }
    const r = backtestOf(def, outputs, zigzag(), { proof })
    expect(r.trust).toBe(TRUST.WITHHELD)
    expect(r.why).toMatch(/^Withheld: this indicator repaints/)
    expect(r.why).toContain('not public yet')
    expect(r.columns).toEqual([{ key: 'sig', title: 'Buy' }])
  })

  it('a snapshot read (not point in time) is withheld too', () => {
    const t = trustOf({ repaint: { mode: 'non-repainting' }, pointInTime: { state: 'no', why: 'It reads a snapshot.' } })
    expect(t.trust).toBe(TRUST.WITHHELD)
  })

  it('repaint not checked: computed, labelled not proven', () => {
    const proof = { repaint: { mode: 'not-checked', why: 'hand-written code' }, pointInTime: { state: 'not-checked', why: 'x' } }
    const r = backtestOf(def, outputs, zigzag(), { proof })
    expect(r.trust).toBe(TRUST.CAUTION)
    expect(r.why).toMatch(/^Not proven: repainting was not checked/)
    expect(r.columns[0].horizons[0].status).toBe(STATUS.OK)
  })
})
