// ⭐⭐ (2026-12-22, challenge-X011 "draw a line joining the two swing points on price and the matching line on the RSI, and label
// them") A PRICE-CHART PROGRAM'S DRAWINGS IN ITS OWN PANE. Its RSI is in a pane of its own (`outputs.rsi.pane: 'own'`), and a
// line or label with `pane: 'own'` was drawn on the price chart, by the candles' scale: an RSI of 60 under candles at 150.
// The contract has always offered it ("A drawing takes the same option"). Rails: the prelude says which drawings asked; the
// part in that pane draws them and the price part the rest; every other program's drawings are the ones they were.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript, emptyPaneOf, checkJs } from '../builder/authoring/jsScriptAnswer.js'
import * as registry from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { createBinder } from './binder'
import { resolvePlacement } from './placement'
import { createFakeChart } from './__tests__/fakeChart'
import { __setPaneModeForTest, computePaneLayout, SEPARATOR_PX } from './paneLayout'
import { expandPaneParts, partDrawings } from './paneParts'
import './jsLane/install.js'

const BARS = Array.from({ length: 120 }, (_, i) => {
  const c = 150 + 10 * Math.sin(i / 9) + i * 0.1
  return { t: 1_700_000_000 + i * 86400, o: c - 0.5, h: c + 1, l: c - 1, c, v: 1e6 + i * 1000 }
})
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())
afterEach(() => { registry.clearUserDefinitions(); __setPaneModeForTest(null) })

const prog = (body, { pane = 'price', out = "rsi: { type: 'line', pane: 'own' }" } = {}) => `indicator({ name: 'Divergence', pane: '${pane}', outputs: { ${out} },
  compute(bar) { const r = bar.ta.rsi('close', 14)
    if (bar.isLast) { ${body} }
    return { rsi: r, a: bar.close } } })`
const BOTH = `bar.line('p', 60, 150, 100, 160, { pane: 'price' }); bar.label('pl', 100, 160, 'Bear')
  bar.line('r', 60, 70, 100, 60, { pane: 'own' }); bar.line('r2', 60, 65, 100, 55, { pane: 'own' }); bar.label('rl', 100, 60, 'Bear', { pane: 'own' })
  bar.box('rb', 60, 70, 100, 30, { pane: 'own' }); bar.linefill('rf', 'r', 'r2', { color: '#ff000033' }); bar.table('t', 'top_right', [['a', 'b']])`
const run = (src) => runScript(Q, src, { bars: BARS })
const doc = (src, id) => definitionFromScript({ source: src }, run(src).meta, { id })
const ID = 'u_owndrawing01'
const parts = (src) => {
  expect(registry.installUserDefinitions([doc(src, ID)]).errors).toEqual([])
  const of = (p) => {
    const d = registry.getDefinition(p ? `${ID}~${p}` : ID)
    return d ? registry.computeFor(d, BARS, {}, { newestBarIsForming: true }) : null
  }
  return { whole: of(null), price: of('price'), own: of('own'), of }
}
const ids = (cols) => (runtimeObjectsOf(cols) || { live: [] }).live.map((o) => o.id)

describe('which part draws a drawing', () => {
  it('⭐⭐ THE CASE: `pane: \'own\'` is the own pane\'s, the rest is the price chart\'s, and a fill goes with its lines', () => {
    const p = parts(prog(BOTH))
    expect(ids(p.price)).toEqual(['js:p', 'js:pl', 'js:t'])
    expect(ids(p.own)).toEqual(['js:r', 'js:r2', 'js:rl', 'js:rb', 'js:rf'])
    expect(ids(p.whole)).toHaveLength(8)                          // the run's own record is untouched
    expect(p.price.rsi).toBe(p.whole.rsi)
    expect(p.of('own')).toBe(p.own)                               // the same objects on every paint
    expect(p.of('price')).toBe(p.price)
    // what the run says about its drawings is said once
    expect(runtimeObjectsOf(p.price).notes).toEqual(runtimeObjectsOf(p.whole).notes)
    expect(runtimeObjectsOf(p.whole).notes).toBeTruthy()
    expect(runtimeObjectsOf(p.own).notes).toBeUndefined()
  })
  it('⛔ no drawing asks for the own pane: the price part reads the run\'s own record, the own part has no drawings', () => {
    const p = parts(prog("bar.line('p', 60, 150, 100, 160); bar.label('q', 100, 160, 'x', { pane: 'price' })"))
    expect(p.price).toBe(p.whole)
    expect(runtimeObjectsOf(p.own)).toBe(null)
    expect(JSON.stringify(run(prog("bar.line('p', 60, 150, 100, 160, { pane: 'price' })")).drawings)).not.toMatch(/own_pane/)
  })
  it('⛔ a program whose home is its own pane says nothing new: its drawings are the home part\'s, as they were', () => {
    const src = prog("bar.line('r', 60, 70, 100, 60, { pane: 'own' }); bar.label('p', 100, 160, 'x', { pane: 'price' })", { pane: 'own', out: "rsi: { type: 'line' }, a: { type: 'line', pane: 'price' }" })
    const p = parts(src)
    expect(JSON.stringify(run(src).drawings)).not.toMatch(/own_pane/)
    expect(p.own).toBe(p.whole)
    expect(ids(p.price)).toEqual([])
  })
  it('no output made an own pane: the drawing stays where it was, on the price chart', () => {
    const src = prog("bar.line('r', 60, 70, 100, 60, { pane: 'own' })", { out: "a: { type: 'line' }" })
    registry.installUserDefinitions([doc(src, ID)])
    expect(ids(registry.computeFor(registry.getDefinition(ID), BARS, {}, {}))).toEqual(['js:r'])
    const other = prog("bar.line('r', 60, 70, 100, 60, { pane: 'own' })", { out: "a: { type: 'line' }, rsi: { type: 'line', pane: 'own2' }" })
    const p = parts(other)
    expect(p.price).toBe(p.whole)
    expect(ids(p.of('own2'))).toEqual([])
  })
  it('the part of an own-pane line drawn past the newest bar goes with its line', () => {
    const p = parts(prog('', { out: "rsi: { type: 'line', pane: 'own', offset: 5 }, a: { type: 'line', offset: 5 }" }))
    expect(ids(p.own).length).toBeGreaterThan(0)
    expect(ids(p.own).every((x) => x.startsWith('js:ahead:rsi'))).toBe(true)
    expect(ids(p.price).every((x) => x.startsWith('js:ahead:a'))).toBe(true)
  })
  it('no drawings, or a definition that is no part: what it was', () => {
    expect(partDrawings(null, { partOf: { home: true } })).toBe(null)
    const pay = { live: [] }
    expect(partDrawings(pay, {})).toBe(pay)
  })
})

describe('on the chart', () => {
  it('each part\'s layer is handed its own drawings, and the own part stands in the lower pane', () => {
    __setPaneModeForTest('panes')
    registry.installUserDefinitions([doc(prog(BOTH), ID)])
    const instances = expandPaneParts([{ instanceId: 'm', defId: ID, inputs: {}, hidden: false }], registry.getDefinition)
    const fake = createFakeChart(), layers = {}
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const sync = (list) => binder.sync({ enabled: true, registry, instances: list, bars: BARS, tf: 'D', adjustTime: (t) => t, resolvePlacement, paneMargins: {},
      paneLayout: computePaneLayout(list, { chartHeight: 600, hasVolumeBand: false, separatorPx: SEPARATOR_PX }),
      volOverlaySet: new Set(), volSeparatePane: false, VOL_PANE_INDEX: 1, plan: { fresh: true }, applyData: (s, d) => { if (s && d) s.setData(d) },
      createObjectLayer: (inst) => { const l = { set: (state) => { l.state = state }, clear: () => { l.state = null; l.gone = true } }; layers[inst.instanceId] = l; return l } })
    sync(instances)
    expect(Object.keys(layers).sort()).toEqual(['m', 'm~own'])
    const texts = (id) => [layers[id].state.lines.map((l) => l.y1), layers[id].state.labels.map((l) => l.y), layers[id].state.boxes.length, layers[id].state.tables.length]
    expect(texts('m')).toEqual([[150], [160], 0, 1])
    expect(texts('m~own')).toEqual([[70, 65], [60], 1, 0])
    expect(binder.bindings().filter((b) => b.instanceId === 'm~own').map((b) => b.series.__pane)).toEqual([1])
    // the member hides that pane: its drawings go with it, the price chart's stay
    sync(instances.map((i) => (i.instanceId === 'm~own' ? { ...i, hidden: true } : i)))
    expect(!layers['m~own'].state || layers['m~own'].gone === true).toBe(true)
    expect(texts('m')[0]).toEqual([150])
  })
})

describe('the browser\'s check: a pane with drawings in it is not empty', () => {
  const check = (src) => { const r = run(src); return emptyPaneOf(r.meta, r.drawings) }
  it('⭐ trend lines on the price chart and an RSI below: nothing is empty, and the check passes it', async () => {
    expect(check(prog(BOTH))).toBe(null)
    expect((await checkJs(prog(BOTH), { bars: BARS })).ok).toBe(true)
  })
  it('⛔ a price-chart program that draws nothing there is still refused, by name', async () => {
    expect(check(prog(''))).toBe('price')
    // drawings in the OTHER pane do not fill this one, nor the other way round
    expect(check(prog("bar.line('r', 60, 70, 100, 60, { pane: 'own' })"))).toBe('price')
    const r = await checkJs(prog(''), { bars: BARS })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/script:pane-empty: the price pane holds no drawn output/)
    expect(check(prog("bar.line('p', 60, 150, 100, 160)", { out: "a: { type: 'line' }, rsi: { type: 'value', pane: 'own' }" }))).toBe('own')
    expect(check(prog("bar.line('p', 60, 70, 100, 60, { pane: 'own' })", { out: "a: { type: 'line' }, rsi: { type: 'value', pane: 'own' }" }))).toBe(null)
  })
})
