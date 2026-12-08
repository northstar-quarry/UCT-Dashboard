// 2026-12-06 exam class E: a capital M is months, never a minute chart (the server holds the same:
// tests/test_exam_classes_dec6b.py::test_E_*)
import { describe, expect, it } from 'vitest'
import { preflight, GATE_TIMEFRAME } from './preflight'

const DAILY = { sym: 'AAPL', tf: 'D' }

describe('exam class E: months, not minutes', () => {
  it.each(['Plot the 6M high as a line', 'Mark the 12M high and low', 'Plot the 1M high'])('%s goes to the model', (ask) => {
    expect(preflight(ask, DAILY)).toBe(null)
  })
  it.each(['Plot the 6m high as a line', 'mark the 3m low and the 12m high', 'plot the 6m rsi'])(
    '%s (a bare lowercase m, diag 262168a) goes to the model', (ask) => {
      expect(preflight(ask, DAILY)).toBe(null)
    })
  it.each(['plot RSI on 5m bars', 'use the 5m high', 'use 15 min bars', 'plot the 5 minute high'])('CONTROL: %s is another timeframe', (ask) => {
    expect(preflight(ask, DAILY)?.gate).toBe(GATE_TIMEFRAME)
  })
})
