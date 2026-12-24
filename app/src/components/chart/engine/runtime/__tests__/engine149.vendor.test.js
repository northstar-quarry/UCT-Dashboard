// app/src/components/chart/engine/runtime/__tests__/engine149.vendor.test.js
//
// ENGINE 149 — the TradingView readings its rules were written from, replayed bar by bar: every column of every
// capture, on the capture's own bars.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadCapture, gradeCapture } from '../../__tests__/vendorHarness/harness.js'
import { openDoor, closeDoor } from './memberDoorRun.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { barAhead } from '../clockFns.js'

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const READINGS = [
  // a window whose length is read bar by bar, in a block, an arm or a function (v5, v6, and a block that starts late)
  ['hist-check-259-rddt-1d-2026-12-23', 693],
  ['hist-check-260-rddt-1d-2026-12-23', 693],
  ['hist-check-261-rddt-1d-2026-12-23', 686],
  // a true/false field left out when a record is made (v6 false, v5 missing), and what a sized v5 list holds
  ['hist-check-262-rddt-1d-2026-12-23', 693],
  ['hist-check-265-rddt-1d-2026-12-23', 693],
  ['hist-check-267-crcl-1d-2026-12-23', 391],
  ['hist-check-268-crcl-1d-2026-12-23', 391],
  // the clock some bars back and some bars to come
  ['hist-check-264-rddt-1d-2026-12-23', 693],
  // which drawings are left past the maximum: held in lists, records, maps and matrices; and a variable read in the past
  ['hist-check-269-crcl-1d-2026-12-23', 391],
  ['hist-check-270-crcl-1d-2026-12-23', 391],
  ['hist-check-271-crcl-1d-2026-12-23', 391],
  ['hist-check-272-crcl-1d-2026-12-23', 391],
  ['hist-check-273-crcl-1d-2026-12-23', 391],
  ['hist-check-274-crcl-1d-2026-12-23', 391],
  ['hist-check-275-crcl-1d-2026-12-23', 391],
  ['hist-check-276-crcl-1d-2026-12-23', 391],
  ['hist-check-277-crcl-1d-2026-12-23', 391],
  ['hist-check-278-crcl-1d-2026-12-23', 391],
  // a drawing that is gone is missing by every name it has (v6, v5); what an empty matrix cell holds (v6, v5)
  ['hist-check-279-crcl-1d-2026-12-23', 391],
  ['hist-check-280-crcl-1d-2026-12-23', 391],
  ['hist-check-281-crcl-1d-2026-12-23', 391],
  ['hist-check-282-crcl-1d-2026-12-23', 391],
  // `timeframe.change` remembers what it saw when it last RAN: a record's, a list's and a moving timeframe, in a loop, in an
  // `if`; then an arm, the right of `and` / `or`, a function, a switch (v6 skips the right side, v5 asks it on every bar)
  ['hist-check-283-crcl-1d-2026-12-23', 391],
  ['hist-check-284-crcl-1d-2026-12-23', 391],
  ['hist-check-285-crcl-1d-2026-12-23', 391],
  // changed values into ta.macd / ta.supertrend; lengths and texts a block chose
  ['hist-check-340-crcl-1d-2026-12-23', 391],
  ['hist-check-341-crcl-1d-2026-12-23', 389],
  // the pivot levels of the period being built, and a type out of a setting; `array.set` at a half
  ['hist-check-342-crcl-1d-2026-12-23', 391],
  ['hist-check-344-crcl-1d-2026-12-23', 391],
  // built-ins and functions called several times a bar from one place in a loop
  ['hist-check-288-crcl-1d-2026-12-23', 391],
  ['hist-check-292-crcl-1d-2026-12-23', 391],
  ['hist-check-295-crcl-1d-2026-12-23', 385],
  ['hist-check-298-crcl-1d-2026-12-23', 391],
  ['hist-check-390-crcl-1d-2026-12-23', 389],
  // the past of a name given its value in a loop, and a function that draws in its loop
  ['hist-check-299-crcl-1d-2026-12-23', 391],
  // a loop whose bound the body moves: through a slice, a parameter, a field; the past of values that have no name
  ['hist-check-395-crcl-1d-2026-12-23', 391],
  ['hist-check-396-crcl-1d-2026-12-23', 391],
  // how many drawings are left on the chart's last bar, by what the script deleted before it
  ...[360, 361, 362, 363, 364, 365, 366, 367, 368, 369, 370, 371, 372, 373, 374, 375, 376, 377, 378, 379, 380, 381, 382, 383, 384, 385, 386, 387, 388,
    389, 391, 392, 393, 394].map((k) => [`hist-check-${k}-crcl-1d-2026-12-23`, 391]),
]

const replay = (id, sourceOf = (text) => text) => {
  const d = JSON.parse(readFileSync(resolve(DIR, `${id}.json`), 'utf8'))
  const bars = d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const interpretOpts = { tf: 'D', newestBarIsForming: false }
  const opts = { bars, inputs: {}, pane: true, objectsInRun: true, basePeriod: 'D', newestBarIsForming: false, historyFromListing: true, interpretOpts, symbol: { ticker: d.symbol.name, exchange: 'NYSE' } }
  const built = buildRuntimeIr(sourceOf(d.source.text), opts)
  expect(built.ok, built.ok ? '' : `${built.refusal.guard}: ${built.refusal.message}`).toBe(true)
  const program = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (b) => b[k]))
  const out = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t), historyWindowBars: 5000, historyFromListing: true })
  return { d, bars, outputs: out.outputs, live: out.objects ? out.objects.finish().live : [] }
}

describe('TradingView readings, replayed', () => {
  it.each(READINGS)('%s: every column on every bar', (id, n) => {
    const { d, bars, outputs } = replay(id)
    const at = new Map(bars.map((b, i) => [b.t, i]))
    expect(d.plotValues.rows).toHaveLength(n)
    const wrong = []
    d.study.plots.forEach((p, k) => {
      for (const row of d.plotValues.rows) {
        const ours = outputs[k][at.get(row[0])]
        const theirs = row[k + 1]
        const same = theirs === null ? Number.isNaN(ours) : Math.abs(ours - theirs) <= 1e-9 * Math.max(1, Math.abs(theirs))
        if (!same) wrong.push([p.title, at.get(row[0]), theirs, ours])
      }
    })
    expect(wrong.slice(0, 5)).toEqual([])
  })
})

describe('the sessions around a bar, on 1,630 days of SPY', () => {
  it('hist-check-133: the day and the week ahead, and the day before (its line for the week before is refused by name)', () => {
    const { d, bars, outputs } = replay('hist-check-133-spy-1d-2026-12-23', (text) => text.replace(/^plot\(time\("W", 0, 1\).*$/m, 'plot(0)'))
    // ⚠️ KNOWN: TradingView's calendar of days to come holds no half day of 2020 (its `time_close` ahead is 16:00 there), and counts
    // the Mondays 2023-01-02 and 2024-01-01 as sessions when six are counted over them, never landing on one. Not reproduced.
    const known = (title, i) => {
      const day = new Date(bars[i].t * 1000).toISOString().slice(0, 10)
      return (/^a2/.test(title) && ['2020-11-25', '2020-12-23'].includes(day))
        || (/^a5/.test(title) && ((day >= '2022-12-23' && day <= '2022-12-30') || (day >= '2023-12-22' && day <= '2023-12-29')))
    }
    const wrong = []
    d.study.plots.forEach((p, k) => {
      if (/^a7/.test(p.title)) return
      d.plotValues.rows.forEach((row, i) => { if (row[k + 1] !== outputs[k][i] && !known(p.title, i)) wrong.push([p.title, i, row[k + 1], outputs[k][i]]) })
    })
    expect(bars.length).toBe(1630)
    expect(wrong.slice(0, 5)).toEqual([])
  })
})

describe('asked at the member\'s door, every item on every bar', () => {
  beforeAll(openDoor)
  afterAll(closeDoor)
  // a parameter named `timeframe`; a colour choice whose arms keep a past; what a requested bar knows of itself (`barstate.*`,
  // `last_bar_index`, `timeframe.*`, `ta.tr`, `ta.obv`, `ta.vwap`), with look-ahead off and on
  // … and a timeframe that turns while the script runs, a zone missing on some bars, and another symbol's bar states (134)
  it.each(['286-crcl', '287-crcl', '289-crcl', '294-crcl', '134-rddt'])('hist-check-%s', (n) => {
    const { verdict } = gradeCapture(loadCapture(resolve(DIR, `hist-check-${n}-1d-2026-12-23.json`)).capture, { objectColour: true, paints: true })
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
})

describe('the drawings TradingView still held at the end', () => {
  it.each(READINGS.map(([id]) => id).filter((id) => /-(2(69|7\d|8\d)|299|3(6|7|8|9)\d)-/.test(id)))('%s: the same ones, by the bar they start on', (id) => {
    const { d, live } = replay(id)
    const ours = (family) => live.filter((o) => o.family === family).length
    const c = d.objects.counts
    expect([ours('line'), ours('label'), ours('box'), ours('polyline')]).toEqual([c.lines, c.labels, c.boxes, c.polylines])
    const texts = live.filter((o) => o.family === 'label').map((o) => o.props.text)
    expect(texts).toEqual(d.objects.records.labels.map((o) => o.t))
  })
})

/** An instant from its New York clock. */
const ny = (text, offset) => Date.parse(`${text}:00-0${offset}:00`)

describe('a bar to come, inside a day (`hist-check-264` on 15 minutes regular and 60 minutes extended)', () => {
  const REG = ny('2026-12-23T09:30', 5)
  const EXT = ny('2026-12-23T04:00', 5)

  it('steps over the night to the next session', () => {
    expect(barAhead(ny('2026-12-23T15:45', 5), 900, 1, REG)).toEqual({ opens: ny('2026-12-24T09:30', 5), closes: ny('2026-12-24T09:45', 5) })
    expect(barAhead(ny('2026-12-23T19:00', 5), 3600, 1, EXT)).toEqual({ opens: ny('2026-12-24T04:00', 5), closes: ny('2026-12-24T05:00', 5) })
  })

  it('counts an hour nobody traded in, with extended hours', () => {
    const open = ny('2026-08-11T04:00', 4)
    expect(barAhead(ny('2026-08-11T05:00', 4), 3600, 1, open).opens).toBe(ny('2026-08-11T06:00', 4))
  })

  it('ends a day that closes early at 13:00, or at 17:00 with extended hours, and skips the holiday', () => {
    const reg = ny('2026-12-24T09:30', 5)
    expect(barAhead(ny('2026-12-24T12:45', 5), 900, 1, reg).opens).toBe(ny('2026-12-28T09:30', 5))
    expect(barAhead(ny('2026-12-24T16:00', 5), 3600, 1, ny('2026-12-24T04:00', 5)).opens).toBe(ny('2026-12-28T04:00', 5))
  })

  it('the last hour of a regular day is cut at the close', () => {
    expect(barAhead(ny('2026-12-23T14:30', 5), 3600, 1, REG)).toEqual({ opens: ny('2026-12-23T15:30', 5), closes: ny('2026-12-23T16:00', 5) })
  })

  it('a week ends where the next one opens', () => {
    expect(barAhead(ny('2026-12-23T15:45', 5), 900, 1, REG, 'W')).toEqual({ opens: ny('2026-12-21T09:30', 5), closes: ny('2026-12-28T09:30', 5) })
    expect(barAhead(ny('2026-12-23T19:00', 5), 3600, 1, EXT, 'W')).toEqual({ opens: ny('2026-12-21T04:00', 5), closes: ny('2026-12-28T04:00', 5) })
  })

  it('names what it cannot count: a bar off the session grid, a day past the calendar, a timeframe nobody read', () => {
    expect(barAhead(ny('2026-12-23T03:00', 5), 3600, 1, EXT)).toMatch(/US stock session/)
    expect(barAhead(ny('2028-12-28T09:30', 5), 86400, 5, ny('2028-12-28T09:30', 5))).toMatch(/calendar held here does not reach/)
    expect(barAhead(REG, 604800, 1, REG)).toMatch(/never read on TradingView/)
    expect(barAhead(ny('2026-12-23T15:45', 5), 900, 1, REG, 'M').closes).toBe(null)
  })
})
