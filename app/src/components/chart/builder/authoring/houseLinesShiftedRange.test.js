// (2026-12-21) A bounded reading keeps its whole range through a fixed shift, scale or flip.
// ⚰️ Rig lane_specific-D004 ("as a formula: Williams %R 14 flipped so it reads 0 to 100, with lines at 20 and 80"): the
// formula `williamsR(high, low, close, 14) + 100` was no bounded reading to `wholeRange`, so its new pane got no
// `placement.scale`, autoscaled on the wide band and printed a cut-off 120 over the pane (graded in P5628 and P5660).
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch } from './applyPatch'
import { wholeRange } from './houseLines'
import { resolvePlacement } from '../../engine/placement'

const t = (src) => { const p = parseFormula(src); if (!p.ast && !p.tree) throw new Error(`${src}: ${JSON.stringify(p)}`); return p.ast || p.tree }
const build = (outputs, more = []) => {
  const ops = [{ op: 'create', name: 'X', placement: 'pane', outputs: outputs.map(([key, src]) => ({ key, label: key, tree: t(src) })) }, ...more]
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, ops }, {})
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.definition
}
const WR = 'williamsR(high, low, close, 14)'

describe('a new pane of a shifted or flipped bounded reading', () => {
  it('THE CASE: Williams %R + 100 shows 0 to 100, taller than a plain pane, as the rig asked', () => {
    const def = build([['wr', `${WR} + 100`]], [{ op: 'set_levels', values: [20, 80] }])
    expect(def.placement).toEqual({ target: 'pane', pane: { height: 0.28 }, scale: { min: 0, max: 100 } })
  })
  it.each([
    [`100 + ${WR}`, { min: 0, max: 100 }],
    [`${WR} * -1`, { min: 0, max: 100 }],
    [`-${WR}`, { min: 0, max: 100 }],
    ['100 - rsi(close, 14)', { min: 0, max: 100 }],
    ['stoch(high, low, close, 14) / 100', { min: 0, max: 1 }],
    [`sma(${WR} + 100, 3)`, { min: 0, max: 100 }],
    ['rsi(close, 14) - 50', { min: -50, max: 50 }],
  ])('%s', (src, range) => {
    expect(wholeRange([t(src)])).toEqual(range)
    expect(Object.is(wholeRange([t(src)]).min, -0)).toBe(false)          // a flip never stores -0
  })
  it('its axis stops at its range: the narrow band, no 120 over the pane', () => {
    const def = { ...build([['wr', `${WR} + 100`]]), id: 'u_0000000000dd' }
    const at = resolvePlacement({ instanceId: 'i', defId: def.id, inputs: {} }, def, { paneLayout: { panes: [{ key: 'i', index: 2 }] } })
    const { top, bottom } = at.scaleOptions.scaleMargins
    expect(at.autoscaleRange).toEqual({ min: 0, max: 100 })
    expect(100 + (100 * top) / (1 - top - bottom)).toBeLessThan(110)
  })
})

describe('CONTROLS: what is not one bounded reading keeps the plain pane', () => {
  it.each([
    'rsi(close, 14) - close',            // a series on both sides
    'rsi(close, 14) * close',
    `${WR} * 0`,                         // no range left
    '100 / rsi(close, 14)',              // a reciprocal is not bounded
    'cci(high, low, close, 20) + 100',   // not a bounded reading to begin with
    'close + 100',
  ])('%s', (src) => expect(wholeRange([t(src)])).toBeNull())
  it('lines on two different ranges share no range', () => {
    expect(wholeRange([t(`${WR} + 100`), t(WR)])).toBeNull()
    expect(build([['a', `${WR} + 100`], ['b', WR]]).placement.scale).toBeUndefined()
  })
  it('the unshifted readings keep the ranges they had', () => {
    expect(wholeRange([t('rsi(close, 14)')])).toEqual({ min: 0, max: 100 })
    expect(wholeRange([t(WR)])).toEqual({ min: -100, max: 0 })
    expect(build([['m', 'change(close)']]).placement.scale).toBeUndefined()
  })
})
