// H12 KEEP, AT THE HOOK: the dock keeps a compared variant only on the revision it was compared on.
// This rail used to live in the old panel's `CreateIndicatorPanel.variants.test.jsx`; the panel was retired for
// `IndicatorStudio` (#3638, #3653/#3654) and deleted with its tests, so the guard is pinned here, on the hook both
// docks share (`keepVariant` -> `proof/variants.js::keepCheck`). Mutant H12-1 (ci/mutants/g8-h12-variants.json).
import { describe, it, expect, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { scriptedConverse } from '../../../../testing/createIndicator/scriptedConverse'
import { branchVariants } from '../../proof/variants'
import useIndicatorConversation from './useIndicatorConversation'

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

async function drafted() {
  const h = renderHook(() => useIndicatorConversation({ sym: 'AAPL', tf: 'D', converse: scriptedConverse }))
  await act(async () => { await h.result.current.send('Add a 20 EMA') })
  return h
}
const length = (h) => h.result.current.settings[0].value

describe('H12 keep the winner, in the hook', () => {
  it('CONTROL: a variant compared on this revision is kept as one step', async () => {
    const h = await drafted()
    expect(length(h)).toBe(20)
    const rows = branchVariants(h.result.current.state, h.result.current.settings[0], [10])
    let r
    act(() => { r = h.result.current.keepVariant(rows[1], [20, 10]) })
    expect(r.ok).toBe(true)
    expect(length(h)).toBe(10)
  })

  it('a version compared before another change is not kept: it says why and the draft is left as it is', async () => {
    const h = await drafted()
    const rows = branchVariants(h.result.current.state, h.result.current.settings[0], [10])
    await act(async () => { await h.result.current.send('Call it Swing Line') })   // a change that leaves the length alone
    expect(length(h)).toBe(20)
    let r
    act(() => { r = h.result.current.keepVariant(rows[1], [20, 10]) })
    expect(r).toEqual({ ok: false, message: 'The indicator changed after these were compared. Compare again before keeping one.' })
    expect(length(h)).toBe(20)
  })
})
