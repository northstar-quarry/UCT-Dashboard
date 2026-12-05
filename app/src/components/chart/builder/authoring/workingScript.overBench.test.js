// ⭐⭐ (2026-12-05, capability matrix sealed half: 4; dev HD023, HD033, HD038, HD040) A JAVASCRIPT INDICATOR THE DOOR WROTE
// OVER THE BENCH IS WHAT THE NEXT FOLLOW-UP CHANGES. "make the average 60 bars" after the bench was written again WITH
// its 50-bar average as a JavaScript indicator went to the formula on the bench (no average), because a script was never
// carried while a formula was on it. Now one marked `overBench` (the server's `bench_rewrite`) is carried, with
// `over_bench`, until a formula is built or changed after it; any other script still is not.
import { describe, it, expect } from 'vitest'
import { carriedScriptOf, scriptCarrierBlock } from './workingScript'
import { converseBody, jsScriptOf } from './converseClient'

const JS = 'indicator({ name: "Avg", outputs: { a: {} }, compute(bar) { return { a: bar.close } } })'
const jsEntry = (extra = {}) => ({ id: 3, role: 'uct', kind: 'script-js', said: 'Wrote it.',
  jsScript: { source: JS, name: 'Avg', runs: true, ...extra } })
const created = { id: 1, role: 'uct', kind: 'created', lines: ['Built 1 line.'] }
const working = { outputs: [{ key: 'value' }] }

describe('a JavaScript indicator written over the bench', () => {
  it('THE CASE: is carried while a formula is on the bench', () => {
    const s = carriedScriptOf([created, jsEntry({ overBench: true })], working)
    expect(s).toMatchObject({ lane: 'js', source: JS, overBench: true })
    expect(scriptCarrierBlock(s)).toMatchObject({ lane: 'js', source: JS, over_bench: true })
    const body = converseBody({ message: 'make the average 60 bars', state: { working }, gateCtx: { showsScripts: true }, script: s })
    expect(body.script).toMatchObject({ lane: 'js', over_bench: true })
  })
  it('CONTROL: any other script is not carried while a formula is on the bench', () => {
    expect(carriedScriptOf([created, jsEntry()], working)).toBe(null)
    const body = converseBody({ message: 'make it 60', state: { working }, gateCtx: { showsScripts: true },
      script: { lane: 'js', source: JS, name: 'Avg' } })
    expect(body.script).toBeUndefined()
  })
  it('CONTROL: a formula built after it ends it', () => {
    expect(carriedScriptOf([jsEntry({ overBench: true }), { ...created, id: 4, kind: 'patched' }], working)).toBe(null)
  })
  it('THE CASE: the server mark reaches the answer', () => {
    const body = { turn: 'js', bench_rewrite: true, script: { source: JS, name: 'Avg', data: [] } }
    expect(jsScriptOf(body).script.overBench).toBe(true)
    expect(jsScriptOf({ ...body, bench_rewrite: undefined }).script.overBench).toBeUndefined()
  })
})
