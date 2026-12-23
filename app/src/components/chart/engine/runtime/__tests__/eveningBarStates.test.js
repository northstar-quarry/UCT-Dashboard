// app/src/components/chart/engine/runtime/__tests__/eveningBarStates.test.js
//
// A CLOSED DAILY BAR BEFORE ITS EVENING CONFIRMATION. From the 16:00 ET close until the evening TradingView's newest
// daily bar still reads `barstate.isconfirmed` = false, and `barstate.islastconfirmedhistory` stands on the bar before
// it (`hist-check-249-rddt-1d-2026-12-23.json`, `barstate-evening-2026-12-23.json`). The server says so
// (`newest_bar_unconfirmed`), the chart carries it as `newestBarUnconfirmed`. Held here: the clock rule, the capture,
// both lanes' values and drawings, that no other bar set inherits it, and that every memo tells the two answers apart.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { computeClock, CLOCK_COLUMNS } from '../../../indicators.js'
import { clockColumnsOf } from '../../clockMemo.js'
import { interpret } from '../../ast/interpret.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { runtimeClockOpts, runtimeClockOptsFrom, newestBarUnconfirmedFrom } from '../../ast/pineRuntimeClock.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { hostObjectRun, hostObjectReaderOpts } from '../../hostObjects'
import {
  hostObjectsOffThread, resetHostLaneAsync, setHostLaneWorkerFactory, isHostLanePending,
  __routeEveryHostDocumentForTests,
} from '../../hostLaneAsync'
import { standInWorkers } from '../../__tests__/hostLaneStandIn'
import * as registry from '../../nativeRegistry'
import { createBinder, prepKeyOf } from '../../binder'
import { addInstance } from '../../instanceControls'
import { mergeChartSettings } from '../../../chartDefaults'
import { createFakeChart } from '../../__tests__/fakeChart'
import { computeCustomStats } from '../../customStatCompute'
import { runtimeErrorStopFor } from '../../runtimeErrorStop'
import { runtimeColumnsFor, resetRuntimeSessions, resetRuntimeLedgers, setRuntimeRunner } from '../runtimeColumns.js'
import { workerRunner, resetRuntimeAsync } from '../runtimeAsync.js'
import { buildObjectLane } from '../objectLane.js'
import { runtimeObjectsOf } from '../runtimeObjects'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { openDoor, closeDoor, walk } from './memberDoorRun.js'

const CAP = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..',
  'tests/fixtures/vendor/harness/hist-check-249-rddt-1d-2026-12-23.json'), 'utf8'))
const CAP_BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
const readOf = (title) => {
  const at = CAP.plotValues.fields.indexOf(CAP.study.plots.find((p) => p.title === title).id)
  return CAP.plotValues.rows.map((r) => r[at])
}

const N = 40
const BARS = walk(7, N)
const L = N - 1
const EVENING = { newestBarIsForming: false, newestBarUnconfirmed: true }
const CONFIRMED = { newestBarIsForming: false }
const series = (name) => ({ type: 'series', name })
const at = (col, i) => (Number.isNaN(col[i]) ? null : col[i])

describe('the clock', () => {
  it('evening: the newest bar is not confirmed, the bar before is the last confirmed history; nothing else moves', () => {
    const was = computeClock(BARS, 'D', false)
    const now = computeClock(BARS, 'D', false, { unconfirmed: true })
    for (const name of CLOCK_COLUMNS) {
      const moved = [...now[name].keys()].filter((i) => !Object.is(now[name][i], was[name][i]))
      expect(moved, name).toEqual(name === 'isconfirmed' ? [L] : name === 'islastconfirmedhistory' ? [L - 1, L] : [])
    }
    expect([now.isconfirmed[L], now.isconfirmed[L - 1]]).toEqual([0, 1])
    expect([now.islastconfirmedhistory[L], now.islastconfirmedhistory[L - 1]]).toEqual([0, 1])
    expect([now.isrealtime[L], now.ishistory[L]]).toEqual([0, 1])
  })
  it('a series of one bar has no last confirmed history bar', () => {
    const c = computeClock(BARS.slice(0, 1), 'D', false, { unconfirmed: true })
    expect([c.isconfirmed[0], c.islastconfirmedhistory[0]]).toEqual([0, 0])
  })
  it('beside a forming or unknown bar, and unless strictly true, it changes nothing', () => {
    for (const forming of [true, null]) {
      expect(computeClock(BARS, 'D', forming, { unconfirmed: true })).toEqual(computeClock(BARS, 'D', forming))
    }
    for (const u of [false, undefined, null, 1, 'true']) {
      expect(computeClock(BARS, 'D', false, { unconfirmed: u })).toEqual(computeClock(BARS, 'D', false))
    }
  })
  it('the fact is read strictly, under both spellings, only beside a closed bar', () => {
    expect(newestBarUnconfirmedFrom({ newest_bar_is_forming: false, newest_bar_unconfirmed: true })).toBe(true)
    expect(newestBarUnconfirmedFrom({ interpretOpts: EVENING })).toBe(true)
    expect(newestBarUnconfirmedFrom({ newestBarIsForming: true, newestBarUnconfirmed: true })).toBe(false)
    expect(newestBarUnconfirmedFrom({ newestBarUnconfirmed: true })).toBe(false)
    expect(newestBarUnconfirmedFrom({ newestBarIsForming: false, newestBarUnconfirmed: 'true' })).toBe(false)
    expect(newestBarUnconfirmedFrom(null)).toBe(false)
    expect(runtimeClockOptsFrom(EVENING).interpretOpts.newestBarUnconfirmed).toBe(true)
    expect(runtimeClockOpts(false)).toEqual({ newestBarIsForming: false, interpretOpts: { newestBarIsForming: false } })
  })
})

describe('the server\'s clock answers the same', () => {
  // `tests/test_bars_evening_confirmation.py` holds `compute_clock` to the same file
  const DOC = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/ast/clock_evening_parity.json'), 'utf8'))
  it.each(DOC.cases.map((c) => [`${c.tf}, ${c.n} bars, forming ${c.forming}, unconfirmed ${c.unconfirmed}`, c]))('%s', (_n, c) => {
    const cols = computeClock(DOC.bars.slice(0, c.n), c.tf, c.forming, { unconfirmed: c.unconfirmed })
    for (const [name, want] of Object.entries(c.expected)) {
      expect(Array.from(cols[name], (v) => (Number.isNaN(v) ? null : v)), name).toEqual(want)
    }
  })
})

describe('hist-check-249 (RDDT 1D, read 17:16 ET): the bar states on every bar', () => {
  const NAMES = [['a1 islast', 'islast'], ['a2 isrealtime', 'isrealtime'], ['a3 ishistory', 'ishistory'],
    ['a4 isconfirmed', 'isconfirmed'], ['a5 islastconfirmedhistory', 'islastconfirmedhistory'], ['a6 isnew', 'isnew']]
  it.each(NAMES)('%s: the clock column', (title, name) => {
    const got = Array.from(computeClock(CAP_BARS, 'D', false, { unconfirmed: true })[name])
    const want = readOf(title)
    // `isnew` stays blank on the newest bar: what TradingView answers there depends on when the chart was loaded
    if (name === 'isnew') { expect(got.pop()).toBeNaN(); want.pop() }
    expect(got).toEqual(want)
  })
  it('through the run', () => {
    const run = (evening) => {
      const built = buildRuntimeIr(CAP.source.text, { bars: CAP_BARS, inputs: {}, objectsInRun: true, pane: true, symbolAtBind: true,
        realtimeLedger: true, plotColours: true, tf: 'D', basePeriod: 'D', ...runtimeClockOpts(false, { tf: 'D' }, evening) })
      expect(built.ok, built.refusal && built.refusal.message).toBe(true)
      const program = lowerIrProgram(built.ir, { historyFromListing: true })
      return execute(program, { bars: CAP_BARS.length, columns: program.columns, confirmed: true,
        series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(CAP_BARS.map((b) => b[k]))) }).outputs.map((o) => Array.from(o))
    }
    const now = run(true)
    const newest = CAP_BARS.length - 1
    NAMES.forEach(([title, name], k) => {
      const want = readOf(title)
      const off = want.flatMap((v, i) => (Object.is(v, now[k][i]) || (name === 'isnew' && i === newest) ? [] : [i]))
      expect(off, title).toEqual([])
    })
    // CONTROL: without the fact the two states differ from the reading, and only on the newest two bars
    const was = run(false)
    expect(readOf('a4 isconfirmed').flatMap((v, i) => (v === was[3][i] ? [] : [i]))).toEqual([newest])
    expect(readOf('a5 islastconfirmedhistory').flatMap((v, i) => (v === was[4][i] ? [] : [i]))).toEqual([newest - 1, newest])
  })
})

describe('no other bar set inherits it', () => {
  const eve = { tf: 'D', ...EVENING }
  const closed = { tf: 'D', ...CONFIRMED }
  const both = (tree, more = {}) => [eve, closed].map((o) => Array.from(interpret(tree, BARS, {}, undefined, undefined, { ...o, ...more })))
  it('CONTROL: the chart\'s own newest bar moves', () => {
    const [a, b] = both(series('isconfirmed'))
    expect([a[L], b[L]]).toEqual([0, 1])
  })
  it.each(['tf_live', 'tf_merge', 'tf'])('a weekly read (%s) keeps its answer', (type) => {
    const [a, b] = both({ type, value: 'W', args: [series('isconfirmed')] })
    expect(b.some((v) => v === 1)).toBe(true)
    expect(a).toEqual(b)
  })
  it('a read of another symbol keeps its answer', () => {
    const [a, b] = both({ type: 'sym', value: 'SPY', args: [series('isconfirmed')] }, { symbols: { SPY: walk(9, N) } })
    expect(b[L]).toBe(1)
    expect(a).toEqual(b)
  })
})

// ─── both lanes, through the member door ─────────────────────────────────────
const VALUE = 'plot(barstate.isconfirmed ? close : na, "v")\n'
const TABLE = 'if barstate.islastconfirmedhistory\n    label.new(bar_index, high, "lch")\n'
  + 'if barstate.isconfirmed\n    label.new(bar_index, low, "ok")\n'
const HEAD = '//@version=6\nindicator("e", overlay = true, max_labels_count = 500)\n'
// a loop over a list is the runtime lane's own; the same two drawings stand in it
const RUN_ONLY = 'var q = array.new<float>()\nq.push(close)\nif q.size() > 3\n    q.shift()\nfloat s = 0\nfor x in q\n    s += x\nplot(s, "s")\n'
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const ctxOf = (evening, more = {}) => ({ tf: 'D', symbol: SYMBOL, historyFromListing: true, ...(evening ? EVENING : CONFIRMED), ...more })
let ids = []
let seq = 0
const install = (source) => {
  const built = memberPaneDefinition({ source, id: `u_evening-${seq += 1}`, name: 'e' })
  expect(built.ok, built.reason).toBe(true)
  const { installed, errors } = registry.installUserDefinitions([JSON.parse(JSON.stringify(built.definition))])
  expect(installed.length, errors.join(' | ')).toBe(1)
  ids.push(installed[0].id)
  return installed[0]
}
beforeEach(() => { openDoor(); registry.registerRuntimeLane(runtimeColumnsFor); setRuntimeRunner(null) })
afterEach(() => {
  for (const id of ids) registry.uninstallUserDefinition(id)
  ids = []
  resetRuntimeAsync(); setRuntimeRunner(null); resetRuntimeSessions(); resetRuntimeLedgers()
  resetHostLaneAsync(); __routeEveryHostDocumentForTests(false); closeDoor()
})
const firstCol = (cols) => cols[Object.keys(cols)[0]]
const labels = (live) => live.map((o) => `${o.props.text}@${o.props.x}`)
const marks = (live) => ({ lch: labels(live).filter((s) => s.startsWith('lch')), okNewest: labels(live).includes(`ok@${L}`),
  okBefore: labels(live).includes(`ok@${L - 1}`) })
const EVENING_MARKS = { lch: [`lch@${L - 1}`], okNewest: false, okBefore: true }
const CONFIRMED_MARKS = { lch: [`lch@${L}`], okNewest: true, okBefore: true }

describe('a value and drawings, in both lanes', () => {
  it('host lane: the value is na on the newest bar, the drawings stand where the guards hold', () => {
    const def = install(HEAD + VALUE + TABLE)
    expect(def.compute.kind).toBe('ast')
    const val = (evening) => firstCol(registry.computeFor(def, BARS, {}, ctxOf(evening)))
    expect([at(val(true), L), at(val(true), L - 1)]).toEqual([null, BARS[L - 1].c])
    expect(at(val(false), L)).toBe(BARS[L].c)
    const drawn = (evening) => marks(hostObjectRun(def, BARS, hostObjectReaderOpts(ctxOf(evening), {})).run.live)
    expect(drawn(true)).toEqual(EVENING_MARKS)
    expect(drawn(false)).toEqual(CONFIRMED_MARKS)
  })
  it('host lane: a table on the last confirmed history bar is drawn, with that bar\'s close', () => {
    const def = install(`${HEAD}plot(close)\nvar t = table.new(position.top_right, 1, 1)\nif barstate.islastconfirmedhistory\n    table.cell(t, 0, 0, str.tostring(close))\n`)
    const text = (evening) => JSON.stringify(hostObjectRun(def, BARS, hostObjectReaderOpts(ctxOf(evening), {})).run.live)
    expect(text(true)).toContain(`"${BARS[L - 1].c}"`)
    expect(text(false)).toContain(`"${BARS[L].c}"`)
  })
  it('runtime lane: the same', () => {
    const def = install(HEAD + RUN_ONLY + VALUE + TABLE)
    expect(def.compute.kind).toBe('runtime')
    const key = def.plots.find((p) => /^v$/.test(p.label || p.title || p.name || '')).key
    const run = (evening) => registry.computeFor(def, BARS, undefined, ctxOf(evening))
    expect([at(run(true)[key], L), at(run(true)[key], L - 1)]).toEqual([null, BARS[L - 1].c])
    expect(at(run(false)[key], L)).toBe(BARS[L].c)
    expect(marks(runtimeObjectsOf(run(true)).live)).toEqual(EVENING_MARKS)
    expect(marks(runtimeObjectsOf(run(false)).live)).toEqual(CONFIRMED_MARKS)
  })
  // `objectFnInline.js::HOLDS_TO_THE_LAST_BAR`: a history call under `barstate.isconfirmed` is served as its every-bar
  // number, because the guard fails at most on the newest bar. The evening keeps that true; the newest bar draws nothing.
  it('a pivot under `barstate.isconfirmed`: both lanes draw the same bars, evening and confirmed', () => {
    const src = 'p = barstate.isconfirmed ? ta.highest(high, 3) : na\nif not na(p)\n    label.new(bar_index, p, "p")\n'
    const def = install(`${HEAD}plot(close)\n${src}`)
    const rt = install(HEAD + RUN_ONLY + src)
    expect([def.compute.kind, rt.compute.kind]).toEqual(['ast', 'runtime'])
    const want = (last) => BARS.slice(0, last + 1).map((_, i) => [i, Math.max(...BARS.slice(Math.max(0, i - 2), i + 1).map((b) => b.h))])
      .filter(([i]) => i >= 2)
    for (const evening of [true, false]) {
      const pick = (live) => live.filter((o) => o.props.x >= 2).map((o) => [o.props.x, o.props.y])
      expect(pick(hostObjectRun(def, BARS, hostObjectReaderOpts(ctxOf(evening), {})).run.live)).toEqual(want(evening ? L - 1 : L))
      expect(pick(runtimeObjectsOf(registry.computeFor(rt, BARS, undefined, ctxOf(evening))).live)).toEqual(want(evening ? L - 1 : L))
    }
  })
  it('the object lane built from a caller\'s options reads the fact there', () => {
    const src = `${HEAD}plot(close)\n${TABLE}`
    const col = (o) => {
      const lane = buildObjectLane(src, { tf: 'D', bars: BARS, ...o })
      expect(lane.ok, JSON.stringify(lane.refusal || lane)).toBe(true)
      return lane.program.columns.map((c) => c[L])
    }
    expect(col(EVENING)).not.toEqual(col(CONFIRMED))
  })
})

// ─── every memo names the fact: the same bars array, only the fact changes ───
describe('memo keys: the confirmation landing over the same bars is a new answer', () => {
  it('the clock memo', () => {
    expect(clockColumnsOf(BARS, 'D', false, { unconfirmed: true }).isconfirmed[L]).toBe(0)
    expect(clockColumnsOf(BARS, 'D', false).isconfirmed[L]).toBe(1)
    expect(clockColumnsOf(BARS, 'D', false, { unconfirmed: true }).isconfirmed[L]).toBe(0)
  })
  it('the runtime lane\'s run (runKey)', () => {
    const def = install(HEAD + RUN_ONLY + VALUE)
    const key = def.plots.find((p) => /^v$/.test(p.label || p.title || p.name || '')).key
    expect(at(registry.computeFor(def, BARS, undefined, ctxOf(true))[key], L)).toBeNull()
    expect(at(registry.computeFor(def, BARS, undefined, ctxOf(false))[key], L)).toBe(BARS[L].c)
  })
  it('the runtime worker: the fact crosses, and a waiting job of the other answer is not the same picture', () => {
    const posted = []
    const run = workerRunner(() => ({ postMessage: (m) => posted.push(m), terminate() {} }))
    const def = { id: 'x', compute: { fn: 'x', source: '//@version=6\nindicator("t")\nplot(close)', outputs: { v: 0 } } }
    const forgotten = []
    const ask = (name, ctx) => run(def, BARS, ctx, () => {}, () => forgotten.push(name))
    ask('first', ctxOf(true))
    const jobs = posted.filter((m) => m.ctx)
    if (jobs.length) expect(jobs[0].ctx.newestBarUnconfirmed).toBe(true)
    ask('evening', ctxOf(true)); ask('confirmed', ctxOf(false))
    expect(forgotten).not.toContain('evening')
    ask('evening again', ctxOf(true))
    expect(forgotten).toContain('evening')
  })
  it('the host worker\'s values and drawings (jobKeyOf, objectsKeyOf)', () => {
    __routeEveryHostDocumentForTests(true)
    const workers = standInWorkers()
    setHostLaneWorkerFactory(workers.factory)
    const def = install(HEAD + VALUE + TABLE)
    const values = (evening) => {
      const ask = () => registry.computeFor(def, BARS, {}, ctxOf(evening, { hostPane: 'p1' }))
      if (isHostLanePending(ask())) workers.drain()
      return firstCol(ask())
    }
    expect(at(values(true), L)).toBeNull()
    expect(at(values(false), L)).toBe(BARS[L].c)
    const drawn = (evening) => {
      const ask = () => hostObjectsOffThread(def, BARS, hostObjectReaderOpts(ctxOf(evening), {}), 'p1')
      if (ask().pending) workers.drain()
      return marks(ask().host.run.live)
    }
    expect(drawn(true)).toEqual(EVENING_MARKS)
    expect(drawn(false)).toEqual(CONFIRMED_MARKS)
  })
  it('a custom header stat', () => {
    const def = install(`${HEAD}plot(barstate.isconfirmed ? close : open, "c")\n`)
    const entry = { id: 'c1', defId: def.id, plotKey: def.plots[0].key, inputs: {} }
    const text = (evening) => computeCustomStats([entry], BARS, { sym: 'RDDT', ...ctxOf(evening) })['cx:c1'].value
    expect([text(true), text(false), text(true)]).toEqual([BARS[L].o, BARS[L].c, BARS[L].o])
  })
  it('the `runtime.error` stop', () => {
    const def = install(`${HEAD}plot(close)\nif barstate.isconfirmed and bar_index == ${L}\n    runtime.error("newest")\n`)
    const reached = (evening) => runtimeErrorStopFor(def, BARS, {}, ctxOf(evening)).reached
    expect([reached(true), reached(false), reached(true)]).toEqual([false, true, false])
  })
  it('the binder: the same bars array, the confirmation lands, the column is computed again', () => {
    const def = install(HEAD + VALUE)
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const cs = addInstance(mergeChartSettings({}), def.id, registry)
    const instances = cs.indicatorInstances.filter((i) => i.defId === def.id)
    const seen = []
    const spy = { ...registry, computeFor: (d, ...rest) => { if (d.id === def.id) seen.push(rest[2].newestBarUnconfirmed === true); return registry.computeFor(d, ...rest) } }
    const sync = (evening) => binder.sync({ enabled: true, cs, instances, registry: spy, bars: BARS, tf: 'D', sym: 'RDDT', ...ctxOf(evening),
      adjustTime: (t) => t, applyData: (s, data) => s.setData(data), plan: { fresh: true },
      resolvePlacement: () => ({ paneIndex: 0, scaleId: def.id, scaleOptions: {} }), createObjectLayer: () => ({ set: () => {}, clear: () => {} }) })
    sync(true); sync(true); sync(false); sync(false)
    expect(seen).toEqual([true, false])
  })
  it('the binder\'s key of a column prepared ahead (server lane)', () => {
    const inst = { instanceId: 'i', defId: 'movingAverage', inputs: {} }
    const def = registry.getDefinition('movingAverage')
    // a native reads no bar state, so its key does not move
    const key = (unconfirmed) => prepKeyOf(registry, def, inst, null, { sym: 'A', tf: 'D', forming: false, unconfirmed })
    expect(key(true)).toEqual(key(false))
  })
})
