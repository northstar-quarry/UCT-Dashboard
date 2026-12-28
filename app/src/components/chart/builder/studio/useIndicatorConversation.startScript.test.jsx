// ⭐⭐ (2026-12-28) "WRITE THE CODE MYSELF", AT THE HOOK both docks share: `startScript` starts a JavaScript indicator
// by hand where there is none, and refuses, by name, where the conversation already holds one. The dock's own guard
// (`IndicatorStudio.beginCode`) sits in front of this one; this file pins the hook's, so removing either is seen.
// Mutant WCM-3 (ci/mutants/write-code-myself.json).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { scriptedConverse } from '../../../../testing/createIndicator/scriptedConverse'
import useIndicatorConversation from './useIndicatorConversation'
import { STARTER_SCRIPT, START_CODE_MEMBER_LINE, START_CODE_SAID, START_CODE_TAKEN } from './starterScript'

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear() })

function bars(n = 80) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10 + i, high: 11 + i, low: 9 + i, close: 10 + i, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
const CHART = { bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
const hook = (converse = scriptedConverse) => renderHook(() => useIndicatorConversation({ sym: 'AAPL', tf: 'D', converse, chartOf: () => CHART }))

describe('startScript, in the hook', () => {
  it('starts a JavaScript indicator by hand: the working script is the program, said in both voices, with no call', async () => {
    const converse = vi.fn(scriptedConverse)
    const h = hook(converse)
    expect(h.result.current.workingScript).toBeNull()
    let r
    await act(async () => { r = await h.result.current.startScript(STARTER_SCRIPT) })
    expect(r.ok && r.changed).toBe(true)
    expect(h.result.current.workingScript).toMatchObject({ lane: 'js', source: STARTER_SCRIPT, name: 'My indicator' })
    expect(h.result.current.scriptCarrier.runs).toBe(true)
    const said = h.result.current.transcript
    expect(said.map((e) => e.role)).toEqual(['member', 'uct'])
    expect(said[0].text).toBe(START_CODE_MEMBER_LINE)
    expect(said[1].said).toBe(START_CODE_SAID)
    expect(converse).not.toHaveBeenCalled()
  })

  it('refuses, by name, where the conversation already holds a script: the script and the transcript are left as they are', async () => {
    const h = hook()
    await act(async () => { await h.result.current.startScript(STARTER_SCRIPT) })
    const before = h.result.current.transcript
    const other = STARTER_SCRIPT.replace("name: 'My indicator'", "name: 'Another'")
    let r
    await act(async () => { r = await h.result.current.startScript(other) })
    expect(r).toEqual({ ok: false, notRun: true, error: START_CODE_TAKEN })
    expect(h.result.current.transcript).toBe(before)
    expect(h.result.current.workingScript.source).toBe(STARTER_SCRIPT)
  })

  it('refuses where a formula is on the bench', async () => {
    const h = hook()
    await act(async () => { await h.result.current.send('Add a 20 EMA') })
    expect(h.result.current.state.working).toBeTruthy()
    let r
    await act(async () => { r = await h.result.current.startScript(STARTER_SCRIPT) })
    expect(r.ok).toBe(false)
    expect(r.error).toBe(START_CODE_TAKEN)
    expect(h.result.current.state.working).toBeTruthy()
  })

  it('⛔ a program that does not run starts nothing: the sandbox’s words come back and the conversation is empty', async () => {
    const h = hook()
    let r
    await act(async () => { r = await h.result.current.startScript(STARTER_SCRIPT.replace('bar.ta.sma(', 'bar.ta.smaa(')) })
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain('not a function, line 13')     // the sandbox's own words, with its line
    expect(h.result.current.transcript).toEqual([])
    expect(h.result.current.workingScript).toBeNull()
  })
})
