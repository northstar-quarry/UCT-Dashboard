// A rule is asked about until every stock has been checked, and then no more.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { setDeskHidden } from '../../../../lib/deskVisibility'
import { useOwnList, useOwnRules, useOwnWhy } from '../useOwnRules'

const A = { handle: 'h-a', name: 'A', rule: 'close > sma(10)', lines: [] }, B = { handle: 'h-b', name: 'B', rule: 'close > sma(20)', lines: [] }
const AB = [A, B], JUST_A = [A], NONE = []
let say, asked
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
beforeEach(() => {
  vi.useFakeTimers(); asked = []
  globalThis.fetch = vi.fn(async (u, o) => { asked.push([String(u), JSON.parse(o.body)]); return say(asked.length) })
})
afterEach(() => { setDeskHidden(false); vi.useRealTimers() })
const pass = ms => act(() => vi.advanceTimersByTimeAsync(ms))
const run = (checked, more) => ({ state: 'running', checked, of: 100, found: 3, ...more })
const done = more => ({ state: 'done', checked: 100, of: 100, found: 7, day: 20261224, ...more })

test('it asks once a second, says how far it is, and stops when it is done', async () => {
  say = n => json({ rules: [n < 3 ? { handle: 'h-a', ...run(n * 40) } : { handle: 'h-a', ...done() }] })
  const { result } = renderHook(() => useOwnRules(JUST_A))
  expect(result.current.done).toBe(false)
  await pass(0)
  expect(result.current).toMatchObject({ done: false, known: true, checked: 40, of: 100, found: 3 })
  await pass(1000); await pass(1000)
  expect(result.current).toMatchObject({ done: true, day: 20261224, found: 7 })
  await pass(10_000)
  expect(asked).toHaveLength(3)
  expect(asked[0]).toEqual(['/api/screener/rules/run', { rules: [{ rule: A.rule, name: 'A' }] }])
})
test('of two rules the one furthest behind is told, and no count of either', async () => {
  say = () => json({ rules: [{ handle: 'h-a', ...done() }, { handle: 'h-b', state: 'waiting', checked: 0, of: 0, why: 'Next in line.' }] })
  const { result } = renderHook(() => useOwnRules(AB))
  await pass(0)
  expect(result.current).toMatchObject({ done: false, waiting: 'Next in line.', found: null })
})
test('stocks a rule could not judge are said from a tenth of the market on, once it is done', async () => {
  say = () => json({ rules: [{ handle: 'h-a', ...done({ missing: 4, unjudged: 5 }) }] })
  const few = renderHook(() => useOwnRules(JUST_A))
  await pass(0)
  expect(few.result.current).toMatchObject({ done: true, unsure: null })
  few.unmount(); say = () => json({ rules: [{ handle: 'h-a', ...done({ missing: 4, unjudged: 5 }) }, { handle: 'h-b', ...done({ missing: 4, unjudged: 36 }) }] })
  const many = renderHook(() => useOwnRules(AB))
  await pass(0)
  expect(many.result.current.unsure).toBe('40 of 100 stocks could not be checked: too little price history, or no price that day.')
  many.unmount(); say = () => json({ rules: [{ handle: 'h-a', ...done({ unjudged: 90 }) }, { handle: 'h-b', ...run(20) }] })
  const going = renderHook(() => useOwnRules(AB))
  await pass(0)
  expect(going.result.current.unsure).toBeNull()
})
test('a refusal is said at once; a server that is down is tried again first', async () => {
  say = () => json({ detail: 'There is no word "foo".' }, 400)
  const one = renderHook(() => useOwnRules(JUST_A))
  await pass(0)
  expect(one.result.current.failed).toBe('There is no word "foo".')
  one.unmount(); asked = []; say = () => json({}, 502)
  const two = renderHook(() => useOwnRules(JUST_A))
  await pass(0)
  expect(two.result.current.failed).toBeNull()
  await pass(10_000)
  expect(two.result.current.failed).toBe('This scan could not be checked just now.')
  expect(asked).toHaveLength(4)
  say = () => json({ rules: [{ handle: 'h-a', ...done() }] })
  await act(async () => two.result.current.again()); await pass(0)
  expect(two.result.current).toMatchObject({ done: true, failed: null })
})
test('nothing is asked out of sight, nor after it is closed, nor for no rules', async () => {
  say = () => json({ rules: [{ handle: 'h-a', ...run(1) }] })
  setDeskHidden(true)
  const { unmount } = renderHook(() => useOwnRules(JUST_A))
  await pass(5000)
  expect(asked).toHaveLength(0)
  setDeskHidden(false); await pass(1000)
  expect(asked).toHaveLength(1)
  unmount(); await pass(5000)
  expect(asked).toHaveLength(1)
  expect(renderHook(() => useOwnRules(NONE)).result.current.done).toBe(true)
  expect(asked).toHaveLength(1)
})
test('a list read before the newest day was checked is read again, once', async () => {
  say = n => json({ rules: [n < 2 ? { handle: 'h-a', ...run(50) } : { handle: 'h-a', ...done() }] })
  const reask = vi.fn()
  const { result, rerender } = renderHook(({ joins }) => useOwnList(JUST_A, joins, reask), { initialProps: { joins: [{ def_hash: 'h-a', as_of: null, applied: false }] } })
  await pass(0)
  expect(result.current.unread).toBe(true)
  expect(reask).not.toHaveBeenCalled()
  await pass(1000)
  expect(reask).toHaveBeenCalledTimes(1)
  rerender({ joins: [{ def_hash: 'h-a', as_of: 20261223, applied: true }] }); await pass(0)
  expect(result.current.unread).toBe(false)
  expect(reask).toHaveBeenCalledTimes(1)
})
test('a list already read on that day is left alone', async () => {
  say = () => json({ rules: [{ handle: 'h-a', ...done() }] })
  const reask = vi.fn(), joins = [{ def_hash: 'h-a', as_of: '2026-12-24', applied: true }]
  renderHook(() => useOwnList(JUST_A, joins, reask))
  await pass(0)
  expect(reask).not.toHaveBeenCalled()
})
test('the days are asked for the stock it stops on', async () => {
  say = () => json({ rules: [{ day: 20261224, parts: [{ text: 'Close above', days: [], n: 0 }] }] })
  const { result, rerender } = renderHook(({ t }) => useOwnWhy(JUST_A, t), { initialProps: { t: 'AAA' } })
  await pass(100); rerender({ t: 'BBB' }); await pass(300)
  expect(asked.map(a => a[1].symbol)).toEqual(['BBB'])
  expect(result.current['h-a'].parts[0].text).toBe('Close above')
  rerender({ t: 'CCC' })
  expect(result.current).toBeNull() // never the last stock's days
})
