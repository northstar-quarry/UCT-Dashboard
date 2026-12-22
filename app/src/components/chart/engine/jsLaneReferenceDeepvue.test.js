// ⭐ THE DEEPVUE LAYER'S OWN HELPER FORMS (a pasted Deepvue program's `bar.ta`, `bar.prev`, `bar.hlcc4`, and another symbol's
// helpers on the chart's timeframe), each against a plain reference (`__tests__/helperReferences.js` DEEPVUE).
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { SERIES, deepvueProgramOf, saidOf, mismatches, spyBeside } from './__tests__/helperReferenceKit.js'
import { DEEPVUE, columnsOf } from './__tests__/helperReferences.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const FIELD = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' }
function said(bars, opts) {
  const spy = spyBeside(bars), read = (key) => ({ v: spy.map((b) => b[FIELD[key.split('|')[2]]]) })
  return saidOf(runScript(Q, deepvueProgramOf(DEEPVUE, opts), { bars, reads: { symbols: ['SPY'], timeframes: [], read } }, { deadlineMs: 60000 }).alerts)
}
describe(`${DEEPVUE.length} Deepvue forms against their references`, () => {
  it.each(Object.keys(SERIES))('%s', (name) => {
    const bars = SERIES[name](), got = said(bars)
    expect(Object.keys(got).length).toBe(bars.length)
    expect(mismatches(got, DEEPVUE, { ...columnsOf(bars), spy: columnsOf(spyBeside(bars)) })).toEqual([])
  })
  it('no later bar changes an earlier answer', () => {
    const bars = SERIES['missing in the middle'](), whole = said(bars), cut = said(bars.slice(0, 97))
    expect(Object.keys(cut).filter((i) => JSON.stringify(cut[i]) !== JSON.stringify(whole[i]))).toEqual([])
  })
})
