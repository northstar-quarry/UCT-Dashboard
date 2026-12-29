// @vitest-environment node
// ⚡⚡ (2026-12-28, the press profile, design A) FRESHEN, THEN SWAP IN THE GROUP'S DECISION (decideGroupShow). When the board
// asked for the swap and not every member can swap, each member says what stands between it and a swap (`freshenWould`:
// 'swap' nothing, 'freshen' a drawn hidden layer that is only behind the store, or no). Only when EVERY member answers
// 'swap' or 'freshen' are the 'freshen' ones freshened (`freshenForSwap`), and the group swaps when every member then can.
//   G1 one stale member: every member is asked before anything is freshened; it freshens; the group swaps ('applied'),
//      the decision held unpublished (nothing renders before the frame)
//   G2 ALL OR NOTHING: one member that would not swap even once current: nobody is freshened; the React render as before
//   G3 a freshen that did not make its member swappable stops the rest, and the group takes the React render
//   G4a never without `swap` (a host that writes at once would follow the freshen with a React render)
//   G4b never with `freshen: false` (a write made from an effect), through beginGroupSwitch too
//   G10 the board hands it on: ChartsWorkspace's press asks for the swap and the freshen, its deep link (an effect) for
//       the swap alone (the source as written)
//   G5 a member without the freshener is a "no"; so is one that throws
//   G6 freshened, and a member still cannot swap: no swap is applied; the decision is published
//   G7 a group that swaps as it is asks nothing of the freshener (today's path, untouched)
//   G8 two stale members: both freshen, in order, then all swap
//   G9 nothing to freshen (every member says 'swap' yet canSwap said no): no freshen, the React render
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { registerMember, decideGroupShow, beginGroupSwitch, decisionFor, subscribeDecisions, __resetHandoffGroupsForTests, __resetScopeForTests } from './handoffGroups'

let scope
beforeEach(() => { vi.useFakeTimers(); __resetHandoffGroupsForTests(); scope = {} })
afterEach(() => { __resetScopeForTests(scope); vi.useRealTimers() })

/** A member whose swap state is `st.can`; `would`: its freshenWould answer; `fresh`: what a freshen makes of it
 *  (true: it can swap afterwards). */
const member = (log, id, { can = true, would = undefined, fresh = true, swaps = true, bare = false, throws = false } = {}) => {
  const st = { can }
  const m = {
    key: {},
    tf: () => 'D',
    prime: () => {},
    canShowNow: () => true,
    canSwap: (s) => { log.push(`can ${id} ${s}`); return st.can },
    swap: (s) => { log.push(`swap ${id} ${s}`); return swaps },
    showDecided: (s) => { log.push(`decided ${id} ${s}`) },
  }
  if (!bare) {
    m.freshenWould = (s) => { log.push(`would ${id} ${s}`); if (throws) throw new Error('x'); return would === undefined ? (st.can ? 'swap' : false) : would }
    m.freshenForSwap = (s) => { log.push(`freshen ${id} ${s}`); st.can = !!fresh; return !!fresh }
  }
  return m
}
const of = (log, verb) => log.filter((l) => l.startsWith(verb))

describe('decideGroupShow: freshen, then swap', () => {
  it('G1 one stale member: all asked first, it freshens, the group swaps and nothing is published', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1))
    registerMember(scope, 'g', 2, member(log, 2, { can: false, would: 'freshen' }))
    const told = vi.fn()
    const off = subscribeDecisions(told)
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe('applied')
    off()
    expect(of(log, 'freshen')).toEqual(['freshen 2 BBB'])
    const firstFreshen = log.indexOf('freshen 2 BBB')
    expect(log.indexOf('would 1 BBB'), 'a member was asked after the freshen began').toBeLessThan(firstFreshen)
    expect(log.indexOf('would 2 BBB')).toBeLessThan(firstFreshen)
    expect(of(log, 'swap').sort()).toEqual(['swap 1 BBB', 'swap 2 BBB'])
    expect(log.indexOf('swap 1 BBB'), 'a member swapped before the freshen').toBeGreaterThan(firstFreshen)
    // canSwap is read again, for every member, after the freshen
    expect(log.slice(firstFreshen).filter((l) => l.startsWith('can')).sort()).toEqual(['can 1 BBB', 'can 2 BBB'])
    expect(told, 'the swap told the decision readers (a React render before the frame)').not.toHaveBeenCalled()
    expect(decisionFor(scope, 'g').applied).toEqual({ 1: true, 2: true })
  })

  it('G2 ALL OR NOTHING: one member would not swap even once current: nobody is freshened, the React render', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'freshen' }))
    registerMember(scope, 'g', 2, member(log, 2, { can: false, would: false }))
    const told = vi.fn()
    const off = subscribeDecisions(told)
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    off()
    expect(of(log, 'freshen'), 'a layer was rendered for a press that then took the React render').toEqual([])
    expect(of(log, 'swap')).toEqual([])
    expect(of(log, 'decided').sort()).toEqual(['decided 1 BBB', 'decided 2 BBB'])
    expect(told).toHaveBeenCalled()
  })

  it('G3 a freshen that did not make its member swappable stops the rest; the React render', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'freshen', fresh: false }))
    registerMember(scope, 'g', 2, member(log, 2, { can: false, would: 'freshen' }))
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    expect(of(log, 'freshen'), 'the second member was freshened after the first one lost').toEqual(['freshen 1 BBB'])
    expect(of(log, 'swap')).toEqual([])
    expect(decisionFor(scope, 'g').applied).toEqual({})
  })

  it('G4a never without swap: a host that writes at once asks nothing of the freshener', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'freshen' }))
    expect(decideGroupShow(scope, 'g', 'BBB')).toBe(true)
    expect(log, 'a host that writes at once asked the freshener').toEqual(['decided 1 BBB'])
    log.length = 0
    expect(beginGroupSwitch(scope, 'g', 'CCC')).toBe(true)
    expect(log).toEqual(['decided 1 CCC'])
  })

  it('G4b never with freshen false, through beginGroupSwitch too', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'freshen' }))
    expect(decideGroupShow(scope, 'g', 'CCC', { swap: true, freshen: false })).toBe(true)
    expect(of(log, 'would')).toEqual([])
    expect(of(log, 'freshen')).toEqual([])
    log.length = 0
    expect(beginGroupSwitch(scope, 'g', 'DDD', { swap: true, freshen: false })).toBe(true)
    expect(of(log, 'freshen'), 'beginGroupSwitch dropped the freshen option').toEqual([])
  })

  it('G10 the board hands it on: its press asks for the freshen, its deep link (an effect) does not', () => {
    const js = fs.readFileSync(path.resolve(import.meta.dirname, '../pages/charts/ChartsWorkspace.jsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(js.match(/const setGroupSym = useCallback\(\(color, sym, opts\) => \{\s*const fromEffect = opts\?\.fromEffect === true\n/g), 'setGroupSym lost its fromEffect option (read off whatever a caller passes, null included)').toHaveLength(1)
    // (the review of #6671, finding 6) ...and only a write the member pressed for: pages/charts/freshenPress.js
    // (the press itself is components/chart/pressGroup.js: it swaps, and hands on what the board says of the write)
    expect(js.match(/pressGroup\(groupsAhead, groupSymsStore, color, sym, write, \{ repeat, onDecided, freshen: freshenForWrite\(\{ fromEffect, lastInput: lastBoardInput\(\), now: Date\.now\(\) \}\) \}\)/g), 'the press does not hand the freshen on').toHaveLength(1)
    expect([js.match(/\bpressGroup\(/g)?.length, js.match(/beginGroupSwitch\(/g)], 'CONTROL: the one press').toEqual([1, null])
    const press = fs.readFileSync(path.resolve(import.meta.dirname, '../components/chart/pressGroup.js'), 'utf8')
    expect(press.match(/beginGroupSwitch\(scope, chartGroupKey\(color\), sym, \{ swap: true, \.\.\.how \}\)/g), 'pressGroup does not hand the freshen on').toHaveLength(1)
    // the deep link is applied from an effect: React refuses a synchronous render there, so its write freshens nothing
    expect(js.match(/setGroupSym\('A', link\.symbol, \{ fromEffect: true \}\)/g), 'the deep link (an effect) asks for the freshen').toHaveLength(1)
    expect(js.match(/fromEffect: true/g), 'CONTROL: no other write says it is made from an effect').toHaveLength(1)
  })

  it('G5 a member without the freshener, or one that throws, is a no', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'freshen' }))
    registerMember(scope, 'g', 2, member(log, 2, { can: false, bare: true }))
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    expect(of(log, 'freshen')).toEqual([])
    __resetScopeForTests(scope)
    const log2 = []
    registerMember(scope, 'g', 1, member(log2, 1, { can: false, would: 'freshen' }))
    registerMember(scope, 'g', 2, member(log2, 2, { can: false, would: 'freshen', throws: true }))
    expect(decideGroupShow(scope, 'g', 'CCC', { swap: true })).toBe(true)
    expect(of(log2, 'freshen')).toEqual([])
  })

  it('G6 freshened, and a member still cannot swap: no swap is applied, the decision is published', () => {
    const log = []
    // member 1 says it swaps as it is, but its canSwap answers no (its state moved in between)
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'swap' }))
    registerMember(scope, 'g', 2, member(log, 2, { can: false, would: 'freshen' }))
    const told = vi.fn()
    const off = subscribeDecisions(told)
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    off()
    expect(of(log, 'freshen')).toEqual(['freshen 2 BBB'])
    expect(of(log, 'swap'), 'a member swapped while its sibling could not').toEqual([])
    expect(told).toHaveBeenCalled()
  })

  it('G7 a group that swaps as it is asks nothing of the freshener', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1))
    registerMember(scope, 'g', 2, member(log, 2))
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe('applied')
    expect(of(log, 'would')).toEqual([])
    expect(of(log, 'freshen')).toEqual([])
    expect(of(log, 'can').sort(), 'canSwap was asked more than once a member').toEqual(['can 1 BBB', 'can 2 BBB'])
  })

  it('G8 two stale members: both freshen, then all swap', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'freshen' }))
    registerMember(scope, 'g', 2, member(log, 2, { can: false, would: 'freshen' }))
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe('applied')
    expect(of(log, 'freshen')).toEqual(['freshen 1 BBB', 'freshen 2 BBB'])
    expect(Math.max(log.indexOf('would 1 BBB'), log.indexOf('would 2 BBB'))).toBeLessThan(log.indexOf('freshen 1 BBB'))
    expect(of(log, 'swap').sort()).toEqual(['swap 1 BBB', 'swap 2 BBB'])
  })

  it('G9 nothing to freshen: no freshen, the React render', () => {
    const log = []
    registerMember(scope, 'g', 1, member(log, 1, { can: false, would: 'swap' }))
    expect(decideGroupShow(scope, 'g', 'BBB', { swap: true })).toBe(true)
    expect(of(log, 'freshen')).toEqual([])
    expect(of(log, 'swap')).toEqual([])
  })
})
