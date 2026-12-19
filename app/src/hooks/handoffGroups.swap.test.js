// @vitest-environment node
// ⚡⚡ (2026-12-19) THE IMPERATIVE SWAP IN THE GROUP'S DECISION (decideGroupShow `swap`): the board asks every member whether
// it can show the symbol BY ITSELF (`canSwap`: its double buffer proved the flip) and, only when every one can, each one
// swaps in the press and the decision waits for the board's own write (no emit: nothing renders before the frame).
//   S1 every member can: each swaps (after all were asked), 'applied', the decision is held unpublished and still read
//   S2 ALL OR NOTHING: one member that cannot swap and none is asked to swap; every member takes showDecided, published
//   S3 a host that does not ask for the swap (the Breadth drill, a press with no `swap`) never swaps
//   S4 a member that said it could and then failed leaves the decision published ('true': the host writes at once)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerMember, decideGroupShow, decisionFor, subscribeDecisions, __resetHandoffGroupsForTests } from './handoffGroups'

beforeEach(() => { vi.useFakeTimers(); __resetHandoffGroupsForTests() })
afterEach(() => { vi.useRealTimers() })

const scope = {}
const member = (log, id, { can = true, swaps = true } = {}) => ({
  key: {},
  tf: () => 'D',
  prime: () => {},
  canShowNow: () => true,
  canSwap: (s) => { log.push(`can ${id} ${s}`); return can },
  swap: (s) => { log.push(`swap ${id} ${s}`); return swaps },
  showDecided: (s) => { log.push(`decided ${id} ${s}`) },
})

describe('decideGroupShow swaps the group only when every member can show the symbol by itself', () => {
  it('S1 every member can: each swaps after all were asked, the answer is applied, the decision is held, not emitted', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1))
    registerMember(scope, 'g', 2, member(log, 2))
    const told = vi.fn()
    const off = subscribeDecisions(told)
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe('applied')
    off()
    expect(log.slice(0, 2).sort()).toEqual(['can 1 BBB', 'can 2 BBB'])
    expect(log.filter((l) => l.startsWith('swap')).sort()).toEqual(['swap 1 BBB', 'swap 2 BBB'])
    expect(told, 'the swap told the decision readers (a React render before the frame)').not.toHaveBeenCalled()
    const d = decisionFor(scope, 'g')
    expect(d?.sym, 'the decision the board write renders is not held').toBe('BBB')
    expect(d.applied).toEqual({ 1: true, 2: true })
  })

  it('S2 one member cannot swap: none swaps, every member takes the decision in the React render (published)', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1))
    registerMember(scope, 'g', 2, member(log, 2, { can: false }))
    const told = vi.fn()
    const off = subscribeDecisions(told)
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    off()
    expect(log.filter((l) => l.startsWith('swap')), 'a member swapped while its sibling could not').toEqual([])
    expect(log.filter((l) => l.startsWith('decided')).sort()).toEqual(['decided 1 BBB', 'decided 2 BBB'])
    expect(told).toHaveBeenCalled()
    expect(decisionFor(scope, 'g').applied).toEqual({})
  })

  it('S3 a press that does not ask for the swap never swaps, and never asks', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1))
    expect(decideGroupShow(scope, 'g', 'BBB')).toBe(true)
    expect(log).toEqual(['decided 1 BBB'])
  })

  it('S4 a member that said it could and then failed: the decision stays published, the answer true', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1))
    registerMember(scope, 'g', 2, member(log, 2, { swaps: false }))
    const told = vi.fn()
    const off = subscribeDecisions(told)
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    off()
    expect(told).toHaveBeenCalled()
    expect(decisionFor(scope, 'g').applied).toEqual({ 1: true })
  })
})
