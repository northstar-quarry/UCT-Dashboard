// (2026-12-06, Deepvue h2h round 2 item 1) the chart check's verdict is said, and a failed script offers a fix turn
import { describe, it, expect } from 'vitest'
import { scriptCheckLine, fixRequest, scriptNeedsFixing } from './scriptAnswer'

describe('the chart check verdict and the fix turn', () => {
  it('says pass and fail plainly', () => {
    expect(scriptCheckLine({ runs: true })).toMatch(/passed/)
    expect(scriptCheckLine({ runs: false, errors: ['x'] })).toMatch(/did not pass/)
    expect(scriptCheckLine({ checking: true })).toMatch(/not finished/)
  })
  it('asks for a fix with what the check said', () => {
    const s = { runs: false, errors: ['runtime:limit: 200,037 steps'] }
    expect(scriptNeedsFixing(s)).toBe(true)
    expect(fixRequest(s)).toContain('runtime:limit: 200,037 steps')
    expect(fixRequest({ runs: false, errors: [] })).toBe('Fix the script so it passes the chart check.')
  })
})
