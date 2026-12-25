import { describe, expect, it } from 'vitest'
import { shareBaseNote } from './ownershipModel'

describe('shareBaseNote: a percent measured on another share count', () => {
  it('says both figures for a company with several share classes (SPCX)', () => {
    const s = shareBaseNote(66.2721, 3886196887, 13174187298)
    expect(s).toContain('measured on 5.86B shares')
    expect(s).toContain('3.89B shares the filers hold are 29.5% of the 13.17B shares outstanding')
  })

  it('says nothing when the two agree, or when a figure is missing', () => {
    expect(shareBaseNote(67.9349, 16433452736, 24000000000)).toBeNull()
    expect(shareBaseNote(67.0383, 100225718, 149505248)).toBeNull()
    expect(shareBaseNote(66.3, null, 13174187298)).toBeNull()
    expect(shareBaseNote(null, 1, 2)).toBeNull()
    expect(shareBaseNote(40, 5e9, 1e9)).toBeNull()
  })
})
