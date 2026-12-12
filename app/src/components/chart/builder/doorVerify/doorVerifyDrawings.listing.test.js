// ⭐⭐ (2026-12-12) THE SELF-CHECK ASKS WHAT THE MEMBER'S CHART ASKS: a script the chart runs bar by bar is drawn only where the chart
// starts at the symbol's listing, and only a daily chart can. On an intraday chart the chart draws nothing of it, and the check
// says so. And a plot its author hid (`display.none`) takes nothing else with it. Synthetic scripts and bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition.js'
import { historyFromListingOf } from '../../engine/listingSeed.js'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'

const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js'].map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
const bars = (step, t0 = Date.UTC(2025, 0, 6, 15) / 1000) => Array.from({ length: 200 }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 7)
  return { t: t0 + i * step, o: c - 0.4, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const HEAD = ['//@version=6', 'indicator("t", overlay=true, max_boxes_count=100)']
// state kept in an array from bar to bar: only a run from the first bar knows it
const CARRIES = [...HEAD, 'var a = array.new<float>(0)', 'array.push(a, high)', 'if array.size(a) > 20', '    array.shift(a)',
  'if ta.crossover(close, 100)', '    box.new(bar_index - 3, array.max(a), bar_index, low)', 'plot(array.max(a), "Top")'].join('\n')
const BOXES = [...HEAD, 'if ta.crossover(close, 100)', '    box.new(bar_index - 3, high, bar_index, low)']
const ask = (source, tf, step) => answer({ lane: 'pine', source, bars: bars(step), sym: 'SPY', tf, chartExchange: 'AMEX', cut: 0, runtimePermitted: true })

beforeEach(() => { for (const f of FLAGS) vi.stubEnv(f, '1'); __allowEveryRuntimeScriptForTests(); __permitRuntimePaneForTests() })
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __resetRuntimePanePermission() })

describe('a script the chart runs bar by bar', () => {
  it('is that kind of script, and is checked on a daily chart', () => {
    expect(memberPaneDefinition({ source: CARRIES, id: 'u_x', name: 't' }).lane).toBe('runtime')
    const a = ask(CARRIES, 'D', 86400)
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
  })
  it.each([['5', 300], ['60', 3600], ['W', 604800]])('on a %s chart the check says the chart refuses it, with the reason', (tf, step) => {
    const a = ask(CARRIES, tf, step)
    expect(a.ok).toBe(false)
    expect(a.skip).toMatch(/^runtime:runtime:/)
    expect(a.why).toMatch(/first bar/)
  })
  it('the rule is the chart\'s own: only a daily chart can start at the listing', () => {
    for (const [tf, t] of [['D', '2025-01-06'], ['5', 1736175600], ['60', 1736175600], ['W', '2025-01-06'], ['M', '2025-01-01']]) {
      expect(historyFromListingOf({ bars: [{ t }], tf, listDate: typeof t === 'string' ? t : '2025-01-06' }), tf).toBe(tf === 'D')
    }
  })
})

describe('a list of boxes the chart cannot know whole', () => {
  // every box in the list is moved on every bar: an older one, from before the chart's first bar, may still be in it
  const LIST = [...HEAD, 'var bs = array.new<box>()', 'if ta.crossover(close, 100)', '    array.push(bs, box.new(bar_index - 3, high, bar_index, low))',
    'if array.size(bs) > 0', '    for i = 0 to array.size(bs) - 1', '        box.set_right(array.get(bs, i), bar_index)', 'plot(close)'].join('\n')
  it('on an intraday chart none is drawn, and the check says none, not "not checked"', () => {
    const a = ask(LIST, '5', 300)
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.drawings.live).toEqual({ label: 0, line: 0, box: 0, table: 0, other: 0 })
    expect(a.drawings.notChecked).toBeUndefined()
  })
  it('CONTROL: on a daily chart the member may have the whole history and this check has not: not checked', () => {
    const a = ask(LIST, 'D', 86400)
    expect([a.drawings.live, a.drawings.notChecked]).toEqual([null, 'objects:off-listing'])
  })
})

describe('a plot its author hid takes nothing else with it', () => {
  const drawn = (...tail) => {
    const source = [...BOXES, ...tail].join('\n')
    const pane = memberPaneDefinition({ source, id: 'u_y', name: 't' })
    const a = ask(source, '5', 300)
    return { ok: pane.ok, lane: pane.lane || 'host', ops: pane.ok ? pane.definition.objects.ops.length : 0, boxes: a.drawings && a.drawings.live && a.drawings.live.box }
  }
  it('boxes beside `display.none` are the boxes without the plot', () => {
    const bare = drawn()
    expect(bare).toMatchObject({ ok: true, lane: 'host', ops: 1 })
    expect(bare.boxes).toBeGreaterThan(1)
    expect(drawn('plot(close, "Name", display=display.none)')).toEqual(bare)
    expect(drawn('plot(close, "Name", display=display.data_window)')).toEqual(bare)
  })
  it('a background beside `display.none` is drawn too', () => {
    const source = [...HEAD, 'bgcolor(close > 100 ? color.new(color.green, 80) : na)', 'plot(close, "Name", display=display.none)'].join('\n')
    const pane = memberPaneDefinition({ source, id: 'u_z', name: 't' })
    expect([pane.ok, pane.lane || 'host', (pane.definition.paints || []).length]).toEqual([true, 'host', 1])
  })
  it('⛔ and nothing is claimed for drawings the host could not carry', () => {
    const source = [...CARRIES.split('\n').slice(0, -1), 'plot(close, "Name", display=display.none)'].join('\n')
    const pane = memberPaneDefinition({ source, id: 'u_w', name: 't' })
    expect(pane.ok && (pane.lane || 'host') === 'host').toBe(false)
  })
})
