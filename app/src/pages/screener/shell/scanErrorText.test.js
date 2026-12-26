import { describe, it, expect } from 'vitest'
import { scanErrorText, scanErrorReportable } from './scanErrorText'

describe('scanErrorText', () => {
  it('words every failure from its status and never echoes the server detail', () => {
    const e = (status) => Object.assign(new Error("ValueError: unknown filter 'xyz'"), { status })
    expect(scanErrorText(e(400))).toBe("This scan couldn't run as set. One of the filters can't be applied. Remove the last chip you added, or Reset.")
    expect(scanErrorText(e(422))).toBe(scanErrorText(e(400)))
    expect(scanErrorText(e(402))).toBe('Running scans requires a paid plan.')
    expect(scanErrorText(e(429))).toBe('Too many scans at once. Wait a few seconds, then Retry.')
    expect(scanErrorText(e(503))).toBe("The screener couldn't run this scan right now.")
    expect(scanErrorText(new TypeError('Failed to fetch'))).toBe("The screener couldn't run this scan right now.")
  })

  it('"Report this" is offered for a failure and for a scan the server could not apply, never for sign in, plan or pace', () => {
    const e = (status) => Object.assign(new Error('x'), { status })
    expect([500, 503, 400, 422].map((s) => scanErrorReportable(e(s)))).toEqual([true, true, true, true])
    expect(scanErrorReportable(new TypeError('Failed to fetch'))).toBe(true)
    expect([401, 402, 403, 429].map((s) => scanErrorReportable(e(s)))).toEqual([false, false, false, false])
  })
})
