import { beforeAll, describe, it, expect } from 'vitest'
import { translatePine } from './pine.js'
import { paste, openDoor, walk } from '../runtime/__tests__/memberDoorRun.js'

// ─── ⭐⭐ REQ (coverage unit `request.security`, 2026-11-16) — REQUESTS THE HOST CAN RESOLVE BEFORE BAR 0 ──
//
// Each shape below names one symbol or one timeframe that is known before the first bar — a `simple` /
// `input` value by Pine's own definition — and was refused "could not be resolved to one symbol and one
// servable timeframe". Each is read only as far as the reference sentence quoted beside it, and each has a
// CONTROL that stays refused, so the rail cannot pass by reading everything.
//   * an empty symbol: `request.security`, `symbol`: "Use an empty string or `syminfo.tickerid` to request
//     data using the chart's symbol";
//   * `ticker.modify(<symbol>)` with nothing modified: "If session is not given, then `syminfo.session` value
//     is used", "If adjustment is not given, then default adjustment value is used";
//   * a `session` / `gaps` / `lookahead` CONSTANT written through a plain binding is that constant.
// The served trees are the existing `sym` / identity / `tf_merge` nodes, whose readings are witnessed
// (`vw-other-symbol-rddt-1d-2026-09-30` O02 / O03; engine 55's merge captures).

const src = (body, v = 5) => `//@version=${v}\n${v >= 5 ? 'indicator' : 'study'}("t")\n${body}\n`
const treeOf = (out) => {
  expect(out.refusal, out.refusal && out.refusal.message).toBe(null)
  const first = out.outputs.find((o) => o.refusal === null)
  expect(first, `no output translated: ${JSON.stringify(out.outputs.map((o) => o.refusal && o.refusal.message))}`).toBeTruthy()
  return first.ast
}
const refusedAt = (out) => {
  const o = out.outputs.find((x) => x.refusal) || {}
  return (o.refusal || out.refusal || {}).guard
}
const CLOSE = { type: 'series', name: 'close' }

describe('REQ (a) — the symbol, known before bar 0', () => {
  it('⭐ an empty symbol is the chart\'s own: the identity', () => {
    expect(treeOf(translatePine(src("plot(request.security('', timeframe.period, close))")))).toEqual(CLOSE)
    expect(treeOf(translatePine(src("s = input.symbol('')\nplot(request.security(s, timeframe.period, close))")))).toEqual(CLOSE)
  })

  it('⭐ `ticker.modify(<symbol>)` with nothing modified is that symbol', () => {
    expect(treeOf(translatePine(src("plot(request.security(ticker.modify(input.symbol('SPY')), timeframe.period, close))"))))
      .toEqual({ type: 'sym', value: 'SPY', args: [CLOSE] })
    expect(treeOf(translatePine(src("plot(request.security(ticker.modify(syminfo.tickerid), timeframe.period, close))"))))
      .toEqual(CLOSE)
  })

  it('⛔ CONTROL: `ticker.modify` that modifies (a session, an adjustment) stays refused', () => {
    expect(refusedAt(translatePine(src(
      "plot(request.security(ticker.modify(syminfo.tickerid, session.extended), timeframe.period, close))")))).toBe('pine:request')
    expect(refusedAt(translatePine(src(
      "plot(request.security(ticker.modify('SPY', adjustment = adjustment.dividends), timeframe.period, close))")))).toBe('pine:request')
  })

  it('(engine 152) a v3 / v4 `input(…, type = input.symbol)` hands over its default, as `input.symbol` does', () => {
    // ⚰️ withdrawn on 2026-11-16 because pmax-explorer's own average then graded DIVERGE on SPY: the bench had dropped SPY's earlier
    // history (`ourSide.js::drawsFromOtherSymbol`), the engine had not changed a bar
    const want = treeOf(translatePine(src("plot(security('SPY', timeframe.period, close))", 4)))
    expect(want).toBeTruthy()
    for (const [kind, v] of [['input.symbol', 4], ['input.string', 4], ['symbol', 3], ['string', 3]]) {
      const tf = v === 4 ? 'timeframe.period' : 'period'
      expect(treeOf(translatePine(src(`s = input('SPY', type = ${kind})\nplot(security(s, ${tf}, close))`, v))), kind).toEqual(want)
    }
  })
  it('⛔ any other `type` is its own declaration, and so is a word the version does not have', () => {
    for (const [kind, v] of [['input.resolution', 4], ['input.source', 4], ['symbol', 4], ['input.symbol', 5], ['resolution', 3]]) {
      expect(refusedAt(translatePine(src(`s = input('SPY', type = ${kind})\nplot(${v === 5 ? 'request.' : ''}security(s, ${v === 3 ? 'period' : 'timeframe.period'}, close))`, v))), `${kind} v${v}`).toBeTruthy()
    }
  })
})

describe('REQ (a) — constants written through a plain binding', () => {
  it('⭐ `session = isess` with `isess = session.regular` is the regular session', () => {
    expect(treeOf(translatePine(src(
      "isess = session.regular\nt = tickerid(syminfo.prefix, syminfo.ticker, session = isess)\nplot(security(t, 'W', close))", 4))).type)
      .toBe('tf_merge')
  })

  it('⛔ CONTROL: `isess = session.extended` stays refused (another series)', () => {
    expect(refusedAt(translatePine(src(
      "isess = session.extended\nt = tickerid(syminfo.prefix, syminfo.ticker, session = isess)\nplot(security(t, 'W', close))", 4))))
      .toBe('pine:request')
  })

  it('⭐ `lookahead = la` with `la = barmerge.lookahead_on` is look-ahead on (`tf_live`)', () => {
    expect(treeOf(translatePine(src(
      "la = barmerge.lookahead_on\nplot(request.security(syminfo.tickerid, 'W', close, lookahead = la))"))).type).toBe('tf_live')
  })

  it('⛔ CONTROL: a `barmerge.gaps_*` constant in the `lookahead` slot is not read (Q-REQ2)', () => {
    expect(refusedAt(translatePine(src(
      "la = barmerge.gaps_on\nplot(request.security(syminfo.tickerid, 'W', close, lookahead = la))")))).toBe('pine:request')
  })
})

// ⭐ ENGINE 135 — `hist-check-37` read a request over a value built up from bar to bar, so the bare spelling is served as well
// (it was refused by name, Q-REQ4). Each is held to its v5 spelling.
describe('REQ (b) — a v3 / v4 bare `security(…)` over a value the script builds up is the request it spells', () => {
  const CHART = walk(3, 90)
  const plotOf = (text) => {
    const r = paste(text, { bars: CHART, tf: 'D' })
    expect(r.reason || '').toBe('')
    expect(r.errors).toEqual({})
    expect(r.plots[0].filter(Number.isFinite).length).toBeGreaterThan(40)
    return r.plots[0]
  }
  const state = (nz) => `x = 0.0\nx := ${nz}(x[1]) + (close > open ? 1 : 0)\n`
  beforeAll(openDoor)
  it.each([['period', 'timeframe.period'], ['"W"', '"W"']])('at %s', (old, now) => {
    const want = plotOf(`//@version=5\nindicator("t")\n${state('nz')}plot(request.security(syminfo.tickerid, ${now}, x))\n`)
    expect(plotOf(`//@version=3\nstudy("t")\n${state('nz')}plot(security(tickerid, ${old}, x))\n`)).toEqual(want)
    expect(plotOf(`//@version=4\nstudy("t")\n${state('nz')}plot(security(syminfo.tickerid, ${now}, x))\n`)).toEqual(want)
  })
  it('`sma` of it at the chart\'s own period is `sma` of it', () => {
    expect(plotOf(`//@version=3\nstudy("t")\n${state('nz')}plot(security(tickerid, period, sma(x, 3)))\n`))
      .toEqual(plotOf(`//@version=3\nstudy("t")\n${state('nz')}plot(sma(x, 3))\n`))
  })
})
