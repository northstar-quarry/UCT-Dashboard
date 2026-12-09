// app/src/components/chart/builder/memberPane/plotarrowDrawn.test.js — visual step 22
//
// PINE'S `plotarrow`, DRAWN on the host lane where its call can be read whole: an up arrow below the bar at each
// positive value, a down arrow above it at each negative one (0 and na: none), each long in proportion to |value|
// between `minheight` and `maxheight`, in `colorup` / `colordown`, `offset` honoured. The derivation is the JS lane's
// (#4406): two marker rows whose `marker.arrow.of` is the value row. Anything not read stays withheld by name
// (`plotarrowWithheld.test.js` keeps pinning the colourless calls).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import * as registry from '../../engine/nativeRegistry'
import { validateDefinition } from '../../engine/defSchema'
import { markersFor } from '../../engine/markerPrimitive'

afterEach(() => { vi.unstubAllEnvs() })

const H = '//@version=6\nindicator("A", overlay = true)\n'
const ARROWS = /TradingView draws a `plotarrow` as up and down arrows/
function door(source, id) {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '0')
  return memberPaneDefinition({ source, id, name: 'arrow' })
}
const arrowsOf = (d) => (d.definition.plots || []).filter((p) => p.marker && p.marker.arrow)
const BARS = [
  { t: 1, o: 10, h: 12, l: 9, c: 11, v: 1 }, // +1
  { t: 2, o: 11, h: 12, l: 8, c: 9, v: 1 }, // -2
  { t: 3, o: 9, h: 10, l: 8, c: 9, v: 1 }, // 0
  { t: 4, o: 9, h: 14, l: 9, c: 13, v: 1 }, // +4
]

describe('a readable plotarrow is drawn as arrows', () => {
  const SRC = `${H}plot(close, title = "C")\nplotarrow(close - open, title = "Arr", colorup = color.lime, colordown = #FF0000, minheight = 10, maxheight = 50)\n`
  it('two marker rows, scaled against the hidden value row; no withheld note; the document validates', () => {
    const d = door(SRC, 'u_parrow_1')
    expect(d.ok, d.reason).toBe(true)
    const [up, dn] = arrowsOf(d)
    const value = d.definition.plots.find((p) => p.key === up.marker.arrow.of)
    expect(value.hidden).toBe(true)
    // the colour is the member's colour setting, defaulting to the call's
    const colourOf = (p) => (String(p.color).startsWith('$') ? d.definition.inputs.find((i) => i.key === p.color.slice(1)).default : p.color)
    expect(up.hidden === true || dn.hidden === true).toBe(false)
    expect(String(colourOf(up)).toUpperCase()).toBe('#00E676')
    expect(String(colourOf(dn)).toUpperCase()).toBe('#FF0000')
    expect(up).toMatchObject({ style: 'markers', marker: { shape: 'arrowUp', position: 'belowBar', arrow: { min: 10, max: 50 } } })
    expect(dn).toMatchObject({ style: 'markers',
      marker: { shape: 'arrowDown', position: 'aboveBar', arrow: { of: value.key, min: 10, max: 50 } } })
    expect((d.notes || []).some((n) => ARROWS.test(String(n.note)))).toBe(false)
    expect(validateDefinition(d.definition).errors || []).toEqual([])
  })
  it('the columns: up only above 0, down only below 0, 0 neither; lengths scale with |value|', () => {
    const d = door(SRC, 'u_parrow_2')
    const cols = registry.computeFor(d.definition, BARS, undefined, { tf: 'D', symbol: 'AAPL' })
    const [up, dn] = arrowsOf(d)
    const val = Array.from(cols[up.marker.arrow.of])
    expect(val).toEqual([1, -2, 0, 4])
    const u = Array.from(cols[up.key])
    const w = Array.from(cols[dn.key])
    expect(u.map((x) => (Number.isFinite(x) ? x : null))).toEqual([1, null, null, 4])
    expect(w.map((x) => (Number.isFinite(x) ? x : null))).toEqual([null, -2, null, null])
    const times = BARS.map((b) => b.t)
    const mu = markersFor({ column: cols[up.key], times, marker: up.marker, color: up.color, scaleColumn: cols[up.marker.arrow.of] })
    expect(mu.map((m) => [m.time, m.shape, m.arrowPx])).toEqual([[1, 'pineArrowUp', 20], [4, 'pineArrowUp', 50]])
  })
  it('alone, it is a drawing: the script is served, not refused', () => {
    const d = door(`${H}plotarrow(close - open, title = "Arr", colorup = color.green, colordown = color.red)\n`, 'u_parrow_3')
    expect(d.ok, d.reason).toBe(true)
    expect(arrowsOf(d).map((p) => p.marker.arrow.min + ':' + p.marker.arrow.max)).toEqual(['5:100', '5:100'])
  })
  it('a left offset draws the arrows where Pine does (displace)', () => {
    const d = door(`${H}plot(close)\nplotarrow(close - open, colorup = color.lime, colordown = color.red, offset = -2)\n`, 'u_parrow_4')
    expect(d.ok, d.reason).toBe(true)
    expect(arrowsOf(d).map((p) => p.displace)).toEqual([-2, -2])
  })
})

describe('what is not read stays withheld by name', () => {
  it.each([
    ['no colours (TradingView defaults not captured)', `${H}plot(close)\nplotarrow(close - open, title = "Arr")\n`],
    ['a colour this door cannot read', `${H}plot(close)\nplotarrow(close - open, title = "Arr", colorup = color.new(color.lime, 50), colordown = color.red)\n`],
    ['colours by position', `${H}plot(close)\nplotarrow(close - open, "Arr", color.lime, color.red)\n`],
    ['a height out of range', `${H}plot(close)\nplotarrow(close - open, title = "Arr", colorup = color.lime, colordown = color.red, maxheight = 900)\n`],
    ['min above max', `${H}plot(close)\nplotarrow(close - open, title = "Arr", colorup = color.lime, colordown = color.red, minheight = 60, maxheight = 50)\n`],
    ['an argument it does not read', `${H}plot(close)\nplotarrow(close - open, title = "Arr", colorup = color.lime, colordown = color.red, show_last = 5)\n`],
    ['a v3 script', '//@version=3\nstudy("A", overlay = true)\nplot(close)\nplotarrow(close - open, title = "Arr", colorup = lime, colordown = red)\n'],
  ])('%s', (_w, src) => {
    const d = door(src, 'u_parrow_w')
    if (!d.ok) { expect(d.guard).toBe('pine:plotarrow-not-drawn'); return }
    expect(arrowsOf(d)).toEqual([])
    expect((d.notes || []).some((n) => ARROWS.test(String(n.note)))).toBe(true)
  })
})
