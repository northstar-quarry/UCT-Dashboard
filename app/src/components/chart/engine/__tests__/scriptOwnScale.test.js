// A line that says `ownScale` is drawn on a scale of its own in the pane it is in: a beta near 1 beside a percent near 60, an RSI over
// the candles. Through the real binder and the real chart library: which scale a series is on is the library's to say.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import * as LWC from 'lightweight-charts'
import { createChart, LineSeries } from 'lightweight-charts'
import { createBinder } from '../binder'
import { resolvePlacement } from '../placement'
import * as registry from '../nativeRegistry'
import { validateDefinition } from '../defSchema'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer'
import { loadSandbox, runScript } from '../jsLane/jsSandbox.js'
import { resetScriptColumns, warmScriptLane } from '../scriptColumns'
import '../jsLane/install.js'

const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 100 }))
const program = (outputs, pane, ret) => `indicator({ name: 'Two sizes', pane: '${pane}', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { ${outputs} }, compute(bar) { return ${ret} } })`
const PCT = "pct: { type: 'line', label: 'Percent', color: '#ffcc00' }"
const BETA = (own) => `beta: { type: 'line', label: 'Beta', color: '#ffffff', ownScale: ${own} }`
let engine
beforeAll(async () => { engine = await loadSandbox(); await warmScriptLane() })
const metaOf = (src) => runScript(engine, src, { bars: BARS }).meta
const define = (src, id) => {
  const def = definitionFromScript({ source: src }, metaOf(src), { id })
  expect(validateDefinition(def).errors || []).toEqual([])
  expect(registry.installUserDefinitions([def]).errors).toEqual([])
  return def
}
const open = []
afterEach(() => { while (open.length) { const h = open.pop(); h.binder.teardown(); h.raw.remove(); h.el.remove() } resetScriptColumns(); registry.clearUserDefinitions() })

/** Each plot's series as the library holds it: its pane, its scale id, that scale's own options. */
function drawn(def) {
  const el = document.createElement('div'); document.body.appendChild(el)
  const raw = createChart(el, { width: 600, height: 500 })
  const candles = raw.addSeries(LineSeries, {}, 0)
  candles.setData(BARS.map((b) => ({ time: b.t, value: b.c })))
  const made = []
  const chart = { addSeries: (...a) => { const s = raw.addSeries(...a); made.push(s); return s }, removeSeries: (s) => raw.removeSeries(s), panes: () => raw.panes(), options: () => raw.options() }
  const binder = createBinder({ chart, LWC })
  open.push({ el, raw, binder })
  const inst = { instanceId: 'u:1', defId: def.id, inputs: {}, hidden: false, placement: { target: def.placement.target } }
  binder.sync({ enabled: true, cs: { indicatorInstances: [inst] }, instances: [inst],
    registry,
    bars: BARS, adjustTime: (t) => t, plan: { fresh: true }, volOverlaySet: new Set(), resolvePlacement,
    paneLayout: { priceIndex: 0, panes: [{ key: 'u:1', index: 1 }] } })
  return Object.fromEntries(binder.bindings().filter((b) => b.series).map((b) => [b.plotKey || b.key.split(':').pop(), {
    pane: raw.panes().indexOf(b.series.getPane()), scale: b.series.options().priceScaleId, visible: b.series.priceScale().options().visible, tag: b.series.options().lastValueVisible, bands: b.hostedFills ? b.hostedFills.size : 0 }]))
}

describe('ownScale', () => {
  it('keeps the pane, leaves its axis to the other line, and has an invisible scale of its own', () => {
    const def = define(program(`${PCT}, ${BETA('true')}`, 'own', '{ pct: 60 + bar.index % 7, beta: 1 + bar.index / 100 }'), 'u_00000000ab41')
    const got = drawn(def)
    expect(got.pct).toMatchObject({ pane: 1, scale: 'right' })
    expect(got.beta).toMatchObject({ pane: 1, scale: 'plot:u:1:beta', visible: false, tag: true })
  })
  it('on the price chart it leaves the candles\' axis alone', () => {
    const def = define(program(BETA('true'), 'price', '{ beta: 50 + bar.index % 9 }'), 'u_00000000ab42')
    expect(drawn(def).beta).toMatchObject({ pane: 0, scale: 'plot:u:1:beta', visible: false })
  })
  it('a name is one scale for the outputs that give it', () => {
    const two = BETA("'beta'").replace('beta:', 'avg:')
    const def = define(program(`${PCT}, ${BETA("'beta'")}, ${two}`, 'own', '{ pct: 60, beta: 1, avg: 1.1 }'), 'u_00000000ab43')
    const got = drawn(def)
    expect([got.beta.scale, got.avg.scale]).toEqual(['plot:u:1:beta', 'plot:u:1:beta'])
  })
  it('a shaded band is never placed by a line on a scale of its own', () => {
    const src = program(`${BETA('true')}, ${PCT}, low: { type: 'line', label: 'Low', color: '#22d3ee' }, f: { type: 'fill', between: ['pct', 'low'], color: '#22d3ee' }`, 'own', '{ beta: 1, pct: 60, low: 40 }')
    const got = drawn(define(src, 'u_00000000ab44'))
    expect([got.beta.bands, got.pct.bands]).toEqual([0, 1])
  })
  it('is refused by name where it cannot be', () => {
    const r = '{ pct: 60, beta: 1 }'
    expect(() => metaOf(program(BETA('true'), 'own', r))).toThrow(/axis would be empty/)
    expect(() => metaOf(program(`${PCT}, m: { type: 'marker', color: '#ffffff', ownScale: true }`, 'own', r))).toThrow(/line, a step, an area or a histogram/)
    expect(() => metaOf(program(`${PCT}, ${BETA('"a b"')}`, 'own', r))).toThrow(/short name/)
    expect(() => metaOf(program(`${PCT}, ${BETA('true, logScale: true')}`, 'own', r))).toThrow(/keep one of them/)
    expect(() => metaOf(program(`${PCT}, ${BETA('true')}, f: { type: 'fill', between: ['pct', 'beta'], color: '#ffffff' }`, 'own', r))).toThrow(/leave ownScale out of both edges/)
  })
})
