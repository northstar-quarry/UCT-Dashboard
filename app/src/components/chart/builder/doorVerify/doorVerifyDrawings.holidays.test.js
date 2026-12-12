// ⭐⭐ (2026-12-12, canary session_seasonal-023, failed on every arm) the cookbook's half-day and holiday block, its Pine and
// its formula run by the chart's own engine over every session of 2025 and 2026, against UCT's market calendar.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'
import { parseFormula } from '../../engine/ast/parse.js'
import { __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'
import { AFTER, BARS, BEFORE, DAY_OF, EXTENDED, HALF, daysOf, rangeOf } from '../../../../testing/createIndicator/cookbookHolidays.testkit.js'

const BLOCK = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../api/data/cookbook_blocks.json'), 'utf8')).blocks.find((b) => b.id === 'half_days_holidays')
const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js', 'strategyBrokerGate.js'].map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
const REQ = { bars: BARS, sym: 'SPY', tf: '60', chartExchange: 'NYSE Arca', cut: 0 }

beforeEach(() => { for (const f of FLAGS) vi.stubEnv(f, '1'); __allowEveryRuntimeScriptForTests() })
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __resetRuntimePanePermission() })

describe('half days and sessions next to a holiday', () => {
  it('the calendar has enough of both to prove anything', () => {
    expect(HALF.length).toBeGreaterThanOrEqual(5)
    expect(AFTER.length).toBeGreaterThanOrEqual(20)
    expect(BLOCK.pine).not.toMatch(/\b20\d\d\b/)                                        // never a typed date
  })
  it('Pine: every half day, every session after a holiday, and a box over every one before', () => {
    const src = `//@version=5\nindicator("Holidays", overlay=true, max_boxes_count=50)\n${BLOCK.pine}\nplot(half ? 1 : 0, "Half")\nplot(after ? 1 : 0, "After")\n`
    const a = answer({ ...REQ, lane: 'pine', source: src, placed: 200 })
    expect(a.ok, JSON.stringify(a).slice(0, 400)).toBe(true)
    const key = (label) => Object.keys(a.meta.outputs).find((k) => a.meta.outputs[k].label === label)
    expect(daysOf(a.columns[key('Half')])).toEqual([HALF, []])
    expect(daysOf(a.columns[key('After')])).toEqual([AFTER, []])
    const boxes = a.drawings.placed.filter((d) => d.kind === 'box').map(({ props: p }) => [DAY_OF[p.left], DAY_OF[p.right], p.top, p.bottom])
    expect(boxes).toEqual(BEFORE.map((d) => [d, d, ...rangeOf(d)]))                  // over that session alone, its own range
  })
  it('with extended hours: EVERY bar of a half day, premarket and after hours included, and no bar of another day', () => {
    // (2026-12-12, batch 2 canary) SPY 5-minute, 27 Nov: 42 of the day's 156 bars were shaded, 9:30 to 13:00 only
    const src = `//@version=5\nindicator("Holidays", overlay=true, max_boxes_count=50)\n${BLOCK.pine}\nplot(half ? 1 : 0, "Half")\nplot(after ? 1 : 0, "After")\n`
    const a = answer({ ...REQ, tf: '30', bars: EXTENDED.bars, lane: 'pine', source: src, placed: 200 })
    expect(a.ok, JSON.stringify(a).slice(0, 400)).toBe(true)
    const key = (label) => Object.keys(a.meta.outputs).find((k) => a.meta.outputs[k].label === label)
    expect(EXTENDED.bars.length).toBeGreaterThan(2 * BARS.length)
    expect(daysOf(a.columns[key('Half')], EXTENDED.dayOf)).toEqual([HALF, []])
    expect(daysOf(a.columns[key('After')], EXTENDED.dayOf)).toEqual([AFTER, []])
  })
  it('a formula: every half day', () => {
    const tree = parseFormula(BLOCK.formula.replace(/^half day[^:]*: /, ''))
    expect(tree.ok, tree.error).toBe(true)
    const a = answer({ ...REQ, lane: 'formula', envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'Done.', ops: [
      { op: 'create', name: 'Half', placement: 'pane', outputs: [{ key: 'h', label: 'Half', tree: tree.ast }] }] } })
    expect(a.ok, JSON.stringify(a).slice(0, 400)).toBe(true)
    expect(daysOf(a.columns.h)).toEqual([HALF, []])
  })
})
