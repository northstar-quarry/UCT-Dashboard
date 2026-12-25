// app/src/components/chart/engine/runtime/__tests__/timenowMoment.test.js
//
// PINE'S `timenow` IS THE MOMENT OF THE CALCULATION. TradingView reads one instant, the time of the reading, on every bar of
// the history (`hist-check-249-rddt-1d-2026-12-23.json`, 693 bars; `hist-check-88-*`, in milliseconds). The chart takes it once
// per bars array (`chart/chartMoment.js`) and hands it in as `momentMs`; nobody else hands one in, and `timenow` is then the
// newest bar's own time, as it was. Held here: the clock rule and the captures, both lanes' values and drawings, that no other
// bar set inherits it, that every memo tells two moments apart, that a script that does not read it is not touched by it, that
// no run ever holds two moments, and where a drawing placed at the moment lands.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { computeClock, CLOCK_COLUMNS, CLOCK_NOW, momentMsOf } from '../../../indicators.js'
import { momentOfBars } from '../../../chartMoment.js'
import { buildFutureWhitespace } from '../../../futureWhitespace.js'
import { clockColumnsOf, clockFactsOf, ctxForMoment, readsMoment } from '../../clockMemo.js'
import { interpret } from '../../ast/interpret.js'
import { translatePine } from '../../ast/pine.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { runtimeClockOpts, runtimeClockOptsFrom, momentMsFrom } from '../../ast/pineRuntimeClock.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { hostObjectRun, hostObjectReaderOpts } from '../../hostObjects'
import { makeBarClock } from '../../objectRenderState.js'
import {
  hostObjectsOffThread, resetHostLaneAsync, setHostLaneWorkerFactory, isHostLanePending,
  __routeEveryHostDocumentForTests,
} from '../../hostLaneAsync'
import { standInWorkers } from '../../__tests__/hostLaneStandIn'
import { momentOfCapture } from '../../__tests__/vendorHarness/ourSide.js'
import * as registry from '../../nativeRegistry'
import { createBinder } from '../../binder'
import { addInstance } from '../../instanceControls'
import { mergeChartSettings } from '../../../chartDefaults'
import { createFakeChart } from '../../__tests__/fakeChart'
import { computeCustomStats } from '../../customStatCompute'
import { runtimeErrorStopFor } from '../../runtimeErrorStop'
import { runtimeColumnsFor, resetRuntimeSessions, resetRuntimeLedgers, setRuntimeRunner, computeRuntimeColumns, runtimeIncrementalOf } from '../runtimeColumns.js'
import { workerRunner, resetRuntimeAsync } from '../runtimeAsync.js'
import { buildObjectLane } from '../objectLane.js'
import { runtimeObjectsOf } from '../runtimeObjects'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { openDoor, closeDoor, walk } from './memberDoorRun.js'

const REPO = path.resolve(process.cwd(), '..')
const capture = (id) => JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/vendor/harness', `${id}.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 }))
const readOf = (cap, title) => {
  const at = cap.plotValues.fields.indexOf(cap.study.plots.find((p) => p.title === title).id)
  return cap.plotValues.rows.map((r) => r[at])
}

const N = 40
const BARS = walk(7, N)
const L = N - 1
const NEWEST = computeClock(BARS, 'D').time[L] * 1000
// Saturday 2023-03-04 14:37:12.345 in New York, and three minutes later
const A = Date.UTC(2023, 2, 4, 19, 37, 12, 345)
const B = A + 180000
const series = (name) => ({ type: 'series', name })

describe('the clock', () => {
  it('the moment stands on every bar, with its New York calendar; nothing else moves', () => {
    const was = computeClock(BARS, 'D', false)
    const now = computeClock(BARS, 'D', false, { momentMs: A })
    for (const name of CLOCK_COLUMNS) if (!CLOCK_NOW.includes(name)) expect(now[name], name).toEqual(was[name])
    expect(CLOCK_NOW.map((name) => [...new Set(now[name])])).toEqual([[A / 1000], [2023], [3], [4], [14], [37]])
  })
  it('nobody handed one: the newest bar\'s own time, as `last_bar_time`', () => {
    for (const momentMs of [undefined, null, NaN, Infinity, 0, String(A), A / 1000]) {
      const c = computeClock(BARS, 'D', false, { momentMs })
      expect(CLOCK_NOW.map((name) => c[name])).toEqual(['time', 'year', 'month', 'dayofmonth', 'hour', 'minute'].map((k) => c[`lastbar${k}`]))
      expect(momentMsOf(momentMs)).toBeNull()
    }
  })
  it('`nowtime * 1000` is the millisecond count exactly, from November 2004 to January 2038', () => {
    const [from, to] = [Date.UTC(2004, 10, 5), Date.UTC(2038, 0, 19)]
    let off = 0
    for (let k = 0; k < 200000; k += 1) {
      const ms = from + Math.floor(((to - from) * k) / 200000) + (k % 1000)
      if ((ms / 1000) * 1000 !== ms) off += 1
    }
    expect(off).toBe(0)
  })
  it('it is read under one spelling, on the payload or in its `interpretOpts`', () => {
    expect([momentMsFrom({ momentMs: A }), momentMsFrom({ interpretOpts: { momentMs: A } }), momentMsFrom({}), momentMsFrom(null), momentMsFrom({ momentMs: 5 })])
      .toEqual([A, A, null, null, null])
    expect(runtimeClockOptsFrom({ newestBarIsForming: false, momentMs: A }).interpretOpts).toEqual({ newestBarIsForming: false, momentMs: A })
    expect(runtimeClockOpts(false)).toEqual({ newestBarIsForming: false, interpretOpts: { newestBarIsForming: false } })
    expect([clockFactsOf({ momentMs: A }), clockFactsOf({ momentMs: 5 }), clockFactsOf(null)]).toEqual([{ momentMs: A }, {}, {}])
  })
  const DOC = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/ast/clock_moment_parity.json'), 'utf8'))
  it.each(DOC.cases.map((c) => [c._, c]))('the server\'s clock answers the same: %s', (_n, c) => {
    const cols = computeClock(DOC.bars[c.bars], c.tf, false, { momentMs: c.momentMs })
    for (const [name, want] of Object.entries(c.expected)) {
      expect(Array.from(cols[name], (v) => (Number.isNaN(v) ? null : v)), name).toEqual(want)
    }
  })
})

describe('the translation', () => {
  const formulaOf = (e) => { const t = translatePine(`//@version=6\nindicator("t")\nplot(${e})\n`, { strict: true }); return t.ok ? t.outputs[t.selected].formula : t.refusal.guard }
  it('`timenow` and its calendar read the moment; `last_bar_time` keeps the newest bar', () => {
    expect(formulaOf('timenow')).toBe('nowtime * 1000')
    expect(formulaOf('last_bar_time')).toBe('lastbartime * 1000')
    for (const f of ['year', 'month', 'dayofmonth', 'hour', 'minute']) {
      expect([formulaOf(`${f}(timenow)`), formulaOf(`${f}(last_bar_time)`)]).toEqual([`now${f}`, `lastbar${f}`])
    }
  })
})

// ─── the captures ────────────────────────────────────────────────────────────
/** One plot through the per-bar run, over a capture's bars. */
const runPlot = (source, bars, tf, momentMs, index = 0) => {
  const built = buildRuntimeIr(source, { bars, inputs: {}, objectsInRun: true, pane: true, symbolAtBind: true, realtimeLedger: true, plotColours: true,
    tf, basePeriod: tf, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, ...runtimeClockOpts(false, { tf }, false, momentMs) })
  expect(built.ok, built.refusal && built.refusal.message).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  return Array.from(execute(program, { bars: bars.length, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
    series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k]))) }).outputs[index])
}
const hostPlot = (expr, bars, tf, momentMs) => {
  const t = translatePine(`//@version=6\nindicator("t")\nplot(${expr})\n`, { strict: true })
  return Array.from(interpret(t.outputs[t.selected].ast, bars, {}, undefined, undefined, { tf, newestBarIsForming: false, momentMs }))
}

describe('TradingView\'s readings', () => {
  it('hist-check-249: `timenow / 1000` on 693 daily bars, in both lanes', () => {
    const cap = capture('hist-check-249-rddt-1d-2026-12-23')
    const bars = barsOf(cap)
    const at = momentOfCapture(cap)
    expect(at).toBe(1798064177401)
    const want = readOf(cap, 'b2 timenow')
    // the capture itself spreads over one millisecond (.4 on the first bars, .401 after)
    const off = (got) => got.filter((v, i) => Math.abs(v - want[i]) > 0.0011).length
    for (const got of [hostPlot('timenow / 1000', bars, 'D', at), runPlot(cap.source.text, bars, 'D', at, 7)]) {
      expect(got).toHaveLength(693)
      expect([off(got), got[692] === want[692]]).toEqual([0, true])
    }
    // CONTROL: told nothing, every bar reads the newest bar's 09:30, 7 h 46 min earlier
    expect(off(hostPlot('timenow / 1000', bars, 'D', undefined))).toBe(693)
  })
  it.each([['hist-check-88-rddt-15-ext-2026-12-23', '15', 1798033024909], ['hist-check-88-rddt-30-ext-2026-12-23', '30', 1798033118740],
    ['hist-check-88-rddt-60-ext-2026-12-23', '60', 1798032998722], ['hist-check-88-spy-1m-2026-12-23', 'M', 1798033043826]])('%s: `timenow` in milliseconds on the newest bar', (id, tf, ms) => {
    const cap = capture(id)
    const bars = barsOf(cap)
    expect([momentOfCapture(cap), readOf(cap, 'now').at(-1)]).toEqual([ms, ms])
    expect(hostPlot('barstate.islast ? timenow : na', bars, tf, momentOfCapture(cap)).at(-1)).toBe(ms)
    expect(runPlot('//@version=6\nindicator("t")\nplot(barstate.islast ? timenow : na)\n', bars, tf, momentOfCapture(cap)).at(-1)).toBe(ms)
  })
  it('a capture that does not plot it is computed at the time it was written down', () => {
    const cap = capture('mtf-key-levels-support-and-resistance-rddt-1d-2026-11-14')
    expect(momentOfCapture(cap)).toBe(Date.parse(cap.capturedAtUTC))
    expect(momentOfCapture({})).toBeNull()
  })
})

describe('a read of other bars keeps its answer (what `timenow` is there on TradingView is not captured)', () => {
  const at = (tree, momentMs, more = {}) => Array.from(interpret(tree, BARS, {}, undefined, undefined, { tf: 'D', newestBarIsForming: false, momentMs, ...more }))
  it('CONTROL: on the chart\'s own bars it is the moment', () => {
    expect([at(series('nowtime'), A)[0], at(series('nowtime'), undefined)[0]]).toEqual([A / 1000, NEWEST / 1000])
  })
  it.each(['tf_live', 'tf_merge', 'tf'])('a weekly read (%s)', (type) => {
    const tree = { type, value: 'W', args: [series('nowtime')] }
    expect(at(tree, undefined).some((v) => v > 0)).toBe(true)
    expect(at(tree, A)).toEqual(at(tree, undefined))
  })
  it('a read of another symbol', () => {
    const tree = { type: 'sym', value: 'SPY', args: [series('nowtime')] }
    const more = { symbols: { SPY: walk(9, N) } }
    expect(at(tree, undefined, more)[L]).toBe(NEWEST / 1000)
    expect(at(tree, A, more)).toEqual(at(tree, undefined, more))
  })
})

// ─── both lanes, through the member door ─────────────────────────────────────
const HEAD = '//@version=6\nindicator("t", overlay = true, max_labels_count = 500)\n'
const VALUE = 'plot(hour(timenow) * 100 + minute(timenow), "v")\n'
const LABEL = 'if barstate.islast\n    label.new(timenow, high, str.tostring(dayofmonth(timenow)), xloc = xloc.bar_time)\n'
// a loop over a list is the runtime lane's own
const RUN_ONLY = 'var q = array.new<float>()\nq.push(close)\nif q.size() > 3\n    q.shift()\nfloat s = 0\nfor x in q\n    s += x\nplot(s, "s")\n'
const SYMBOL = { ticker: 'RDDT', exchange: 'NYSE' }
const ctxOf = (momentMs, more = {}) => ({ tf: 'D', symbol: SYMBOL, historyFromListing: true, newestBarIsForming: false, ...(momentMs ? { momentMs } : {}), ...more })
let ids = []
let seq = 0
const install = (source) => {
  const built = memberPaneDefinition({ source, id: `u_moment-${seq += 1}`, name: 't' })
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
const keyOf = (def, label) => def.plots.find((p) => (p.label || p.title || p.name) === label).key
const valueOf = (def, momentMs, more) => registry.computeFor(def, BARS, {}, ctxOf(momentMs, more))[keyOf(def, 'v')]
const place = (live) => live.map((o) => [o.props.text, o.props.x])

describe('a value and a drawing, in both lanes', () => {
  it.each([['host', 'ast', HEAD + VALUE + LABEL], ['per-bar', 'runtime', HEAD + RUN_ONLY + VALUE + LABEL]])('%s lane', (_n, kind, src) => {
    const def = install(src)
    expect(def.compute.kind).toBe(kind)
    expect([...new Set(valueOf(def, A))]).toEqual([1437])
    expect([...new Set(valueOf(def, undefined))]).toEqual([930])
    const drawn = (m) => place(kind === 'ast' ? hostObjectRun(def, BARS, hostObjectReaderOpts(ctxOf(m), {})).run.live
      : runtimeObjectsOf(registry.computeFor(def, BARS, undefined, ctxOf(m))).live)
    expect(drawn(A)).toEqual([['4', A]])
    expect(drawn(undefined)).toEqual([[String(computeClock(BARS, 'D').dayofmonth[L]), NEWEST]])
  })
  it('every calendar function of it, in a named zone, in the per-bar run', () => {
    const read = (e) => runPlot(`//@version=6\nindicator("t")\nplot(${e})\n`, BARS, 'D', Date.UTC(2023, 2, 5, 2, 15, 9))[3]
    const fields = ['year', 'month', 'dayofmonth', 'dayofweek', 'hour', 'minute', 'second']
    expect(fields.map((f) => read(`${f}(timenow)`))).toEqual([2023, 3, 4, 7, 21, 15, 9])
    expect(fields.map((f) => read(`${f}(timenow, "UTC")`))).toEqual([2023, 3, 5, 1, 2, 15, 9])
    expect(fields.map((f) => read(`${f}(timenow, "Asia/Tokyo")`))).toEqual([2023, 3, 5, 1, 11, 15, 9])
  })
  it('the object lane built from a caller\'s options reads it there', () => {
    const col = (o) => {
      const lane = buildObjectLane(`${HEAD}plot(close)\nif hour(timenow) > 12\n    label.new(bar_index, high, "pm")\n`, { tf: 'D', symbol: SYMBOL, bars: BARS, newestBarIsForming: false, interpretOpts: { tf: 'D' }, ...o })
      expect(lane.ok, JSON.stringify(lane.refusal || lane)).toBe(true)
      return lane.program.columns.map((c) => c[L])
    }
    expect(col({ momentMs: A })).not.toEqual(col({}))
  })
})

// ─── every memo tells two moments apart: the same bars array, only the moment changes ───
describe('memo keys: another moment over the same bars is a new answer', () => {
  it('the clock memo', () => {
    expect([A, B, undefined, A].map((momentMs) => clockColumnsOf(BARS, 'D', false, { momentMs }).nowtime[0])).toEqual([A / 1000, B / 1000, NEWEST / 1000, A / 1000])
  })
  it('the per-bar run (its memo per bars array)', () => {
    const def = install(HEAD + RUN_ONLY + VALUE)
    expect([A, B, undefined, A].map((m) => valueOf(def, m)[0])).toEqual([1437, 1440, 930, 1437])
  })
  it('the host worker\'s values and drawings', () => {
    __routeEveryHostDocumentForTests(true)
    const workers = standInWorkers()
    setHostLaneWorkerFactory(workers.factory)
    const def = install(HEAD + VALUE + LABEL)
    const values = (m) => {
      const ask = () => registry.computeFor(def, BARS, {}, ctxOf(m, { hostPane: 'p1' }))
      if (isHostLanePending(ask())) workers.drain()
      return ask()[keyOf(def, 'v')][0]
    }
    expect([values(A), values(B), values(A)]).toEqual([1437, 1440, 1437])
    const drawn = (m) => {
      const ask = () => hostObjectsOffThread(def, BARS, hostObjectReaderOpts(ctxOf(m), {}), 'p1')
      if (ask().pending) workers.drain()
      return place(ask().host.run.live)
    }
    expect([drawn(A), drawn(B)]).toEqual([[['4', A]], [['4', B]]])
  })
  it('the per-bar worker is told the moment', () => {
    const posted = []
    const run = workerRunner(() => ({ postMessage: (m) => posted.push(m), terminate() {} }))
    run({ id: 'x', compute: { fn: 'x', source: '//@version=6\nindicator("t")\nplot(timenow)', outputs: { v: 0 } } }, BARS, ctxOf(A), () => {}, () => {})
    expect(posted.filter((m) => m.ctx).map((m) => m.ctx.momentMs)).toEqual([A])
  })
  it('a custom header stat', () => {
    const def = install(`${HEAD}plot(minute(timenow), "c")\n`)
    const entry = { id: 'c1', defId: def.id, plotKey: def.plots[0].key, inputs: {} }
    const text = (m) => computeCustomStats([entry], BARS, { sym: 'RDDT', ...ctxOf(m) })['cx:c1'].value
    expect([text(A), text(B), text(A)]).toEqual([37, 40, 37])
  })
  it('the `runtime.error` stop', () => {
    const def = install(`${HEAD}plot(close)\nif minute(timenow) == 37\n    runtime.error("37")\n`)
    expect([A, B, A].map((m) => runtimeErrorStopFor(def, BARS, {}, ctxOf(m)).reached)).toEqual([true, false, true])
  })
})

// ─── a repaint is not a new computation ──────────────────────────────────────
describe('the chart\'s moment', () => {
  it('one moment per bars array: the clock is read once, and again only for a new array', () => {
    let t = 1000.7
    const now = () => { t += 1; return t }
    const [one, two] = [walk(1, 3), walk(1, 3)]
    expect([momentOfBars(one, false, now), momentOfBars(one, false, now), momentOfBars(two, false, now), momentOfBars(one, false, now)]).toEqual([1001, 1001, 1002, 1001])
  })
  it('a past view (a replay, a fixed range, bars handed in) is told none', () => {
    const bars = walk(1, 3)
    expect([momentOfBars(bars, true), momentOfBars(null)]).toEqual([null, null])
    expect(momentOfBars(bars)).toBeGreaterThan(Date.UTC(2024, 0, 1))
  })
  const binderRun = (src) => {
    const def = install(src)
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const cs = addInstance(mergeChartSettings({}), def.id, registry)
    const seen = []
    const spy = { ...registry, computeFor: (d, ...rest) => { if (d.id === def.id) seen.push(rest[2].momentMs); return registry.computeFor(d, ...rest) } }
    const sync = (momentMs, bars = BARS) => binder.sync({ enabled: true, cs, instances: cs.indicatorInstances.filter((i) => i.defId === def.id), registry: spy, bars,
      sym: 'RDDT', ...ctxOf(momentMs), adjustTime: (t) => t, applyData: (s, data) => s.setData(data), plan: { fresh: true },
      resolvePlacement: () => ({ paneIndex: 0, scaleId: def.id, scaleOptions: {} }), createObjectLayer: () => ({ set: () => {}, clear: () => {} }) })
    return { sync, seen }
  }
  it('the binder: repaints of the same bars compute once; a new moment computes again', () => {
    const { sync, seen } = binderRun(HEAD + VALUE)
    sync(A); sync(A); sync(A); sync(B); sync(B)
    expect(seen).toEqual([A, B])
  })
  it('a script that does not read it is handed none and is not computed again for it', () => {
    const { sync, seen } = binderRun(`${HEAD}plot(close, "v")\n`)
    sync(A); sync(B)
    expect(seen).toEqual([undefined])
  })
})

describe('which documents read it', () => {
  it('a host tree, a per-bar source, a drawing, and nothing else', () => {
    for (const [src, want] of [[HEAD + VALUE, true], [HEAD + RUN_ONLY + VALUE, true], [`${HEAD}plot(close)\n${LABEL}`, true],
      [`${HEAD}plot(close)\n`, false], [`${HEAD}plot(hour(last_bar_time))\n`, false], [HEAD + RUN_ONLY, false]]) {
      const def = install(src)
      expect(readsMoment(def), src).toBe(want)
      expect(ctxForMoment(def, ctxOf(A)).momentMs).toBe(want ? A : undefined)
    }
    // a linked library's text is not in the document, so such a document is told: too wide, never too narrow
    expect([readsMoment({ meta: { libraries: [{ id: 'a/b/1' }] } }), readsMoment({ meta: { libraries: [] } }), readsMoment(null)]).toEqual([true, false, false])
  })
  it('a per-bar run asked beside the chart, over the same bars at another moment, is the same run where it is not read', () => {
    const def = install(HEAD + RUN_ONLY)
    expect(registry.computeFor(def, BARS, undefined, ctxOf(A))).toBe(registry.computeFor(def, BARS, undefined, ctxOf(B)))
  })
})

// ─── a resumed run never holds two moments ───────────────────────────────────
describe('after a tick', () => {
  // the forming bar moves: a new bars array, a later moment
  const tick = (c) => BARS.map((b, i) => (i === L ? { ...b, c, h: Math.max(b.h, c), l: Math.min(b.l, c) } : b))
  const T1 = tick(BARS[L].c)
  const T2 = tick(BARS[L].c + 1)
  const live = (momentMs) => ctxOf(momentMs, { newestBarIsForming: true })
  const docOf = (body) => ({ id: `u_tick-${seq += 1}`, compute: { kind: 'runtime', fn: 'x', source: `${HEAD}${body}`, outputs: { v: 0 } }, meta: {} })
  const twice = (body) => {
    const def = docOf(body)
    computeRuntimeColumns(def, T1, live(A))
    const got = computeRuntimeColumns(def, T2, live(B))
    const cold = computeRuntimeColumns(def, T2, live(B), { incremental: false })
    return { got: Array.from(got.v), cold: Array.from(cold.v), inc: runtimeIncrementalOf(got) }
  }
  it('a history that depends on `timenow` is run again from bar 0, at the new moment on every bar', () => {
    const r = twice('var float s = 0\ns += minute(timenow)\nplot(s, "v")\n')
    expect(r.inc).toMatchObject({ resumedFrom: null, why: 'a column before the checkpoint changed', rebuilt: false })
    expect(r.got).toEqual(BARS.map((_, i) => 40 * (i + 1)))
    expect(r.got).toEqual(r.cold)
  })
  it('… `timenow` itself too, though the bars\' times did not move', () => {
    const r = twice('var float s = 0\ns := math.max(s, timenow)\nplot(s, "v")\n')
    expect(new Set(r.got)).toEqual(new Set([B]))
    expect(r.got).toEqual(r.cold)
  })
  it('read on the newest bar alone, the run resumes and answers what a full run answers', () => {
    const r = twice('var float s = 0\ns += close\nx = barstate.islast ? timenow : na\nplot(na(x) ? s : x, "v")\n')
    expect(r.inc).toMatchObject({ resumedFrom: L - 1, ranBars: 1 })
    expect(r.got[L]).toBe(B)
    expect(r.got).toEqual(r.cold)
  })
  it('CONTROL: a script that does not read it resumes, and its clock columns are reused', () => {
    const r = twice('var float s = 0\ns += close * dayofweek\nplot(s, "v")\n')
    expect(r.inc).toMatchObject({ resumedFrom: L - 1, ranBars: 1 })
    expect(r.inc.columnsReused).toBeGreaterThan(0)
    expect(r.got).toEqual(r.cold)
  })
  it('the build is kept from one moment to the next, by the session and by the build memo', () => {
    const def = docOf('var float s = 0\ns += minute(timenow)\nplot(s, "v")\n')
    computeRuntimeColumns(def, T1, live(A))
    const other = computeRuntimeColumns(def, T2, { ...live(B), symbol: { ticker: 'SPY', exchange: 'AMEX' } })
    expect(runtimeIncrementalOf(other)).toMatchObject({ rebuilt: false, buildMemo: true })
    expect(other.v[L]).toBe(40 * N)
  })
})

// ─── where a drawing at the moment lands ─────────────────────────────────────
describe('a drawing placed at `timenow + n` past the newest bar', () => {
  const HOURLY = barsOf(capture('vw-p2-bar-time-span-rddt-60-2026-12-18'))   // 04:00 to 20:00, read on Friday at 08:13
  const last = HOURLY.at(-1).t
  const slots = (clock, sec, step) => (clock.timeAtInstant(sec) - last) / step
  it('an hourly chart: the first bar to come that opens at or after it, counted over the session as TradingView counts it', () => {
    const c = makeBarClock(HOURLY, '60')
    // the capture's own two: `time_close` (09:00) is 1 slot on, `time + 3 days + 2h` (Monday 10:00) 18 slots on
    const x = capture('vw-p2-bar-time-span-rddt-60-2026-12-18').objects.xIndex
    expect(x.indexes.slice(-3)).toEqual([299, 300, 317])
    expect([last + 3600 - 0.5, last + 3 * 86400 + 7200 - 0.5].map((s) => slots(c, s, 3600))).toEqual([1, 18])
    // 08:13:08, the moment it was read; 19:20 on Friday and Saturday noon, both Monday's 04:00
    expect([last + 788.563, last + 11 * 3600 + 1200, last + 28 * 3600 + 1].map((s) => slots(c, s, 3600))).toEqual([1, 12, 12])
  })
  it('the slot is one the chart\'s axis holds', () => {
    const axis = buildFutureWhitespace(last, '60', 24).map((s) => s.time)
    expect(axis).toContain(makeBarClock(HOURLY, '60').timeAtInstant(last + 788.563))
  })
  it('⛔ an instant on the grid, one past every slot, and one before the first bar are answered as before', () => {
    const c = makeBarClock(HOURLY, '60')
    for (const s of [last + 3600, last + 5 * 3600, last + 400 * 86400 + 1, HOURLY[0].t - 59]) expect(c.timeAtInstant(s)).toBe(s)
  })
  it('a daily chart: the next session; a Saturday reading stands on the Monday', () => {
    const c = makeBarClock(['09', '10', '11', '12', '13'].map((d) => ({ t: `2026-11-${d}` })), 'D')
    expect(c.timeAtInstant(Date.UTC(2026, 10, 14, 23, 51) / 1000)).toBe('2026-11-16')
  })
  it('a coin\'s daily chart, keyed by date or by its midnight: the next slot', () => {
    const day0 = Date.UTC(2026, 11, 1)
    const iso = Array.from({ length: 22 }, (_, i) => ({ t: new Date(day0 + i * 86400000).toISOString().slice(0, 10) }))
    const at = Date.UTC(2026, 11, 22, 19, 37, 12) / 1000
    expect(makeBarClock(iso, 'D').timeAtInstant(at)).toBe('2026-12-23')
    const num = Array.from({ length: 22 }, (_, i) => ({ t: day0 / 1000 + i * 86400 }))
    expect(makeBarClock(num, 'D').timeAtInstant(at)).toBe(buildFutureWhitespace(num.at(-1).t, 'D', 3)[0].time)
  })
})
