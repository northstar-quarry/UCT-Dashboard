// app/src/pages/charts/tfIdle.test.js — the press's idle slot (tfIdle.js)
//   I1 everything asked for before the slot runs in ONE idle callback, after the asking task
//   I2 an idle period that never comes: the batch runs by TF_IDLE_MAX_WAIT_MS
//   I3 a cancelled entry never runs; the last one cancelled releases the slot
//   I4 a hidden document runs it at once
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { afterIdle, TF_IDLE_MAX_WAIT_MS } from './tfIdle'

let idle
beforeEach(() => {
  vi.useFakeTimers()
  idle = []
  vi.stubGlobal('requestIdleCallback', (cb) => { idle.push(cb); return idle.length })
  vi.stubGlobal('cancelIdleCallback', (id) => { idle[id - 1] = null })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete document.hidden })

test('I1 one idle callback runs every entry, none in the asking task', () => {
  const ran = []
  afterIdle(() => ran.push('a'))
  afterIdle(() => ran.push('b'))
  expect(ran).toEqual([])
  expect(idle.length, 'one slot for both').toBe(1)
  idle[0]()
  expect(ran).toEqual(['a', 'b'])
  vi.advanceTimersByTime(TF_IDLE_MAX_WAIT_MS * 2)
  expect(ran, 'the backstop ran them again').toEqual(['a', 'b'])
})

test('I2 no idle period: the batch runs by the bound', () => {
  const ran = []
  afterIdle(() => ran.push('a'))
  vi.advanceTimersByTime(TF_IDLE_MAX_WAIT_MS - 1)
  expect(ran).toEqual([])
  vi.advanceTimersByTime(1)
  expect(ran).toEqual(['a'])
})

test('I3 a cancelled entry never runs', () => {
  const ran = []
  const c = afterIdle(() => ran.push('a'))
  afterIdle(() => ran.push('b'))
  expect(c()).toBe(true)
  expect(c()).toBe(false)
  vi.advanceTimersByTime(TF_IDLE_MAX_WAIT_MS)
  expect(ran).toEqual(['b'])
  const d = afterIdle(() => ran.push('c'))
  d()
  expect(idle.at(-1), 'the slot was not released').toBeNull()
})

test('I4 a hidden document runs it at once', () => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
  const ran = []
  afterIdle(() => ran.push('a'))
  expect(ran).toEqual(['a'])
})
