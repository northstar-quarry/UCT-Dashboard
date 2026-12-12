// ⭐ (2026-12-12) A background a JavaScript indicator leaves unset on a bar shades nothing there (`jsLane/prelude.js::__put`).
// A lunch-hour shade returned only on the lunch bars painted the whole chart in its colour.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const at = (h, m) => Date.UTC(2026, 11, 11, h + 5, m) / 1000
const BARS = [[9, 30], [11, 0], [11, 30], [12, 0], [12, 30], [13, 0], [13, 30], [14, 0]]
  .map(([h, m], i) => ({ t: at(h, m), o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 10 }))
const painted = (body) => {
  const r = runScript(Q, `indicator({ pane: 'price', outputs: { lunch: { type: 'background', color: '#FFB30033' }, c: {} },
    compute(bar) { const m = bar.session.minute; const inLunch = m >= 690 && m < 810; ${body} } })`, { bars: BARS })
  if (r.error) throw new Error(JSON.stringify(r.error))
  return Array.from(r.columns.lunch, (v) => v !== null && v !== undefined && !Number.isNaN(v))
}
const LUNCH = [false, false, true, true, true, true, false, false]

describe('a background shades only the bars it is given', () => {
  it.each([
    ['left out of the result outside lunch', 'return inLunch ? { lunch: true, c: 1 } : { c: 1 }'],
    ['undefined outside lunch', 'return { lunch: inLunch || undefined, c: 1 }'],
    ['false outside lunch', 'return { lunch: inLunch, c: 1 }'],
    ['null outside lunch', 'return { lunch: inLunch ? true : null, c: 1 }'],
    ['a colour on lunch bars', "return { lunch: inLunch ? '#FF000033' : undefined, c: 1 }"],
  ])('%s', (_, body) => expect(painted(body)).toEqual(LUNCH))
  it('a bar where the script returns nothing at all is not shaded', () => {
    expect(painted('if (!inLunch) return; return { lunch: true, c: 1 }')).toEqual(LUNCH)
  })
})
