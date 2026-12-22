// app/src/components/chart/engine/__tests__/vendorHarness/afterTheListing.measure.test.js
//
// WHAT HAPPENS TO A BAR-BY-BAR SCRIPT WHOSE CHART STARTS AFTER THE LISTING. The numbers of
// docs/plans/2026-12-22-pine-after-the-listing.md. Each committed corpus script the member door sends to the bar-by-bar
// lane is run from the capture's first bar (the truth) and from three later bars; its plots, colours, drawings and whole
// carried state are compared, and four release rules are graded against the truth.
//
// OPT-IN, never run by CI. One part of the corpus per process, so parts run side by side:
//   cd app && for i in 0 1 2 3; do AFTER_LISTING=spy1d AFTER_LISTING_PART=$i/4 AFTER_LISTING_OUT=/some/dir \
//     npx vitest run src/components/chart/engine/__tests__/vendorHarness/afterTheListing.measure.test.js & done; wait
// AFTER_LISTING_ONLY=production grades only what the engine itself releases after the listing (nothing on master today; run
// it on a branch that releases something). AFTER_LISTING_NA=old: see below.
// AFTER_LISTING = spy1d | aapl1d | jpm1d | spy5 | rddt5 | cost (run one part at a time on a quiet machine), or `tv`: every intraday capture of a script on this lane, our run begun
// on the capture's first bar and on a later one, each held to the numbers TradingView itself recorded.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, afterAll } from 'vitest'
import { encode, compareStates, poisoner, gridOf } from './afterTheListing'

const TAP = vi.hoisted(() => ({ on: !!process.env.AFTER_LISTING, probe: null, last: null, taint: null,
  file: `${process.cwd()}/src/components/chart/engine/__tests__/vendorHarness/.afterTheListing.vm.${process.pid}.generated.js` }))
vi.mock('../../runtime/vm.js', async (importOriginal) => {
  if (!TAP.on) return importOriginal()
  const { writeTappedVm: write } = await import('./afterTheListing')
  write(TAP.file)
  const tapped = await import(/* @vite-ignore */ TAP.file)
  return { ...tapped, executeTainted: (...a) => TAP.taint(...a),
    execute: (program, ctx, limits, opts) => {
      if (!TAP.probe || (opts && opts.entry !== undefined)) {
        const res = tapped.execute(program, ctx, limits, opts)
        TAP.bytes = res.budget.counts.MEMORY
        return res
      }
      const probe = TAP.probe()
      TAP.last = { program, probe, bars: ctx.bars }
      return tapped.execute(program, ctx, limits, { ...opts, probe })
    } }
})

import * as registry from '../../nativeRegistry'
import { enterMemberDoor, HARNESS_DEF_ID, isoDateIn, runOurSide } from './ourSide'
import { loadCapture } from './harness'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { validateCapture } from '../../../../../../../tools/vendor_harness/schema.mjs'
import { definitionOnChart } from '../../ordinaryForm'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend'
import { computeRuntimeColumns, convergedFrom, resetRuntimeSessions, RUNTIME_PANE_TIME_BUDGET_MS, runtimeIrOptions, WARMUP_PROBE_SHIFT, withMemberDoorClock } from '../../runtime/runtimeColumns'
import { runtimeObjectsOf } from '../../runtime/runtimeObjects'
import { sameDrawings } from '../../runtime/warmupDrawings'
import { executeTainted } from '../../runtime/vmTaint'
import { startFreeProofOf } from '../../runtime/startFreeProof'

const REPO = path.resolve(process.cwd(), '..')
const CORPUS = path.join(REPO, 'corpus', 'committed')
const HARNESS = path.join(REPO, 'tests', 'fixtures', 'vendor', 'harness')
const CHARTS = {
  spy1d: { file: 'vw-forin-call-slice-arg-spy-1d-2026-12-18.json', tf: 'D', ticker: 'SPY', exchange: 'NYSE Arca' },
  aapl1d: { file: 's2-breakout-stop-aapl-1d-2026-12-12.json', tf: 'D', ticker: 'AAPL', exchange: 'NASDAQ' },
  // an old company: its first late start is where a chart of 12,500 daily bars begins
  jpm1d: { file: 'black-scholes-option-pricing-model-w-greeks-loxx-jpm-1d-2026-11-15.json', tf: 'D', ticker: 'JPM', exchange: 'NYSE', first: 12500 },
  spy5: { file: 'vw-udaily-expr-spy-5-2026-11-23.json', tf: '5', ticker: 'SPY', exchange: 'NYSE Arca' },
  rddt5: { file: 'vw-bar-origin-rddt-5-2026-10-02.json', tf: '5', ticker: 'RDDT', exchange: 'NYSE' },
}
TAP.taint = executeTainted
// `old`: a later start reads an empty condition by the lane's own off-listing rule (what the switched-off two-start check
// ran on); otherwise as Pine reads it, which is what a run told to start on its first bar does
const OLD_NA = process.env.AFTER_LISTING_NA === 'old'
const NAME = `${process.env.AFTER_LISTING}${OLD_NA ? '.old' : ''}`
const [PART, PARTS] = (process.env.AFTER_LISTING_PART || '0/1').split('/').map(Number)
// a daily bar is known to the product by its date, never by an instant (keyed by seconds, `time` is empty on old charts)
const barsOf = (rows, tf) => rows.map(([t, o, h, l, c, v]) => ({ t: tf === 'D' ? isoDateIn(t, 'America/New_York') : t, o, h, l, c, v }))
const isNa = (v) => typeof v !== 'number' || Number.isNaN(v)
const same = (a, b) => Object.is(a, b) || (isNa(a) && isNa(b)) || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))
const guardOf = (e) => (e && e.guard) || `error:${String((e && e.message) || e).slice(0, 80)}`

/** Where a late run's series meets the truth: the bar after its last difference, and how often it left again after
 *  twenty equal bars. */
function meeting(late, truth, K) {
  let last = -1
  let run = 0
  let met = false
  let left = 0
  for (let i = 0; i < late.length; i += 1) {
    if (same(late[i], truth[K + i])) { run += 1; if (run >= 20) met = true } else { if (met) left += 1; met = false; run = 0; last = i }
  }
  return { settled: last + 1, left }
}

const PRODUCTION = { VITE_PINE_OBJECTS_ONLY_PANE_ENABLED: '1', VITE_PINE_RUNTIME_PANE_ENABLED: '1', VITE_PINE_MEMBER_PANE_ENABLED: '1',
  VITE_PINE_STRATEGY_BROKER_ENABLED: '1' }
const writeOut = (name, record) => {
  const dir = process.env.AFTER_LISTING_OUT
  if (!dir) throw new Error('AFTER_LISTING_OUT names the directory the record is written to')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(record))
}

describe.skipIf(!TAP.on)('a bar-by-bar script on a chart that starts after the listing (opt-in)', () => {
  afterAll(() => { try { fs.unlinkSync(TAP.file) } catch { /* never written */ } })
  it.runIf(process.env.AFTER_LISTING === 'tv')('holds our intraday runs to what TradingView recorded', () => {
    for (const [k, v] of Object.entries(PRODUCTION)) vi.stubEnv(k, v)
    const out = []
    const files = fs.readdirSync(HARNESS).filter((f) => /-(5|15|30|60|240|1)-(ext-|rth-|b-)?20\d\d-/.test(f) || /spy-60|spy-5|spy-15|rddt-60/.test(f)).sort()
    files.forEach((f, idx) => {
      if (idx % PARTS !== PART) return
      const cap = loadCapture(path.join(HARNESS, f)).capture
      if (!cap || !/^\d+$/.test(String(cap.timeframe)) || !cap.source || !cap.source.text) return
      let door
      try { door = enterMemberDoor(cap.source.text) } catch { registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
      registry.uninstallUserDefinition(HARNESS_DEF_ID)
      const c = door.def && door.def.compute
      if (!c || !(c.kind === 'runtime' || c.runtimeObjects)) return
      const integrity = validateCapture(cap)
      const N = cap.bars.rows.length
      const row = { f, tf: cap.timeframe, bars: N, lane: c.kind === 'runtime' ? 'runtime' : 'drawings-half', listing: cap.history.startsAtBar0 === true,
        otherForm: c.kind === 'runtime' && definitionOnChart(door.built, false) !== door.built.definition }
      // told its first bar is TradingView's first bar: the grade says whether that is so
      const view = { ...cap, history: { startsAtBar0: true, why: 'forced by the measurement' } }
      try {
        const v = compareCapture(view, runOurSide(view), { integrity })
        row.verdict = v.verdict
        row.reason = String(v.reason || '').slice(0, 300)
        row.plots = (v.plots || []).map((p) => ({ title: p.title || p.id, verdict: p.verdict, reason: String(p.reason || '').slice(0, 140) }))
      } catch (e) { row.error = guardOf(e) }
      // the same script begun later, against that run
      if (c.kind === 'runtime') {
        const def = { ...door.def, meta: { ...door.def.meta, runtimeHistory: undefined } }
        const tf = String(cap.timeframe)
        const symbol = { ticker: cap.symbol.name, exchange: cap.symbol.listed_exchange }
        const go = (K) => withMemberDoorClock(() => computeRuntimeColumns(def, cap.bars.rows.slice(K).map(([t, o, h, l, c2, v]) => ({ t, o, h, l, c: c2, v })),
          { tf, symbol, newestBarIsForming: false, historyFromListing: true }, { incremental: false }))
        try {
          const whole = go(0)
          row.late = [0.1, 0.3, 0.6].map((x) => Math.floor(N * x)).map((K) => {
            const L = go(K)
            return { K, meets: Object.fromEntries(Object.keys(whole).filter((k) => L[k]).map((k) => [k, meeting(L[k], whole[k], K)])) }
          })
        } catch (e) { row.lateError = guardOf(e) }
      }
      out.push(row)
    })
    writeOut(`tv-${PART}.json`, out)
    expect(files.length).toBeGreaterThan(20)
  }, 3600000)

  it.runIf(process.env.AFTER_LISTING === 'cost')('times a second run and what it holds', () => {
    for (const [k, v] of Object.entries(PRODUCTION)) vi.stubEnv(k, v)
    const read = (f, N) => JSON.parse(fs.readFileSync(path.join(HARNESS, f), 'utf8')).bars.rows.slice(-N)
    const lengthen = (b, N) => { const k = N - b.length; const back = Math.ceil((b[k][0] - b[0][0]) / 86400) * 86400; return [...b.slice(0, k).map((x) => [x[0] - back, ...x.slice(1)]), ...b] }
    const CASES = [
      { name: 'daily 12,500 (AAPL, its first bars repeated before it to reach the length)', bars: lengthen(read(CHARTS.aapl1d.file, 12500), 12500), tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' } },
      { name: '5m 20,000 (SPY)', bars: read(CHARTS.spy5.file, 20000), tf: '5', symbol: { ticker: 'SPY', exchange: 'NYSE Arca' } },
    ]
    const out = []
    fs.readdirSync(CORPUS).filter((f) => f.endsWith('.pine')).sort().forEach((f, idx) => {
      if (idx % PARTS !== PART) return
      let door
      try { door = enterMemberDoor(fs.readFileSync(path.join(CORPUS, f), 'utf8')) } catch { registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
      registry.uninstallUserDefinition(HARNESS_DEF_ID)
      const def = door.def
      if (!def || def.compute.kind !== 'runtime' || !(def.meta && def.meta.runtimeHistory === 'listing')) return
      const plain = { ...def, meta: { ...def.meta, runtimeHistory: undefined } }
      for (const c of CASES) {
        const once = (bars) => {
          let ms = Infinity
          for (let k = 0; k < 3; k += 1) {
            resetRuntimeSessions()
            const t0 = performance.now()
            computeRuntimeColumns(plain, bars, { tf: c.tf, symbol: c.symbol, newestBarIsForming: false, historyFromListing: true }, { incremental: false, budgetMs: 600000 })
            ms = Math.min(ms, performance.now() - t0)
          }
          return { ms, mb: TAP.bytes / 1e6 }
        }
        try { out.push({ f, chart: c.name, first: once(barsOf(c.bars, c.tf)), second: once(barsOf(c.bars.slice(251), c.tf)) }) } catch (e) { out.push({ f, chart: c.name, err: guardOf(e) }) }
      }
    })
    writeOut(`cost-${PART}.json`, out)
    expect(out.length).toBeGreaterThan(0)
  }, 3600000)

  it.runIf(CHARTS[process.env.AFTER_LISTING])('measures', () => {
    const S = CHARTS[process.env.AFTER_LISTING]
    for (const [k, v] of Object.entries(PRODUCTION)) vi.stubEnv(k, v)
    const rows = JSON.parse(fs.readFileSync(path.join(HARNESS, S.file), 'utf8')).bars.rows
    const n = rows.length
    const starts = [0, S.first ? n - S.first : Math.floor(n * 0.1), Math.floor(n * 0.3), Math.floor(n * 0.6)]
    const grid = gridOf(n, [...starts, ...starts.slice(1).map((K) => K + WARMUP_PROBE_SHIFT)])
    const base = { tf: S.tf, newestBarIsForming: false, symbol: { ticker: S.ticker, exchange: S.exchange } }
    const cut = (K) => barsOf(rows.slice(K), S.tf)

    const run = (def, K, poison) => {
      const states = new Map()
      const bars = grid.filter((b) => b >= K)
      TAP.last = null
      TAP.probe = () => { states.clear(); return { bars: bars.map((b) => b - K), ...(poison ? { poison: poisoner(poison, rows[K][4]) } : {}),
        visit: (b, s) => { states.set(b + K, encode(s.cells, K)); return false } } }
      const t0 = performance.now()
      try {
        resetRuntimeSessions()
        const cols = withMemberDoorClock(() => computeRuntimeColumns(def, cut(K), { ...base, historyFromListing: K === 0 || !OLD_NA }, { incremental: false }))
        const objs = runtimeObjectsOf(cols)
        return { K, cols, states, live: objs && objs.status === 'ok' ? objs.live : null, objStatus: objs ? objs.status : null,
          columns: TAP.last ? TAP.last.program.columns : [], ms: performance.now() - t0 }
      } catch (e) { return { K, err: guardOf(e) } } finally { TAP.probe = null }
    }
    /** the first bar read from which two runs' states are alike to `ok` and stay so, their computed columns too */
    const alikeFrom = (a, b, ok) => {
      let from = null
      for (let g = grid.length - 1; g >= 0; g -= 1) {
        const at = grid[g]
        if (at < b.K) break
        const c = compareStates(a.states.get(at), b.states.get(at), a.K, b.K)
        if (!ok.includes(c.level)) break
        from = at
      }
      if (from === null) return null
      for (let k = 0; k < a.columns.length; k += 1) {
        const p = a.columns[k]
        const q = b.columns[k]
        if (!p || !q) continue
        for (let i = n - 1; i >= from; i -= 1) {
          const u = p[i - a.K]
          const v = q[i - b.K]
          if (Object.is(u, v) || (ok.includes('rounding') && same(u, v)) || (ok.includes('bar-number') && u - v === b.K - a.K)) continue
          if (i === n - 1) return null
          from = i + 1
          break
        }
      }
      return from
    }
    /** the first bar read from which the late run holds the truth's drawings, and does to the end */
    const drawingsFrom = (a, b) => {
      let from = null
      for (let g = grid.length - 1; g >= 0 && grid[g] >= b.K; g -= 1) {
        if (!['exact', 'rounding'].includes(compareStates(a.states.get(grid[g]), b.states.get(grid[g]), a.K, b.K, 'drawing').level)) break
        from = grid[g]
      }
      return from
    }
    const EXACT = ['exact']
    const SOFT = ['exact', 'rounding', 'bar-number']

    const files = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.pine')).sort()
    const out = []
    files.forEach((f, idx) => {
      if (idx % PARTS !== PART) return
      const source = fs.readFileSync(path.join(CORPUS, f), 'utf8')
      const row = { f }
      out.push(row)
      let door
      try { door = enterMemberDoor(source) } catch { row.lane = 'threw'; registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
      registry.uninstallUserDefinition(HARNESS_DEF_ID)
      if (!door.def || !door.built) { row.lane = 'refused'; return }
      let def = door.def
      const ro = def.compute && def.compute.runtimeObjects
      if (def.compute.kind === 'runtime') {
        row.lane = 'runtime'
        row.history = (def.meta && def.meta.runtimeHistory) || 'any'
        row.otherForm = definitionOnChart(door.built, false) !== door.built.definition
      } else if (ro && typeof ro.source === 'string') {
        row.lane = 'drawings-half'
        row.history = 'listing'
        def = { id: `${HARNESS_DEF_ID}~run`, compute: { kind: 'runtime', fn: `runtime:${HARNESS_DEF_ID}~run`, source: ro.source, objects: true,
          outputs: ro.outputs }, meta: { runtimeHistory: 'listing', ...(ro.libraries ? { libraries: ro.libraries } : {}) } }
      } else { row.lane = 'formula'; return }
      if (row.history !== 'listing') return
      // what production answers when the chart starts after the listing, inside the worker's own time budget (graded below
      // if it draws)
      const answers = starts.slice(1).map((K) => {
        const t0 = performance.now()
        try { resetRuntimeSessions(); return { K, cols: computeRuntimeColumns(def, cut(K), { ...base, historyFromListing: false }, { budgetMs: RUNTIME_PANE_TIME_BUDGET_MS, budgetScales: true }) } } catch (e) { return { K, err: guardOf(e), ms: Math.round(performance.now() - t0) } }
      })
      row.late = answers[0].err || 'drawn'
      row.objects = def.compute.objects === true
      try {
        const built = buildRuntimeIr(def.compute.source, runtimeIrOptions(def, cut(starts[1]), { ...base, historyFromListing: false }))
        if (built.ok) {
          const ir = built.ir
          row.vars = ir.slots.filter((s) => s.kind === 'persist').map((s) => s.name)
          row.carried = [...(ir.carried || []), ...(ir.carried2 || [])].map((c) => c.fn || c.name || '?')
          row.requests = (ir.requests || []).length
          row.proof = startFreeProofOf(ir)
        }
      } catch (e) { row.irError = String(e.message).slice(0, 80) }
      const plain = { ...def, meta: { ...def.meta, runtimeHistory: undefined } }
      const truth = run(plain, 0)
      if (truth.err) { row.truth = truth.err; return }
      row.truth = 'ran'
      row.ms = Math.round(truth.ms)
      const keys = Object.keys(truth.cols)
      row.keys = keys
      const hidden = new Set((def.plots || []).filter((p) => p && p.hidden).map((p) => p.key))
      row.production = answers.map(({ K, cols, err, ms }) => {
        if (err) return { K, err, ms }
        const per = {}
        for (const k of keys) {
          if (!cols[k]) continue
          let drawn = 0
          let wrong = 0
          let first = null
          let flat = true   // the same number on every bar drawn: a level line, not an answer about this chart
          let last = null
          for (let i = 0; i < cols[k].length; i += 1) {
            if (isNa(cols[k][i])) continue
            if (first === null) first = i
            drawn += 1
            if (last !== null && cols[k][i] !== last) flat = false
            last = cols[k][i]
            if (!same(cols[k][i], truth.cols[k][K + i])) wrong += 1
          }
          const could = truth.cols[k].slice(K).reduce((c, v) => c + (isNa(v) ? 0 : 1), 0)
          per[k] = { drawn, wrong, first, flat, could, ...(hidden.has(k) ? { hidden: true } : {}) }
        }
        const o = runtimeObjectsOf(cols)
        return { K, per, objects: o ? o.status : null }
      })
      if (process.env.AFTER_LISTING_ONLY === 'production') return
      const lates = starts.slice(1).map((K) => run(plain, K))
      row.lateRuns = lates.map((L) => {
        if (L.err) return { K: L.K, err: L.err }
        const perKey = {}
        for (const k of row.lane === 'drawings-half' ? [] : keys) if (L.cols[k]) perKey[k] = meeting(L.cols[k], truth.cols[k], L.K)
        const end = compareStates(truth.states.get(n - 1), L.states.get(n - 1), 0, L.K)
        const d = row.objects && truth.live && L.live ? sameDrawings(truth.live, L.live, L.K) : null
        return { K: L.K, perKey, drawings: d ? (d.same ? 'same' : d.why) : null, drawn: truth.live ? truth.live.length : 0, objStatus: L.objStatus,
          drawFrom: row.objects ? drawingsFrom(truth, L) : null, end: end.level, endNames: end.names, stateExact: alikeFrom(truth, L, EXACT), stateSoft: alikeFrom(truth, L, SOFT) }
      })
      // the rules, for each pair of later starts, graded against the truth
      const wrongAfter = (A, from) => {
        const bad = {}
        if (row.lane !== 'drawings-half') {
          for (const k of keys) {
            if (!A.cols[k]) continue
            let c = 0
            let first = null
            for (let i = Math.max(from, A.K); i < n; i += 1) if (!same(A.cols[k][i - A.K], truth.cols[k][i])) { c += 1; if (!first) first = [i, A.cols[k][i - A.K], truth.cols[k][i]] }
            if (c) bad[k] = { bars: c, first }
          }
        }
        return bad
      }
      row.pairs = []
      // far apart, then the pair the switched-off check compared: the chart's first bar and 251 bars later
      const near = starts.slice(1).map((K) => run(plain, K + WARMUP_PROBE_SHIFT))
      for (const [A, B] of [[lates[0], lates[1]], [lates[0], lates[2]], [lates[1], lates[2]], ...lates.map((L, i) => [L, near[i]])]) {
        if (A.err || B.err) continue
        const p = { a: A.K, b: B.K, rules: {} }
        const drawWrong = () => { const d = sameDrawings(truth.live || [], A.live || [], A.K); return d.same ? null : d.why }
        const c = row.lane === 'drawings-half' ? 0 : convergedFrom(A.cols, B.cols, B.K - A.K)
        const drawOk = !row.objects || (A.live && B.live && sameDrawings(A.live, B.live, B.K - A.K).same)
        p.rules.outputs = c === null ? null : { from: c + A.K, wrong: wrongAfter(A, c + A.K), drawings: row.objects ? (drawOk ? drawWrong() || 'right' : 'withheld') : null }
        const byState = (from) => (from === null ? null : { from, wrong: wrongAfter(A, from), drawings: row.objects ? drawWrong() || 'right' : null })
        p.rules.stateExact = byState(alikeFrom(A, B, EXACT))
        p.rules.stateSoft = byState(alikeFrom(A, B, SOFT))
        row.pairs.push(p)
      }
      // the wrong memories, begun at the first of the late starts
      const A = lates[0]
      if (!A.err && lates[1] && !lates[1].err) {
        const from = [alikeFrom(A, lates[1], SOFT)]
        row.poison = {}
        for (const kind of ['high', 'low', 'flip']) {
          const P = run(plain, A.K, kind)
          const at = P.err ? null : alikeFrom(A, P, SOFT)
          row.poison[kind] = P.err ? `stopped ${P.err}` : at
          from.push(at)
        }
        const at = from.includes(null) ? null : Math.max(...from)
        row.poisonRule = at === null ? null : { from: at, wrong: wrongAfter(A, at),
          drawings: row.objects ? (sameDrawings(truth.live || [], A.live || [], A.K).same ? 'right' : 'wrong') : null }
      }
    })
    writeOut(`${NAME}-${PART}.json`, { chart: S, n, starts, grid: grid.length, rows: out })
    expect(out.length).toBeGreaterThan(20)
  }, 3600000)
})
