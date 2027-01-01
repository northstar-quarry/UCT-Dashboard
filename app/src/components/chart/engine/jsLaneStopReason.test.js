// ⭐⭐ (2026-12-12, lane V) A JavaScript indicator that failed says why on the chart, through the binder and the strip's own
// store; it never reads as still running.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import * as registry from './nativeRegistry'
import { createBinder } from './binder'
import { addInstance } from './instanceControls'
import { mergeChartSettings } from '../chartDefaults'
import { createFakeChart } from './__tests__/fakeChart'
import { runtimeErrorNoticeFor, resetRuntimeErrorNotices } from './runtimeErrorNotice'
import { resetScriptColumns, warmScriptLane, scriptRunPendingOf } from './scriptColumns'
import { withColumnErrors } from './astColumns.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import './jsLane/install.js'

const bars = Array.from({ length: 30 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 2 + i)).toISOString().slice(0, 10), o: 1, h: 2, l: 1, c: 1 + i / 10, v: 5 }))
const ID = 'u_aabbccddee01'
const docOf = (body, outputs = { a: { type: 'line', label: 'A' } }) => definitionFromScript(
  { source: `indicator({\n  outputs: { a: { type: 'line' } },\n  compute(bar) {\n    ${body}\n  },\n})`, name: 'Mine' }, { pane: 'own', outputs, inputs: {} }, { id: ID })

function onChart(def) {
  const { errors } = registry.installUserDefinitions([def])
  expect(errors).toEqual([])
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC, scope: 's' })
  const cs = addInstance(mergeChartSettings({}), ID, registry.getDefinition)
  const instances = cs.indicatorInstances.filter((i) => i.defId === ID)
  binder.sync({ enabled: true, cs, instances, registry, bars, tf: 'D', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
    adjustTime: (t) => t, applyData: (series, data) => series.setData(data), plan: { fresh: true },
    resolvePlacement: () => ({ paneIndex: 1, scaleId: 'right', scaleOptions: {} }) })
  return runtimeErrorNoticeFor(instances[0].instanceId, 's')
}

beforeAll(async () => { await warmScriptLane() })
afterEach(() => { registry.uninstallUserDefinition(ID); resetScriptColumns(); resetRuntimeErrorNotices() })

describe('a JavaScript indicator that drew nothing', () => {
  it('says its error, the line it is on and the next step', () => {
    const said = onChart(docOf('return { a: nope.x }'))
    expect(said).toMatch(/stopped with an error \(ReferenceError: .*nope.*, line 4\)/)
    expect(said).toMatch(/Open it in Create Indicator and ask for a fix/)
    expect(said).not.toMatch(/running this script/)
  })
  it('says a syntax mistake', () => {
    expect(onChart(docOf('return { a: 1 +* 2 }'))).toMatch(/its code has a mistake and cannot run \(SyntaxError/)
  })
  it('a run that draws says nothing', () => {
    expect(onChart(docOf('return { a: bar.close }'))).toBe(null)
  })
})

// ⭐⭐ (2026-12-31, relative_strength-027) a program of drawings whose only output is a fixed level holds no column: "Still
// calculating" stood over it for good
describe('a program with no column of its own', () => {
  const LEVEL = { a: { type: 'hline', price: 1, label: 'One' } }
  const level = (body, pane = 'own', outputs = LEVEL) => definitionFromScript({ source: `indicator({ pane: '${pane}', outputs: { a: { type: 'hline', price: 1 } },\n compute(bar) { ${body} } })`, name: 'Mine' }, { pane, outputs, inputs: {} }, { id: ID })
  it('⭐⭐ THE CASE: once its run is done nothing says it is still calculating, with drawings and without', () => {
    expect(onChart(level("if (bar.isLast) bar.label('x', bar.index, 1, 'here'); return { a: null }"))).toBe(null)
    registry.uninstallUserDefinition(ID); resetScriptColumns(); resetRuntimeErrorNotices()
    expect(onChart(level('return { a: null }'))).toBe(null)
  })
  it('a pane\'s own copy of the record is finished too, and a record nobody finished is not', () => {
    const d = level('return { a: null }', 'own', { a: LEVEL.a, b: { type: 'hline', price: 2, label: 'Two', pane: 'price' } })
    expect(registry.installUserDefinitions([d]).errors).toEqual([])
    const part = registry.getDefinition(`${ID}~price`), cols = registry.computeFor(part, bars, {}, { newestBarIsForming: false })
    expect(Object.keys(cols)).toEqual([])
    expect(scriptRunPendingOf(part, cols)).toBe(null)
    expect(scriptRunPendingOf(part, {})).toMatchObject({ what: 'values' })
  })
  it('⛔ one that stops still says why', () => {
    expect(onChart(level('return { a: nope.x }'))).toMatch(/stopped with an error/)
  })
})

describe('each stop, in words', () => {
  const def = docOf('return {}')
  const refused = (guard, message) => withColumnErrors({}, { a: { guard, message } })
  it('the clock, the work, the memory, the page and a read each say their own reason', () => {
    const say = (g, m = 'm') => registry.runtimeRunStopOf(def, refused(g, m)).sentence
    expect(say('script:deadline')).toMatch(/ran too long on this computer. Reload the page/)
    expect(say('script:work-limit')).toMatch(/too much work for this many bars/)
    expect(say('script:memory')).toMatch(/more memory/)
    expect(say('script:sandbox-unavailable')).toMatch(/could not start/)
    expect(say('daily-read:no-daily-bars', 'This indicator reads `EV-X`, and this view holds no daily bars.')).toBe('not drawn: This indicator reads `EV-X`, and this view holds no daily bars')
  })
  it('a refused run is never still running, and a run in flight still is', () => {
    expect(scriptRunPendingOf(def, refused('script:runtime', 'x'))).toBe(null)
    expect(scriptRunPendingOf(def, {})).toMatchObject({ what: 'values' })
    expect(registry.runtimeRunStopOf(def, {})).toBe(null)
  })
})
