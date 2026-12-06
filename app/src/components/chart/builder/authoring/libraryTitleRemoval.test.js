// ⭐⭐ (2026-12-02, variety set) A FOLLOW-UP THAT ONLY REMOVES OUTPUTS KEEPS A LIBRARY INDICATOR'S NAME.
//
// Found in grading: "take out two of its lines" on a library indicator replaced the indicator's name with one derived
// from the lines left. The title stopped "holding" the entry because the lines left were not recognised as it on their
// own, though nothing was edited. `derivedName.applyDerivedNaming` now keeps the claim when every row left is the
// library's own maths, unchanged (`onlyRemovedOutputs`). An EDIT of the maths still lets the title go (the 2026-11-18
// ruling, `checkedLibrary.test.js`), and an automatic name still follows the maths.

import { describe, it, expect } from 'vitest'
import { applyTurn, newAuthoringState } from './index'
import { CHECKED_LIBRARY } from './checkedLibrary'

const C = 'uct.authoring.patch/1'
const GATE = { tf: 'D', symbol: 'SPY' }
const ema = (n) => ({ type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: n }] })

function turn(state, ops) {
  return applyTurn(state, { contract: C, baseRevision: state.revision, disposition: 'change', assumptions: [], ops }, { gateCtx: GATE })
}
function library(e) {
  const keys = e.outputs.map((o) => o.key.replace(/_/g, ''))
  const created = turn(newAuthoringState({ lineage: 'auth_000000000000' }),
    [{ op: 'create', name: e.name, placement: 'pane', outputs: e.outputs.map((o, i) => ({ key: keys[i], label: o.label, tree: o.tree })) }])
  if (created.result.status !== 'applied') return null
  const named = turn(created.state, [{ op: 'rename_definition', name: e.name }])
  return named.result.status === 'applied' ? { state: named.state, keys } : null
}

const MULTI = CHECKED_LIBRARY.filter((e) => e.outputs.length >= 2)

describe('removing outputs from a library indicator keeps its name', () => {
  it('reads real cases', () => {
    expect(MULTI.length).toBeGreaterThan(5)
  })

  // Guppy's twelve lines are all EMAs of the close, read as the entry only together: one line left alone is no library
  // output, so before the fix the title gave way to "EMA 3" though nothing was edited
  it('THE FINDING: a ribbon left with one line keeps its title', () => {
    const e = CHECKED_LIBRARY.find((x) => x.id === 'guppy_multiple_moving_average')
    const got = library(e)
    expect(got).not.toBeNull()
    const after = turn(got.state, got.keys.slice(1).map((k) => ({ op: 'remove_output', output: k })))
    expect(after.result.status).toBe('applied')
    expect(after.state.working.meta.name).toBe(e.name)
  })

  it.each(MULTI.map((e) => [e.id, e]))('%s: dropping the last output, or every output but the first', (_id, e) => {
    const got = library(e)
    if (!got) return                                   // (an entry the window cannot build alone is not this rule's)
    for (const drop of [got.keys.slice(-1), got.keys.slice(1)]) {
      const after = turn(got.state, drop.map((k) => ({ op: 'remove_output', output: k })))
      if (after.result.status !== 'applied') continue  // (a removal the engine refuses changes nothing)
      expect(after.state.working.meta.name).toBe(e.name)
    }
  })

  it('CONTROL: an edit of the maths in the same change still lets the title go', () => {
    const e = MULTI.find((x) => x.outputs.some((o) => JSON.stringify(o.tree).includes('"num"')))
    const got = library(e)
    const after = turn(got.state, [{ op: 'remove_output', output: got.keys[got.keys.length - 1] },
      { op: 'set_output_tree', output: got.keys[0], tree: ema(987) }])
    expect(after.result.status).toBe('applied')
    expect(after.state.working.meta.name).not.toBe(e.name)
  })

  it('CONTROL: an automatic name still follows the lines left', () => {
    const made = turn(newAuthoringState({ lineage: 'auth_000000000000' }),
      [{ op: 'create', name: 'x', placement: 'price', outputs: [{ key: 'a', tree: ema(20) }, { key: 'b', tree: ema(50) }] }])
    expect(made.result.status).toBe('applied')
    const before = made.state.working.meta.name
    const after = turn(made.state, [{ op: 'remove_output', output: 'b' }])
    expect(after.result.status).toBe('applied')
    expect(after.state.working.meta.name).not.toBe(before)
  })
})
