// ⭐⭐ (2026-12-27) THE LOOK READS WHAT THE CHART READS. Held to the REAL sandbox and the REAL formula lane: a program
// that reads UCT data and another symbol is run beside the chart with the supplies the chart's engine says it computes
// it with (`chart.scriptRuns`), and each value it shows is the chart's own.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { lookInside, readJsBar, chartRunOf } from './jsInspection'
import { computeFor } from '../../engine/nativeRegistry'
import { storeTickerOf } from '../../engine/otherSymbols'
import { resetScriptColumns, warmScriptLane, scriptColumnsFor } from '../../engine/scriptColumns'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { STUDIO_PREVIEW_DEF_ID } from '../studio/chartPreview'
import '../../engine/jsLane/install.js'

const UNIT8 = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/ast/unit8_server_families_parity.json'), 'utf8'))
const BARS = UNIT8.chart
const VVIX = UNIT8.cases.find((c) => c.id.startsWith('mi_volatility: CBOE:VVIX')).bars['CBOE:VVIX']
const SPY = BARS.map((b, i) => ({ t: b.t, o: 600 + i, h: 601 + i, l: 599 + i, c: 600.5 + i, v: 5000 }))

const PROGRAM = `indicator({
  name: 'Fed', pane: 'own', data: ['CBOE:VVIX'], symbols: ['SPY'],
  inputs: { scale: { type: 'number', default: 1 } },
  outputs: { vvix: { type: 'line' }, spy: { type: 'line' } },
  compute(bar) {
    const v = bar.data('CBOE:VVIX')
    bar.set('twice', v === null ? null : v * 2)
    return { vvix: v === null ? null : v * bar.input.scale, spy: bar.symbol('SPY', 'close') }
  },
})`

const ctxOf = (secondary) => ({ sym: 'AAPL', tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
  historyFromListing: false, exchangeOf: () => null, secondary, hostPane: 'x' })
const SECONDARY = () => new Map([[storeTickerOf('CBOE:VVIX'), { status: 'available', ...VVIX }], ['SPY', { status: 'available', bars: SPY }]])
const runOf = (extra = {}) => ({ instanceId: `${STUDIO_PREVIEW_DEF_ID}:edit`, defId: 'u_fed00000001', registry: { computeFor },
  bars: BARS, inputs: {}, ctx: () => ctxOf(SECONDARY()), ...extra })
const chartWith = (runs) => ({ bars: BARS, ctx: { sym: 'AAPL', tf: 'D' }, scriptRuns: () => runs })
const at = (look, i) => Object.fromEntries(readJsBar(look, i, { dateOf: (k) => BARS[k].t }).values.map((v) => [v.key || v.name, v]))

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('a look fed by the chart', () => {
  it('⭐ THE CASE: UCT data, another symbol and a series built from them read the chart\'s own values', async () => {
    const look = await lookInside(PROGRAM, chartWith([runOf()]))
    expect(look.ok).toBe(true)
    expect(look.fed).toBe(true)
    expect(look.notes).toEqual([])
    const i = 12
    const vvix = VVIX.bars.find((r) => r.t === BARS[i].t).c
    const row = at(look, i)
    expect(row.vvix.text).toBe(String(vvix))
    expect(row.twice.text).toBe(String(vvix * 2))
    expect(row.spy.text).toBe(String(SPY[i].c))
  })

  it('and they ARE the chart\'s: the same program through the chart\'s own run, column for column', async () => {
    const Q = await loadSandbox()
    const meta = runScript(Q, PROGRAM, { bars: BARS.slice(-1), data: {} }).meta
    const def = definitionFromScript({ source: PROGRAM, data: ['CBOE:VVIX'] }, meta, { id: 'u_fed00000001' })
    const cols = scriptColumnsFor(def, BARS, {}, ctxOf(SECONDARY()), computeFor)
    const look = await lookInside(PROGRAM, chartWith([runOf()]))
    for (const key of ['vvix', 'spy']) {
      expect(Array.from(look.columns[key]).map((v) => (Number.isFinite(v) ? v : null)), key)
        .toEqual(Array.from(cols[key]).map((v) => (Number.isFinite(v) ? v : null)))
    }
    expect(Array.from(cols.vvix).some((v) => Number.isFinite(v))).toBe(true)
  })

  it('the instance\'s own settings are the run\'s, as on the chart', async () => {
    const look = await lookInside(PROGRAM, chartWith([runOf({ inputs: { scale: 3, notMine: 9 } })]))
    const vvix = VVIX.bars.find((r) => r.t === BARS[12].t).c
    expect(at(look, 12).vvix.text).toBe(String(vvix * 3))
  })

  it('⛔ CONTROL: with no run on the chart the same program reads empty, and the look says why', async () => {
    const look = await lookInside(PROGRAM, { bars: BARS, ctx: { sym: 'AAPL', tf: 'D' } })
    expect(look.ok).toBe(true)
    expect(look.fed).toBe(false)
    expect(at(look, 12).vvix.text).toBe('')
    expect(look.notes.join(' ')).toContain('chart’s own bars only')
  })

  it('a read the typed program adds, which the chart has not fetched, is named as not loaded yet', async () => {
    const more = PROGRAM.replace("symbols: ['SPY']", "symbols: ['SPY', 'QQQ']").replace("bar.symbol('SPY', 'close')", "bar.symbol('QQQ', 'close')")
    const look = await lookInside(more, chartWith([runOf()]))
    expect(look.ok).toBe(true)
    expect(look.notes.join(' ')).toContain('press Apply')
    expect(at(look, 12).spy.text).toBe('')
  })

  it('a UCT series the chart holds no rows for reads empty and is named, never the whole look\'s stop', async () => {
    const secondary = SECONDARY()
    secondary.set(storeTickerOf('CBOE:VVIX'), { status: 'no_data' })
    const look = await lookInside(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(secondary) })]))
    expect(look.ok).toBe(true)
    expect(at(look, 12).spy.text).toBe(String(SPY[12].c))
    expect(at(look, 12).vvix.text).toBe('')
    expect(look.notes.join(' ')).toContain('CBOE:VVIX')
  })

  it('picks the studio\'s preview, else the saved indicator being edited, else nothing', () => {
    const preview = runOf()
    const saved = runOf({ instanceId: 'inst:1', defId: 'u_saved0000001' })
    const other = runOf({ instanceId: 'inst:2', defId: 'u_other0000001' })
    expect(chartRunOf(chartWith([other, saved, preview]), 'u_saved0000001')).toBe(preview)
    expect(chartRunOf(chartWith([other, saved]), 'u_saved0000001')).toBe(saved)
    expect(chartRunOf(chartWith([other]), 'u_saved0000001')).toBe(null)
    expect(chartRunOf(chartWith([{ ...preview, ctx: null }]), null)).toBe(null)
    expect(chartRunOf({ bars: BARS, scriptRuns: () => { throw new Error('gone') } }, null)).toBe(null)
  })

  it('a program that does not run is still the run\'s own error, with the chart\'s supplies or without', async () => {
    const look = await lookInside('indicator({ outputs: { a: {} }, compute(bar) { return { a: nope } } })', chartWith([runOf()]))
    expect(look.ok).toBe(false)
    expect(look.error.message).toContain('nope')
  })
})
