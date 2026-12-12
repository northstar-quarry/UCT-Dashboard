// ⭐⭐ (2026-12-11, dev set A, fix lane U) A COLOUR'S OWN ALPHA IS ITS OPACITY: never dimmed twice.
// multi_part-001: "set_paint bgcolor #08998133" painted rgba(8,153,129,0.04) (20% x the 0.2 default) and was invisible.
import { describe, it, expect } from 'vitest'
import { applyPatch } from './index'
import { parseFormula } from '../../engine/ast/parse'
import { ownAlphaOf, SIGNAL_BG_OPACITY } from '../authoringIntent'
import { FILL_DEFAULT_OPACITY } from '../../engine/fillPaint'

const C = 'uct.authoring.patch/1'
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }
const P = (s) => parseFormula(s).ast
const CREATE = { op: 'create', name: 'x', placement: 'price', primary: 'ma',
  outputs: [{ key: 'ma', tree: P('sma(close, 50)') }, { key: 'slow', tree: P('sma(close, 200)') }, { key: 'up', tree: P('close > sma(close, 50)'), hidden: true }] }
const build = (...ops) => {
  const r = applyPatch(null, env(0, [CREATE, ...ops]), { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return r.definition
}

describe('a translucent colour is drawn as it says', () => {
  it('⭐ a background asked as #08998133 is drawn at its own 20%, once', () => {
    const d = build({ op: 'set_paint', output: 'up', channel: 'bgcolor', color: '#08998133' })
    const p = d.paints.find((x) => x.kind === 'bgcolor')
    // one opacity, in one place (`signalBgPaintOf`): the opaque hue plus the colour's own alpha
    expect(p.colorUp).toBe('#089981')
    expect(p.opacity).toBeCloseTo(0.2, 3)
  })

  it('CONTROL: an opaque background still gets the translucent default', () => {
    const d = build({ op: 'set_paint', output: 'up', channel: 'bgcolor', color: '#089981' })
    expect(d.paints.find((x) => x.kind === 'bgcolor').opacity).toBe(SIGNAL_BG_OPACITY)
  })

  it('⭐ a colour-changing cloud of two translucent colours is not dimmed again', () => {
    const d = build({ op: 'set_fill', output: 'ma', with: 'slow', colorAbove: '#26a69a40', colorBelow: 'rgba(242,54,69,0.25)' })
    const ma = d.plots.find((x) => x.key === 'ma')
    expect(ma.fillOpacity).toBeUndefined()
  })

  it('CONTROL: a colour-changing cloud of opaque colours still gets the default', () => {
    const d = build({ op: 'set_fill', output: 'ma', with: 'slow', colorAbove: '#26a69a', colorBelow: '#F23645' })
    expect(d.plots.find((x) => x.key === 'ma').fillOpacity).toBe(FILL_DEFAULT_OPACITY)
  })

  it('ownAlphaOf reads #RRGGBBAA, #RGBA and rgba(); opaque and unreadable are null', () => {
    expect(ownAlphaOf('#08998133')).toBeCloseTo(0.2, 2)
    expect(ownAlphaOf('#0f08')).toBeCloseTo(0.533, 2)
    expect(ownAlphaOf('rgba(1, 2, 3, 0.3)')).toBe(0.3)
    expect(ownAlphaOf('#089981')).toBeNull()
    expect(ownAlphaOf('#089981FF')).toBeNull()
    expect(ownAlphaOf('rgba(1,2,3,1)')).toBeNull()
    expect(ownAlphaOf('red')).toBeNull()
    expect(ownAlphaOf(null)).toBeNull()
  })
})
