// app/src/components/chart/engine/ast/pineIntradayRequestAgnostic.test.js
//
// ─── ⭐⭐ E105 (2026-11-28) — A PINE `request.security` OF MINUTES, TRANSLATED BY THE MEMBER DOOR, DRAWS ABOVE AN INTRADAY CHART
//
// The member door translates a member's Pine ONCE, without the chart, for a default daily base (`basePeriodOf`). On that
// base `request.security(syminfo.tickerid, "60", x)` read as a LOWER timeframe, and the lower-timeframe lane refuses it
// (`lower-tf:store-unmeasured`), so the write-capability eval's w02 / w19 written as Pine were refused at the door on
// every chart, while the same reads written as a formula drew (#3057). Three things stood in the way, each railed here:
//   1. `translatePine`'s resolvers were never handed `intradayHtfReads` (only the runtime lane's were);
//   2. a resolver not told the chart decided placement from its default daily base (`chartAgnosticIntradayRead`);
//   3. every request was gated to the daily base it was translated for (C49, `requestBaseNode`), which made the value
//      `na` everywhere but a daily chart. A read of minutes is no statement about a daily chart: it carries no gate,
//      and the evaluator places it on each chart (`interpret.js`).
// ⛔ Only an ADDITION: where the lower-timeframe lane would serve the request it keeps that reading; a screen (daily
// bars) keeps its refusal; a resolver told the chart keeps its own decision.
import { describe, it, expect, afterEach } from 'vitest'
import { translatePine } from './pine.js'
import { interpret, withheldReadMask } from './interpret.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'

afterEach(() => { registry.uninstallUserDefinition('u_e105') })

const PLAIN = '//@version=5\nindicator("p")\ne1 = request.security(syminfo.tickerid, "60", ta.ema(close, 20))\nplot(close > e1 ? 1 : 0)\n'
const DOOR = { strict: true, intradayHtfReads: true }
const refusalsOf = (t) => [...(t.refusals || []).map((r) => r && (r.guard || r.code)),
  ...(t.outputs || []).filter((o) => o.refusal).map((o) => o.refusal.guard || o.refusal.code)].filter(Boolean)
const treeOf = (t) => { const o = (t.outputs || []).find((x) => x.ast); return o ? o.ast : null }
const typesIn = (n, out = new Set()) => {
  if (n && typeof n === 'object') {
    if (n.type) out.add(n.type === 'series' ? `series:${n.name}` : n.type)
    for (const a of n.args || []) typesIn(a, out)
  }
  return out
}

describe('the door translation', () => {
  it('⭐ a request of 60 minutes becomes tf_merge(…, "60"), with no daily gate', () => {
    const t = translatePine(PLAIN, DOOR)
    expect(refusalsOf(t)).toEqual([])
    const types = typesIn(treeOf(t))
    expect(types.has('tf_merge')).toBe(true)
    expect(types.has('series:periodseconds'), 'no `86400 != periodseconds ? na : …` gate').toBe(false)
    expect(JSON.stringify(treeOf(t))).toContain('"value":"60"')
  })
  it('⛔ CONTROL: without the capability it is refused as before (the lower-timeframe reading)', () => {
    const t = translatePine(PLAIN, { strict: true })
    expect([...new Set(refusalsOf(t))]).toEqual(['pine:request'])
  })
  it('⛔ a screen (daily bars) keeps its refusal', () => {
    const t = translatePine(PLAIN, { intradayHtfReads: true })
    expect([...new Set(refusalsOf(t))]).toEqual(['pine:request'])
  })
  it('⛔ a resolver TOLD a daily chart keeps its own decision (refused there)', () => {
    const t = translatePine(PLAIN, { ...DOOR, basePeriod: 'D' })
    expect([...new Set(refusalsOf(t))]).toEqual(['pine:request'])
  })
  it('⛔ a resolver TOLD an intraday chart decides placement itself: 45 minutes does not divide 60, 15 does', () => {
    expect([...new Set(refusalsOf(translatePine(PLAIN, { ...DOOR, basePeriod: '45' })))]).toEqual(['pine:request'])
    expect(refusalsOf(translatePine(PLAIN, { ...DOOR, basePeriod: '15' }))).toEqual([])
  })
})

describe('the saved document, drawn per chart', () => {
  const ET = (hh, mm, day = 12) => Date.UTC(2026, 0, day, hh + 5, mm) / 1000
  // three sessions of 15 minute bars, 09:30 to 16:00
  const bars = [12, 13, 14].flatMap((day) => Array.from({ length: 26 }, (_, k) => ET(9, 30, day) + k * 900))
    .map((t, i) => ({ t, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i + (i % 3), v: 1000 }))
  const tree = treeOf(translatePine(PLAIN, DOOR))
  const run = (tf) => Array.from(interpret(tree, bars, {}, undefined, undefined, { tf, historyFromListing: true }))
  it('⭐ on a 15 minute chart it draws, the same values as the formula `tf_merge` read itself', () => {
    const direct = { type: 'op', name: '?:', args: [{ type: 'op', name: '>', args: [{ type: 'series', name: 'close' },
      { type: 'tf_merge', value: '60', args: [{ type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 20 }] }] }] },
    { type: 'num', value: 1 }, { type: 'num', value: 0 }] }
    const want = Array.from(interpret(direct, bars, {}, undefined, undefined, { tf: '15', historyFromListing: true }))
    const got = run('15')
    expect(got.some(Number.isFinite)).toBe(true)
    expect(got.map((v) => (Number.isFinite(v) ? v : null))).toEqual(want.map((v) => (Number.isFinite(v) ? v : null)))
  })
  it('⛔ on a daily chart it is withheld by name, never drawn (its own minutes read the chart series)', () => {
    expect(run('D').every((v) => !Number.isFinite(v))).toBe(true)
    const named = new Map()
    withheldReadMask(tree, bars, {}, undefined, undefined, { tf: 'D', historyFromListing: true, chartClockSink: named })
    expect(named.has('request:other-timeframe')).toBe(true)
  })
})

describe('the member door', () => {
  it('⭐ the plain script is saved as a formula document', () => {
    const b = memberPaneDefinition({ source: PLAIN, id: 'u_e105', name: 'e105' })
    expect(b.ok, b.reason).toBe(true)
    expect(b.definition.compute.kind).toBe('ast')
  })
})
