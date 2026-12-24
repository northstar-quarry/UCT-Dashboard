// ⭐ THE HELPERS THAT RETURN LISTS AND STATES, each against a plain reference written from its definition
// (`__tests__/helperReferences.js`), on every awkward series of `__tests__/helperReferenceKit.js`.
// The server's engine gives the same answers: `tests/test_script_helpers_reference.py`.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import TABLE from './jsLane/helperTable.json'
import { SERIES, HIGHER_SERIES, higherOf, higherProgramOf, dayOfBar, periodStart, programOf, saidOf, mismatches } from './__tests__/helperReferenceKit.js'
import { WINDOWS, RECURSIVE, EVENTS, STRUCTURES, HIGHER, columnsOf, higherColumnsOf } from './__tests__/helperReferences.js'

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

// ⭐ (2026-12-22) `bar.ta.divergence(osc, { tf })`: the swings of a higher timeframe's finished periods, on the host's reads
describe('swings on a higher timeframe against their reference', () => {
  const read = (h, opts) => saidOf(runScript(Q, higherProgramOf(HIGHER, h.tf, opts), { bars: h.bars, reads: h.reads }, LIMITS).alerts)
  const start = (h) => (ms) => { const d = dayOfBar(ms, h.daily); return { period: periodStart(h.tf, d.day), regular: d.regular } }
  it.each(Object.keys(HIGHER_SERIES))('%s', (name) => {
    const h = higherOf(name), got = read(h), S = higherColumnsOf(h.bars, h.rows, start(h))
    expect(Object.keys(got).length).toBe(h.bars.length)
    expect(mismatches(got, HIGHER(h.tf), S)).toEqual([])
    const all = Object.values(got).flatMap((g) => Object.values(g['divergence tf']))
    for (const k of ['bull', 'bear', 'hiddenBull', 'hiddenBear']) expect(all.filter((d) => d[k]).length, `${name}: ${k}`).toBeGreaterThan(0)      // each of the four is seen
    expect(mismatches(read(h, { when: 'bar.index % 7 === 3 || bar.isLast' }), HIGHER(h.tf), S)).toEqual([])        // asked on some bars only
  })
  it.each(Object.keys(HIGHER_SERIES))('no later bar and no later period changes an earlier answer (%s)', (name) => {
    const h = higherOf(name), whole = read(h)
    for (const part of [0.45, 0.8]) {
      const n = Math.floor(h.bars.length * part), bars = h.bars.slice(0, n), last = bars[n - 1].t * 1000
      const rows = h.rows.filter((r) => r.t * 1000 <= last), cols = {}
      const reads = { ...h.reads, read: (key) => (cols[key] ??= key.endsWith('|raw') ? { v: h.reads.read(key).v.slice(0, rows.length) } : { v: h.reads.read(key).v.slice(0, n) }) }
      const cut = read({ ...h, bars, reads })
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
