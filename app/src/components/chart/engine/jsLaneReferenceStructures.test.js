// ⭐ THE HELPERS THAT RETURN LISTS AND STATES, each against a plain reference written from its definition
// (`__tests__/helperReferences.js`), on every awkward series of `__tests__/helperReferenceKit.js`.
// The server's engine gives the same answers: `tests/test_script_helpers_reference.py`.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import TABLE from './jsLane/helperTable.json'
import { SERIES, programOf, saidOf, mismatches } from './__tests__/helperReferenceKit.js'
import { WINDOWS, RECURSIVE, EVENTS, STRUCTURES, columnsOf } from './__tests__/helperReferences.js'

const CASES = STRUCTURES

// The background worker's limits: these programs ask hundreds of helpers a bar.
let Q
beforeAll(async () => { Q = await loadSandbox() })
const LIMITS = { deadlineMs: 60000, ticks: 1e7, memoryBytes: 512 * 1024 * 1024 }
const said = (cases, bars, opts) => saidOf(runScript(Q, programOf(cases, opts), { bars }, LIMITS).alerts)

describe(`${CASES.length} cases against their references`, () => {
  it.each(Object.keys(SERIES))('%s', (name) => {
    const bars = SERIES[name](), got = said(CASES, bars)
    expect(Object.keys(got).length).toBe(bars.length)
    expect(mismatches(got, CASES, columnsOf(bars))).toEqual([])
  })
  it.each(['whole-number prices with ties', 'missing in the middle'])('asked on some bars only, inside an if: the same answers (%s)', (name) => {
    const bars = SERIES[name](), got = said(CASES, bars, { when: 'bar.index % 7 === 3 || bar.isLast' })
    expect(Object.keys(got).length).toBeGreaterThan(20)
    expect(mismatches(got, CASES, columnsOf(bars))).toEqual([])
  })
  it.each(['random 1', 'one field missing'])('no later bar changes an earlier answer (%s)', (name) => {
    const bars = SERIES[name](), whole = said(CASES, bars)
    for (const n of [31, 97]) {
      const cut = said(CASES, bars.slice(0, n))
      expect(Object.keys(cut).filter((i) => JSON.stringify(cut[i]) !== JSON.stringify(whole[i]))).toEqual([])
    }
  })
})

describe('what is covered', () => {
  it('every bar.ta row of the helper table has a reference, but candles (held to the Python catalogue in tests/test_script_helpers_reference.py)', () => {
    const asked = new Set([...WINDOWS, ...RECURSIVE, ...EVENTS, ...STRUCTURES].map((c) => /^bar\.ta\.(\w+)/.exec(Object.values(c.js)[0])[1]))
    expect([...asked, 'candles'].sort()).toEqual(TABLE.ta.map((row) => row[0].split('(')[0]).sort())
  })
})
