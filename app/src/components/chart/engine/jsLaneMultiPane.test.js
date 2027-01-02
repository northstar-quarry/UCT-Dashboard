// ⭐⭐ (2026-12-12, plan V1) ONE JAVASCRIPT INDICATOR, MANY PANES. An output names the pane it draws in (`pane: 'price' |
// 'own' | 'own2'..`), so one indicator draws a line on the candles AND an oscillator in its own pane, where it used to
// need a second indicator (a companion). Rails:
//   * THE PRELUDE: `outputs.<k>.pane` reaches the meta, a bad pane and a fill across panes are refused by name, and a
//     drawing's `pane: 'price'` stands it on the price chart (`force_overlay`);
//   * THE SCHEMA: `plots[].pane` validates, a bad one and a fill across panes are refused;
//   * THE REGISTRY: each pane is a part definition resolved from its whole by id, computed as its whole (one run), and
//     only the part in the indicator's own pane carries the drawings;
//   * THE CHART: a multi-pane instance is drawn as one instance per pane (`expandPaneParts`), with a pane of its own for
//     each own part, and the binder puts each part's series in its pane;
//   * ⛔ SAVED INDICATORS: a document with no `pane` anywhere is byte-identical to before, and every list holding only
//     such indicators is the SAME list after expansion.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { plotsFromScriptMeta, SCRIPT_PANES } from './jsLane/scriptDrawings.js'
import { definitionFromScript, emptyPaneOf } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import * as registry from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { createBinder } from './binder'
import { resolvePlacement, stripPlacement, footStripPx } from './placement'
import { createFakeChart, makeBars } from './__tests__/fakeChart'
import { __setPaneModeForTest, computePaneLayout, defaultPaneKeys, SEPARATOR_PX } from './paneLayout'
import { PANE_PARTS, panePartsOf, partDefinition, partDefId, partInstanceId, expandPaneParts, expandPaneKeys,
  hiddenPanesOf, parsePartId } from './paneParts'
import { setInstancePaneHidden } from './instanceControls'
import { legendChips } from './readout'
import './jsLane/install.js'

const BARS = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 9) + i * 0.1
  return { t: 1_700_000_000 + i * 86400, o: c - 0.5, h: c + 1, l: c - 1, c, v: 1e6 + i * 1000 }
})
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())
afterEach(() => { registry.clearUserDefinitions(); __setPaneModeForTest(null) })

// an RSI in its own pane, its average on the candles, and its distance from 50 in a second own pane
const MULTI = `indicator({ name: 'RSI suite', pane: 'own', inputs: { len: { type: 'int', default: 14 } },
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#7E57C2' },
    hi: { type: 'hline', price: 70, label: 'High' },
    ma: { type: 'line', label: 'Close average', pane: 'price', color: '#FF9800' },
    gap: { type: 'histogram', label: 'From 50', pane: 'own2' },
  },
  compute(bar) {
    bar.label('last', bar.index, bar.high, 'L', { pane: 'price' });
    bar.box('zone', 0, 60, bar.index, 40);
    const r = bar.ta.rsi('close', bar.input.len);
    return { rsi: r, ma: bar.ta.sma('close', 10), gap: r === null ? null : r - 50 };
  } })`
const SINGLE = `indicator({ name: 'RSI', pane: 'own', outputs: { rsi: { type: 'line', label: 'RSI' } },
  compute(bar) { return { rsi: bar.ta.rsi('close', 14) } } })`

const run = (src) => runScript(Q, src, { bars: BARS })
const refused = (src) => {
  try { run(src) } catch (e) { expect(e).toBeInstanceOf(ScriptLaneError); return e }
  throw new Error('the script was not refused')
}
const doc = (src, id) => definitionFromScript({ source: src, name: '' }, run(src).meta, { id })

describe('the prelude: the pane an output and a drawing name', () => {
  it('each output says its pane in the meta; one that names none says nothing', () => {
    const m = run(MULTI).meta
    expect(m.pane).toBe('own')
    expect([m.outputs.rsi.pane, m.outputs.hi.pane, m.outputs.ma.pane, m.outputs.gap.pane]).toEqual([undefined, undefined, 'price', 'own2'])
    expect(Object.values(run(SINGLE).meta.outputs).some((o) => 'pane' in o)).toBe(false)
  })
  it('the panes it takes are the chart\'s', () => {
    expect([...SCRIPT_PANES]).toEqual([...PANE_PARTS])
  })
  it('a pane that is not one of them is refused by name', () => {
    const e = refused("indicator({ outputs: { a: { pane: 'left' } }, compute(bar) { return { a: 1 } } })")
    expect(e.message).toMatch(/outputs\.a\.pane is one of price, own, own2, own3, own4, under/)
  })
  it('a fill and its edge in different panes is refused by name', () => {
    const e = refused("indicator({ outputs: { a: {}, b: { pane: 'price' }, f: { type: 'fill', between: ['a', 'b'], color: '#ff0000' } }, compute(bar) { return { a: 1, b: 2 } } })")
    expect(e.message).toMatch(/fill edge 'b' draws in the price pane and the fill in the own pane/)
  })
  it("a drawing's pane: 'price' stands it on the price chart; 'own' and none keep it in the indicator's pane", () => {
    const d = Object.fromEntries(run(MULTI).drawings.map((x) => [x.id, x.props]))
    expect(d.last.force_overlay).toBe(true)
    expect('force_overlay' in d.zone).toBe(false)
    expect(refused("indicator({ outputs: { a: {} }, compute(bar) { bar.line('l', 0, 1, bar.index, 1, { pane: 'own2' }); return { a: 1 } } })").message)
      .toMatch(/pane is one of price, own/)
  })
})

describe('the stored document and the schema', () => {
  it('every row an output makes carries its pane (the colour, edge and OHLC columns too); the rest carry none', () => {
    const { plots } = plotsFromScriptMeta({ outputs: { a: { type: 'line', barColor: true, pane: 'price' }, b: { type: 'line' } } })
    expect(plots.map((p) => [p.key, p.pane])).toEqual([['a', 'price'], ['a__color', 'price'], ['b', undefined]])
  })
  it('a multi-pane document validates', () => {
    expect(validateDefinition(doc(MULTI, 'u_multipane001')).errors || []).toEqual([])
  })
  it('a pane that is not one of the chart\'s, or a fill across panes, is refused', () => {
    const d = doc(MULTI, 'u_multipane001')
    const bad = { ...d, plots: d.plots.map((p) => (p.key === 'gap' ? { ...p, pane: 'left' } : p)) }
    expect(validateDefinition(bad).errors.join('\n')).toMatch(/plots\[\d+\]\.pane: expected one of/)
    const across = { ...d, plots: [...d.plots.map((p) => (p.key === 'rsi' ? { ...p, fill: { with: 'ma', color: '#ff0000' } } : p))] }
    expect(validateDefinition(across).errors.join('\n')).toMatch(/fill\.with: "ma" draws in the "price" pane/)
  })
  it('the door check: a pane holding nothing drawn is the program\'s error', () => {
    expect(emptyPaneOf(run(MULTI).meta)).toBe(null)
    const meta = run("indicator({ outputs: { a: {}, v: { type: 'value', pane: 'own2' } }, compute(bar) { return { a: 1, v: 2 } } })").meta
    expect(emptyPaneOf(meta)).toBe('own2')
  })
})

describe('the registry: one part per pane, one run', () => {
  it('a multi-pane definition has its parts by id; a one-pane one has none', () => {
    const multi = doc(MULTI, 'u_multipane001')
    const single = doc(SINGLE, 'u_singlepane01')
    expect(registry.installUserDefinitions([multi, single]).errors).toEqual([])
    expect(panePartsOf(registry.getDefinition('u_multipane001'))).toEqual(['own', 'price', 'own2'])
    expect(panePartsOf(registry.getDefinition('u_singlepane01'))).toEqual([])
    const price = registry.getDefinition(partDefId('u_multipane001', 'price'))
    expect(price.placement).toEqual({ target: 'price' })
    expect(price.plots.map((p) => p.key)).toEqual(['ma'])
    expect(registry.getDefinition(partDefId('u_multipane001', 'own')).plots.map((p) => p.key)).toEqual(['rsi', 'hi'])
    expect(registry.getDefinition(partDefId('u_multipane001', 'own2')).placement.target).toBe('pane')
    expect(registry.getDefinition(partDefId('u_multipane001', 'own')))
      .toBe(registry.getDefinition(partDefId('u_multipane001', 'own')))          // the same object on every read
    expect(registry.getDefinition(partDefId('u_singlepane01', 'price'))).toBe(null)
    expect(registry.listPartDefinitions().map((d) => d.id)).toEqual(['u_multipane001~own', 'u_multipane001~price', 'u_multipane001~own2'])
    registry.clearUserDefinitions()
    expect(registry.getDefinition(partDefId('u_multipane001', 'own'))).toBe(null)   // a part goes with its whole
  })
  it('every part reads its whole\'s ONE run; only the part in the indicator\'s own pane carries the drawings', () => {
    const multi = doc(MULTI, 'u_multipane001')
    registry.installUserDefinitions([multi])
    const whole = registry.computeFor(multi, BARS, {}, { newestBarIsForming: false })
    const own = registry.computeFor(registry.getDefinition('u_multipane001~own'), BARS, {}, { newestBarIsForming: false })
    const price = registry.computeFor(registry.getDefinition('u_multipane001~price'), BARS, {}, { newestBarIsForming: false })
    expect(own).toBe(whole)
    expect(price.ma).toBe(whole.ma)
    expect(Array.from(price.ma).some(Number.isFinite)).toBe(true)
    expect(runtimeObjectsOf(own).live.map((o) => o.id)).toEqual(['js:last', 'js:zone'])
    expect(runtimeObjectsOf(price)).toBe(null)
  })
})

describe('the chart: one instance per pane', () => {
  const inst = (defId, extra = {}) => ({ instanceId: `i:${defId}`, defId, inputs: {}, hidden: false, ...extra })
  it('⛔ a list of one-pane indicators is the SAME list', () => {
    registry.installUserDefinitions([doc(SINGLE, 'u_singlepane01')])
    const list = [inst('rsi'), inst('u_singlepane01'), inst('macd')]
    expect(expandPaneParts(list, registry.getDefinition)).toBe(list)
  })
  it('a multi-pane instance becomes its panes, in place, its own pane keeping its id', () => {
    registry.installUserDefinitions([doc(MULTI, 'u_multipane001')])
    const m = inst('u_multipane001', { presentation: { avoidLabelOverlap: true } })
    const out = expandPaneParts([inst('rsi'), m, inst('macd')], registry.getDefinition)
    expect(out.map((i) => [i.instanceId, i.defId])).toEqual([
      ['i:rsi', 'rsi'],
      ['i:u_multipane001', 'u_multipane001~own'],
      ['i:u_multipane001~price', 'u_multipane001~price'],
      ['i:u_multipane001~own2', 'u_multipane001~own2'],
      ['i:macd', 'macd'],
    ])
    expect(out[2].partOf).toEqual({ instanceId: 'i:u_multipane001', defId: 'u_multipane001', part: 'price' })
    expect(out[3].presentation).toEqual(m.presentation)
    expect(expandPaneParts([m], registry.getDefinition)[1]).toBe(out[2])    // the same parts on every paint
    expect(parsePartId(out[3].instanceId)).toEqual({ base: 'i:u_multipane001', part: 'own2' })
  })
  it('the layout gives each own part a pane of its own and the price part none', () => {
    registry.installUserDefinitions([doc(MULTI, 'u_multipane001')])
    const out = expandPaneParts([inst('u_multipane001')], registry.getDefinition)
    expect(defaultPaneKeys(out, {})).toEqual(['i:u_multipane001', 'i:u_multipane001~own2'])
    expect(expandPaneKeys(['i:u_multipane001'], [inst('u_multipane001')], registry.getDefinition))
      .toEqual(['i:u_multipane001', 'i:u_multipane001~own2'])
  })
  it('a pane the member hid is drawn hidden, and shows again; the stored instance keeps every other field', () => {
    registry.installUserDefinitions([doc(MULTI, 'u_multipane001')])
    const cs = { indicatorInstances: [inst('u_multipane001', { presentation: { avoidLabelOverlap: true } })] }
    const hid = setInstancePaneHidden(cs, 'i:u_multipane001', 'price', true)
    expect(hiddenPanesOf(hid.indicatorInstances[0])).toEqual(['price'])
    const out = expandPaneParts(hid.indicatorInstances, registry.getDefinition)
    expect(out.map((i) => !!i.hidden)).toEqual([false, true, false])
    const back = setInstancePaneHidden(hid, 'i:u_multipane001', 'price', false)
    expect(back.indicatorInstances[0]).toEqual(cs.indicatorInstances[0])
    expect(setInstancePaneHidden(back, 'i:u_multipane001', 'price', false)).toBe(back)
  })
})

describe('the binder draws each part in its pane', () => {
  const bars = makeBars()
  it('the price part on the candles, the own part in pane 1, the second own pane in pane 2: one run', () => {
    __setPaneModeForTest('panes')
    registry.installUserDefinitions([doc(MULTI, 'u_multipane001')])
    const instances = expandPaneParts([{ instanceId: 'm', defId: 'u_multipane001', inputs: {}, hidden: false }], registry.getDefinition)
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const ctx = {
      enabled: true, registry, instances, bars, adjustTime: (t) => t, resolvePlacement, paneMargins: {},
      paneLayout: computePaneLayout(instances, { chartHeight: 600, hasVolumeBand: false, separatorPx: SEPARATOR_PX }),
      volOverlaySet: new Set(), volSeparatePane: false, VOL_PANE_INDEX: 1, plan: { fresh: true },
      applyData: (series, data) => { if (series && data) series.setData(data) },
    }
    binder.sync(ctx)
    const paneOfColour = (c) => fake.seriesCreated.filter((s) => s.__options.color === c).map((s) => s.__pane)
    expect(paneOfColour('#FF9800')).toEqual([0])          // the average, on the candles
    expect(paneOfColour('#7E57C2')).toEqual([1])          // RSI, in the indicator's own pane
    const panes = new Set(fake.seriesCreated.map((s) => s.__pane))
    expect([...panes].sort()).toEqual([0, 1, 2])          // the histogram, in a second own pane
  })
})

describe('⛔ saved indicators read as before', () => {
  it('a document with no pane anywhere carries no pane field, and its part list is empty', () => {
    const d = doc(SINGLE, 'u_singlepane01')
    expect(JSON.stringify(d)).not.toMatch(/"pane":"(price|own)/)
    expect(d.plots.some((p) => 'pane' in p)).toBe(false)
    expect(panePartsOf(d)).toEqual([])
    expect(partDefinition(d, 'own')).toBe(null)
  })
  it('a stored document from before installs, resolves and computes exactly as it did', () => {
    const stored = JSON.parse(JSON.stringify(doc(SINGLE, 'u_singlepane01')))
    const before = JSON.stringify(stored)
    expect(registry.installUserDefinitions([stored]).errors).toEqual([])
    expect(registry.getDefinition('u_singlepane01')).toEqual(registry.installUserDefinitions([stored]).installed[0])
    expect(JSON.stringify(stored)).toBe(before)
    expect(registry.listPartDefinitions()).toEqual([])
    const cols = registry.computeFor(stored, BARS, {}, {})
    expect(Array.from(cols.rsi).some(Number.isFinite)).toBe(true)
  })
  it('an indicator whose outputs all name its own pane is still one pane', () => {
    const src = "indicator({ pane: 'price', outputs: { a: { pane: 'price' } }, compute(bar) { return { a: bar.close } } })"
    expect(panePartsOf(doc(src, 'u_samepane0001'))).toEqual([])
  })
  it('a part id is never mistaken for an instance or definition id that holds no part', () => {
    expect(parsePartId('legacy:rsi')).toBe(null)
    expect(parsePartId('u_abc~left')).toBe(null)
    expect(partInstanceId('x', 'own2')).toBe('x~own2')
  })
})

// (2026-12-31) columns at the foot of the price chart, as volume bars stand there, on a hidden scale of their own
describe("pane: 'under', the foot of the price chart", () => {
  const UNDER = (home) => `indicator({ name: 'Score', pane: '${home}', outputs: { ${home === 'own' ? "r: { type: 'line' }, " : ''}s: { type: 'histogram', label: 'Score', pane: 'under' } },
    compute(bar) { return { ${home === 'own' ? 'r: 1, ' : ''}s: bar.index % 6 } } })`
  const at = (d) => resolvePlacement({ instanceId: 'i:1', defId: d.id, inputs: {}, hidden: false }, d, { paneLayout: { priceIndex: 0 } })
  it('⭐⭐ THE CASE: it stands in the candles\' pane on its own invisible scale, its feet on the bottom edge, and the candles\' scale is not touched', () => {
    registry.installUserDefinitions([doc(UNDER('price'), 'u_underprice1')])
    const d = registry.getDefinition('u_underprice1~under'), p = at(d)
    expect(d.plots.map((x) => x.key)).toEqual(['s'])
    expect(p).toMatchObject({ paneIndex: 0, autoscale: 'default', lastValue: false, scaleOptions: { visible: false, scaleMargins: { top: 0.8, bottom: 0 } } })
    expect(p.scaleId).not.toBe(at({ id: 'x', placement: { target: 'price' } }).scaleId)
  })
  it('⭐⭐ THE CASE: a ribbon of one height is a thin strip, and columns with heights keep their fifth of the chart', () => {
    registry.installUserDefinitions([doc(UNDER('price'), 'u_understrip1')])
    const d = registry.getDefinition('u_understrip1~under'), p = at(d), on = (col) => stripPlacement(p, d, () => col).scaleOptions.scaleMargins
    expect(on([null, 1, 1, NaN, 1])).toEqual({ top: 0.955, bottom: 0 })
    expect(on(new Float64Array([0, 1, 1, 0]))).toEqual({ top: 0.955, bottom: 0 })
    for (const col of [[1, 2, 1], [null, null], [1, -1], undefined]) expect(on(col)).toEqual({ top: 0.8, bottom: 0 })
    expect(stripPlacement(p, d, () => [1, 1])).toMatchObject({ paneIndex: 0, scaleId: p.scaleId, scaleOptions: { visible: false } })
  })
  it('CONTROL a line under the candles, and a histogram anywhere else, are placed as they were', () => {
    registry.installUserDefinitions([doc(UNDER('price').replace("type: 'histogram'", "type: 'line'"), 'u_understrip2'), doc(UNDER('own').replace(", pane: 'under'", ''), 'u_understrip3')])
    for (const id of ['u_understrip2~under', 'u_understrip3']) {
      const d = registry.getDefinition(id), p = at(d)
      expect(stripPlacement(p, d, () => [1, 1])).toBe(p)
    }
  })
  it('the chart writes the thin band for it, read from the column it computed', () => {
    // as a ribbon is written: a colour on every bar, which is a hidden plot beside the columns
    registry.installUserDefinitions([doc(UNDER('price').replace("type: 'histogram'", "type: 'histogram', barColor: true")
      .replace('return { s: bar.index % 6 }', "return { s: { value: 1, color: bar.close > 105 ? '#00ff00' : '#ff0000' } }"), 'u_understrip4')])
    expect(registry.getDefinition('u_understrip4~under').plots.length).toBeGreaterThan(1)
    const instances = expandPaneParts([{ instanceId: 'm', defId: 'u_understrip4', inputs: {}, hidden: false }], registry.getDefinition)
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    binder.sync({
      enabled: true, registry, instances, bars: makeBars(), adjustTime: (t) => t, resolvePlacement, paneMargins: {},
      paneLayout: computePaneLayout(instances, { chartHeight: 600, hasVolumeBand: false, separatorPx: SEPARATOR_PX }),
      volOverlaySet: new Set(), volSeparatePane: false, VOL_PANE_INDEX: 1, plan: { fresh: true },
      applyData: (series, data) => { if (series && data) series.setData(data) },
    })
    expect(fake.calls.filter((c) => JSON.stringify(c).includes('"top":0.955')).length).toBeGreaterThan(0)
    // (2027-01-02) and says so, for what stands at the pane's foot (the 3M / 6M / YTD buttons stand above it)
    expect(binder.drawsFootStrip()).toBe(true)
    expect([footStripPx(400), footStripPx(0), footStripPx(undefined)]).toEqual([20, 0, 0])
    expect(createBinder({ chart: createFakeChart().chart, LWC: fake.LWC }).drawsFootStrip()).toBe(false)
  })
  it('it is no pane of its own: nothing is added to the stack, and nothing is offered to move', () => {
    registry.installUserDefinitions([doc(UNDER('own'), 'u_underown001')])
    const list = [{ instanceId: 'i:u', defId: 'u_underown001', inputs: {}, hidden: false }]
    expect(expandPaneParts(list, registry.getDefinition).map((i) => i.instanceId)).toEqual(['i:u', 'i:u~under'])
    expect(expandPaneKeys(['i:u'], list, registry.getDefinition)).toEqual(['i:u'])
  })
  it('a program that draws only there passes the door: the price chart is never an empty pane', () => {
    expect(emptyPaneOf(run(UNDER('price')).meta)).toBe(null)
    expect(validateDefinition(doc(UNDER('price'), 'u_underprice1')).errors || []).toEqual([])
  })
  it('⛔ what paints the candles or the whole pane is refused there by name', () => {
    for (const t of ['background', 'barcolor', 'candles', 'arrow']) {
      expect(refused(`indicator({ outputs: { a: {}, b: { type: '${t}', pane: 'under' } }, compute(bar) { return { a: 1 } } })`).message).toMatch(/pane: 'under' stands a/)
    }
  })
  it('it is listed once: the price part that draws nothing adds no row of its own name', () => {
    registry.installUserDefinitions([doc(UNDER('price'), 'u_underprice1')])
    const list = expandPaneParts([{ instanceId: 'i:u', defId: 'u_underprice1', inputs: {}, hidden: false }], registry.getDefinition)
    expect(legendChips([], null, registry.getDefinition, list).map((c) => [c.instanceId, c.label])).toEqual([['i:u~under', 'Score']])
  })
})

describe('a plot\'s width and dash style (2026-12-31)', () => {
  const rows = (out, inputs = '{}') => doc(`indicator({ inputs: ${inputs}, outputs: { a: ${out} }, compute(bar) { return { a: bar.close } } })`, 'u_lookwidth1')
  it('⭐⭐ a histogram that names a width is drawn that wide; one that names none fills its bar', () => {
    expect(rows("{ type: 'histogram', width: 3 }").plots[0]).toMatchObject({ style: 'histogram', width: 3, bars: 'width' })
    expect('bars' in rows("{ type: 'histogram' }").plots[0]).toBe(false)
  })
  it('a width and a style that name a setting follow it, and the document validates', () => {
    const d = rows("{ type: 'line', width: 'w', style: 's' }", "{ w: { type: 'int', min: 1, max: 10, default: 3 }, s: { type: 'choice', default: 'dashed', options: ['solid', 'dashed', 'dotted'] } }")
    expect(d.plots[0]).toMatchObject({ width: '$w', lineStyle: '$s' })
    const v = validateDefinition(d)
    expect((v.errors || []).join(' | ')).toBe('')
    expect(v.def.plots[0]).toMatchObject({ width: 3, lineStyle: 'dashed' })
  })
  it('⛔ a setting that could leave the range is not followed: the line keeps its own width', () => {
    expect(rows("{ type: 'line', width: 'w' }", "{ w: { type: 'int', min: 1, max: 50, default: 3 } }").plots[0].width).toBe(2)
  })
})
