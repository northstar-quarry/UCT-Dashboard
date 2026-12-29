/**
 * A press that sends a group of charts to a ticker (components/chart/pressGroup.js, 2026-12-28), with the Charts page's own waiting writes.
 *   G1 not swapped: the decision, then the host's note, then its write, all in the press
 *   G2 swapped: the write waits for the frame, and the group shows the ticker meanwhile
 *   G3 the same ticker announced again: nothing while its write is on its way; after that the write alone, with no decision
 *   G4 a press back to the ticker the store still holds, inside a swap's frame: the swap is written first, and the press decides
 *   G6 the ticker a waiting swap already shows, announced as a new one: no second decision
 *   G5 what else the host says about the press reaches the decision
 * Mutation proof: commit before the decision -> G1 red; the write called at once -> G2 red; `repeat` ignored -> G3 red; settleBefore dropped
 * -> G4 red; the store asked in place of `showing` -> G6 red; `how` not handed on -> G5 red.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ log: [], answer: false }))
vi.mock('../../hooks/handoffGroups', () => ({
  chartGroupKey: c => `chart:${c}`,
  beginGroupSwitch: (scope, key, sym, how) => { st.log.push(['decide', key, sym, how]); return st.answer },
}))
import { pressGroup } from './pressGroup'
import { createAheadWrites, createGroupSymsStore } from '../../pages/charts/groupSymsStore'

let store, ahead
beforeEach(() => {
  vi.useFakeTimers()
  st.log.length = 0; st.answer = false
  store = createGroupSymsStore({ A: 'NVDA' }); ahead = createAheadWrites(store)
})
afterEach(() => { vi.useRealTimers() })
const press = (sym, o) => pressGroup(ahead, store, 'A', sym, () => { st.log.push(['write', sym]); store.set(v => ({ ...v, A: sym })) }, { onDecided: () => st.log.push(['noted']), ...o })
const SWAP = { swap: true }

test('G1 decided, noted, written', () => {
  expect(press('AMD')).toBe(false)
  expect(st.log).toEqual([['decide', 'chart:A', 'AMD', SWAP], ['noted'], ['write', 'AMD']])
})
test('G2 a swap is written after its frame', () => {
  st.answer = 'applied'
  expect(press('AMD')).toBe('applied')
  expect([st.log.length, store.get().A, ahead.showing('A')]).toEqual([2, 'NVDA', 'AMD'])
  vi.runAllTimers()
  expect([st.log.at(-1), store.get().A]).toEqual([['write', 'AMD'], 'AMD'])
})
test('G3 the same ticker again', () => {
  st.answer = 'applied'
  press('AMD'); st.log.length = 0
  expect(press('AMD', { repeat: true })).toBe(null)
  expect(st.log).toEqual([])
  vi.runAllTimers(); st.log.length = 0
  expect(press('AMD', { repeat: true })).toBe(false)
  expect(st.log).toEqual([['noted'], ['write', 'AMD']])
})
test('G4 back to the ticker the store still holds', () => {
  st.answer = 'applied'
  press('AMD'); st.log.length = 0; st.answer = false
  press('NVDA')
  expect(st.log).toEqual([['write', 'AMD'], ['decide', 'chart:A', 'NVDA', SWAP], ['noted'], ['write', 'NVDA']])
  expect(store.get().A).toBe('NVDA')
})
test('G6 the ticker a waiting swap shows', () => {
  st.answer = 'applied'
  press('AMD'); st.log.length = 0
  press('AMD')
  expect(st.log.filter(l => l[0] === 'decide')).toEqual([])
})
test('G5 what the host says of the press', () => {
  press('AMD', { freshen: false, press: 'click' })
  expect(st.log[0]).toEqual(['decide', 'chart:A', 'AMD', { swap: true, freshen: false, press: 'click' }])
})
