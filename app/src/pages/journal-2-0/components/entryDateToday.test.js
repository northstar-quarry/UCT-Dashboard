// The trade forms default to today and refuse a later day. UTC is already tomorrow from 7 pm in New York, which is when a
// trader logs the day, so a form that reads the clock in UTC files the trade under a day that has not happened.
import { describe, expect, it } from 'vitest'
import { todayET } from '../lib/calendar'

const SOURCE = import.meta.glob(['./*Modal.jsx', './options/*Modal.jsx'], { query: '?raw', import: 'default', eager: true })
const FORMS = ['AddPositionModal', 'AddTradeModal', 'ClosePositionModal', 'options/AddOptionStrategyModal', 'options/CloseOptionStrategyModal']

describe('today, in the trade forms', () => {
  it('is the New York day in the evening', () => {
    expect(todayET(new Date('2026-12-23T01:30:00Z'))).toBe('2026-12-22')
  })
  it.each(FORMS)('%s reads that day and never the UTC one', (form) => {
    const src = SOURCE[`./${form}.jsx`]
    expect(src).toMatch(/useState\([^\n]*todayET\(\)\)/)
    expect(src).not.toMatch(/new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/)
  })
})
