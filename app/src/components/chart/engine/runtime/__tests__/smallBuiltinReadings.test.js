// app/src/components/chart/engine/runtime/__tests__/smallBuiltinReadings.test.js
//
// ⭐⭐⭐ ENGINE 141 — THE TRADINGVIEW READINGS BEHIND THE SMALL BUILT-INS (NYSE:RDDT 1D, 2026-12-22). `hist-check-64` / `65` / `66` are
// captures, held plot by plot from their own sources at the member door; 67 and 68 were read on the page, one input value at a
// time (their scripts stand in `tools/visual_conformance/probes/`), and the numbers read are written out here.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { dateStringMs } from '../clockFns.js'
import { timestampOfDateString } from '../runtimeInputs.js'

beforeAll(openDoor)
afterAll(closeDoor)

const ROOT = path.resolve(process.cwd(), '..')
const load = (id) => {
  const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/vendor/harness', `${id}.json`), 'utf8'))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
  return { source: cap.source.text, bars, plots: cap.plotValues.fields.slice(1).map((f, k) => ({ title: cap.study.styles[f].title, values: cap.plotValues.rows.map((r) => r[k + 1]) })) }
}
const LOOP = ['float k__ = 0', 'for i__ = 0 to 1', '    k__ := k__ + i__']
const CHART = load('hist-check-66-rddt-1d-2026-12-22').bars
const script = (n, set = {}) => Object.entries(set).filter(([, v]) => v !== 0).reduce((text, [name, v]) => {
  const out = text.replace(new RegExp(`^${name} = input\\.int\\(0,`, 'm'), `${name} = input.int(${v},`)
  expect(out, name).not.toBe(text)
  return out
}, fs.readFileSync(path.join(ROOT, 'tools/visual_conformance/probes', `hist-check-${n}.pine`), 'utf8'))

describe('the captures', () => {
  it.each(['64', '65', '66'])('hist-check-%s, every plot on every bar, as written and beside a loop', (n) => {
    const { source, bars, plots } = load(`hist-check-${n}-rddt-1d-2026-12-22`)
    expect(plots.length).toBeGreaterThan(1)
    for (const looped of [false, true]) {
      const lines = source.split('\n')
      const at = lines.findIndex((x) => x.startsWith('indicator('))
      const run = paste(looped ? [...lines.slice(0, at + 1), ...LOOP, ...lines.slice(at + 1), 'plot(k__)'].join('\n') : source, { bars })
      expect(run.ok, run.reason).toBe(true)
      expect(run.errors).toEqual({})
      plots.forEach(({ title, values }, k) => expect(run.plots[k], `${title} ${looped}`).toEqual(values))
    }
  })
})

describe('date texts', () => {
  it('one reader answers `timestamp("…")` and a time input\'s default', () => {
    expect(timestampOfDateString).toBe(dateStringMs)
    expect(dateStringMs('3 June 2021 05:00:00 UTC-5')).toBe(Date.UTC(2021, 5, 3, 10))
    expect(dateStringMs('29 Feb 2025')).toBe(Date.UTC(2025, 2, 1))
    for (const no of ['2025-13-01', '32 Jan 2025', '2025-06-01 24:00', '01 Foo 2025', '3 Juni 2021', '01 Jan 2025 00:00 EST', '30 Feb 2025', '2025/06/01', '']) expect(dateStringMs(no), no).toBe(null)
  })
  it('a default in a form nobody read stays refused by name', () => {
    for (const no of ['2025-06-01 09:30-04:00', 'Wed, 18 May 2022 00:00 +0000', '2022-05-18T09:30:15-0400']) {
      const r = paste(`//@version=6\nindicator("t")\nplot(input.time(timestamp("${no}"), "s"))`, { bars: CHART })
      expect(r.ok, no).toBe(false)
      expect(r.reason, no).toMatch(/not written in the captured form/)
    }
  })
})

describe('Hist Check 67: the nth value of [5, na, 1, 3, 3]', () => {
  it.each([[0, 1, 5], [1, 3, 3], [2, 5, 1], [3, 5, 1], [6, 1, 5]])('pick %i', (pick, min, max) => {
    const run = paste(script(67, { pick }), { bars: CHART })
    expect(run.ok, run.reason).toBe(true)
    expect(run.errors).toEqual({})
    expect(new Set(run.plots[0])).toEqual(new Set([min]))
    expect(new Set(run.plots[1])).toEqual(new Set([max]))
  })
  it.each([[4, 5], [5, -1]])('pick %i stops the script with TradingView\'s sentence', (pick, n) => {
    const run = paste(script(67, { pick }), { bars: CHART })
    expect(JSON.stringify([run.reason, run.errors])).toContain(`In 'array.min()' function. Index ${n} is out of bounds, array size is 5.`)
  })
})

describe('Hist Check 68: a length of 0', () => {
  it('in an arm that is not taken it raises nothing', () => {
    const run = paste(script(68), { bars: CHART })
    expect(run.ok, run.reason).toBe(true)
    expect(run.errors).toEqual({})
    let sum = 0
    expect(run.plots[0]).toEqual(CHART.map((b) => (sum += b.v)))
    expect(run.plots[1].some(Number.isFinite)).toBe(false)
  })
  it.each([[1, 'sum'], [2, 'atr'], [3, 'sma']])('pick %i: where it runs it stops the script', (pick, fn) => {
    const run = paste(script(68, { pick }), { bars: CHART })
    expect(JSON.stringify([run.reason, run.errors])).toMatch(new RegExp(`argument \\(0\\) in the '${fn}`))
  })
})

describe('Hist Check 69', () => {
  it('fewer names than values does not compile there, and is refused here', () => {
    const run = paste(script(69), { bars: CHART })
    expect(run.ok).toBe(false)
    expect(run.reason).toMatch(/unpacks 2 names from a call that returns 3/)
  })
})
