// ⭐⭐ (2026-12-27) A LOOK INSIDE A JAVASCRIPT RUN, held to the REAL sandbox: what `bar.log` keeps, what `bar.set`
// names, what each output holds on one bar, and what a stopped run still hands over.
import { describe, it, expect } from 'vitest'
import { lookInside, readJsBar, logList, unsuppliedOf } from './jsInspection'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'

const BARS = Array.from({ length: 60 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 5 + i))
  return { t: d.toISOString().slice(0, 10), o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 + i }
})
const chart = { bars: BARS, ctx: { sym: 'TEST', tf: 'D' } }

const PROGRAM = `indicator({
  name: 'Look', pane: 'own',
  outputs: { avg: { type: 'line', label: 'Average' }, up: { type: 'marker' }, level: { type: 'hline', price: 50 } },
  compute(bar) {
    const avg = bar.ta.sma('close', 5)
    bar.set('spread', bar.high - bar.low)
    bar.set('avgCopy', avg)
    if (bar.index % 10 === 0) bar.log('bar', bar.index, 'close', bar.close, { avg })
    return { avg, up: bar.index === 30 }
  },
})`

describe('a look inside a run', () => {
  it('reads every output and every bar.set series on one bar, with the reason for an empty one', async () => {
    const look = await lookInside(PROGRAM, chart)
    expect(look.ok).toBe(true)
    expect(look.outputs.map((o) => o.key)).toEqual(['avg', 'up', 'level'])
    const at = (i) => Object.fromEntries(readJsBar(look, i, { dateOf: (k) => BARS[k].t }).values.map((v) => [v.key || v.name, v]))
    const last = at(59)
    expect(last.avg).toMatchObject({ name: 'Average', kind: 'output', type: 'line', text: '158', empty: null })
    expect(last.spread).toMatchObject({ kind: 'series', text: '3', empty: null })
    expect(last.avgCopy.text).toBe('158')
    expect(last.up.text).toBe('no')
    expect(at(30).up.text).toBe('yes')
    expect(last.level).toMatchObject({ text: '50', empty: null })
    // the average needs five bars: on bar 2 it says when it starts, on the session it starts
    const early = at(1)
    expect(early.avg.text).toBe('')
    expect(early.avg.empty).toContain('2026-01-09')
    expect(early.avg.empty).toContain('3 bars after this one')
    expect(early.spread.text).toBe('3')
  })

  it('a value the program gave names to reads with its name', async () => {
    const staged = `indicator({ name: 'St', outputs: { stage: { type: 'step', names: { 1: 'Base', 2: 'Advance' } } },
  compute(bar) { return { stage: bar.index < 30 ? 1 : 2 } } })`
    const look = await lookInside(staged, chart)
    expect(readJsBar(look, 5).values[0].text).toBe('1 (Base)')
    expect(readJsBar(look, 40).values[0].text).toBe('2 (Advance)')
  })

  it('keeps what bar.log wrote, on the bar that wrote it, values as a member reads them', async () => {
    const look = await lookInside(PROGRAM, chart)
    expect(readJsBar(look, 10).logs).toEqual(['bar 10 close 111 {"avg":109}'])
    expect(readJsBar(look, 11).logs).toEqual([])
    expect(logList(look).map((l) => l.index)).toEqual([50, 40, 30, 20, 10, 0])
    expect(look.logsDropped).toBe(0)
  })

  it('⛔ a run that STOPS hands over the bar it stopped on, its error with the line, and the notes written before', async () => {
    const stops = `indicator({ name: 'S', outputs: { v: { type: 'line' } },
  compute(bar) {
    bar.log('reached', bar.index)
    if (bar.index === 7) bar.nosuch()
    return { v: bar.close }
  } })`
    const look = await lookInside(stops, chart)
    expect(look.ok).toBe(false)
    expect(look.stoppedAt).toBe(7)
    expect(look.error.line).toBe(4)
    expect(look.logs[7]).toEqual(['reached 7'])
    expect(Object.keys(look.logs)).toHaveLength(8)
    expect(look.bars).toHaveLength(60)
  })

  it('the bounds are counted, never silent: 20 notes a bar, 300 characters a note', async () => {
    const noisy = `indicator({ name: 'N', outputs: { v: { type: 'line' } },
  compute(bar) { for (let i = 0; i < 25; i++) bar.log('x'.repeat(500)); return { v: bar.close } } })`
    const look = await lookInside(noisy, { bars: BARS.slice(0, 4) })
    expect(look.ok).toBe(true)
    expect(look.logs[0]).toHaveLength(20)
    expect(look.logs[0][0]).toHaveLength(300)
    expect(look.logsDropped).toBe(4 * 5)
  })

  it('says what this look cannot fetch, only when the program uses it', async () => {
    expect((await lookInside(PROGRAM, chart)).notes).toEqual([])
    const reads = `indicator({ name: 'R', data: ['EV-FRR-D0'], symbols: ['SPY'], outputs: { v: { type: 'line' } },
  compute(bar) { return { v: bar.data('EV-FRR-D0') } } })`
    const look = await lookInside(reads, chart)
    expect(look.ok).toBe(true)
    expect(look.notes).toHaveLength(1)
    expect(look.notes[0]).toContain('UCT data (EV-FRR-D0)')
    expect(look.notes[0]).toContain('other symbols (SPY)')
    expect(readJsBar(look, 59).values[0].empty).toMatch(/no value on any bar/)
    expect(unsuppliedOf({}, 'bar.intrabars("D")')[0]).toContain('the days or minutes inside a bar')
  })
})

describe('⛔ a run that is NOT being looked at keeps nothing (charts, alerts and scans pay nothing)', () => {
  it('bar.log is callable and returns true, and the answer carries no inspect', async () => {
    const Q = await loadSandbox()
    const src = `indicator({ name: 'Q', outputs: { v: { type: 'line' } }, compute(bar) { bar.set('s', 1); return { v: bar.log('a') === true ? 1 : 0 } } })`
    const plain = runScript(Q, src, { bars: BARS, data: {} })
    expect(plain.inspect).toBeUndefined()
    expect(Object.keys(plain)).toEqual(['meta', 'columns', 'drawings', 'dropped', 'alerts'])
    expect(plain.columns.v[59]).toBe(1)
    expect(plain.alerts).toEqual({})
    // CONTROL: the same program, looked at, carries its notes and its named series
    const seen = runScript(Q, src, { bars: BARS, data: {}, inspect: true })
    expect(seen.inspect.logs[59]).toEqual(['a'])
    expect(seen.inspect.named.s).toHaveLength(60)
    expect(seen.columns.v[59]).toBe(1)
  })

  it('⛔ ...and does no work for a note: what it was handed is not even read (the sandbox itself, under the runner)', async () => {
    const Q = await loadSandbox()
    // the note's value counts each time it is READ; the output is that count
    const src = `let reads = 0
indicator({ name: 'W', outputs: { v: { type: 'line' } },
  compute(bar) { bar.log({ get x() { reads += 1; return 1 } }); return { v: reads } } })`
    expect(runScript(Q, src, { bars: BARS, data: {} }).columns.v[59]).toBe(0)
    // CONTROL: looked at, every bar's note was read
    expect(runScript(Q, src, { bars: BARS, data: {}, inspect: true }).columns.v[59]).toBe(60)
  })
})
