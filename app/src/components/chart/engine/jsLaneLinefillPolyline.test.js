// ⭐⭐ (2026-12-15, JS capability) Pine's linefill and polyline in the JavaScript lane: a channel shaded between two drawn lines,
// and one shape through many points, through the sandbox, the object payload and the chart's own render state.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { computeFor } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const SRC = (extra = '') => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
  if (bar.index === bar.count - 1) {
    const a = bar.index - 20
    bar.line('top', a, bar.high * 1.02, bar.index, bar.high * 1.03, { color: '#2962ff' })
    bar.line('bot', a, bar.low * 0.98, bar.index, bar.low * 0.97, { color: '#2962ff' })
    bar.linefill('chan', 'top', 'bot', { color: '#2962ff22' })
    bar.polyline('path', [[a, bar.low], [a + 10, bar.high], { x: bar.index, y: bar.close }], { color: '#f23645', width: 2 })
    ${extra}
  }
  return { c: bar.close } } })`
const state = (src) => {
  const r = runScript(Q, src, { bars: BARS })
  const def = definitionFromScript({ source: src }, r.meta, { id: 'u_jslfpl0001' })
  const objs = runtimeObjectsOf(computeFor(def, BARS, {}, { newestBarIsForming: false }))
  return { r, objs, rs: toRenderState(objs.live, { bars: BARS }) }
}
const refusal = (src) => { try { runScript(Q, src, { bars: BARS }); return null } catch (e) { return e instanceof ScriptLaneError ? e.code : String(e) } }

describe('linefill and polyline reach the chart', () => {
  it('⭐ THE CASE: one fill between the two lines, and one polyline with its three points', () => {
    const { rs } = state(SRC())
    expect(rs.fills).toHaveLength(1)
    expect(rs.fills[0]).toMatchObject({ a: 'js:top', b: 'js:bot' })
    expect(rs.polylines).toHaveLength(1)
    expect(rs.polylines[0].points).toHaveLength(3)
    expect(rs.dropped.linefill + rs.dropped.polyline).toBe(0)
  })
  it('a fill goes with either of its lines, as Pine\'s does', () => {
    const { rs, objs } = state(SRC("bar.remove('top')"))
    expect(rs.fills).toHaveLength(0)
    expect(objs.live.map((o) => o.id)).not.toContain('js:chan')
  })
  it('⛔ a fill between lines that do not exist, or a polyline of one point, is refused by name', () => {
    expect(refusal(SRC().replace("bar.linefill('chan', 'top', 'bot'", "bar.linefill('chan', 'top', 'nope'"))).toBe('script:object')
    expect(refusal(SRC().replace("[[a, bar.low], [a + 10, bar.high], { x: bar.index, y: bar.close }]", '[[a, bar.low]]'))).toBe('script:object')
  })
})
