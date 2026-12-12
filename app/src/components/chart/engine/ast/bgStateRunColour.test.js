// app/src/components/chart/engine/ast/bgStateRunColour.test.js
//
// BG-STATE (host document path) — a `bgcolor` whose colour the host lane cannot write as a formula is withheld
// (`paint:colour`) and MARKED for the per-bar run to read (`PAINT_RUNTIME_COLOUR`, DIV-4's route, until now `barcolor`
// only) when the run's packed colour is the whole answer: no `transp`, no v4 default transparency. Graded on
// TradingView in `vendorHarness/vendorHarness.bgStatePaints.test.js` (vw-bgcolor-state, RDDT and SPY 1D).
import { describe, it, expect } from 'vitest'
import { translatePine, PAINT_RUNTIME_COLOUR } from './pine.js'

const paintsOf = (src) => (translatePine(src, { strict: true }).presentation || {}).paints || []
const BODY = 'var int since = 0\nsince := high >= ta.highest(high, 20) ? 0 : since + 1\n'

describe('BG-STATE: which state bgcolors the run may colour', () => {
  it('v6 bgcolor with a computed transparency and no transp: withheld here, marked for the run', () => {
    const [p] = paintsOf(`//@version=6\nindicator("t", overlay = true)\n${BODY}bgcolor(since < 5 ? color.new(color.blue, 60 + since * 8) : na)\nplot(close)\n`)
    expect(p.kind).toBe('bgcolor')
    expect(p.withheld && p.withheld.code).toBe('paint:colour')
    expect(p[PAINT_RUNTIME_COLOUR]).toBeTruthy()
  })
  it('⛔ CONTROL: the same bgcolor with a transp is not marked (its transparency is not read from a run)', () => {
    const [p] = paintsOf(`//@version=5\nindicator("t", overlay = true)\n${BODY}bgcolor(since < 5 ? color.new(color.blue, 60 + since * 8) : na, transp = 50)\nplot(close)\n`)
    expect(p.withheld && p.withheld.code).toBe('paint:colour')
    expect(p[PAINT_RUNTIME_COLOUR]).toBeFalsy()
  })
  it('⛔ CONTROL: a v4 bgcolor (the 90 default transparency) is not marked', () => {
    const [p] = paintsOf(`//@version=4\nstudy("t", overlay = true)\nvar int since = 0\nsince := high >= highest(high, 20) ? 0 : since + 1\nbgcolor(since < 5 ? color.blue : na)\nplot(close)\n`)
    expect(p[PAINT_RUNTIME_COLOUR]).toBeFalsy()
  })
})
