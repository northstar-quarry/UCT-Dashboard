// ⭐⭐ (2026-12-12, canary strategy-003) a stats table whose VALUE cells the formula half lost is drawn whole on the
// chart pane, by the script's own bar-by-bar run (`runHalfObjectRail.js`, lost table cells). Synthetic scripts, and the
// committed RDDT daily bars from the listing; the counts are written out by hand here.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import * as registry from '../../engine/nativeRegistry'
import { runHalfOf, runtimeObjectsOf } from '../../engine/runtime/runtimeObjects'
import { runtimeColumnsFor, setRuntimeDoorClock } from '../../engine/runtime/runtimeColumns'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'
import { runHalfObjectVerdict, RUN_HALF_ADMITTED_LOST, RUN_HALF_OBJECT_RAIL } from '../../engine/runHalfObjectRail'

const CAP = JSON.parse(fs.readFileSync(path.resolve(__dirname,
  '../../../../../../tests/fixtures/vendor/harness/vw-chart-type-tickers-rddt-1d-2026-12-11.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const CTX = { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'RDDT', exchange: 'NYSE' } }
// a run of up closes ends when one falls: how many runs ended, and how many were longer than two bars
const SCRIPT = (cells) => ['//@version=5', 'indicator("t", overlay=true)', 'var bool on = false', 'var float from = na',
  'var int n = 0', 'var int w = 0', 'up = close > close[1]', 'if on and not up', '    n += 1', '    if close > from',
  '        w += 1', '    on := false', 'else if up and not on', '    on := true', '    from := close',
  'var table t = table.new(position.top_right, 2, 2)', ...cells, 'plot(close)'].join('\n')
const STATS = ['table.cell(t, 0, 0, "Runs")', 'table.cell(t, 1, 0, str.tostring(n))', 'table.cell(t, 0, 1, "Won")',
  'table.cell(t, 1, 1, str.tostring(w))']
const byHand = () => {
  let on = false; let from = NaN; let n = 0; let w = 0
  BARS.forEach((b, i) => {
    const up = i > 0 && b.c > BARS[i - 1].c
    if (on && !up) { n += 1; if (b.c > from) w += 1; on = false } else if (up && !on) { on = true; from = b.c }
  })
  return { n, w }
}
const paneOf = (source) => {
  const d = memberPaneDefinition({ source, id: 'u_lost-cells' })
  const { installed, errors } = registry.installUserDefinitions([d.definition])
  expect(installed.length, errors.join(' | ')).toBe(1)
  try { return { d, cols: registry.computeFor(installed[0], BARS, undefined, CTX) } } finally { registry.uninstallUserDefinition(installed[0].id) }
}

beforeEach(() => {
  for (const k of ['VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED']) vi.stubEnv(k, '1')
  __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests()
  registry.registerRuntimeLane(runtimeColumnsFor); setRuntimeDoorClock(() => 0)
})
afterEach(() => { vi.unstubAllEnvs(); setRuntimeDoorClock(null) })

describe('a stats table the formula half keeps only the headings of', () => {
  it('is drawn whole: every value cell holds the run\'s own count', () => {
    const { d, cols } = paneOf(SCRIPT(STATS))
    expect(d.definition.compute.kind, 'still the formula document').toBe('ast')
    expect(d.definition.objects.ops.filter((o) => o.k === 'cell').length, 'the formula half lost the two value cells').toBe(2)
    expect(runHalfOf(cols)).toEqual({ state: 'served', code: null })
    const t = runtimeObjectsOf(cols).live.filter((o) => o.family === 'table')
    const { n, w } = byHand()
    expect(n).toBeGreaterThan(20)
    expect(t).toHaveLength(1)
    expect(Object.fromEntries(t[0].cells.map((c) => [`${c.col},${c.row}`, c.props.text])))
      .toEqual({ '0,0': 'Runs', '1,0': String(n), '0,1': 'Won', '1,1': String(w) })
  })
})

describe('⛔ only a cell no host op names is the run\'s alone; every other cell is still compared', () => {
  const cell = (col, row, text) => ({ col, row, props: { text } })
  const c = (v) => ({ v: 'const', value: v })
  const op = (col, row) => ({ k: 'cell', target: { r: 'reg', id: 'r0' }, col, row, props: {} })
  const obj = (site, cells) => ({ id: 1, family: 'table', site, createdBar: 0, props: { position: 'top_right' }, cells })
  const verdict = (ops, hostCells, runCells) => runHalfObjectVerdict({
    program: { ops: [{ k: 'create', family: 'table', site: 's1' }, ...ops] }, hostRun: { status: 'ok', live: [obj('s1', hostCells)] },
    sites: { s1: '9:5' }, payload: { live: [obj('9:5', runCells)] }, bars: BARS.slice(0, 5), tf: 'D' })
  const H = [cell(0, 0, 'Runs')]
  it('an address no op names: admitted, and said so', () => {
    expect(verdict([op(c(0), c(0))], H, [...H, cell(1, 0, '7')])).toEqual({ ok: true, compared: 1, admittedBy: RUN_HALF_ADMITTED_LOST })
  })
  it.each([
    ['the run writes another text where the host wrote', [op(c(0), c(0))], [cell(0, 0, 'Other'), cell(1, 0, '7')]],
    ['an address the host names and did not write on these bars', [op(c(0), c(0)), op(c(1), c(0))], [...H, cell(1, 0, '7')]],
    ['a computed address', [op(c(0), c(0)), op({ v: 'node' }, c(0))], [...H, cell(1, 0, '7')]],
    ['a program that clears cells', [op(c(0), c(0)), { k: 'clearcells' }], [...H, cell(1, 0, '7')]],
    ['the run lacks a cell the host wrote', [op(c(0), c(0))], [cell(1, 0, '7')]],
  ])('%s: refused', (_n, ops, runCells) => {
    expect(verdict(ops, H, runCells).code).toBe(RUN_HALF_OBJECT_RAIL)
  })
})
