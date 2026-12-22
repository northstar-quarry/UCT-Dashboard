// ⭐⭐ (2026-12-21, rig P5755 pine_edit-D005) A LENGTH CHOSEN BY TIMEFRAME BETWEEN WHOLE NUMBERS WORKED OUT FROM AN INPUT.
// `ta.highest(high, timeframe.isweekly ? wk : math.round(wk * 5 / 2))` (wk an input.int) is a fixed whole number on any
// one chart, and TradingView compiles it. The door refused it ("a Pine length has to reach the engine as a plain whole
// number"), so a table cell built on it was not drawn. `pine.js::foldWindow` now folds each arm of the timeframe choice.
// Synthetic scripts, synthetic bars, expected values by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from './pine.js'
import { answer } from '../../builder/doorVerify/doorVerifyDrawings.js'

const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js'].map((f) => (fs.readFileSync(path.resolve(process.cwd(),
  `src/components/chart/engine/${f}`), 'utf8').match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
const DAY = 86400000
const bars = (step) => Array.from({ length: 160 }, (_, i) => ({ t: new Date(Date.UTC(2021, 0, 4) + i * step * DAY).toISOString().slice(0, 10),
  o: 100, h: 100 + ((i * 37) % 23), l: 95, c: 99, v: 1e6 }))
const WEEKLY = bars(7)
const DAILY = bars(1)
const highest = (b, n) => b.map((_, i) => (i + 1 < n ? null : Math.max(...b.slice(i + 1 - n, i + 1).map((x) => x.h))))
const script = (len, draw = 'plot(hh, "hh")') => `//@version=6\nindicator("t", overlay=true)\nwk = input.int(10, "Weeks", minval=1)\n`
  + `hh = ta.highest(high, ${len})\n${draw}\n`
const TABLE = 'var table t = table.new(position.bottom_left, 1, 1)\nif barstate.islast\n    table.cell(t, 0, 0, str.tostring(hh))'
const run = (source, b, tf) => answer({ lane: 'pine', source, bars: b, sym: 'AAPL', tf, chartExchange: 'NASDAQ', cut: 0 })
const column = (a) => {
  const key = Object.keys(a.meta.outputs).find((k) => !a.meta.outputs[k].hidden)
  return Array.from(a.columns[key]).map((v) => (v === null || Number.isNaN(v) ? null : v))
}

beforeEach(() => { for (const f of FLAGS) vi.stubEnv(f, '1') })
afterEach(() => { vi.unstubAllEnvs() })

describe('a length chosen by timeframe between whole numbers worked out from an input', () => {
  const ARMS = {
    'math.round': 'timeframe.isweekly ? wk : math.round(wk * 5 / 2)',
    'math.max of a rounding, nested': 'timeframe.isweekly ? wk : timeframe.ismonthly ? math.max(1, math.round(wk / 4)) : math.round(wk * 5 / 2)',
    'int()': 'timeframe.isweekly ? wk : int(wk * 2.5)',
  }
  for (const [name, len] of Object.entries(ARMS)) {
    it(`${name}: translates, and each chart reads its own arm`, () => {
      const t = translatePine(script(len))
      expect(t.ok, JSON.stringify(t.refusal || {})).toBe(true)
      const w = run(script(len), WEEKLY, 'W')
      expect(w.ok, JSON.stringify(w).slice(0, 300)).toBe(true)
      expect(column(w)).toEqual(highest(WEEKLY, 10))                  // the weekly arm: wk
      const d = run(script(len), DAILY, 'D')
      expect(d.ok, JSON.stringify(d).slice(0, 300)).toBe(true)
      expect(column(d)).toEqual(highest(DAILY, 25))                   // the daily arm: 10 * 5 / 2
    })
  }

  it('the D005 shape: a table cell built on that length is drawn, with its value', () => {
    const src = script(ARMS['math.round'], TABLE)
    const a = run(src, DAILY, 'D')
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.drawings.lost).toBeNull()
    expect(a.drawings.live.table).toBe(1)
    expect(a.drawings.texts.map((x) => x.text)).toContain(String(highest(DAILY, 25).at(-1)))
  })

  it('CONTROL: an arm that is not a whole number is still refused, with the same sentence', () => {
    const t = translatePine(script('timeframe.isweekly ? wk : wk / 3'))
    expect(t.ok).toBe(false)
    expect(t.refusal.guard).toBe('pine:window')
    expect(t.refusal.message).toMatch(/a Pine length has to reach the engine as a plain whole number/)
  })

  it('CONTROL: an arm that changes from bar to bar is still refused', () => {
    const t = translatePine(script('timeframe.isweekly ? wk : bar_index % 5 + 1'))
    expect(t.ok).toBe(false)
    expect(t.refusal.guard).toBe('pine:window')
  })

  it('CONTROL: the arms that already worked still translate as before', () => {
    for (const len of ['timeframe.isweekly ? wk : 25', 'timeframe.isweekly ? 10 : 25', 'math.round(wk * 5 / 2)']) {
      expect(translatePine(script(len)).ok, len).toBe(true)
    }
  })
})
