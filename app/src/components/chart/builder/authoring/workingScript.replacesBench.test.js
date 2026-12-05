// ⭐⭐ (2026-12-04, capability matrix Set H HD033 / HD040) THE BENCH WRITTEN AGAIN AS A JAVASCRIPT INDICATOR IS THE
// WORKING SCRIPT FROM THEN ON. "add a 50-bar average of it" on a quarterly figure was written as a JavaScript indicator
// of its own (a formula cannot hold it); "make the average 55" then went out with the formula on the bench and no
// script, and the member was told to set it in that indicator's settings. The door marks such an answer
// (`replaces_bench`), the entry keeps it, and the next turn carries that script even with a formula on the bench.
import { describe, expect, it } from 'vitest'
import { converseBody, jsScriptOf } from './converseClient'
import { currentScriptOf, scriptCarrierBlock, scriptOfEntry } from './workingScript'

const SOURCE = 'export default { outputs: { avg: { type: "line" } }, run(bar) { return { avg: bar.close } } }'
const answer = (extra = {}) => ({ turn: 'js', script: { source: SOURCE, name: 'Margin and its average', ...extra } })
const entry = (jsScript) => ({ role: 'uct', kind: 'script-js', said: '', lines: [], jsScript })
const benchState = { working: { compute: { kind: 'ast', source: 'close' } } }
const ctx = { showsScripts: true }

describe('a JavaScript answer that replaces the bench is carried over the formula on the bench', () => {
  it('THE CASE: the door\'s mark survives the client, the entry and the wire', () => {
    expect(jsScriptOf(answer({ replaces_bench: true })).script.replacesBench).toBe(true)
    const e = entry({ source: SOURCE, name: 'Margin and its average', runs: true, replacesBench: true })
    expect(scriptOfEntry(e).replacesBench).toBe(true)
    expect(scriptCarrierBlock(currentScriptOf([e]))).toEqual({ lane: 'js', source: SOURCE, name: 'Margin and its average', replaces_bench: true })
    const body = converseBody({ message: 'make the average 55', state: benchState, gateCtx: ctx, script: currentScriptOf([e]) })
    expect(body.script && body.script.replaces_bench).toBe(true)
  })

  it('CONTROL: an ordinary JavaScript answer stays beside the formula on the bench, as before', () => {
    expect('replacesBench' in jsScriptOf(answer()).script).toBe(false)
    expect('replacesBench' in jsScriptOf(answer({ replaces_bench: 'yes' })).script).toBe(false)   // only a true
    const e = entry({ source: SOURCE, name: 'x', runs: true })
    expect(scriptCarrierBlock(currentScriptOf([e]))).toEqual({ lane: 'js', source: SOURCE, name: 'x' })
    expect('script' in converseBody({ message: 'make it 55', state: benchState, gateCtx: ctx, script: currentScriptOf([e]) })).toBe(false)
    // an empty bench carries any working script, exactly as before
    expect(converseBody({ message: 'make it 55', state: {}, gateCtx: ctx, script: currentScriptOf([e]) }).script.lane).toBe('js')
  })

  it('CONTROL: a formula change after the rewrite ends it as the working script', () => {
    const e = entry({ source: SOURCE, name: 'x', runs: true, replacesBench: true })
    expect(currentScriptOf([e, { role: 'uct', kind: 'patched', lines: [] }])).toBe(null)
  })
})
