// (2026-12-09, visual step 14) A JAVASCRIPT INDICATOR DRAWS PINE'S `plotarrow`: one output, two marker columns derived
// from it (up where the value is above 0, down where below), each arrow long in proportion to |value| between
// minHeight and maxHeight; through the sandbox, the plots, the stored valid definition and the marker list.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { markersFor, paintGlyphMarkers } from './markerPrimitive'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const SRC = `indicator({ pane: 'price', outputs: { mom: { type: 'arrow', colorUp: '#00ff00', colorDown: '#ff0000', minHeight: 10, maxHeight: 50 } },
  compute(bar) { return { mom: bar.close - bar.open } } })`

describe('JS plotarrow', () => {
  it('derives the up and down columns from the one value, and the stored definition is valid', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    expect(r.ok !== false, JSON.stringify(r.error || r.refusal || null)).toBe(true)
    expect(r.meta.outputs.mom).toMatchObject({ type: 'arrow', minHeight: 10, maxHeight: 50 })
    const v = r.columns.mom, up = r.columns.mom__up, dn = r.columns.mom__down
    let ups = 0, dns = 0
    for (let i = 0; i < v.length; i++) {
      if (v[i] > 0) { expect(up[i]).toBe(v[i]); expect(dn[i] == null || Number.isNaN(dn[i])).toBe(true); ups++ }
      else if (v[i] < 0) { expect(dn[i]).toBe(-v[i]); expect(up[i] == null || Number.isNaN(up[i])).toBe(true); dns++ }
      else { expect(up[i] == null || Number.isNaN(up[i])).toBe(true); expect(dn[i] == null || Number.isNaN(dn[i])).toBe(true) }
    }
    expect(ups > 0 && dns > 0).toBe(true)
    const def = definitionFromScript({ source: SRC }, r.meta, { id: 'u_jsarrow001' })
    expect(validateDefinition(def).errors || []).toEqual([])
    const upP = def.plots.find((p) => p.key === 'mom__up')
    const dnP = def.plots.find((p) => p.key === 'mom__down')
    expect(upP.marker).toMatchObject({ shape: 'arrowUp', position: 'belowBar', arrow: { of: 'mom', min: 10, max: 50 } })
    expect(dnP.marker).toMatchObject({ shape: 'arrowDown', position: 'aboveBar' })
    expect(upP.color.toLowerCase()).toBe('#00ff00')
    expect(def.plots.find((p) => p.key === 'mom').hidden).toBe(true)
  })

  it('a zero value draws no arrow either way (both derived columns na)', () => {
    const r = runScript(Q, `indicator({ pane: 'price', outputs: { mom: { type: 'arrow' } }, compute(bar) { return { mom: 0 } } })`, { bars: BARS })
    expect(r.ok !== false).toBe(true)
    expect(r.columns.mom__up.every((x) => x == null || Number.isNaN(x))).toBe(true)
    expect(r.columns.mom__down.every((x) => x == null || Number.isNaN(x))).toBe(true)
  })

  it('each arrow is long in proportion to |value| against the largest, between min and max', () => {
    const value = [2, -4, 0, 1, NaN]
    const up = value.map((x) => (x > 0 ? x : NaN))
    const dn = value.map((x) => (x < 0 ? -x : NaN))
    const times = [1, 2, 3, 4, 5]
    const arrow = { of: 'mom', min: 10, max: 50 }
    const u = markersFor({ column: up, times, marker: { shape: 'arrowUp', position: 'belowBar', arrow }, color: 'g', scaleColumn: value })
    const d = markersFor({ column: dn, times, marker: { shape: 'arrowDown', position: 'aboveBar', arrow }, color: 'r', scaleColumn: value })
    expect(u.map((m) => [m.time, m.shape, m.arrowPx])).toEqual([[1, 'pineArrowUp', 30], [4, 'pineArrowUp', 20]])
    expect(d.map((m) => [m.time, m.shape, m.arrowPx])).toEqual([[2, 'pineArrowDown', 50]])
    // painted from below the low (up) and above the high (down), the stem as long as arrowPx
    const calls = []
    const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => calls.push([k, ...a])), set: (t, k, v) => { t[k] = v; return true } })
    paintGlyphMarkers(ctx, [...u, ...d], { timeToX: (t) => t * 10, priceToY: (p) => 100 - p, barAt: () => ({ high: 20, low: 10, value: 15 }) })
    const lines = calls.filter((c) => c[0] === 'lineTo').map((c) => c.slice(1))
    expect(lines).toContainEqual([10, 90 + 4 + 30])   // up from the low (y 90): tip 94, tail 124
    expect(lines).toContainEqual([20, 80 - 4 - 50])   // down from the high (y 80): tip 76, tail 26
  })
})
