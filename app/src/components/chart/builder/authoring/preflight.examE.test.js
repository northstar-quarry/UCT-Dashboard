// 2026-12-06 exam class E: a capital M is months, never a minute chart (the server holds the same:
// tests/test_exam_classes_dec6b.py::test_E_*)
import { describe, expect, it } from 'vitest'
import { preflight, GATE_TIMEFRAME } from './preflight'

const DAILY = { sym: 'AAPL', tf: 'D' }

describe('exam class E: months, not minutes', () => {
  it.each(['Plot the 6M high as a line', 'Mark the 12M high and low', 'Plot the 1M high'])('%s goes to the model', (ask) => {
    expect(preflight(ask, DAILY)).toBe(null)
  })
  it.each(['plot the 5m high', 'use 15 min bars'])('CONTROL: %s is another timeframe', (ask) => {
    expect(preflight(ask, DAILY)?.gate).toBe(GATE_TIMEFRAME)
  })
})
