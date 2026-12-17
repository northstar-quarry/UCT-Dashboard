// app/src/lib/releaseTime.test.js
import { describe, it, expect } from 'vitest'
import { releaseTime } from './releaseTime'

describe('releaseTime', () => {
  it('a usual time reads as an estimate, in New York time whatever the viewer\'s zone', () => {
    expect(releaseTime('2026-12-18T16:15-05:00', 'usual')).toEqual({
      text: '~4:15 PM', title: 'Usually out about 4:15 PM ET, from its recent results filings' })
    expect(releaseTime('2027-07-22T07:00-04:00', 'usual').text).toBe('~7:00 AM')
    expect(releaseTime('2026-12-18T21:15:00Z', 'usual').text).toBe('~4:15 PM')
  })
  it('a stated time has no tilde', () => {
    expect(releaseTime('2026-12-18T16:30-05:00', undefined)).toEqual({ text: '4:30 PM', title: 'Out at 4:30 PM ET' })
  })
  it.each([null, undefined, '', 'x', '2026-12-18T16:15', 42])('nothing to show for %j', (v) => {
    expect(releaseTime(v, 'usual')).toBeNull()
  })
})
