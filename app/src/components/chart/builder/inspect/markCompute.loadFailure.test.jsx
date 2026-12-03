// THE MARK CHECK'S ENGINE CHUNK THAT DOES NOT LOAD, THROUGH THE HOOK (TERM-033, review of #3769). `useMarkCompute` is how
// ExpectationsPanel (BuilderSheet), DrawRulePanel and the Studio get the check. It swallowed a failed load
// (`.catch(() => {})`), so the hook stayed `null` and each read "the check is still loading" for good. A failed load is now
// LOAD_FAILED, the named refusal ("could not be loaded"), and a fresh mount asks again.
//   H1  the chunk fails to load: the hook answers LOAD_FAILED;
//   H2  CONTROL: the chunk loads: the hook answers the engine's computeHeadless.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'

const engine = { fail: false, computeHeadless: () => ({ outputs: {}, refusal: null }) }

vi.mock('../../engine/memberPaneGate', () => ({ memberPaneEnabled: () => true }))
vi.mock('../../engine/headlessCompute.js', () => {
  if (engine.fail) throw new Error('the engine chunk is gone (a deploy removed it)')
  return { computeHeadless: engine.computeHeadless }
})

beforeEach(() => { vi.resetModules() })

describe('useMarkCompute when the engine chunk cannot load', () => {
  it('H1: the load fails: the hook answers LOAD_FAILED, never null for good', async () => {
    engine.fail = true
    const { useMarkCompute, LOAD_FAILED } = await import('./markCompute')
    const { result } = renderHook(() => useMarkCompute(true))
    await waitFor(() => expect(result.current).toBe(LOAD_FAILED))
    expect(result.current().refusal.message).toMatch(/could not be loaded/)
  })

  it('H2 CONTROL: the chunk loads: the hook answers the engine', async () => {
    engine.fail = false
    const { useMarkCompute, LOAD_FAILED } = await import('./markCompute')
    const { result } = renderHook(() => useMarkCompute(true))
    await waitFor(() => expect(result.current).toBe(engine.computeHeadless))
    expect(result.current).not.toBe(LOAD_FAILED)
  })
})
