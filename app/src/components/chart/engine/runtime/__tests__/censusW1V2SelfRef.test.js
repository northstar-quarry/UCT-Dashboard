// app/src/components/chart/engine/runtime/__tests__/censusW1V2SelfRef.test.js
//
// ─── ⭐⭐ CENSUS WAVE 1 (`pine:state`) — A v1/v2 SELF-REFERENCE WITH A BARE OR FILLED HISTORY READ ────
//
// Census 9 (2026-12-09): 11 servable scripts the runtime lane DECLINED with `pine:state`, every
// one v1 or v2 (population `pineVersion`), each a definition reading its own past without the
// one-argument `nz` (`x = c ? 1 : c2 ? -1 : x[1]`, `x = close[1] > x[1] ? max(lb, x[1]) : lb`,
// `x = nz(x[1], close) + …`). `v2SelfReferenceStatements` rewrote only `nz(x[k])` / `nz(x[k], 0)`:
// a bare read waited for capture row W34-I4-S1 (does a v1/v2 self-reference start at `na` or 0?).
//
// ⭐ THAT ROW IS CAPTURED (`tests/fixtures/vendor/harness/vw-w34-i4-v2-selfref-seed-spy-1d-2026-11-16.json`,
// our own probe `tools/visual_conformance/probes/vw-w34-i4-v2-selfref-seed.pine`, 8,508 AMEX:SPY
// 1D bars from the listing). The first block grades the RUN against every plot of that capture on
// every bar; the rest grade synthetic census shapes against the recurrence unrolled by hand from
// bar 0 with an `na` seed, and keep the controls refused.
//
// ⛔ NO LICENCE-HELD TEXT: every source here is the committed probe or a synthetic shape written for
// this rail. Census scripts are counted, never quoted.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr, v2SelfReferenceStatements } from '../../ast/pineRuntimeFrontend.js'
import { lexPine, blockStatements } from '../../ast/pine.js'
import { probeRuntimeProgram } from '../runtimeColumns.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const NL = String.fromCharCode(10)
const REPO = path.resolve(process.cwd(), '..')
const CAPTURE = JSON.parse(fs.readFileSync(
  path.join(REPO, 'tests/fixtures/vendor/harness/vw-w34-i4-v2-selfref-seed-spy-1d-2026-11-16.json'), 'utf8'))
const PROBE = fs.readFileSync(path.join(REPO, 'tools/visual_conformance/probes/vw-w34-i4-v2-selfref-seed.pine'), 'utf8')

/** Build, lower and run `source` over `bars` from the listing; one array per plot. */
function runOn(source, bars) {
  const built = buildRuntimeIr(source, { bars, inputs: {}, historyFromListing: true })
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const r = execute(program, {
    bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t),
  })
  return r.outputs.map((o) => Array.from(o))
}
const refusalOf = (source, opts = {}) => {
  const built = buildRuntimeIr(source, { bars: SYN, inputs: {}, ...opts })
  return built.ok ? null : built.refusal
}
const stmtsOf = (s) => { const l = lexPine(s); return { st: blockStatements(l.tokens, l.indents, 0), version: l.version } }
/** Equal bar for bar: `na` where the reference is `na`, within `tol` elsewhere. Returns the first bad bar or -1. */
function firstMismatch(got, want, tol = 1e-9) {
  for (let i = 0; i < want.length; i += 1) {
    const w = want[i]
    const g = got[i]
    if (w == null || Number.isNaN(w)) { if (!Number.isNaN(g)) return i; continue }
    if (!Number.isFinite(g) || Math.abs(g - w) > tol * Math.max(1, Math.abs(w))) return i
  }
  return -1
}

// ─── 1. THE WITNESS: the S1 capture, every plot, every bar ─────────────────────────────────────────
describe('census W1: a v2 self-reference is the na-seeded series TradingView draws (capture W34-I4-S1)', () => {
  const bars = CAPTURE.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const fields = CAPTURE.plotValues.fields
  const rows = CAPTURE.plotValues.rows

  it('the capture is the probe from the listing (8,508 bars, the probe text committed beside it)', () => {
    expect(CAPTURE.history.startsAtBar0).toBe(true)
    expect(bars.length).toBe(8508)
    expect(rows.length).toBe(bars.length)
    expect(CAPTURE.source.text.replace(/\r/g, '')).toBe(PROBE.replace(/\r/g, ''))
  })

  it('every probe definition (bare reads and the fill form) is rewritten to the na-seeded pair', () => {
    const { st, version } = stmtsOf(PROBE)
    expect(version).toBe(2)
    const out = v2SelfReferenceStatements(st, version)
    for (const name of ['a', 'b', 'c', 'd', 'e', 'g']) {
      expect(out.find((s) => s.header[0].value === name && s.header[2] && s.header[2].value === 'na'), name).toBeTruthy()
    }
    // `f` reads `e`'s history, never its own: not a self-reference, untouched
    expect(out.find((s) => s.header[0].value === 'f' && s.header[2] && s.header[2].value === 'na')).toBeFalsy()
  })

  it('R00-R07 equal TradingView on all 8,508 bars (na where it drew none)', () => {
    const outs = runOn(PROBE, bars)
    expect(outs.length).toBe(8)
    for (let p = 0; p < 8; p += 1) {
      const col = fields.indexOf(`plot_${p}`)
      const want = rows.map((r) => (r[col] == null ? NaN : r[col]))
      expect(firstMismatch(outs[p], want, 1e-7), `R0${p}`).toBe(-1)
    }
  })

  it('the witnessed bar-0 answers, spelled out (the na seed, never 0)', () => {
    const outs = runOn(PROBE, bars)
    expect(outs[1].every((x) => Number.isNaN(x))).toBe(true) // a = a[1] + 1: na on every bar
    expect(outs[3][0]).toBe(7) // c = c[1] == 0 ? 5 : 7: na == 0 is not true
    expect([outs[4][0], outs[4][1]]).toEqual([1, 2]) // d = na(d[1]) ? 1 : 2
    expect(outs[7][0]).toBe(bars[0].c) // g = 0.5*close + 0.5*nz(g[1], close): the fill on bar 0
  })
})

// ─── 2. SYNTHETIC CENSUS SHAPES, by hand from bar 0 ────────────────────────────────────────────────
const N = 3000
const SYN = Array.from({ length: N }, (_, i) => {
  const c = 100 + 15 * Math.sin(i * 0.041) + 5 * Math.cos(i * 0.23) + ((i * 7919) % 17) / 6
  const o = c + (((i * 104729) % 7) - 3) * 0.4
  return { t: 1500000000 + i * 86400, o, h: Math.max(o, c) + 1.3, l: Math.min(o, c) - 1.1, c, v: 1000 + ((i * 31) % 97) }
})
const C = SYN.map((b) => b.c)
const L = SYN.map((b) => b.l)
const H = SYN.map((b) => b.h)
const v2 = (lines) => ['//@version=2', 'study("w1")', ...lines].join(NL)
const v1 = (lines) => ['study("w1")', ...lines].join(NL)
/** Pine's `x[1]` with an na seed: the previous bar's value, `NaN` on bar 0. */
const prev = (arr, i) => (i > 0 ? arr[i - 1] : NaN)
const nz = (x, f = 0) => (Number.isNaN(x) ? f : x)
/** Pine's `max` / `min`: `na` when either side is. */
const pmax = (a, b) => (Number.isNaN(a) || Number.isNaN(b) ? NaN : Math.max(a, b))
const pmin = (a, b) => (Number.isNaN(a) || Number.isNaN(b) ? NaN : Math.min(a, b))

describe('census W1: the census shapes run on the run, equal to the hand recurrence', () => {
  it('a ratchet stop and its trend flag (bare reads, a ?: and nz(x[1], 1))', () => {
    const src = v2([
      'lb = low - 2',
      'ub = high + 2',
      'up = close[1] > up[1] ? max(lb, up[1]) : lb',
      'dn = close[1] < dn[1] ? min(ub, dn[1]) : ub',
      'tr = close > dn[1] ? 1 : close < up[1] ? -1 : nz(tr[1], 1)',
      'plot(up)', 'plot(dn)', 'plot(tr)',
    ])
    const up = []; const dn = []; const tr = []
    for (let i = 0; i < N; i += 1) {
      const lb = L[i] - 2
      const ub = H[i] + 2
      const c1 = prev(C, i)
      up.push(c1 > prev(up, i) ? pmax(lb, prev(up, i)) : lb)
      dn.push(c1 < prev(dn, i) ? pmin(ub, prev(dn, i)) : ub)
      tr.push(C[i] > prev(dn, i) ? 1 : C[i] < prev(up, i) ? -1 : nz(prev(tr, i), 1))
    }
    const [gu, gd, gt] = runOn(src, SYN)
    expect(firstMismatch(gu, up)).toBe(-1)
    expect(firstMismatch(gd, dn)).toBe(-1)
    expect(firstMismatch(gt, tr)).toBe(-1)
    expect(gt[0]).toBe(1) // bar 0: both comparisons read na, the fill
  })

  it('a held flag: na until the first bar that sets it, then held (bare x[1] as the else arm)', () => {
    const src = v1(['col = close > high[1] ? 1 : close < low[1] ? -1 : col[1]', 'plot(col)'])
    const want = []
    for (let i = 0; i < N; i += 1) want.push(C[i] > prev(H, i) ? 1 : C[i] < prev(L, i) ? -1 : prev(want, i))
    const [got] = runOn(src, SYN)
    expect(firstMismatch(got, want)).toBe(-1)
    // bar 0 compares against `na` (no earlier high / low), so neither arm is taken: the held `na` is drawn as na
    expect(Number.isNaN(want[0])).toBe(true)
    expect(Number.isNaN(got[0])).toBe(true)
    expect(got.some((x) => x === 1) && got.some((x) => x === -1)).toBe(true)
  })

  it('a streak counter (bare x[1] + 1, reset to 0): na propagates until the first reset', () => {
    const src = v2(['st = close > close[1] ? st[1] + 1 : 0', 'plot(st)'])
    const want = []
    for (let i = 0; i < N; i += 1) want.push(C[i] > prev(C, i) ? prev(want, i) + 1 : 0)
    const [got] = runOn(src, SYN)
    expect(firstMismatch(got, want)).toBe(-1)
    expect(got.slice(10).every((x) => Number.isFinite(x))).toBe(true)
  })

  it('an adaptive average seeded by its fill (nz(x[1], close)), bar 0 is close', () => {
    const src = v2(['sc = 0.2 + 0.1 * sin(n)', 'k = nz(k[1], close) + sc * (close - nz(k[1], close))', 'plot(k)'])
    const want = []
    for (let i = 0; i < N; i += 1) {
      const sc = 0.2 + 0.1 * Math.sin(i)
      const p = nz(prev(want, i), C[i])
      want.push(p + sc * (C[i] - p))
    }
    const [got] = runOn(src, SYN)
    expect(got[0]).toBe(C[0])
    expect(firstMismatch(got, want)).toBe(-1)
  })

  it('a fill that is itself a deeper self read (nz(x[1], x[2])) is the na-seeded series too', () => {
    const src = v2(['x = 0.5 * close + 0.5 * nz(x[1], x[2])', 'plot(x)'])
    const want = []
    for (let i = 0; i < N; i += 1) {
      const x2 = i > 1 ? want[i - 2] : NaN
      want.push(0.5 * C[i] + 0.5 * nz(prev(want, i), x2))
    }
    const [got] = runOn(src, SYN)
    expect(firstMismatch(got, want)).toBe(-1)
    expect(got.every((x) => Number.isNaN(x))).toBe(true) // bar 0's na never leaves the recurrence
  })
})

// ─── 3. CONTROLS: what is still refused, by name ───────────────────────────────────────────────────
describe('census W1: controls (each keeps master answer)', () => {
  it('v3 and later: a declaration reading its own history refuses pine:cycle, never rewritten', () => {
    for (const v of [3, 4]) {
      const s = [`//@version=${v}`, 'study("w1")', 'col = close > open ? 1 : col[1]', 'plot(col)'].join(NL)
      const { st, version } = stmtsOf(s)
      expect(v2SelfReferenceStatements(st, version)).toBe(st)
      expect((refusalOf(s) || {}).guard).toBe('pine:cycle')
    }
  })
  it('a read at offset 0 or a non-literal offset is not rewritten', () => {
    for (const body of [['x = 0.5*close + 0.5*x[0]', 'plot(x)'], ['n = 2', 'x = 0.5*close + 0.5*x[n]', 'plot(x)'],
      ['x = 0.5*close + 0.5*x[1.5]', 'plot(x)']]) {
      const { st, version } = stmtsOf(v2(body))
      expect(v2SelfReferenceStatements(st, version)).toBe(st)
    }
  })
  it('the name read without [] beside a history read is not rewritten', () => {
    const { st, version } = stmtsOf(v2(['x = x[1] + 1 + x', 'plot(x)']))
    expect(v2SelfReferenceStatements(st, version)).toBe(st)
  })
  it('engine 48: an na() test with an na arm keeps its pine:cycle refusal; a stated-seed arm is rewritten', () => {
    for (const body of [['x = na(x[1]) ? na : x[1] + 1', 'plot(x)'], ['x = iff(na(x[1]), na, x[1] + 1)', 'plot(x)']]) {
      const { st, version } = stmtsOf(v2(body))
      expect(v2SelfReferenceStatements(st, version)).toBe(st)
      expect((refusalOf(v2(body)) || {}).guard).toBe('pine:cycle')
    }
    const { st, version } = stmtsOf(v2(['y = na(y[1]) ? 7.0 : y[1] + 1', 'plot(y)']))
    expect(v2SelfReferenceStatements(st, version)).not.toBe(st)
  })
  it('a name declared twice or reassigned is not rewritten', () => {
    for (const body of [['x = 1', 'x = close > open ? 1 : x[1]', 'plot(x)'], ['x = close > open ? 1 : x[1]', 'x := 2', 'plot(x)']]) {
      const { st, version } = stmtsOf(v2(body))
      expect(v2SelfReferenceStatements(st, version)).toBe(st)
    }
  })
  it('a definition calling a script function is not rewritten', () => {
    const { st, version } = stmtsOf(v2(['pick(a) => a > 0 ? 1 : 0', 'x = pick(close - open) + 0.5 * x[1]', 'plot(x)']))
    expect(v2SelfReferenceStatements(st, version)).toBe(st)
  })
  it('the C18 object door keeps master answer (pine:state by name)', () => {
    const r = refusalOf(v2(['col = close > open + 1 ? 1 : close < open - 1 ? -1 : col[1]', 'plot(col)']),
      { objectDoor: true, objectTrees: [] })
    expect(r && r.guard).toBe('pine:state')
    expect(r.token).toBe('col')
  })
  it('the probe a bare self-read script needs builds on the runtime lane (it was pine:state)', () => {
    const p = probeRuntimeProgram(v2(['col = close > open + 1 ? 1 : close < open - 1 ? -1 : col[1]', 'plot(col)']))
    expect(p.ok, p.ok ? '' : `${p.refusal.guard}: ${p.refusal.message}`).toBe(true)
  })
})
