// ⭐ (2026-12-21) AN UNTITLED LINE IS NAMED FOR WHAT IT DRAWS, NEVER FOR THE INDICATOR.
//   · JavaScript lane: a backtest draws its trend average on the price chart and its equity in a pane of its own. The
//     price chart's row read "<the backtest's name> 101.20", one unnamed number under the strategy's name. A value alone
//     on its row now says which line it is when the indicator draws other named lines elsewhere.
//   · Pine lane: every untitled plot of a script was "Plot" on the settings form, so two averages offered two rows of
//     the same name. Each is named from its own tree.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import IndicatorChip from './IndicatorChip'
import LegendRow from './LegendRow'
import { leadName, legendRows, rowNamesItsValues } from './legendRows'
import { engineChips, chipValueText } from '../engine/readout'
import { loadSandbox, runScript } from '../engine/jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { withScriptReadings } from '../engine/jsLane/scriptReadings.js'
import { partDefinitionsOf, partInstanceId } from '../engine/paneParts'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition.js'
import { plotTitlesOf as titlesOf, plotOwnTitlesOf } from '../engine/pinePresentation.js'
import { drawnNameOfPlot, DRAWN_NAME_MAX } from '../builder/authoring/drawnPlotName.js'

/** The settings form's titles: as every surface that draws them asks (the namer handed in). */
const plotTitlesOf = (def) => titlesOf(def, drawnNameOfPlot)
import '../engine/jsLane/install.js'

afterEach(() => cleanup())

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102, l: 98, c: 100 + (i % 7), v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })

/** A script installed as the registry installs it, and the chips of each of its panes with the pointer off the chart. */
function paneChips(src, id, values) {
  const def = withScriptReadings(definitionFromScript({ source: src }, runScript(Q, src, { bars: BARS }).meta, { id }))
  const parts = partDefinitionsOf(def)
  const defs = new Map([[def.id, def], ...parts.map((p) => [p.id, p])])
  const panes = parts.length ? parts : [def]
  const bindings = panes.flatMap((d) => d.plots.filter((p) => values[p.key] !== undefined).map((p) => ({
    defId: d.id, plotKey: p.key, series: {}, lastValue: values[p.key],
    instanceId: d === def ? 'i1' : partInstanceId('i1', d.partOf.part) })))
  const instances = panes.map((d) => ({ instanceId: d === def ? 'i1' : partInstanceId('i1', d.partOf.part), defId: d.id, inputs: {} }))
  return engineChips(bindings, null, (k) => defs.get(k) || null, instances)
}
const rowText = (chips) => {
  const [row] = legendRows(chips)
  const { container } = render(<IndicatorChip chip={row.chip} more={row.more} onMenu={() => {}} />)
  const out = { text: container.textContent, names: [...container.querySelectorAll('[data-value-name]')].map((n) => n.textContent) }
  cleanup()
  return out
}

const BACKTEST = `indicator({ name: 'Pullback backtest', pane: 'price', outputs: {
    ema: { type: 'line', label: 'Trend EMA', color: '#7e57c2', pane: 'price' },
    buy: { type: 'marker', label: 'Entry', position: 'below', shape: 'arrowUp', color: '#2962ff', pane: 'price' },
    eq: { type: 'line', label: 'Equity', color: '#00bcd4', pane: 'own' },
    base: { type: 'hline', price: 100, color: '#787b86', pane: 'own' } },
  compute(bar) { return { ema: bar.ta.ema('close', 5), buy: bar.index % 9 === 0, eq: 100 + bar.index } } })`

/** The same chips on the row an indicator prints in a PANE OF ITS OWN, given what `StockChart`'s pane legend gives it. */
const paneRow = (chips, more = {}) => {
  const [row] = legendRows(chips)
  const { container } = render(<LegendRow vertical rowId="i1" label={row.chip.label} value={chipValueText(row.chip)} color={row.chip.color}
    valueName={leadName(row.chip.plotName, row.chip.label)} valueNameAlone={row.chip.plotNameAlone === true}
    moreValues={row.more.map((m) => ({ key: m.plotKey, text: chipValueText(m), color: m.color, name: m.plotName }))} {...more} />)
  const out = { names: [...container.querySelectorAll('[data-value-name]')].map((n) => n.textContent),
    values: [...container.querySelectorAll('[data-more-value]')].map((n) => n.textContent), text: container.textContent }
  cleanup()
  return out
}

describe('⭐ an indicator in a pane of its own names its values too (dev asks N452, X062)', () => {
  const MACD = `indicator({ name: 'SMA MACD', pane: 'own', outputs: {
    h: { type: 'histogram', label: 'Histogram', color: '#ef5350' }, m: { type: 'line', label: 'MACD', color: '#2962ff' }, s: { type: 'line', label: 'Signal', color: '#ff9800' } },
  compute(bar) { return { h: -1.85, m: -0.23, s: 1.62 } } })`
  it('three values, each after its own name, and the value elements still hold numbers only', () => {
    const r = paneRow(paneChips(MACD, 'u_names00101', { h: -1.85, m: -0.23, s: 1.62 }))
    expect(r.names).toEqual(['Histogram', 'MACD', 'Signal'])
    expect(r.values).toEqual(['-0.23', '1.62'])
    expect(r.text).toBe('SMA MACDHistogram-1.85MACD-0.23Signal1.62')
  })
  it('the same names as the price chart\'s row, from the one rule', () => {
    const chips = paneChips(MACD, 'u_names00102', { h: -1.85, m: -0.23, s: 1.62 })
    expect(paneRow(chips).names).toEqual(rowText(chips).names)
  })
  it('⛔ CONTROL: one line under its indicator\'s name, two outputs of one name, and a horizontal strip stay unnamed', () => {
    const one = `indicator({ name: 'Position', pane: 'own', outputs: { p: { type: 'line', label: '%R', color: '#7e57c2' } }, compute(bar) { return { p: 40 } } })`
    expect(paneRow(paneChips(one, 'u_names00103', { p: 40 })).names).toEqual([])
    const chips = paneChips(MACD, 'u_names00104', { h: -1.85, m: -0.23, s: 1.62 })
    expect(paneRow(chips.map((c) => ({ ...c, plotName: 'Line' }))).names).toEqual([])
    expect(paneRow(chips, { vertical: false }).names).toEqual([])
  })
})

describe('the JavaScript lane: one value alone on a legend row', () => {
  it('⭐ THE CASE: the trend average on the price chart is named, beside the indicator\'s name', () => {
    const chips = paneChips(BACKTEST, 'u_names00001', { ema: 101.2, eq: 139 })
    const ema = chips.filter((c) => c.plotKey === 'ema')
    expect(ema).toHaveLength(1)
    expect(ema[0]).toMatchObject({ label: 'Pullback backtest', plotName: 'Trend EMA', plotNameAlone: true })
    const shown = rowText(ema)
    expect(shown.names).toEqual(['Trend EMA'])
    expect(shown.text).toBe('Pullback backtest Trend EMA 101.20')
  })
  it('the other pane keeps the name of its own line (2026-12-17): "Equity", once', () => {
    const chips = paneChips(BACKTEST, 'u_names00002', { ema: 101.2, eq: 139 })
    const eq = chips.filter((c) => c.plotKey === 'eq')
    expect(eq[0].label).toBe('Equity')
    expect(eq[0].plotNameAlone).toBeUndefined()
    expect(rowText(eq)).toEqual({ text: 'Equity 139', names: [] })
  })
  it('⛔ CONTROL: an indicator of ONE line (and a marker) prints its name and the number, as before', () => {
    const src = `indicator({ name: 'Range position', pane: 'own', outputs: {
    pos: { type: 'line', label: '%R', color: '#7e57c2' },
    up: { type: 'marker', label: 'Crossed up', position: 'below', shape: 'triangleUp', color: '#26a69a', pane: 'price' } },
  compute(bar) { return { pos: 40.76, up: false } } })`
    const chips = paneChips(src, 'u_names00003', { pos: 40.76 }).filter((c) => c.plotKey === 'pos')
    expect(chips[0].plotNameAlone).toBeUndefined()
    expect(rowText(chips)).toEqual({ text: 'Range position 40.76', names: [] })
  })
  it('⭐ two named lines in ONE pane: both named when both have a value, and the one left when its sibling has none', () => {
    const src = `indicator({ name: 'Bands', pane: 'price', outputs: {
    up: { type: 'line', label: 'Upper band', color: '#7e57c2' }, lo: { type: 'line', label: 'Lower band', color: '#00bcd4' } },
  compute(bar) { return { up: bar.high, lo: bar.low } } })`
    expect(rowText(paneChips(src, 'u_names00004', { up: 102, lo: 98 })).text).toBe('Bands Upper band 102.00 Lower band 98.00')
    expect(rowText(paneChips(src, 'u_names00005', { lo: 98 }))).toEqual({ text: 'Bands Lower band 98.00', names: ['Lower band'] })
  })
  // (2026-12-22) which lines an indicator "draws" is asked of the binder's one answer (`knobBind.js::plotHiddenAt`, e97
  // U6): a line the instance's display setting hides at this moment is not drawn, though its `hidden` is not true.
  describe('a line a display setting hides is not one of the "several named lines"', () => {
    /** The backtest, its equity line shown only while the `show` setting is on; the chips of an instance at `inputs`. */
    const chipsAt = (id, inputs) => {
      const def = withScriptReadings(definitionFromScript({ source: BACKTEST }, runScript(Q, BACKTEST, { bars: BARS }).meta, { id }))
      def.inputs = [...(def.inputs || []), { key: 'show', type: 'int', default: 1 }]
      const eq = def.plots.find((p) => p.key === 'eq')
      eq.hiddenWhen = { type: 'op', name: '!', args: [{ type: 'series', name: 'show' }] }
      expect(eq.hidden).not.toBe(true)
      const parts = partDefinitionsOf(def)
      expect(parts.length).toBeGreaterThan(1)
      const defs = new Map([[def.id, def], ...parts.map((p) => [p.id, p])])
      const price = parts.find((d) => d.plots.some((p) => p.key === 'ema'))
      const iid = partInstanceId('i1', price.partOf.part)
      return engineChips([{ defId: price.id, plotKey: 'ema', series: {}, lastValue: 101.2, instanceId: iid }], null,
        (k) => defs.get(k) || null, parts.map((d) => ({ instanceId: partInstanceId('i1', d.partOf.part), defId: d.id, inputs })))
    }
    it('⭐ hidden by its setting: the one line left is the indicator\'s only line, so its row reads as a one-line indicator', () => {
      const [ema] = chipsAt('u_names00010', { show: 0 })
      expect(ema.plotName).toBe('Trend EMA')
      expect(ema.plotNameAlone).toBeUndefined()
      expect(rowText([ema])).toEqual({ text: 'Pullback backtest 101.20', names: [] })
    })
    it('⛔ CONTROL: the same definition with the setting on (and at its default) draws both, and the line is named', () => {
      for (const inputs of [{ show: 1 }, {}]) {
        const [ema] = chipsAt('u_names00011', inputs)
        expect(ema.plotNameAlone, JSON.stringify(inputs)).toBe(true)
        expect(rowText([ema]).text).toBe('Pullback backtest Trend EMA 101.20')
      }
    })
  })
  it('⛔ CONTROL: a chip that carries a name but not the flag prints no name alone (any other lane\'s chip)', () => {
    const chip = { defId: 'u_x', instanceId: 'x', plotKey: 'a', label: 'Keltner', color: '#fff', decimals: 2, value: 433.92, hidden: false, text: 'Keltner 433.92', plotName: 'Upper band' }
    expect(rowText([chip])).toEqual({ text: 'Keltner 433.92', names: [] })
    expect(rowText([{ ...chip, plotNameAlone: true }])).toEqual({ text: 'Keltner Upper band 433.92', names: ['Upper band'] })
  })
})

const pine = (body, name = 'Trend pair') => {
  const r = memberPaneDefinition({ source: `//@version=5\nindicator("${name}", overlay=true)\n${body}\n`, id: 'u_pnames001', name })
  expect(r.ok, r.reason).toBe(true)
  return r.definition
}

describe('the Pine lane: an untitled plot is named from what it draws', () => {
  it('⭐ THE CASE: two untitled averages are "EMA 50" and "SMA 200", never two rows named "Plot"', () => {
    const def = pine('plot(ta.ema(close, 20), "Fast")\nplot(ta.ema(close, 50))\nplot(ta.sma(close, 200), color=color.red)')
    expect([...plotTitlesOf(def)]).toEqual([['value', 'Fast'], ['out2', 'EMA 50'], ['out3', 'SMA 200']])
  })
  it('⛔ CONTROL: a title the script wrote is kept, whatever the plot draws', () => {
    const def = pine('plot(ta.ema(close, 20), "Fast")\nplot(ta.ema(close, 50), "Slow")')
    expect([...plotTitlesOf(def)]).toEqual([['value', 'Fast'], ['out2', 'Slow']])
  })
  it('⛔ CONTROL: a formula too long to be a name stays "Plot"', () => {
    const def = pine('plot(ta.ema(close, 20), "Fast")\nplot(close > open ? high : low)')
    const long = def.plots.find((p) => p.key === 'out2')
    expect(drawnNameOfPlot(long, def)).toBeNull()
    expect(plotTitlesOf(def).get('out2')).toBe('Plot')
    expect(DRAWN_NAME_MAX).toBe(28)
  })
  it('⛔ CONTROL: a document that holds no tree for the plot stays "Plot"; a headless title stays null', () => {
    const def = pine('plot(ta.ema(close, 20), "Fast")\nplot(ta.ema(close, 50))')
    const bare = { ...def, compute: { ...def.compute, trees: undefined, ast: undefined } }
    expect(plotTitlesOf(bare).get('out2')).toBe('Plot')
    expect(plotOwnTitlesOf(def).get('out2')).toBeNull()      // (an untitled plot's OWN title is still none)
    expect(drawnNameOfPlot(null, def)).toBeNull()
    expect(drawnNameOfPlot({ key: 'out2' }, null)).toBeNull()
  })
  it('⛔ CONTROL: with no namer handed in (the runtime service, a headless run) an untitled plot is "Plot"', () => {
    const def = pine('plot(ta.ema(close, 20), "Fast")\nplot(ta.ema(close, 50))')
    expect(titlesOf({ ...def }).get('out2')).toBe('Plot')
    expect(titlesOf({ ...def }, drawnNameOfPlot).get('out2')).toBe('EMA 50')
    expect(titlesOf({ ...def }, () => { throw new Error('a namer that throws') }).get('out2')).toBe('Plot')
  })
})

// ⭐⭐ (2027-01-01, a fresh blind set: "Swing Score 6.97 0.66 0.66 0.66 7") ONE OUTPUT CALLED WHAT ITS INDICATOR IS CALLED
// left every value on the row bare, because that one chip carried no name of its own.
const SCORE = (legend) => `indicator({ name: 'Swing Score', pane: 'own', outputs: {
    a: { type: 'histogram', label: 'Tightness', color: '#facc15', decimals: 1${legend} },
    b: { type: 'histogram', label: 'Range position', color: '#2962ff', decimals: 1${legend} },
    ${legend ? `ra: { type: 'value', label: 'Tightness', color: '#facc15', legend: true, decimals: 1 },
    rb: { type: 'value', label: 'Range position', color: '#2962ff', legend: true, decimals: 1 },` : ''}
    tot: { type: 'line', label: 'Swing Score', color: '#e5e7eb', decimals: 1 } },
  compute(bar) { return { a: 31, b: 21, ra: 10, rb: 21, tot: 31 } } })`

describe('⭐ an output named like its indicator', () => {
  const MACD = `indicator({ name: 'MACD histogram', pane: 'own', outputs: {
      hist: { type: 'histogram', label: 'MACD histogram', color: '#26a69a', decimals: 2 },
      signal: { type: 'line', label: 'Signal', color: '#9ca3af', decimals: 2 } },
    compute(bar) { return { hist: 1, signal: 2 } } })`

  it('as the leading value it wears the row name, and the others keep theirs, on both rows', () => {
    const chips = paneChips(MACD, 'u_macd', { hist: -1.62, signal: 1.35 })
    expect(rowText(chips).names).toEqual(['Signal'])
    expect(rowText(chips).text).toContain('MACD histogram -1.62 Signal 1.35')
    expect(paneRow(chips).names).toEqual(['Signal'])
  })

  it('further along the row it prints its name, so no number stands unnamed', () => {
    const chips = paneChips(SCORE(''), 'u_score', { a: 31, b: 21, tot: 31 })
    expect(paneRow(chips).names).toEqual(['Tightness', 'Range position', 'Swing Score'])
  })

  it('⭐ a stacked column keeps its running top out of the legend: each part reads its own amount', () => {
    const chips = paneChips(SCORE(', legend: false, axisLabel: false'), 'u_score2', { a: 31, b: 21, ra: 10, rb: 21, tot: 31 })
    expect(chips.map((c) => [c.label, c.value])).toEqual([['Tightness', 10], ['Range position', 21], ['Swing Score', 31]])
  })

  it('CONTROL a value with no name that does not lead still leaves the whole row bare, as before', () => {
    expect(rowNamesItsValues(['Upper', ''])).toBe(false)
    expect(rowNamesItsValues([''])).toBe(false)
    expect(rowNamesItsValues(['', 'Upper', 'Upper'])).toBe(false)
    expect(rowNamesItsValues(['', 'Signal'])).toBe(true)
  })
})
