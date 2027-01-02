// (2026-12-09, visual step 13) A JAVASCRIPT INDICATOR RECOLOURS THE CHART'S CANDLES (Pine's `barcolor`) AND DRAWS A
// CHARACTER AS A MARKER (Pine's `plotchar`): through the sandbox, the plots and the stored, valid definition.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import TABLE from '../builder/authoring/styleCapabilities.json'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const run = (source) => {
  const r = runScript(Q, source, { bars: BARS })
  expect(r.ok !== false, JSON.stringify(r.error || r.refusal || null)).toBe(true)
  return { r, def: definitionFromScript({ source }, r.meta, { id: 'u_jsbarc0001' }) }
}
import { paintGlyphMarkers } from './markerPrimitive.js'

describe('JS barcolor and plotchar', () => {
  it('a barcolor output paints the candles bar by bar, and the stored definition is valid', () => {
    const { r, def } = run(`indicator({ pane: 'price', outputs: { trend: { type: 'barcolor', color: '#26a69a' } },
      compute(bar) { return { trend: bar.close > bar.open ? '#26a69a' : null } } })`)
    expect(r.meta.outputs.trend.type).toBe('barcolor')
    const paint = (def.paints || []).find((p) => p.kind === 'barcolor')
    expect(paint).toBeTruthy()
    expect(paint.colorMode).toBe('column:trend')
    expect(def.plots.find((p) => p.key === 'trend').hidden).toBe(true)
    expect(validateDefinition(def).errors || []).toEqual([])
    const col = r.columns ? r.columns.trend : null
    if (col) expect(col.some((v) => v !== null && v !== undefined)).toBe(true)
  })

  it('a marker with char draws that character alone, and beside a shape when one is named', () => {
    const { r, def } = run(`indicator({ pane: 'price', outputs: { star: { type: 'marker', position: 'above', char: '★' },
      sq: { type: 'marker', position: 'below', char: 'B', shape: 'square' } },
      compute(bar) { return { star: bar.close > bar.open, sq: bar.close < bar.open } } })`)
    expect(r.meta.outputs.star.char).toBe('★')
    const star = def.plots.find((p) => p.key === 'star')
    expect(star.marker).toMatchObject({ char: '★', pine: 'tiny', size: 0.5 })
    expect(star.marker.text).toBeUndefined()
    // ⚰️ it was a filled dot with the character under it: what is painted now is the character, and nothing else
    const drawn = [], ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 8 }) : (...a) => { if (['fillText', 'fill', 'arc', 'fillRect'].includes(k)) drawn.push([k, a[0]]) }), set: () => true })
    const at = (m) => [{ time: 1, color: '#fff', price: 5, ...m, position: 'atPriceMiddle' }]
    const pane = { timeToX: () => 10, priceToY: () => 50, barAt: () => ({ high: 6, low: 4, value: 5 }), height: 100 }
    paintGlyphMarkers(ctx, at(star.marker), pane)
    expect(drawn).toEqual([['fillText', '★']])
    const word = run(`indicator({ pane: 'price', outputs: { w: { type: 'marker', char: 'SQUEEZE' }, storm: { type: 'marker', char: 'STORM' }, big: { type: 'marker', char: 'BUY', size: 'huge' } }, compute(bar) { return { w: true, storm: true, big: true } } })`).def
    expect(word.plots.find((p) => p.key === 'w').marker).toMatchObject({ text: 'SQUEEZE', shape: 'circle' })
    expect(word.plots.find((p) => p.key === 'storm').marker).toMatchObject({ char: 'STORM', pine: 'tiny' })
    expect(word.plots.find((p) => p.key === 'big').marker).toMatchObject({ char: 'BUY', size: 1 })
    expect(def.plots.find((p) => p.key === 'sq').marker).toMatchObject({ text: 'B', shape: 'square' })
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('the style table says the JS lane draws barcolor', () => {
    expect(TABLE.rows.find((r) => r.id === 'paint.barcolor').js).toBe('Y')
  })
})

describe('a clear bar colour hides the candle (2026-12-13, set d style_heavy-D006)', () => {
  it("'#RRGGBB00' (any colour, black included) is a clear candle, never the chart's 'na' that keeps the candle's own", async () => {
    const { paintColoursFor } = await import('./binder.js')
    const { isNaColour, isClearColour } = await import('./paintPrimitive.js')
    const { r, def } = run(`indicator({ pane: 'price', outputs: { hide: { type: 'barcolor', color: '#00000000' } },
      compute(bar) { return { hide: bar.close > bar.open ? true : bar.close < bar.open ? '#ff000000' : null } } })`)
    const paint = (def.paints || []).find((p) => p.kind === 'barcolor')
    const cols = new Map(Object.entries(r.columns).map(([k, v]) => [`i1::${k}`, v]))
    const css = paintColoursFor(paint, 'i1', cols, BARS.length)
    const up = BARS.findIndex((b) => b.c > b.o); const down = BARS.findIndex((b) => b.c < b.o); const flat = BARS.findIndex((b) => b.c === b.o)
    for (const j of [up, down]) {
      expect(isNaColour(css[j]), `bar ${j}: ${css[j]}`).toBe(false)
      expect(isClearColour(css[j]), `bar ${j}: ${css[j]}`).toBe(true)
    }
    if (flat >= 0) expect(css[flat] == null || isNaColour(css[flat]), 'CONTROL: null keeps the candle').toBe(true)
  })
})

// ⭐ (2026-12-14, set d style_heavy-D006, failing in nearly every run) the rule is TAUGHT where custom candles are: a build
// that replaces the candles hides the chart's own, or its look cannot be seen
import __fs from 'fs'
import __path from 'path'
describe('the contract teaches custom candles to hide the chart\'s own', () => {
  it('next to `candles`', () => {
    const contract = __fs.readFileSync(__path.resolve(globalThis.process.cwd(), '..', 'api/data/script_lane_contract.md'), 'utf8')
    const at = contract.indexOf('- `candles`: candles of your own')
    expect(at).toBeGreaterThan(-1)
    expect(contract.slice(at, at + 700)).toMatch(/HIDE the chart's[\s\S]*type: 'barcolor', color: '#00000000'/)
  })
})
