// ⭐⭐ (2026-12-21) A PLOT THAT READS A DRAWING BACK, ON A CHART THAT DOES NOT START AT THE LISTING.
// `plot(label.get_y(array.last(marks)))` beside a `var` array of labels sends the script to the bar-by-bar run, which starts
// at the symbol's listing. A daily chart whose bars begin after the listing (most long-listed names) refused the whole
// script (`runtime:history-start`): no label was drawn, though the same labels without that plot are drawn on that chart.
// Now the door hands what such a chart draws (`memberPaneDefinition.js::withDrawingForm`), the chart asks for it once the
// listing is known to be out of reach (`listingSeed.js::listingOutOfReachOf`), and the plot alone is held back, by name.
// Synthetic script and bars.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { memberPaneDefinition, drawingFormWithheldNote } from '../../builder/memberPane/memberPaneDefinition'
import { withheldOf } from '../../builder/doorVerify/doorVerifyDrawings'
import * as registry from '../nativeRegistry'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../runtimeKill'
import { __ignoreHeldWithholdsForTests } from '../heldWithholds'
import { computeHeadless, headlessContextOf } from '../headlessCompute'
import { hostObjectReaderOpts, hostObjectRun } from '../hostObjects'
import { computeRuntimeColumns } from '../runtime/runtimeColumns'
import { RUNTIME_OBJECTS_KEY } from '../runtime/runtimeObjects'
import { listingOutOfReachOf } from '../listingSeed'
import {
  chartWantsOrdinaryForm, definitionOfInstance, definitionOnChart, ORDINARY_PENDING, ordinaryFormOf,
  registerOrdinaryFormBuilder, registryForChart,
} from '../ordinaryForm'

const KEEP = 10
const HEAD = ['//@version=5', 'indicator("Jump marks", overlay=true, max_labels_count=500)']
const MARKS = ['var marks = array.new_label()', 'jump = close > close[1] + 4', 'if jump',
  '    array.push(marks, label.new(bar_index, low, "J", style=label.style_label_up))',
  `    if array.size(marks) > ${KEEP}`, '        label.delete(array.shift(marks))']
const READ = 'plot(array.size(marks) > 0 ? label.get_y(array.last(marks)) : na, "Newest mark")'
const WITH = [...HEAD, ...MARKS, READ].join('\n')
const WITHOUT = [...HEAD, ...MARKS].join('\n')

const day = (i) => new Date(Date.UTC(2001, 0, 1) + i * 86400000).toISOString().slice(0, 10)
/** `n` daily bars; a jump of 6 every 37th bar (the bar's low is its own: close - 1). */
const history = (n) => Array.from({ length: n }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 7) + (i % 37 === 0 ? 6 : 0) + i / 1000
  return { t: day(i), o: c - 0.4, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const ALL = history(6000)                    // the symbol's whole life: bar 0 is its listing
const CHART = ALL.slice(1000)                // the member's chart: 5,000 daily bars, starting after the listing
const SYMBOL = { ticker: 'OLD', exchange: 'NYSE' }
const OFF = { tf: 'D', bars: CHART, sym: 'OLD', symbol: SYMBOL, newestBarIsForming: false, historyFromListing: false }
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const guardOf = (def, bars, ctx) => (computeHeadless(def, bars, ctx).refusal || {}).code || null
/** What the host object program leaves on these bars: `[day, y, text]` of each label, oldest first. */
const hostLabels = (def, bars) => {
  const host = hostObjectRun(def, bars, hostObjectReaderOpts(headlessContextOf(def, { tf: 'D', symbol: SYMBOL }), undefined))
  return host.run.live.filter((o) => o.family === 'label').map((o) => [bars[o.props.x].t, o.props.y, o.props.text])
}
/** TradingView's own answer here: the run from the listing over the symbol's whole life. */
const listingLabels = (def) => {
  const cols = computeRuntimeColumns(def, ALL, { tf: 'D', symbol: SYMBOL, newestBarIsForming: false, historyFromListing: true }, { now: () => 0 })
  const p = cols[RUNTIME_OBJECTS_KEY]
  expect(p.status).toBe('ok')
  return p.live.filter((o) => o.family === 'label').map((o) => [ALL[o.props.x].t, o.props.y, o.props.text])
}

let saved
let builds
beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  __ignoreHeldWithholdsForTests()
  const { installed } = registry.installUserDefinitions([memberPaneDefinition({ source: WITH, id: 'u_jm', name: 'Mine' }).definition])
  saved = installed[0]
  builds = []
  registerOrdinaryFormBuilder(async (source) => { builds.push(source); return memberPaneDefinition({ source }) }, () => {})
})
afterEach(() => {
  registerOrdinaryFormBuilder(null)
  registry.uninstallUserDefinition('u_jm')
  __resetRuntimeAllowList()
  __resetRuntimePanePermission()
  __ignoreHeldWithholdsForTests()
  vi.unstubAllEnvs()
})

describe('the fault: a run from the listing, on a daily chart that starts after it', () => {
  it('⚰️ REPRODUCED: the script is saved as the bar-by-bar run, and that run is refused whole on the chart', () => {
    expect([saved.compute.kind, saved.meta.runtimeHistory, saved.compute.objects]).toEqual(['runtime', 'listing', true])
    expect(guardOf(saved, CHART, OFF)).toBe('runtime:history-start')
  })
  it('CONTROL: where the chart starts at the listing the run draws it, and the same labels without the plot are drawn anywhere', () => {
    expect(guardOf(saved, ALL, { ...OFF, bars: ALL, historyFromListing: true })).toBe(null)
    const bare = memberPaneDefinition({ source: WITHOUT, id: 'u_b', name: 'b' })
    expect([bare.ok, bare.lane || 'host', bare.definition.compute.kind]).toEqual([true, 'host', 'ast'])
    expect(hostLabels(bare.definition, CHART)).toHaveLength(KEEP)
  })
})

describe('the door hands what such a chart draws', () => {
  it('⭐ the drawing form is the door\'s own answer for the script without the plot, with the plot named', () => {
    const built = memberPaneDefinition({ source: WITH, id: 'u_jm', name: 'Mine' })
    expect(built.lane).toBe('runtime')
    const form = built.drawingForm.ordinary
    const bare = memberPaneDefinition({ source: WITHOUT, id: 'u_jm', name: 'Mine' }).definition
    const { disclosures, ...meta } = form.meta
    const { disclosures: was, ...bareMeta } = bare.meta
    expect({ ...form, meta }).toEqual({ ...bare, meta: bareMeta })
    expect(disclosures.slice(0, was.length)).toEqual(was)
    expect(disclosures.slice(was.length)).toEqual([{ name: 'Not drawn on this chart', note: drawingFormWithheldNote({ title: 'Newest mark', line: 9 }) }])
    expect(built.drawingForm.withheld).toEqual([{ title: 'Newest mark', line: 9 }])
    // the self-check reads the note as a withheld part of the script (`doorVerifyDrawings.WITHHELD_PART`)
    expect(withheldOf(form)).toHaveLength(1)
    expect(withheldOf(form)[0]).toMatch(/`plot` "Newest mark" \(line 9\) is not drawn on this chart/)
    expect(withheldOf(bare)).toEqual([])
  })
  it('the stored document is the run, unchanged: the form rides beside it and is never saved', () => {
    const built = memberPaneDefinition({ source: WITH, id: 'u_jm', name: 'Mine' })
    expect(built.definition.compute.kind).toBe('runtime')
    expect(JSON.stringify(built.definition)).not.toMatch(/Not drawn on this chart/)
  })
  it.each([
    ['a plot of a number carried in an array (no drawing is read back)',
      [...HEAD, 'var a = array.new<float>(0)', 'array.push(a, high)', 'if array.size(a) > 20', '    array.shift(a)',
        'if close > close[1] + 4', '    label.new(bar_index, low, "J")', 'plot(array.max(a), "Top")']],
    ['a second plot the host lane draws', [...HEAD, ...MARKS, READ, 'plot(close, "Close")']],
    ['a background beside it', [...HEAD, ...MARKS, READ, 'bgcolor(close > open ? color.new(color.green, 90) : na)']],
    ['an alert beside it', [...HEAD, ...MARKS, READ, 'alertcondition(jump, "Jump")']],
    ['no plot at all', [...HEAD, ...MARKS]],
  ])('⛔ CONTROL, no drawing form: %s', (_, lines) => {
    const built = memberPaneDefinition({ source: lines.join('\n'), id: 'u_c', name: 'c' })
    expect(built.drawingForm).toBeUndefined()
  })
  it('a chart picks: the run where it starts at the listing, the form where it does not', () => {
    const built = memberPaneDefinition({ source: WITH, id: 'u_jm', name: 'Mine' })
    expect(definitionOnChart(built, true)).toBe(built.definition)
    const off = definitionOnChart(built, false)
    expect([off.id, off.compute.kind, off.objects.ops.length > 0]).toEqual(['u_jm', 'ast', true])
  })
})

describe('which daily charts ask for it', () => {
  it('⭐ one whose listing is known to be out of reach, however few bars it holds', () => {
    expect(chartWantsOrdinaryForm({ tf: 'D', bars: CHART })).toBe(false)                              // CONTROL: may still be on its way
    expect(chartWantsOrdinaryForm({ tf: 'D', bars: CHART, listingOutOfReach: true })).toBe(true)
    expect(chartWantsOrdinaryForm({ tf: 'D', bars: CHART, listingOutOfReach: true, historyFromListing: true })).toBe(false)
  })
  it('the listing is out of reach only on a settled answer that says so', () => {
    const final = { list_date: '1969-03-05', first_trade_date: '1969-03-05', first_trade_final: true }
    expect(listingOutOfReachOf({ tf: 'D', ipo: { ...final, history_from_first_trade: false } })).toBe(true)
    expect(listingOutOfReachOf({ tf: 'D', ipo: { list_date: null } })).toBe(true)                    // no listing day to compare with
    // ⛔ controls: the history does start there; not said yet; not final; still out; no answer; not a daily chart
    expect(listingOutOfReachOf({ tf: 'D', ipo: { ...final, history_from_first_trade: true } })).toBe(false)
    expect(listingOutOfReachOf({ tf: 'D', ipo: final })).toBe(false)
    expect(listingOutOfReachOf({ tf: 'D', ipo: { ...final, first_trade_final: false, history_from_first_trade: false } })).toBe(false)
    expect(listingOutOfReachOf({ tf: 'D', ipo: { list_date: null, pending: true } })).toBe(false)
    expect(listingOutOfReachOf({ tf: 'D', ipo: null })).toBe(false)
    expect(listingOutOfReachOf({ tf: 'D' })).toBe(false)
    for (const tf of ['W', 'M', '5', '60']) expect(listingOutOfReachOf({ tf, ipo: { ...final, history_from_first_trade: false } }), tf).toBe(false)
  })
})

describe('the chart draws the labels and holds back the plot alone', () => {
  const REACH = { ...OFF, listingOutOfReach: true }
  const drawnOn = (ctx) => definitionOfInstance(registryForChart(registry, ctx), { instanceId: 'i1', defId: 'u_jm', inputs: {} })
  it('⭐⭐ the labels are TradingView\'s own: the newest of a run from the listing, bar for bar and price for price', async () => {
    expect(drawnOn(REACH)).toBe(saved)                                   // (the form is being built)
    expect(ordinaryFormOf(saved, {})).toBe(ORDINARY_PENDING)
    await settle()
    const def = drawnOn(REACH)
    expect([def.id, def.compute.kind, def.meta.name]).toEqual(['u_jm', 'ast', 'Mine'])
    expect(guardOf(def, CHART, REACH)).toBe(null)
    const truth = listingLabels(saved)
    expect(truth).toHaveLength(KEEP)
    const mine = hostLabels(def, CHART)
    expect(mine).toEqual(truth)
    // each stands at its own bar's low, on a bar that jumped
    for (const [t, y, text] of mine) {
      const i = CHART.findIndex((b) => b.t === t)
      expect([y, text, CHART[i].c > CHART[i - 1].c + 4]).toEqual([CHART[i].l, 'J', true])
    }
    // the plot is not drawn, and is named
    expect(def.plots.filter((p) => p.hidden !== true)).toEqual([])
    expect(def.meta.disclosures.map((d) => d.note).join(' ')).toMatch(/`plot` "Newest mark" \(line 9\) is not drawn on this chart/)
    expect(registry.getDefinition('u_jm')).toBe(saved)                  // the stored document is never changed
    expect(builds).toEqual([WITH])
  })
  it('⛔ a chart holding fewer jumps than the script keeps: the host lane\'s own rule decides, and no label is drawn that TradingView does not draw', async () => {
    const short = ALL.slice(ALL.length - 200)                          // 200 bars: 5 jumps, the script keeps 10
    const ctx = { ...REACH, bars: short }
    drawnOn(ctx)
    await settle()
    const def = drawnOn(ctx)
    expect(def.compute.kind).toBe('ast')
    const host = hostObjectRun(def, short, hostObjectReaderOpts(headlessContextOf(def, { tf: 'D', symbol: SYMBOL }), undefined))
    const truth = listingLabels(saved).map((l) => JSON.stringify(l))
    for (const l of hostLabels(def, short)) expect(truth).toContain(JSON.stringify(l))
    // (today it withholds them all there, by name: whether an older label is still in the list is not known on this chart)
    expect(host.run.live.length > 0 || (host.run.withheldBy['objects:off-listing'] || []).length > 0).toBe(true)
  })
  it('⛔ CONTROL: a daily chart whose listing may still be on its way keeps the saved run, and nothing is built', async () => {
    expect(registryForChart(registry, OFF)).toBe(registry)
    await settle()
    expect(builds).toEqual([])
  })
  it('⛔ CONTROL: where the chart starts at the listing the run is drawn, plot and all', () => {
    const ctx = { ...OFF, bars: ALL, historyFromListing: true, listingOutOfReach: true }
    expect(registryForChart(registry, ctx)).toBe(registry)
    const out = computeHeadless(saved, ALL, ctx)
    const plot = out.outputs[0].values
    const lastJump = ALL.length - 1 - ((ALL.length - 1) % 37)
    expect(plot[ALL.length - 1]).toBe(ALL[lastJump].l)
  })
})
