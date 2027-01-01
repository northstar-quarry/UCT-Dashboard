// ⭐⭐⭐ (2026-12-31) THE MINUTES INSIDE EACH BAR (`bar.intrabars('5', src)`), on the chart. The server's twin reads the same table of cases
// (`tests/test_js_minute_intrabars.py`). ⚰️ An estimated footprint on a daily chart was answered
// "can't be built": a program could read the days inside a week, never the minutes inside a day.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, SCRIPT_INTRABARS_CHART } from './scriptColumns'
import { minuteIntrabarColumn, scriptMinuteCodes, scriptMinuteDepth, scriptMinuteWindows, scriptMinuteSupply, mergeWindows, minutesHeldNote } from './scriptIntrabars.js'
import { parseReadKey, scriptReadRefusal, SCRIPT_INTRABAR_MINUTES } from './jsLane/scriptReads.js'
import { checkTimeframe } from './dataRegistry.js'
import CROSS from '../builder/authoring/crossContext.json'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const root = path.resolve(process.cwd(), process.cwd().endsWith('app') ? '..' : '.')
const T = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/js_minute_intrabars.json'), 'utf8'))
const FOOTPRINT = JSON.parse(fs.readFileSync(path.join(root, 'api/data/js_capability_examples.json'), 'utf8')).programs.find((p) => p.id === 'capability-footprint').source
const PRELUDE = fs.readFileSync(path.join(root, 'app/src/components/chart/engine/jsLane/prelude.js'), 'utf8')
const doc = (source, timeframes = ['5'], keys = ['n', 'v']) => ({ id: 'u_min', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_min', rev: 1, source, timeframes }, outputs: keys.map((key) => ({ key, type: 'line' })) })
const COUNT = `indicator({ name: 'c', timeframes: ['5'], outputs: { n: { type: 'line' }, v: { type: 'line' } },
  compute(bar) { const v = bar.intrabars('5', 'volume', { extended: EXT }); return { n: v.length, v: v.length ? v.reduce((a, b) => a + b, 0) : null } } })`
const held = (rows = T.rows) => new Map([['5', { status: SOURCE_STATUS.AVAILABLE, bars: rows }]])
const run = (def, bars, tf, extra = {}) => computeFor(def, bars, {}, { tf, sym: 'XOM', symbol: { ticker: 'XOM', exchange: 'NYSE' },
  newestBarIsForming: false, exchangeOf: () => null, lowerTf: held(), ...extra })
async function settled(def, bars, tf, extra) {
  const key = def.outputs[0].key
  await vi.waitFor(() => { const c = run(def, bars, tf, extra) || {}; if (!c[key] && !columnErrors(c)[key]) throw new Error('not yet') }, { timeout: 20000 })
  return run(def, bars, tf, extra)
}
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('the minutes inside each bar', () => {
  it.each(T.cases.map((c) => [`${c.chart} ${c.code} ${c.field}${c.extended ? ' extended' : ''}`, c]))('⭐ %s: the table both sides hold', (_n, c) => {
    expect(minuteIntrabarColumn(T.charts[c.chart], T.rows, c.chart.replace('x', ''), c.code, c.field, c.extended)).toEqual(c.want)
  })

  it('a timeframe above the chart is none; no bars held reads [] on every bar, never null', () => {
    expect(minuteIntrabarColumn(T.charts['60'], T.rows, '30', '60', 'close')).toBe(null)
    expect(minuteIntrabarColumn(T.charts.D, [], 'D', '5', 'close')).toEqual(T.charts.D.map(() => []))
  })

  it('the read\'s key: minutes, the New York minute, and the extended hours, of the chart\'s own symbol', () => {
    expect(parseReadKey('|5|minute[]')).toEqual({ base: '|5|close', sym: '', tf: '5', field: 'minute', back: 0, intrabars: true })
    expect(parseReadKey('|5|high[x]').extended).toBe(true)
    for (const k of ['SPY|5|close[]', '|D|close[x]', '|D|minute[]', '|10|close[]', '|5|hl2[]', '|5|close[]|1']) expect(parseReadKey(k), k).toBe(null)
  })

  it('the codes are one list: the shared bounds, the declaration and the sandbox', () => {
    expect(SCRIPT_INTRABAR_MINUTES).toEqual(CROSS.scriptIntrabarMinutes)
    expect(PRELUDE).toContain(`var __INTRABAR_CODES = ${JSON.stringify(['D', ...CROSS.scriptIntrabarMinutes]).replace(/,/g, ', ')};`)
    expect(scriptReadRefusal(doc(COUNT, ['1']))).toBe(null)
    expect(scriptReadRefusal(doc(COUNT, ['3'])).guard).toBe('script:timeframe')
    expect(checkTimeframe('1').code).toBe(null)
  })

  it('⭐ a program on a daily chart counts its five-minute bars and adds up their volume, extended hours only when asked', async () => {
    for (const ext of [false, true]) {
      resetScriptColumns()
      const cols = await settled(doc(COUNT.replace('EXT', String(ext))), T.charts.D, 'D')
      expect(columnErrors(cols).n).toBeUndefined()
      const minutes = T.cases.find((c) => c.chart === 'D' && c.code === '5' && c.field === 'minute' && c.extended === ext).want
      expect(vals(cols.n)).toEqual(minutes.map((x) => x.length))
      expect(vals(cols.v)[0]).toBe(null)
      expect(vals(cols.v)[2]).toBe(minuteIntrabarColumn(T.charts.D, T.rows, 'D', '5', 'volume', ext)[2].reduce((a, b) => a + b, 0))
    }
  })

  it('new minutes are a new run, never the last one\'s answer', async () => {
    const def = doc(COUNT.replace('EXT', 'false'))
    const before = vals((await settled(def, T.charts.D, 'D')).v)
    // the 09:35 bar of 11-30 trades 1000 more shares
    const more = T.rows.map((r) => (r === T.rows[T.rows.length - 8] ? { ...r, v: r.v + 1000 } : r))
    more[more.length - 1] = { ...more[more.length - 1], c: more[more.length - 1].c + 1 }
    expect(scriptMinuteSupply(def, held(more), 'D').sig).not.toBe(scriptMinuteSupply(def, held(), 'D').sig)
    const after = vals((await settled(def, T.charts.D, 'D', { lowerTf: held(more) })).v)
    expect(after).toEqual(before.map((v, i) => (i === 3 ? v + 1000 : v)))
  })

  it('⛔ on a chart of shorter bars it is refused by name', async () => {
    const cols = await settled(doc(COUNT.replace('EXT', 'false')), T.charts['60'], '1')
    expect(columnErrors(cols).n.guard).toBe(SCRIPT_INTRABARS_CHART)
    expect(columnErrors(cols).n.message).toContain('longer timeframe')
  })

  it('⭐⭐ a setting that picks the minutes: only the picked ones are fetched and waited for', () => {
    const src = "indicator({ inputs: { inner: { type: 'choice', options: ['1', '5', '15'], default: '5' } }, timeframes: ['1', '5', '15'], compute(bar) { return { n: bar.intrabars(bar.input.inner, 'close').length } } })"
    const def = { ...doc(src, ['1', '5', '15']), inputs: [{ key: 'inner', type: 'enum', options: ['1', '5', '15'], default: '5' }] }
    expect(scriptMinuteCodes(def, 'D')).toEqual(['5'])
    expect(scriptMinuteCodes(def, 'D', { inner: '1' })).toEqual(['1'])
    expect(scriptMinuteWindows([{ defId: 'u_min', inputs: { inner: '15' } }], () => def, 'D', 100).map((w) => w.tf)).toEqual(['15'])
    expect(scriptMinuteSupply(def, held(), 'D').pending, 'the 1 and the 15 are never waited for').toBeUndefined()
    expect(scriptMinuteSupply(def, held(), 'D', { inner: '1' })).toEqual({ pending: true })
    // CONTROL: a call that does not name its minutes, or names a setting with no options, reads every one declared
    expect(scriptMinuteCodes({ ...def, compute: { ...def.compute, source: src.replace('bar.input.inner', 'pick(bar)') } }, 'D')).toEqual(['1', '5', '15'])
    expect(scriptMinuteCodes({ ...def, inputs: [] }, 'D')).toEqual(['1', '5', '15'])
    // ...and one written out beside the picked one is read too
    expect(scriptMinuteCodes({ ...def, compute: { ...def.compute, source: `${src} // bar.intrabars('15', 'open')` } }, 'D')).toEqual(['5', '15'])
  })

  it('the chart asks for bars only where a visible program reads them, as deep as its history, and waits while they load', () => {
    const def = doc(COUNT.replace('EXT', 'false'))
    const insts = [{ instanceId: 'a', defId: 'u_min', inputs: {} }]
    expect(scriptMinuteWindows(insts, () => def, 'D', 100)).toEqual([{ tf: '5', bars: 101 * 192 }])
    expect(scriptMinuteWindows([{ ...insts[0], hidden: true }], () => def, 'D', 100)).toEqual([])
    expect(scriptMinuteWindows(insts, () => def, '5', 100), 'the chart\'s own bars').toEqual([])
    const above = doc("indicator({ timeframes: ['5'], compute(bar) { return { n: bar.tf('5', 'close') } } })")
    expect(scriptMinuteCodes(above, 'D'), 'CONTROL: declared for bar.tf, so nothing is fetched').toEqual([])
    expect(scriptMinuteCodes({ compute: { kind: 'ast' } }, 'D')).toEqual([])
    expect(scriptMinuteDepth('1', 'D', 5000)).toBe(60000)
    expect(scriptMinuteDepth('5', '60', 100)).toBe(101 * 12)
    expect(mergeWindows([{ tf: '15', bars: 10 }, { tf: '5', bars: 9, symbol: 'SPY' }], [{ tf: '15', bars: 30 }, { tf: '5', bars: 7 }]))
      .toEqual([{ tf: '15', bars: 30 }, { tf: '5', bars: 9, symbol: 'SPY' }, { tf: '5', bars: 7 }])
    expect(scriptMinuteSupply(def, null, 'D')).toEqual({ pending: true })
    expect(scriptMinuteSupply(def, new Map([['5', { status: SOURCE_STATUS.LOADING, bars: [] }]]), 'D')).toEqual({ pending: true })
    expect(scriptMinuteSupply(def, new Map([['5', { status: SOURCE_STATUS.NO_DATA, bars: [] }]]), 'D').pending, 'not held: never a wait without end').toBeUndefined()
    expect(scriptMinuteSupply(above, null, 'D')).toBe(null)
  })

  it('says from which day the minutes are held, and nothing when every bar has them', () => {
    const col = minuteIntrabarColumn(T.charts.D, T.rows, 'D', '5', 'close')
    expect(minutesHeldNote(T.charts.D, col, '5', 'XOM').reason).toContain('held from 2026-11-25')
    expect(minutesHeldNote(T.charts.D.slice(1), col.slice(1), '5', 'XOM')).toBe(null)
    expect(minutesHeldNote(T.charts.D, T.charts.D.map(() => []), '5', 'XOM').reason).toContain('holds no 5-minute bars of XOM')
  })

  it('⭐ the footprint example: buying less selling by each inner bar\'s own close and open, blank where none are held', async () => {
    const def = doc(FOOTPRINT, ['5'], ['delta', 'poc'])
    const cols = await settled(def, T.charts.D, 'D')
    expect(columnErrors(cols).delta).toBeUndefined()
    const at = (f) => minuteIntrabarColumn(T.charts.D, T.rows, 'D', '5', f)
    const [o, c, v] = ['open', 'close', 'volume'].map(at)
    expect(vals(cols.delta)).toEqual(o.map((x, i) => (x.length ? x.reduce((s, y, j) => s + v[i][j] * Math.sign(c[i][j] - y), 0) : null)))
    const poc = vals(cols.poc)
    expect(poc.slice(0, -1).every((x) => x === null), 'the busiest price is the newest bars\' together: read on the last bar').toBe(true)
    expect(at('close')[4], 'the newest day holds no minutes yet').toEqual([])
    expect(poc[4], 'the days before it are still read').toBeGreaterThan(Math.min(...at('low').flat()))
    expect(poc[4]).toBeLessThan(Math.max(...at('high').flat()))
  })
})
