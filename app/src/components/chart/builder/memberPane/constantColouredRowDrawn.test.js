// app/src/components/chart/builder/memberPane/constantColouredRowDrawn.test.js
//
// ─── ⭐⭐ (2026-12-10, house gallery `squeeze`) A CONSTANT PLOT WITH A PER-BAR COLOUR IS DRAWN ON THE HOST LANE ───
//
// The squeeze idiom `plot(0, "Squeeze dots", color = sqz ? color.red : color.green, style = plot.style_circles)` is a
// row of dots whose COLOUR is the signal. `pine.js` marks the row `hiddenReason: 'constant'` (its VALUE reads no bar),
// a screening judgement (never offered as a column), and the host lane's `paneHides` left it undrawn, so the member got
// the momentum histogram and no dots, with no word. TradingView draws it. The runtime lane already draws a constant
// (B7); the host lane now draws one whose colour follows the bars, and a plain constant stays as before.
import { describe, it, expect } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition.js'

const HEAD = '//@version=5\nindicator("Squeeze", overlay=false)\n'
const SQUEEZE = `${HEAD}sqz = ta.stdev(close, 20) < ta.atr(20)
mom = close - ta.sma(close, 20)
plot(mom, "Momentum", style=plot.style_columns)
plot(0, "Squeeze dots", color = sqz ? color.red : color.green, style = plot.style_circles, linewidth = 3)
`
const drawnOf = (r) => (r.definition.plots || []).map((p) => [p.label, p.hidden !== true])

describe('the host lane draws a constant plot whose colour follows the bars', () => {
  it('⭐ the squeeze dots are a DRAWN row, and still never OFFERED as a column', () => {
    const r = memberPaneDefinition({ source: SQUEEZE, id: 'u_squeeze_dots', name: 'Squeeze' })
    expect(r.ok, r.reason).toBe(true)
    const dots = r.translation.outputs.find((o) => o.title === 'Squeeze dots')
    expect(dots).toMatchObject({ hidden: true, hiddenReason: 'constant' })
    expect(r.translation.outputs[r.translation.selected].title).toBe('Momentum')
    expect(drawnOf(r)).toContainEqual(['Squeeze dots', true])
  })

  it('CONTROL: a plain constant with one fixed colour stays as the host lane had it (not drawn)', () => {
    const plain = SQUEEZE.replace('color = sqz ? color.red : color.green', 'color = color.gray')
    const r = memberPaneDefinition({ source: plain, id: 'u_squeeze_plain', name: 'Squeeze' })
    expect(r.ok, r.reason).toBe(true)
    expect(drawnOf(r).find(([label]) => label === 'Squeeze dots') || ['Squeeze dots', false]).toEqual(['Squeeze dots', false])
  })
})
