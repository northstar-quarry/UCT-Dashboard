// ⭐⭐ (2026-12-27) THE LOOK READS WHAT THE CHART READS. Held to the REAL sandbox and the REAL formula lane: a program
// that reads UCT data and another symbol is run beside the chart with the supplies the chart's engine says it computes
// it with (`chart.scriptRuns`), and each value it shows is the chart's own.
import { afterEach, describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { lookInside, readJsBar, chartRunOf, readNotesOf } from './jsInspection'
import { computeFor } from '../../engine/nativeRegistry'
import { storeTickerOf } from '../../engine/otherSymbols'
import { resetScriptColumns, warmScriptLane, scriptColumnsFor, missingReadSentence, noDataWhyOf, readLabel } from '../../engine/scriptColumns'
import { otherSymbolReport } from '../../engine/astColumns'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { STUDIO_PREVIEW_DEF_ID } from '../studio/chartPreview'
import { notDrawnNote, isNotDrawnNote } from '../studio/scriptCodeWords'
import '../../engine/jsLane/install.js'
import { forgetResolvedUses } from '../authoring/usedIndicators.js'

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

  // ⭐ (2026-12-28) the server's own reason for an empty series is what the member reads, wherever it is said
  const WHY = 'CBOE:VVIX holds no values yet: UCT is still gathering this series, so no bar is drawn.'
  const emptyWith = (why) => { const s2 = SECONDARY(); s2.set(storeTickerOf('CBOE:VVIX'), { status: 'no_data', bars: [], ...(why ? { why } : {}) }); return s2 }

  it('⭐ ...and says WHY in the server\'s own words when the server gave a reason', async () => {
    const look = await lookInside(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(emptyWith(WHY)) })]))
    expect(look.ok).toBe(true)
    expect(look.notes).toEqual([`${WHY.slice(0, -1)}. It reads empty here.`])
    expect(at(look, 12).spy.text).toBe(String(SPY[12].c))
  })

  it('⛔ CONTROL: with no reason from the server the note is the plain one, unchanged', async () => {
    const look = await lookInside(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(emptyWith(null)) })]))
    expect(look.notes).toEqual([`UCT holds no data for ${readLabel('CBOE:VVIX')} on this chart, so it reads empty.`])
    expect(readLabel('CBOE:VVIX')).toContain('CBOE:VVIX')
  })

  it('⭐ (2026-12-31) a series that arrived with no value on these dates says so: a blank pane explains nothing', async () => {
    const old = SECONDARY(); old.set(storeTickerOf('CBOE:VVIX'), { ...VVIX, bars: VVIX.bars.map((b, i) => ({ ...b, t: `2001-01-${String((i % 28) + 1).padStart(2, '0')}` })).slice(0, 28) })
    const look = await lookInside(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(old) })]))
    expect(look.notes.join(' ')).toMatch(/VVIX.* has no value on any bar here, so it reads empty\./)
    expect((await lookInside(PROGRAM, chartWith([runOf()]))).notes.join(' '), 'CONTROL: values on these bars').not.toContain('no value on any bar')
  })

  it('⭐ (2026-12-31) UCT\'s own data is named in words, never by its code; a symbol keeps the ticker the member knows', () => {
    expect(readLabel('EV-FMX-D0')).toBe('the current max pain strike')
    expect(readLabel('SPY')).toBe('SPY')
    expect(readLabel('NYSE:MCS')).toContain('NYSE:MCS')
  })

  it('the chart\'s own strip says the same reason, and the rest of the indicator still draws', async () => {
    const Q = await loadSandbox()
    const meta = runScript(Q, PROGRAM, { bars: BARS.slice(-1), data: {} }).meta
    const def = definitionFromScript({ source: PROGRAM, data: ['CBOE:VVIX'] }, meta, { id: 'u_fed00000001' })
    const ctx = ctxOf(emptyWith(WHY))
    expect(noDataWhyOf('CBOE:VVIX', ctx)).toBe(WHY.slice(0, -1))
    const cols = scriptColumnsFor(def, BARS, {}, ctx, computeFor)
    const said = (otherSymbolReport(cols).refused || []).map((r) => r.reason)
    expect(said).toEqual([missingReadSentence('CBOE:VVIX', WHY.slice(0, -1))])
    expect(said[0]).toBe(`${WHY.slice(0, -1)}. It is left blank; the rest of this indicator still draws`)
    expect(Array.from(cols.spy).some((v) => Number.isFinite(v))).toBe(true)
    // ⛔ CONTROL: no reason, the sentence it always was (a new run: the last one's answer is kept by its key)
    resetScriptColumns()
    const plain = scriptColumnsFor(def, BARS, {}, ctxOf(emptyWith(null)), computeFor)
    expect(otherSymbolReport(plain).refused[0].reason).toContain('has no data here, so it is left blank')
  })

  describe('readNotesOf: what the chart could not hand the program it draws', () => {
    it('nothing to say for a program the chart supplies in full', async () => {
      expect(await readNotesOf(PROGRAM, chartWith([runOf()]))).toEqual({ pending: false, notes: [] })
    })
    it('⭐ an empty read, with the server\'s reason', async () => {
      const got = await readNotesOf(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(emptyWith(WHY)) })]))
      expect(got).toEqual({ pending: false, notes: [`${WHY.slice(0, -1)}. It reads empty here.`] })
    })
    it('still on its way: pending, and no sentence yet (a read the chart has not fetched; no run on the chart)', async () => {
      const waiting = SECONDARY(); waiting.delete(storeTickerOf('CBOE:VVIX'))
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(waiting) })]))).toEqual({ pending: true, notes: [] })
      expect(await readNotesOf(PROGRAM, { bars: BARS, ctx: { sym: 'AAPL', tf: 'D' } })).toEqual({ pending: true, notes: [] })
    })
    it('⭐ (2026-12-31) minutes read inside each bar: from which day they are held, or that none are', async () => {
      const inner = "indicator({ timeframes: ['5'], outputs: { n: { type: 'line' } }, compute(bar) { return { n: bar.intrabars('5').length || null } } })"
      const T = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/js_minute_intrabars.json'), 'utf8'))
      const asked = (bars, rows) => readNotesOf(inner, chartWith([runOf({ bars, ctx: () => ({ ...ctxOf(SECONDARY()), lowerTf: new Map([['5', { status: 'available', bars: rows }]]) }) })]))
      expect((await asked(T.charts.D, T.rows)).notes[0]).toContain('held from 2026-11-25')
      expect((await asked(T.charts.D.slice(1), T.rows)).notes).toEqual([])
      expect((await asked(T.charts.D, [])).notes[0]).toContain('UCT holds no 5-minute bars of AAPL')
      const loading = await readNotesOf(inner, chartWith([runOf()]))
      expect(loading, 'still loading: asked again, nothing said yet').toEqual({ pending: true, notes: [] })
    })
    it('⭐ (2026-12-31) a read that FAILED is late, never "no data": asked for again, and named so', async () => {
      const failed = SECONDARY(); failed.set(storeTickerOf('SPY'), { status: 'error', bars: [], retryAt: 1 })
      const got = await readNotesOf(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(failed) })]))
      expect(got.pending).toBe(true)
      expect(got.notes).toEqual(['`SPY` has not arrived yet and is being asked for again. It reads empty here.'])
      expect(got.notes.join(' ')).not.toContain('holds no data')
      const none = SECONDARY(); none.set(storeTickerOf('SPY'), { status: 'no_data', bars: [] })
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ ctx: () => ctxOf(none) })])), 'CONTROL: truly none is a final answer')
        .toEqual({ pending: false, notes: ['UCT holds no data for SPY on this chart, so it reads empty.'] })
    })
    // ⭐ (2026-12-29) the chart's own last word on this very text (`run.said`, `binder.scriptRuns`)
    const STOP = { guard: 'interpret:timeframe', sentence: 'not drawn: it reads the 60-minute timeframe, and this chart\'s bars are a day or longer' }
    it('⭐ a program the chart ran and did not draw: its stop is the one note, and it is marked not drawn', async () => {
      const got = await readNotesOf(PROGRAM, chartWith([runOf({ said: { source: PROGRAM, pending: false, stop: STOP } })]))
      expect(got).toEqual({ pending: false, notDrawn: true, notes: [notDrawnNote(STOP.sentence)] })
      expect(got.notes[0]).toBe('It is not drawn: it reads the 60-minute timeframe, and this chart\'s bars are a day or longer.')
      expect(isNotDrawnNote(got.notes[0])).toBe(true)
    })
    it('while that run is still in the worker the answer is pending', async () => {
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ said: { source: PROGRAM, pending: true, stop: null } })]))).toEqual({ pending: true, notes: [] })
    })
    it('⛔ CONTROLS: a stop said of OTHER text is not this program\'s; a run that drew, and a chart that says nothing, are as before', async () => {
      const quiet = { pending: false, notes: [] }
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ said: { source: `${PROGRAM}\n// edited`, pending: false, stop: STOP } })]))).toEqual(quiet)
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ said: { source: `${PROGRAM}\n// edited`, pending: true, stop: null } })]))).toEqual(quiet)
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ said: { source: PROGRAM, pending: false, stop: null } })]))).toEqual(quiet)
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ said: null })]))).toEqual(quiet)
      expect(await readNotesOf(PROGRAM, chartWith([runOf({ said: { source: PROGRAM, pending: false, stop: { guard: 'x', sentence: '' } } })]))).toEqual(quiet)
    })
    it('never throws: a program that does not declare cleanly has nothing to say here', async () => {
      expect(await readNotesOf('not a program', chartWith([runOf()]))).toEqual({ pending: false, notes: [] })
    })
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


// (2026-12-29) a program that uses a saved indicator: the look hands it the same copy the check resolved
describe('a look at a program that uses a saved indicator', () => {
  const TREE = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 3 }] }
  const USING = `indicator({
  name: 'Uses one', pane: 'own', uses: { avg: 'Slow average' },
  outputs: { avg: { type: 'line' } },
  compute(bar) { return { avg: bar.use('avg') } },
})`
  const answer = (body) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => body })))
  const sma3 = (i) => (BARS[i].c + BARS[i - 1].c + BARS[i - 2].c) / 3
  afterEach(() => { vi.unstubAllGlobals(); forgetResolvedUses() })

  it('⭐ reads the saved indicator\'s own numbers, computed by the chart\'s formula lane', async () => {
    answer({ uses: [{ alias: 'avg', def_id: 'u_0123456789ab', version: 2, output: 'value', name: 'Slow average', tree_hash: 'sha256:x', tree: TREE }], refused: [] })
    const look = await lookInside(USING, chartWith([runOf()]))
    expect(look.ok).toBe(true)
    expect(look.fed).toBe(true)
    expect(Number(at(look, 12).avg.text)).toBeCloseTo(sma3(12), 9)
    expect(Number(at(look, BARS.length - 1).avg.text)).toBeCloseTo(sma3(BARS.length - 1), 9)
  })

  it('⛔ CONTROL: when the name cannot be used the look reads it empty (the check has said why)', async () => {
    answer({ uses: [], refused: [{ alias: 'avg', name: 'Slow average', sentence: 'you have no saved indicator named \'Slow average\'' }] })
    const look = await lookInside(USING, chartWith([runOf()]))
    expect(look.ok).toBe(true)
    expect(at(look, 12).avg.text).not.toMatch(/\d/)
  })

  // (2026-12-29) a saved PROGRAM it uses is run on the page for the look, at the settings its copy holds
  const BASE = `indicator({ name: 'Scaled close', inputs: { k: { type: 'int', default: 3 } }, outputs: { scaled: {} },
  compute(bar) { return { scaled: bar.close * bar.input.k } } })`
  const OVER = `indicator({
  name: 'Uses a program', pane: 'own', uses: { base: 'Scaled close' },
  outputs: { got: { type: 'line' } },
  compute(bar) { return { got: bar.use('base') } },
})`
  const copy = (over = {}) => ({ alias: 'base', def_id: 'u_0123456789b0', version: 1, output: 'scaled', name: 'Scaled close',
    tree_hash: 'js1:copy', source: BASE, settings: { k: 4 }, ...over })

  it('⭐ a saved program it uses is run here, on the look\'s bars, and never waited for', async () => {
    answer({ uses: [copy()], refused: [] })
    const asked = []
    // the chart's own answer for a copy it has not run yet is "still running" ({}): the look must not stand on it
    const registry = { computeFor: (d, b, i, c) => { asked.push(d.id); return String(d.id).startsWith('__script-use:') ? {} : computeFor(d, b, i, c) } }
    const look = await lookInside(OVER, chartWith([runOf({ registry })]))
    expect(look.ok).toBe(true)
    expect(look.fed).toBe(true)
    expect(look.notes).toEqual([])
    expect(Number(at(look, 12).got.text)).toBeCloseTo(BARS[12].c * 4, 9)
    expect(asked.filter((id) => String(id).startsWith('__script-use:'))).toEqual([])
  })

  it('a used program that stops is said by its name, and reads empty', async () => {
    answer({ uses: [copy({ source: 'indicator({ outputs: { scaled: {} }, compute(bar) { return { scaled: nope } } })', settings: {} })], refused: [] })
    const look = await lookInside(OVER, chartWith([runOf()]))
    expect(look.ok).toBe(true)
    expect(look.notes.join(' ')).toMatch(/one of its reads, so it reads empty here: This indicator uses Scaled close: .*nope/)
    expect(at(look, 12).got.text).not.toMatch(/\d/)
    // and one whose output is gone
    forgetResolvedUses()
    answer({ uses: [copy({ output: 'left' })], refused: [] })
    const gone = await lookInside(OVER, chartWith([runOf()]))
    expect(gone.notes.join(' ')).toMatch(/This indicator uses Scaled close: it no longer returns an output named left/)
  })

  // (2026-12-29) a used program that reads another symbol reads it from the chart's own supply, also for a look
  const READER = `indicator({ name: 'Versus SPY', symbols: ['SPY'], outputs: { ratio: {} },
  compute(bar) { const s = bar.symbol('SPY', 'close'); return { ratio: s === null ? null : bar.close / s } } })`
  const reading = () => copy({ alias: 'base', name: 'Versus SPY', output: 'ratio', source: READER, settings: {}, reads: { symbols: ['SPY'] }, tree_hash: 'js1:reader' })

  it('⭐ a used program that reads another symbol is handed the chart\'s bars of it', async () => {
    answer({ uses: [reading()], refused: [] })
    const look = await lookInside(OVER, chartWith([runOf()]))
    expect(look.ok).toBe(true)
    expect(look.notes).toEqual([])
    expect(Number(at(look, 12).got.text)).toBeCloseTo(BARS[12].c / SPY[12].c, 3)       // (the look shows four figures)
  })

  it('while that symbol is still loading the look says a read is not loaded yet, and reads it empty', async () => {
    answer({ uses: [reading()], refused: [] })
    const loading = () => new Map([[storeTickerOf('CBOE:VVIX'), { status: 'available', ...VVIX }], ['SPY', { status: 'loading' }]])
    const look = await lookInside(OVER, chartWith([runOf({ ctx: () => ctxOf(loading()) })]))
    expect(look.ok).toBe(true)
    expect(look.notes.join(' ')).toMatch(/A read this program uses is not loaded on the chart yet/)
    expect(at(look, 12).got.text).not.toMatch(/\d/)
  })

  // (2026-12-29) a used program that itself uses saved indicators: every layer is run here for the look
  const MID = `indicator({ name: 'Above both', uses: { avg: 'Slow average', base: 'Scaled close' }, outputs: { gap: {} },
  compute(bar) { const a = bar.use('avg'); const s = bar.use('base'); return { gap: a === null || s === null ? null : s - a } } })`
  const PINNED = { alias: 'avg', def_id: 'u_0123456789ab', version: 2, output: 'value', name: 'Slow average', tree_hash: 'sha256:x', tree: TREE }

  it('⭐ the copies inside a used program are computed too, a program inside a program included, and no layer is waited for', async () => {
    answer({ uses: [copy({ name: 'Above both', output: 'gap', source: MID, settings: {}, tree_hash: 'js1:mid', uses: [PINNED, copy()] })], refused: [] })
    const asked = []
    // the chart's own answer for a program copy it has not run yet is "still running" ({}), at ANY layer
    const registry = { computeFor: (d, b, i, c) => { asked.push(d.id); return d.compute.kind === 'script' && String(d.id).startsWith('__script-use:') ? {} : computeFor(d, b, i, c) } }
    const look = await lookInside(OVER, chartWith([runOf({ registry })]))
    expect(look.ok).toBe(true)
    expect(look.notes).toEqual([])
    expect(Number(at(look, 12).got.text)).toBeCloseTo(BARS[12].c * 4 - sma3(12), 2)
    // the formula inside went to the chart's formula lane; no program copy, at either layer, went to the worker
    expect(asked.some((id) => String(id).endsWith(':avg'))).toBe(true)
    expect(asked.filter((id) => /:(base|gap|scaled)$/.test(String(id)))).toEqual([])
  })
})
