// app/src/components/chart/engine/customStatCompute.script.test.js
//
// ⭐⭐ (2026-12-27) A JAVASCRIPT INDICATOR'S NUMBER AS A HEADER STAT. Held to the REAL sandbox and the registry's own
// compute: the header's number is the column the chart draws for that output, on the newest bar.
//   H1 a line and a reading of a chart-bars-only program are offered, and the value is the run's own newest value
//   H2 the stat's own settings are the run's
//   H3 a marker, candles, a guide and a helper are refused with their sentence, and never offered
//   H4 a program that reads UCT data, another symbol, a higher timeframe or a typed symbol is refused
//   H5 a run in flight is PENDING, is not remembered, and the next ask (the run landed) answers
//   H6 a program that throws is refused with its own reason, never a number
//   H7 the lane's last picture (a newer run in flight) is shown and not remembered: the landed run replaces it
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import * as shipped from './nativeRegistry'
import { computeCustomStat, computeCustomStats, customStatOutputs, customStatDefRefusal, customStatOutputRefusal,
  CUSTOM_STAT_STATES as S } from './customStatCompute'
import { resetScriptColumns, warmScriptLane, forgetScriptSandboxForTests } from './scriptColumns'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer'
import { HOST_PENDING_KEY } from './hostLaneAsync.js'
import './jsLane/install.js'

const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 + i }))
const CTX = { sym: 'AAPL', tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false }

let Q
const defOf = (source, id = 'u_hdrstat00001') => {
  const meta = runScript(Q, source, { bars: BARS.slice(-1), data: {} }).meta
  return definitionFromScript({ source, data: meta.data || [] }, meta, { id })
}
const registryWith = (def) => ({ ...shipped, getDefinition: (id) => (id === def.id ? def : shipped.getDefinition(id)) })
const entry = (def, plotKey, inputs = {}) => ({ id: 's1', defId: def.id, plotKey, inputs })

const OWN = `indicator({
  name: 'Range pct', pane: 'own',
  inputs: { len: { type: 'int', default: 3, min: 1, max: 50 } },
  outputs: { avg: { type: 'line', decimals: 1 }, spread: { type: 'value', legend: true }, up: { type: 'marker' },
    helper: { type: 'value' }, mid: { type: 'hline', price: 50 } },
  compute(bar) {
    const a = bar.ta.sma('close', bar.input.len)
    return { avg: a, spread: bar.high - bar.low, up: bar.close > bar.open, helper: 1 }
  },
})`

beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('a JavaScript indicator as a header stat', () => {
  it('H1 offers its number outputs, and the value is the run\'s own on the newest bar', () => {
    const def = defOf(OWN)
    const reg = registryWith(def)
    expect(customStatDefRefusal(def, reg)).toBe(null)
    expect(customStatOutputs(def, reg).map((o) => o.key)).toEqual(['avg', 'spread'])
    const cols = reg.computeFor(def, BARS, {}, CTX)
    const got = computeCustomStat(entry(def, 'avg'), BARS, CTX, reg)
    expect(got.state).toBe(S.VALUE)
    expect(got.value).toBe(Number(cols.avg[BARS.length - 1]))
    expect(got.value).toBe((158 + 159 + 160) / 3)
    expect(got.text).toBe('159.0')                                   // the output's own decimals
    expect(computeCustomStat(entry(def, 'spread'), BARS, CTX, reg)).toMatchObject({ state: S.VALUE, value: 3 })
  })

  it('H2 the stat\'s own settings are the run\'s', () => {
    const def = defOf(OWN)
    const got = computeCustomStat(entry(def, 'avg', { len: 1 }), BARS, CTX, registryWith(def))
    expect(got).toMatchObject({ state: S.VALUE, value: 160 })
  })

  it('H3 a marker, a guide and a helper are refused with their sentence', () => {
    const def = defOf(OWN)
    const reg = registryWith(def)
    expect(customStatOutputRefusal(def, 'up', reg)).toBe('This output is a marker, not a number on every bar.')
    expect(customStatOutputRefusal(def, 'mid', reg)).toBe('This is a guide line, which carries no value per bar.')
    expect(customStatOutputRefusal(def, 'helper', reg)).toBe('This is a helper column the indicator does not show.')
    expect(computeCustomStat(entry(def, 'up'), BARS, CTX, reg)).toMatchObject({ state: S.REFUSED, text: 'n/a' })
    const candles = defOf(`indicator({ outputs: { k: { type: 'candles' } }, compute(bar) { return { k: { open: bar.open, high: bar.high, low: bar.low, close: bar.close } } } })`, 'u_hdrstat00002')
    expect(customStatOutputs(candles, registryWith(candles))).toEqual([])
  })

  it('H4 a program that reads beside the chart\'s bars is refused: UCT data, a symbol, a timeframe, a typed symbol', () => {
    const SAID = 'This indicator reads UCT data, another symbol or another timeframe, which the header cannot supply.'
    const reads = [
      `indicator({ data: ['CBOE:VVIX'], outputs: { a: {} }, compute(bar) { return { a: bar.data('CBOE:VVIX') } } })`,
      `indicator({ symbols: ['SPY'], outputs: { a: {} }, compute(bar) { return { a: bar.symbol('SPY', 'close') } } })`,
      `indicator({ timeframes: ['W'], outputs: { a: {} }, compute(bar) { return { a: bar.tf('W', 'close') } } })`,
      `indicator({ inputs: { s: { type: 'symbol', default: 'SPY' } }, outputs: { a: {} }, compute(bar) { return { a: bar.symbol(bar.input.s, 'close') } } })`,
    ]
    reads.forEach((source, i) => {
      const def = defOf(source, `u_hdrstatr000${i}`)
      const reg = registryWith(def)
      expect(customStatDefRefusal(def, reg), source).toBe(SAID)
      expect(customStatOutputs(def, reg), source).toEqual([])
      expect(computeCustomStat(entry(def, 'a'), BARS, CTX, reg)).toMatchObject({ state: S.REFUSED, text: 'n/a', reason: SAID })
    })
    // a symbol setting alone says so too (a document whose setting holds no ticker yet lists no symbol)
    const typed = defOf(reads[3], 'u_hdrstatr0009')
    expect(typed.inputs[0].scriptRead).toBe('symbol')
    const bare = { ...typed, compute: { ...typed.compute, symbols: undefined } }
    expect(customStatDefRefusal(bare, registryWith(bare))).toBe(SAID)
  })

  it('H5 a run in flight is PENDING and is not remembered: the next ask answers', async () => {
    const def = defOf(OWN)
    const reg = registryWith(def)
    forgetScriptSandboxForTests()
    const bars = BARS.slice()
    const first = computeCustomStats([entry(def, 'avg')], bars, CTX, reg)['cx:s1']
    expect(first).toMatchObject({ state: S.PENDING, text: '—' })
    await warmScriptLane()
    const next = computeCustomStats([entry(def, 'avg')], bars, CTX, reg)['cx:s1']      // the SAME bars array
    expect(next).toMatchObject({ state: S.VALUE, text: '159.0' })
  })

  it('H7 the last picture while a newer run is in flight is shown, and the landed run replaces it on the same bars', () => {
    const def = defOf(OWN)
    const n = BARS.length
    let landed = false
    const stale = Object.defineProperty({ avg: Float64Array.from({ length: n }, () => 7) }, HOST_PENDING_KEY, { value: { stale: true }, enumerable: false })
    const reg = { ...registryWith(def), computeFor: () => (landed ? { avg: Float64Array.from({ length: n }, () => 9) } : stale) }
    const bars = BARS.slice()
    expect(computeCustomStats([entry(def, 'avg')], bars, CTX, reg)['cx:s1']).toMatchObject({ state: S.VALUE, value: 7 })
    landed = true
    expect(computeCustomStats([entry(def, 'avg')], bars, CTX, reg)['cx:s1']).toMatchObject({ state: S.VALUE, value: 9 })
    // ⛔ CONTROL: a settled answer IS remembered (the same bars compute nothing again)
    landed = false
    expect(computeCustomStats([entry(def, 'avg')], bars, CTX, reg)['cx:s1']).toMatchObject({ state: S.VALUE, value: 9 })
  })

  it('H6 a program that throws is refused with its reason, never a number', () => {
    const def = defOf(`indicator({ outputs: { a: {} }, compute(bar) { if (bar.index > 5) throw new Error('boom'); return { a: 1 } } })`, 'u_hdrstat00009')
    const got = computeCustomStat(entry(def, 'a'), BARS, CTX, registryWith(def))
    expect(got.state).toBe(S.REFUSED)
    expect(got.text).toBe('n/a')
    expect(got.reason).toContain('boom')
  })
})
