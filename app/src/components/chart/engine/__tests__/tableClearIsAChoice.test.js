// ⭐⭐ (2026-12-22, look-the-same) A TABLE THAT NAMES ITS COLOURS CLEAR IS DRAWN CLEAR. Deepvue's Big Price Display (465) writes
// its price and change in two top-right tables whose background, border and frame are `#00000000` with widths of 0 (through
// the Deepvue adapter, `jsLane/prelude.js::__dvTable`): Deepvue draws bare text, and UCT drew two grey-framed boxes, because
// a clear colour read as "named none" and got our panel and our edge (`objectTableLook.js::withTableLook`). The real run,
// the real render state and the real DOM; the control keeps the frame it names, and a table that names nothing keeps our look.
import { describe, it, expect, beforeAll } from 'vitest'
import { computeFor, columnErrors } from '../nativeRegistry'
import { warmScriptLane, resetScriptColumns } from '../scriptColumns'
import { runtimeObjectsOf } from '../runtime/runtimeObjects.js'
import { toRenderState } from '../objectRenderState.js'
import { buildTable } from '../objectTableDom.js'
import { layoutTables } from '../objectCanvas.js'
import '../jsLane/install.js'

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1767225600 + i * 86400, o: 500, h: 510, l: 495, c: 504.94, v: 1e6 }))
const CTX = { tf: 'D', sym: 'TEST', symbol: { ticker: 'TEST' }, newestBarIsForming: false, exchangeOf: () => null }
const THEME = { fg: '#706B5E', bg: '#17181A' }
const CLEAR = "{ bg: '#00000000', border: '#00000000', borderWidth: 0, frame: '#00000000', frameWidth: 0 }"
let n = 0
const script = (opts) => ({ id: `u_tclear${n++}`, name: 'js', version: 1, placement: { target: 'price' }, plots: [{ key: 'x', style: 'line', hidden: true }],
  compute: { kind: 'script', fn: 'script:u_tclear', rev: 1, source: `indicator({ pane: 'price', outputs: { x: {} }, compute(bar) {
    if (bar.isLast) bar.table('price', 'top_right', [[{ text: '$504.94', color: '#EF5350', size: 'huge' }]]${opts ? `, ${opts}` : ''})
    return { x: null } } })` } })

/** The table as the member's chart builds it: the run's objects, the render state with the house panel, the DOM. */
function tableOf(def) {
  const cols = computeFor(def, BARS, {}, CTX)
  expect(columnErrors(cols)).toEqual({})
  const live = runtimeObjectsOf(cols).live
  const state = toRenderState(live, { bars: BARS, tf: 'D', theme: THEME, tablePanel: true })
  expect(state.tables).toHaveLength(1)
  const laid = layoutTables(state)
  expect(laid).toHaveLength(1)
  return { t: state.tables[0], el: buildTable(laid[0], document).el }
}
const edgePx = (el) => [el.style.border, el.style.borderWidth, ...[...el.querySelectorAll('td')].map((td) => td.style.border)].filter(Boolean)

beforeAll(async () => { await warmScriptLane() })

describe('a table drawn clear', () => {
  it('Big Price Display\'s props (clear background, border and frame, widths 0) paint no panel and no edge', () => {
    resetScriptColumns()
    const { t, el } = tableOf(script(CLEAR))
    expect(t.padded).toBeFalsy()
    expect(edgePx(el)).toEqual([])
    expect(['', 'transparent', 'rgba(0, 0, 0, 0)']).toContain(el.style.background || el.style.backgroundColor)
    expect(el.textContent).toBe('$504.94')
  })

  it('a background named clear alone is a choice too: no panel, and no edge of ours', () => {
    const { t, el } = tableOf(script("{ bg: '#17181A00' }"))
    expect(t.padded).toBeFalsy()
    expect(edgePx(el)).toEqual([])
  })

  it('a width of 0 draws no line, whatever colour it names', () => {
    const { el } = tableOf(script("{ frame: '#FF9800', frameWidth: 0, border: '#FF9800', borderWidth: 0 }"))
    expect(edgePx(el)).toEqual([])
  })

  it('CONTROL: a frame it names is drawn as named', () => {
    const { el } = tableOf(script("{ frame: '#FF9800', frameWidth: 2 }"))
    expect(el.style.border).toMatch(/2px solid/)
  })

  it('CONTROL: a table that names nothing keeps our panel and its quiet edge', () => {
    const { t, el } = tableOf(script(null))
    expect(t.padded).toBe(true)
    expect(t.bgcolor).toBe('#17181AEB')
    expect(el.style.border).toMatch(/1px solid/)
  })
})
