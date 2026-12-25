// ⭐⭐ (2026-12-21, set d pine_edit-D004 on JPM 1D) NOT EVERY DAILY CHART STARTS AT THE LISTING. The self-check ran every
// bar-by-bar script on a daily chart from its first bar, as if that bar were the symbol's first day. A long-listed name's
// daily chart does not start there, and the member's chart refused the whole script (`runtime:history-start`) the check
// had passed. Now a run that rested on that start says so (`fromListing`), and where the server knows the member's chart
// does not have it (`chartFromListing: false`) the script is run as that chart runs it. Synthetic scripts and bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer } from './doorVerifyDrawings.js'
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition.js'
import { computeHeadless } from '../../engine/headlessCompute.js'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'

const GATE = (f) => fs.readFileSync(path.resolve(process.cwd(), `src/components/chart/engine/${f}`), 'utf8')
const FLAGS = ['objectsOnlyPaneGate.js', 'runtimePaneGate.js'].map((f) => (GATE(f).match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1])
const day = (i) => new Date(Date.UTC(2024, 0, 1) + i * 86400000).toISOString().slice(0, 10)
const DAILY = Array.from({ length: 400 }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 7) + (i % 37 === 0 ? 6 : 0)
  return { t: day(i), o: c - 0.4, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const FIVE = DAILY.slice(0, 200).map((b, i) => ({ ...b, t: Date.UTC(2025, 0, 6, 15) / 1000 + i * 300 }))
const HEAD = ['//@version=5', 'indicator("Jump marks", overlay=true, max_labels_count=500)']
// labels kept in a list, and a plot that reads the newest one back: only a run bar by bar holds the plot
const READS_BACK = [...HEAD, 'var marks = array.new_label()', 'jump = close > close[1] + 4', 'if jump',
  '    array.push(marks, label.new(bar_index, low, "J", style=label.style_label_up))',
  '    if array.size(marks) > 10', '        label.delete(array.shift(marks))',
  'plot(array.size(marks) > 0 ? label.get_y(array.last(marks)) : na, "Newest mark")'].join('\n')
// a number carried in a list from bar to bar
const CARRIES = [...HEAD, 'var a = array.new<float>(0)', 'array.push(a, high)', 'if array.size(a) > 20', '    array.shift(a)',
  'plot(array.max(a), "Top")'].join('\n')
const PLAIN = [...HEAD, 'plot(ta.sma(close, 10), "Average")'].join('\n')
const ask = (source, over = {}) => answer({ lane: 'pine', source, bars: DAILY, sym: 'OLD', tf: 'D', chartExchange: 'NYSE', cut: 0,
  runtimePermitted: true, ...over })

beforeEach(() => { for (const f of FLAGS) vi.stubEnv(f, '1'); __allowEveryRuntimeScriptForTests(); __permitRuntimePaneForTests() })
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __resetRuntimePanePermission() })

describe.each([['a plot that reads a label back', READS_BACK], ['a number carried in a list', CARRIES]])('a bar-by-bar script on a daily chart: %s', (_, source) => {
  it('⚰️ THE MEMBER\'S CHART: a run from the listing, refused whole where the chart does not start there', () => {
    const built = memberPaneDefinition({ source, id: 'u_x', name: 't' })
    expect([built.lane, built.definition.meta.runtimeHistory]).toEqual(['runtime', 'listing'])
    const run = (historyFromListing) => computeHeadless(built.definition, DAILY, { tf: 'D', symbol: { ticker: 'OLD', exchange: 'NYSE' }, historyFromListing })
    expect((run(false).refusal || {}).code).toBe('runtime:history-start')
    expect(run(true).refusal).toBeUndefined()
  })
  it('the check runs it from the first bar, and SAYS the run rested on the listing', () => {
    const a = ask(source)
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect([a.lane, a.fromListing]).toEqual(['runtime', true])
  })
  it('⭐⭐ told the member\'s chart does not start at the listing, the check is the chart\'s own answer for the script', () => {
    const a = ask(source, { chartFromListing: false })
    // (the chart's refusal, with its reason; or, once the door hands a form such a chart draws, that form with the plot it holds back)
    if (a.ok === true) {
      expect(a.lane).toBeUndefined()
      expect(a.fromListing).toBeUndefined()
      expect(a.drawings.withheld.join(' ')).toMatch(/is not drawn/)
    } else {
      expect(a.skip).toBe('runtime:runtime:history-start')
      expect(a.why).toMatch(/first bar/)
    }
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(ask(source)))
  })
  it('⛔ CONTROL: only `false` says so; anything else is the answer it was', () => {
    const was = JSON.stringify({ ...ask(source), ms: 0 })
    for (const said of [true, null, undefined, 'false', 0]) {
      expect(JSON.stringify({ ...ask(source, { chartFromListing: said }), ms: 0 }), String(said)).toBe(was)
    }
  })
})

describe('⛔ CONTROLS: a run that does not rest on the listing', () => {
  it('a script the chart draws as formulas: no `fromListing`, and the same answer whatever the chart\'s start', () => {
    expect(memberPaneDefinition({ source: PLAIN, id: 'u_p', name: 't' }).lane).toBeUndefined()
    const a = ask(PLAIN)
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect('fromListing' in a).toBe(false)
    expect({ ...ask(PLAIN, { chartFromListing: false }), ms: 0 }).toEqual({ ...a, ms: 0 })
  })
  // ⚰️ (engine 156) it was the one bar-by-bar script not held to the listing, and drew running totals from whatever bar the chart had loaded first
  it('two values that feed each other rest on the listing like every bar-by-bar script: refused on a chart that starts later', () => {
    const COUPLED = ['//@version=5', 'indicator("Pair")', 'var float a = 0.0', 'var float b = 0.0', 'a := b + close', 'b := a - open', 'plot(a)', 'plot(b)'].join('\n')
    const built = memberPaneDefinition({ source: COUPLED, id: 'u_k', name: 't' })
    expect([built.lane, built.definition.meta.runtimeHistory]).toEqual(['runtime', 'listing'])
    const a = ask(COUPLED)
    expect([a.ok, a.lane, a.fromListing]).toEqual([true, 'runtime', true])
    const off = ask(COUPLED, { chartFromListing: false })
    expect([off.ok, off.skip]).toEqual([false, 'runtime:runtime:history-start'])
  })
  it('an intraday chart never starts at the listing: refused there as before, and no `fromListing`', () => {
    const a = ask(CARRIES, { bars: FIVE, tf: '5' })
    expect([a.ok, a.skip, 'fromListing' in a]).toEqual([false, 'runtime:runtime:history-start', false])
  })
  it('a costly script on a daily chart that does not start at the listing is read by the form that chart draws', () => {
    const COSTLY = [...HEAD, 'var float hi = na', 'var float lo = na', 'first = dayofmonth != dayofmonth[1]', 'hi := first ? high : math.max(hi, high)',
      'lo := first ? low : math.min(lo, low)', 'if first', '    label.new(bar_index, high, "day")', 'plot(hi, "Hi")', 'plot(lo, "Lo")'].join('\n')
    expect(memberPaneDefinition({ source: COSTLY, id: 'u_c', name: 't' })).toMatchObject({ lane: 'runtime', costRoute: { moved: true } })
    expect(ask(COSTLY)).toMatchObject({ ok: true, lane: 'runtime', fromListing: true })
    const off = ask(COSTLY, { chartFromListing: false })
    expect(off.ok, JSON.stringify(off).slice(0, 300)).toBe(true)
    expect([off.lane, off.fromListing]).toEqual([undefined, undefined])
    expect(Object.values(off.columns)[0].filter((v) => Number.isFinite(v)).length).toBeGreaterThan(30)
  })
})
