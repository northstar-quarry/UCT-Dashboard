// app/src/components/chart/builder/memberPane/constantOnlyRuntime.test.js
//
// ─── A SCRIPT WHOSE EVERY PLOT IS A CONSTANT IS ASKED OF THE PER-BAR LANE (2026-12-21) ───────────────────────────
//
// `plot(1, color = close > open ? color.green : color.red, style = plot.style_columns)` is a heat row: its value
// never moves and its colour is the whole indicator. The host lane translates it (`ok: true`) and hides the row as
// `'constant'` (not a column a screen could filter on), so the member door answered "this script declares nothing a
// chart can draw" and never asked the per-bar lane, which draws a constant and computes its colour bar by bar.
// `paneGate.runtimeConstantOf` is the question; the lane's own rules decide the rest, and a decline leaves the member
// the sentence they had.
//
// Every fixture and every expected number below is written here by hand over the twelve bars in `BARS`.
import { describe, it, expect, vi, afterEach } from 'vitest'

import { memberPaneDefinition } from './memberPaneDefinition'
import { translatePine } from '../../engine/ast/pine'
import { runtimeConstantOf, runtimeFallbackOf, CONSTANT_ONLY_GUARD } from '../../engine/ast/paneGate'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList, setRuntimeKillList, runtimeSourceHash } from '../../engine/runtimeKill'
import { computeRuntimeColumns } from '../../engine/runtime/runtimeColumns'
import { columnColorsForPlot, packedPointColour } from '../../engine/pool'

afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); setRuntimeKillList([]) })

const H = '//@version=6\nindicator("Heat")\n'
const NOTHING = 'this script declares nothing a chart can draw'

// twelve daily bars: [open, close]; up (close > open) on bars 0, 1, 3, 6, 7, 10
const OC = [[10, 11], [11, 12], [12, 11.5], [11.5, 13], [13, 13], [13, 12], [12, 12.5], [12.5, 14], [14, 13.5], [13.5, 13], [13, 15], [15, 14]]
const BARS = OC.map(([o, c], i) => ({
  t: `2024-01-${String(i + 2).padStart(2, '0')}`, o, c, h: Math.max(o, c) + 0.5, l: Math.min(o, c) - 0.5, v: 1000 + i,
}))
const UP = [true, true, false, true, false, false, true, true, false, false, true, false]
// TradingView's named colours in a version 6 script (the Pine reference): color.green #4CAF50, color.red #F23645
const GREEN = '#4CAF50'
const RED = '#F23645'

function door(source, { runtime = true, killed = false } = {}) {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', runtime ? '1' : '0')
  if (runtime) { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() }
  setRuntimeKillList(killed ? [runtimeSourceHash(source)] : [])
  return memberPaneDefinition({ source, id: 'u_member-pane-constant', name: 'constant' })
}
const columnsOf = (d) => computeRuntimeColumns(d.definition, BARS,
  { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'TEST', exchange: 'NYSE' } })
const shown = (d) => (d.definition.plots || []).filter((p) => p.hidden !== true)
const host = (source) => translatePine(source, { strict: true })

const HEAT = `${H}plot(1, "Heat", color = close > open ? color.green : color.red, style = plot.style_columns)\n`
const LEVEL = `${H}plot(50, "Mid")\n`

describe('the fixture means what the expectations say', () => {
  it('six bars close above their open, six do not', () => {
    expect(OC.map(([o, c]) => c > o)).toEqual(UP)
    expect(UP.filter(Boolean)).toHaveLength(6)
  })
})

describe('a script whose every plot is a constant is drawn by the per-bar lane', () => {
  it('the host lane translates it and offers no row: that is the case the door now asks about', () => {
    const t = host(HEAT)
    expect(t.ok).toBe(true)
    expect(t.selected).toBe(-1)
    expect(t.refusals.map((r) => r.guard)).toEqual([CONSTANT_ONLY_GUARD])
    expect(t.outputs.map((o) => [o.hidden, o.hiddenReason])).toEqual([[true, 'constant']])
    expect(runtimeFallbackOf(t)).toBe(false)
    expect(runtimeConstantOf(t)).toBe(true)
  })

  it('a heat row: 1 on every bar, green on the six up bars and red on the other six', () => {
    const d = door(HEAT)
    expect(d.ok, `${d.reason} ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
    expect(d.lane).toBe('runtime')
    const rows = shown(d)
    expect(rows).toHaveLength(1)
    const cols = columnsOf(d)
    expect(Array.from(cols[rows[0].key])).toEqual(new Array(12).fill(1))
    const cc = columnColorsForPlot(rows[0])
    expect(cc && cc.packed).toBeTruthy()
    const drawn = Array.from(cols[cc.key]).map((c) => String(packedPointColour(cc.packed, c)).toUpperCase().slice(0, 7))
    expect(drawn).toEqual(UP.map((u) => (u ? GREEN : RED)))
  })

  it('a plain level: 50 on every bar, as TradingView draws `plot(50)`', () => {
    const d = door(LEVEL)
    expect(d.ok, `${d.reason} ${JSON.stringify(d.runtimeDeclined || null)}`).toBe(true)
    expect(d.lane).toBe('runtime')
    const rows = shown(d)
    expect(rows.map((r) => r.label)).toEqual(['Mid'])
    expect(Array.from(columnsOf(d)[rows[0].key])).toEqual(new Array(12).fill(50))
  })

  it('two constants: both rows, each at its own number', () => {
    const d = door(`${H}plot(30, "Low")\nplot(70, "High")\n`)
    expect(d.ok, d.reason).toBe(true)
    const cols = columnsOf(d)
    expect(shown(d).map((r) => [r.label, cols[r.key][0], cols[r.key][11]])).toEqual([['Low', 30, 30], ['High', 70, 70]])
  })
})

describe('CONTROLS: what stays exactly as it was', () => {
  it('with the per-bar lane off, the member reads the same sentence, with no guard', () => {
    const d = door(HEAT, { runtime: false })
    expect(d.ok).toBe(false)
    expect(d.reason).toBe(NOTHING)
    expect(d.guard).toBe(null)
    expect(d.runtimeDeclined).toBeUndefined()
  })

  it('when the per-bar lane declines, the member reads the same sentence, and the decline is recorded', () => {
    const d = door(HEAT, { killed: true })
    expect(d.ok).toBe(false)
    expect(d.reason).toBe(NOTHING)
    expect(d.guard).toBe(null)
    expect(d.runtimeDeclined && d.runtimeDeclined.code).toBe('runtime:killed')
  })

  it('a moving plot beside a constant stays the host lane\'s document', () => {
    const src = `${H}plot(close, "C")\nplot(50, "Mid")\n`
    expect(runtimeConstantOf(host(src))).toBe(false)
    const d = door(src)
    expect(d.ok, d.reason).toBe(true)
    expect(d.lane).not.toBe('runtime')
    expect(d.definition.compute.kind).toBe('ast')
  })

  it('a script with no plot at all is not a constant-only script', () => {
    const t = host(`${H}x = close * 2\n`)
    expect(t.refusals.map((r) => r.guard)).toEqual(['pine:no-output'])
    expect(runtimeConstantOf(t)).toBe(false)
  })

  it('a script the host lane refuses is the general fallback\'s, not this question\'s', () => {
    const t = host(`${H}plot(1)\nplot(nosuchname)\n`)
    expect(t.ok).toBe(false)
    expect(runtimeConstantOf(t)).toBe(false)
    expect(runtimeFallbackOf(t)).toBe(true)
  })

  it('the screener\'s translation of the same script is never asked (another lane\'s verdict)', () => {
    const t = translatePine(HEAT, {})
    expect(t.mode).toBe('screener')
    expect(runtimeConstantOf(t)).toBe(false)
  })

  it('nothing, and a translation with no notice, answer no', () => {
    expect(runtimeConstantOf(null)).toBe(false)
    expect(runtimeConstantOf({ mode: 'host', ok: true, refusals: [] })).toBe(false)
    expect(runtimeConstantOf({ mode: 'host', ok: true, refusals: [{ guard: CONSTANT_ONLY_GUARD }, { guard: 'pine:state' }] })).toBe(false)
    expect(runtimeConstantOf({ mode: 'host', ok: false, refusals: [{ guard: CONSTANT_ONLY_GUARD }] })).toBe(false)
  })
})
