// THE MARK CHECK'S ENGINE CHUNK THAT DOES NOT LOAD, THROUGH THE HOOK (TERM-033, review of #3769). `useMarkCompute` is how
// ExpectationsPanel (BuilderSheet), DrawRulePanel and the Studio get the check. It swallowed a failed load
// (`.catch(() => {})`), so the hook stayed `null` and each read "the check is still loading" for good. A failed load is now
// LOAD_FAILED, the named refusal ("could not be loaded"), and a fresh mount asks again.
//   H1  the chunk fails to load: the hook answers LOAD_FAILED;
//   H2  CONTROL: the chunk loads: the hook answers the engine's computeHeadless;
//   H3  (review 2 of #3769) the load fails, then "close and open it again" (active false -> true) with the chunk loading
//       now: the engine, never the old refusal for good (DrawRulePanel stays MOUNTED while its <details> is closed);
//   H4  CONTROL: the same, without the close: the refusal stays (nothing asks again on its own).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'

const engine = { fail: false, computeHeadless: () => ({ outputs: {}, refusal: null }) }

vi.mock('../../engine/memberPaneGate', () => ({ memberPaneEnabled: () => true }))
// (registered afresh per test: a module mock that once LOADED stays cached across vi.resetModules, so a later test could
// not fail it; the factory reads `engine.fail` at each import, so a retry after a failure can load)
const chunk = () => {
  if (engine.fail) throw new Error('the engine chunk is gone (a deploy removed it)')
  return { computeHeadless: engine.computeHeadless }
}

beforeEach(() => {
  vi.resetModules()
  vi.doUnmock('../../engine/headlessCompute.js')
  vi.doMock('../../engine/headlessCompute.js', chunk)
})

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

  it('H3: a failed load, then close and open again with the chunk loading now: the engine', async () => {
    engine.fail = true
    const { useMarkCompute, LOAD_FAILED } = await import('./markCompute')
    const { result, rerender } = renderHook(({ active }) => useMarkCompute(active), { initialProps: { active: true } })
    await waitFor(() => expect(result.current).toBe(LOAD_FAILED))
    engine.fail = false
    rerender({ active: false })
    await waitFor(() => expect(result.current, 'closed: the failed value is dropped').toBeNull())
    rerender({ active: true })
    await waitFor(() => expect(result.current, 'opened again: asked again, and the engine came').toBe(engine.computeHeadless))
  })

  it('H4 CONTROL: a failed load, never closed: the refusal stays', async () => {
    engine.fail = true
    const { useMarkCompute, LOAD_FAILED } = await import('./markCompute')
    const { result, rerender } = renderHook(({ active }) => useMarkCompute(active), { initialProps: { active: true } })
    await waitFor(() => expect(result.current).toBe(LOAD_FAILED))
    engine.fail = false
    rerender({ active: true })
    await new Promise((r) => setTimeout(r, 50))
    expect(result.current).toBe(LOAD_FAILED)
  })
})
