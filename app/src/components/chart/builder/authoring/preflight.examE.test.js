// 2026-12-06 exam class E: a capital M is months, never a minute chart (the server holds the same:
// tests/test_exam_classes_dec6b.py::test_E_*)
import { describe, expect, it } from 'vitest'
import { preflight } from './preflight'

const DAILY = { sym: 'AAPL', tf: 'D' }

describe('exam class E: months, not minutes', () => {
  it.each(['Plot the 6M high as a line', 'Mark the 12M high and low', 'Plot the 1M high'])('%s goes to the model', (ask) => {
    expect(preflight(ask, DAILY)).toBe(null)
  })
  it.each(['Plot the 6m high as a line', 'mark the 3m low and the 12m high', 'plot the 6m rsi'])(
    '%s (a bare lowercase m, diag 262168a) goes to the model', (ask) => {
      expect(preflight(ask, DAILY)).toBe(null)
    })
  // ⭐⭐ (2026-12-11, lane L) these pinned the word-matched lower-timeframe refusal (the bug): a named timeframe, minutes
  // included, reaches the model now and the post-call scope gates bound what is built
  it.each(['plot RSI on 5m bars', 'use the 5m high', 'use 15 min bars', 'plot the 5 minute high'])('%s (minutes) goes to the model too', (ask) => {
    expect(preflight(ask, DAILY)).toBe(null)
  })
})
