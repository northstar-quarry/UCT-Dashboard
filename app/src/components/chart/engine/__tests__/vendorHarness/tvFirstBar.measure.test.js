// app/src/components/chart/engine/__tests__/vendorHarness/tvFirstBar.measure.test.js
//
// EVERY COMMITTED CORPUS SCRIPT ON AN INTRADAY CHART THAT HOLDS TRADINGVIEW'S FIRST BAR, with PINE_TV_START off and on.
// The chart is a TradingView capture (its first row is TradingView's first bar) behind two weeks of older bars at other
// prices, asked through the product's own door (`nativeRegistry.computeFor`). The truth is the same script run over the
// capture alone, from its first row. OPT-IN, never run by CI:
//   cd app && for i in 0 1 2 3; do TV_FIRST_BAR=spy5 TV_FIRST_BAR_PART=$i/4 TV_FIRST_BAR_OUT=/some/dir npx vitest run \
//     src/components/chart/engine/__tests__/vendorHarness/tvFirstBar.measure.test.js & done; wait
// TV_FIRST_BAR = spy5 | rddt5. TV_FIRST_BAR_FORCE=1 stamps the start as proven where the product refuses it (rddt5).
// TV_FIRST_BAR = depth: on how many trading days of the last year a full chart, at the depths the page asks for, holds
// that bar. TV_FIRST_BAR = cost: what finding the bar and slicing the run add (one process, a quiet machine).
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import * as registry from '../../nativeRegistry'
import { enterMemberDoor, HARNESS_DEF_ID } from './ourSide'
import { definitionOnChart } from '../../ordinaryForm'
import { computeRuntimeColumns, setRuntimeDoorClock, resetRuntimeSessions, withMemberDoorClock } from '../../runtime/runtimeColumns'
import { runtimeObjectsOf, runHalfOf } from '../../runtime/runtimeObjects'
import { sameDrawings } from '../../runtime/warmupDrawings'
import { tvRunStartStampOf } from '../../tvRunStartStamp'
import { tvRunStartOf } from '../../tvRunWindow'
import { sessionBars } from '../tvFirstBarChart'
import { DEFAULT_DEPTH_CAPS } from '../../../../../data/barStore/registry'
import { fullBarsFor } from '../../../../../utils/barsBackfill'
import { lakeTargetBars } from '../../../../../utils/historyPrepend'
import { tvRunStartFor, __resetTvRunStarts } from '../../tvRunStartStamp'

const REPO = path.resolve(process.cwd(), '..')
const CORPUS = path.join(REPO, 'corpus', 'committed')
const HARNESS = path.join(REPO, 'tests', 'fixtures', 'vendor', 'harness')
const CHARTS = {
  spy5: { file: 'vw-udaily-expr-spy-5-2026-11-23.json', tf: '5', ticker: 'SPY', exchange: 'NYSE Arca', extended: true },
  rddt5: { file: 'vw-udaily-expr-rddt-5-2026-11-23.json', tf: '5', ticker: 'RDDT', exchange: 'NYSE', extended: true },
}
const NAME = process.env.TV_FIRST_BAR
const FORCE = process.env.TV_FIRST_BAR_FORCE === '1'
const [PART, PARTS] = (process.env.TV_FIRST_BAR_PART || '0/1').split('/').map(Number)
const isNa = (v) => typeof v !== 'number' || Number.isNaN(v)
const same = (a, b) => Object.is(a, b) || (isNa(a) && isNa(b)) || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))
const LISTED = { VITE_PINE_OBJECTS_ONLY_PANE_ENABLED: '1', VITE_PINE_RUNTIME_PANE_ENABLED: '1', VITE_PINE_MEMBER_PANE_ENABLED: '1',
  VITE_PINE_STRATEGY_BROKER_ENABLED: '1' }

describe.skipIf(!CHARTS[NAME])("a chart that holds TradingView's first bar (opt-in)", () => {
  it('draws from it, and nothing it draws is wrong', () => {
    for (const [k, v] of Object.entries(LISTED)) vi.stubEnv(k, v)
    const S = CHARTS[NAME]
    const cap = JSON.parse(fs.readFileSync(path.join(HARNESS, S.file), 'utf8')).bars.rows
      .map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const twoWeeks = cap.filter((b) => b.t < cap[0].t + 14 * 86400)
    const older = twoWeeks.map((b) => ({ t: b.t - 14 * 86400, o: b.o * 1.3, h: b.h * 1.3, l: b.l * 1.3, c: b.c * 1.3, v: b.v * 2 }))
    const chart = [...older, ...cap]
    const K = older.length
    const off = { sym: S.ticker, tf: S.tf, newestBarIsForming: false, symbol: { ticker: S.ticker, exchange: S.exchange }, historyFromListing: false }
    const real = tvRunStartStampOf({ bars: chart, tf: S.tf, extended: S.extended, sym: S.ticker, exchange: S.exchange })
    const stamp = FORCE ? { ...real, proven: true, t: cap[0].t } : real
    if (stamp.proven) expect(stamp.t).toBe(cap[0].t)
    const on = { ...off, tvRunStart: stamp }
    const out = []
    const drawnBy = (cols, keys) => keys.filter((k) => cols[k] && cols[k].some((v) => !isNa(v)))
    setRuntimeDoorClock(() => 0)
    try {
      fs.readdirSync(CORPUS).filter((f) => f.endsWith('.pine')).sort().forEach((f, idx) => {
        if (idx % PARTS !== PART) return
        const row = { f }
        out.push(row)
        let door
        try { door = enterMemberDoor(fs.readFileSync(path.join(CORPUS, f), 'utf8')) } catch { row.lane = 'threw'; registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
        const def = door.def
        if (!def || !door.built) { row.lane = 'refused'; registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
        const ro = def.compute && def.compute.runtimeObjects
        row.lane = def.compute.kind === 'runtime' ? 'runtime' : ro ? 'drawings-half' : 'formula'
        row.history = (def.meta && def.meta.runtimeHistory) || (ro ? 'listing' : 'any')
        row.hostProgram = !!(def.objects && def.objects.ops && def.objects.ops.length)
        row.own = !!(def.compute && def.compute.objects)
        if (row.lane === 'formula' || row.history !== 'listing') { registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
        row.otherForm = row.lane === 'runtime' && definitionOnChart(door.built, false) !== door.built.definition
        const ask = (ctx) => { resetRuntimeSessions(); return withMemberDoorClock(() => registry.computeFor(def, chart, {}, ctx)) }
        const keys = row.lane === 'runtime' ? Object.keys(def.compute.outputs || {}) : []
        const read = (ctx) => {
          const cols = ask(ctx)
          const o = runtimeObjectsOf(cols)
          const stop = registry.runtimeRunStopOf(def, cols)
          return { cols, lines: drawnBy(cols, keys), drawings: o && o.status === 'ok' ? o.live : null, stop: stop && stop.sentence,
            half: runHalfOf(cols), start: tvRunStartOf(cols), notes: registry.externalReadNotices(def, cols).map((n) => n.reason) }
        }
        const a = read(off)
        const b = read(on)
        const brief = (r) => ({ lines: r.lines.length, drawings: r.drawings ? r.drawings.length : null, stop: r.stop, half: r.half, start: r.start, notes: r.notes })
        row.off = brief(a)
        row.on = brief(b)
        const run = row.lane === 'runtime' ? def : { id: `${def.id}~run`, compute: { kind: 'runtime', fn: `runtime:${def.id}~run`, source: ro.source, objects: true, outputs: ro.outputs }, meta: {} }
        const plain = { ...run, meta: { ...run.meta, runtimeHistory: undefined } }
        let truth
        try {
          resetRuntimeSessions()
          truth = withMemberDoorClock(() => computeRuntimeColumns(plain, cap, { ...off, historyFromListing: true }, { incremental: false }))
          row.truth = 'ran'
        } catch (e) { row.truth = (e && e.guard) || String(e && e.message).slice(0, 80) }
        if (truth) {
          row.wrong = {}
          row.bars = 0
          for (const k of keys) {
            const col = b.cols[k]
            if (!col) continue
            let bad = 0
            for (let i = 0; i < col.length; i += 1) {
              if (i < K ? !isNa(col[i]) : !same(col[i], truth[k][i - K])) bad += 1
              if (!isNa(col[i])) row.bars += 1
            }
            if (bad) row.wrong[k] = bad
          }
          const t = runtimeObjectsOf(truth)
          if (b.drawings && t && t.status === 'ok') {
            const d = sameDrawings(t.live, b.drawings, -K)
            row.drawingsSame = d.same ? true : d.why
          }
        }
        registry.uninstallUserDefinition(HARNESS_DEF_ID)
      })
    } finally { setRuntimeDoorClock(null) }
    const dir = process.env.TV_FIRST_BAR_OUT
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${NAME}${FORCE ? '-forced' : ''}-${PART}.json`), JSON.stringify({ chart: S, n: chart.length, K, stamp, rows: out }))
    expect(out.length).toBeGreaterThan(20)
    for (const r of out) expect(r.wrong || {}, r.f).toEqual({})
  }, 3600000)
})

describe.skipIf(NAME !== 'depth')('does the chart hold the bar, at the depths the page asks for (opt-in)', () => {
  it('counts', () => {
    const lines = []
    for (const tf of ['1', '5', '15', '30', '60']) {
      const years = { 1: '2026-05-01', 5: '2024-06-03', 15: '2021-06-01', 30: '2017-01-03', 60: '2009-01-05' }[tf]
      const from = tf === '1' ? '2026-08-03' : '2025-12-22'
      for (const extended of [true, false]) {
        // the store holds extended-hours bars whichever session is shown
        const store = sessionBars(years, '2026-12-22', Number(tf), true)
        const shown = extended ? null : sessionBars(years, '2026-12-22', Number(tf), false)
        const ends = store.map((b, i) => i).filter((i) => store[i].t >= Date.parse(`${from}T00:00:00Z`) / 1000
          && (i + 1 === store.length || store[i + 1].t - store[i].t > 4 * 3600))
        for (const [what, depth] of [['at rest', lakeTargetBars(tf)], ['asked by fullBarsFor', Math.min(fullBarsFor(tf), DEFAULT_DEPTH_CAPS[tf])], ['the cap', DEFAULT_DEPTH_CAPS[tf]]]) {
          const tally = {}
          for (const end of ends) {
            const lo = store[Math.max(0, end + 1 - depth)].t
            const bars = extended ? store.slice(Math.max(0, end + 1 - depth), end + 1) : shown.filter((b) => b.t >= lo && b.t <= store[end].t)
            const r = tvRunStartStampOf({ bars, tf, extended, sym: 'SPY', exchange: 'NYSE Arca' })
            const k = r.proven ? 'held' : r.rule
            tally[k] = (tally[k] || 0) + 1
          }
          lines.push(`${tf}m ${extended ? 'extended' : 'regular'} ${what} (${depth} bars): of ${ends.length} days ${JSON.stringify(tally)}`)
        }
      }
    }
    expect(lines.length).toBe(30)
    fs.writeFileSync(path.join(process.env.TV_FIRST_BAR_OUT, 'depth.txt'), `${lines.join('\n')}\n`)
  }, 600000)
})

describe.skipIf(NAME !== 'cost')('what a tick pays (opt-in)', () => {
  it('times', () => {
    const all = sessionBars('2026-06-01', '2026-11-20', 5, true)
    const bars = all.slice(-23000)
    const args = { bars, tf: '5', extended: true, sym: 'SPY', exchange: 'NYSE Arca' }
    const median = (n, f) => { const ms = []; for (let i = 0; i < n; i += 1) { const t = performance.now(); f(); ms.push(performance.now() - t) } return ms.sort((a, b) => a - b)[n >> 1].toFixed(4) }
    const lines = [`chart ${bars.length} bars, proven ${tvRunStartStampOf(args).proven}`]
    lines.push(`find the first bar, first time: ${median(200, () => { __resetTvRunStarts(); tvRunStartFor(args) })} ms`)
    lines.push(`a tick, start known: ${median(2000, () => tvRunStartFor(args))} ms`)
    const short = { ...args, sym: 'QQQ', bars: bars.slice(-20000) }
    lines.push(`20,000 bars, start not held, a new bar: ${median(200, () => { __resetTvRunStarts(); tvRunStartFor(short) })} ms; a tick: ${median(2000, () => tvRunStartFor(short))} ms`)
    const start = tvRunStartStampOf(args)
    const def = { id: 'c', plots: [], meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:c', outputs: { a: 0 },
      source: ['//@version=6', 'indicator("c")', 'var float x = 0.0', 'x := x * 0.9 + close * 0.1', 'plot(x)'].join('\n') } }
    const ctx = { tf: '5', newestBarIsForming: true, symbol: { ticker: 'SPY', exchange: 'NYSE Arca' } }
    const cut = bars.findIndex((b) => b.t === start.t)
    const tick = (rows) => { const l = rows[rows.length - 1]; return [...rows.slice(0, -1), { ...l, c: l.c + Math.random() }] }
    const own = bars.slice(cut)
    const run = (rows, c) => computeRuntimeColumns(def, rows, c)
    const slicedOn = { ...ctx, tvRunStart: start }
    resetRuntimeSessions(); run(bars, slicedOn)
    const a = median(200, () => run(tick(bars), slicedOn))
    resetRuntimeSessions(); run(own, { ...ctx, historyFromListing: true })
    const b = median(200, () => run(tick(own), { ...ctx, historyFromListing: true }))
    lines.push(`a tick of a resumed run over ${own.length} bars: sliced out of ${bars.length} ${a} ms, on a chart that starts there ${b} ms`)
    fs.writeFileSync(path.join(process.env.TV_FIRST_BAR_OUT, 'cost.txt'), `${lines.join('\n')}\n`)
    expect(cut).toBeGreaterThan(0)
  }, 600000)
})
