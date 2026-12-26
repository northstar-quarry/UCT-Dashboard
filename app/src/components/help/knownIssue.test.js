// The one line a member is told up front when something is known to be wrong (knownIssue.js).
import { describe, expect, it } from 'vitest'
import { knownIssueLine } from './knownIssue'

describe('knownIssueLine', () => {
  it('says nothing when nothing is known', () => {
    expect(knownIssueLine(null)).toBe('')
    expect(knownIssueLine(undefined)).toBe('')
    expect(knownIssueLine({})).toBe('')
    expect(knownIssueLine({ notice: null, components: [] })).toBe('')
  })

  it('says nothing when every part is working', () => {
    expect(knownIssueLine({ components: [{ name: 'Charts', status: 'operational' }, { name: 'Alerts', status: 'operational', detail: 'Fine' }] })).toBe('')
  })

  it('the owner’s notice is the line, as written', () => {
    expect(knownIssueLine({ notice: { text: '  Charts are slow right now. We are on it.  ' } })).toBe('Charts are slow right now. We are on it.')
  })

  it('the notice comes before a part that is not working', () => {
    const status = { notice: { text: 'We know about the alerts.' }, components: [{ name: 'Charts', status: 'degraded', detail: 'Slow' }] }
    expect(knownIssueLine(status)).toBe('We know about the alerts.')
  })

  it('with no notice: the first part that is not working, in the status board’s own words', () => {
    const status = { components: [
      { name: 'Sign in', status: 'operational' },
      { name: 'Charts', status: 'degraded', detail: ' Prices are delayed ' },
      { name: 'Alerts', status: 'down', detail: 'Not sending' },
    ] }
    expect(knownIssueLine(status)).toBe('Charts: Prices are delayed')
  })

  it('a part with no words of its own still gets a line', () => {
    expect(knownIssueLine({ components: [{ name: 'Alerts', status: 'down' }] })).toBe('Alerts: not working as it should. We are looking into it.')
  })

  it('reads past entries that are not parts', () => {
    expect(knownIssueLine({ components: [null, { status: 'down' }, { name: 'Flow' }, { name: 'Charts', status: 'down', detail: 'Blank' }] })).toBe('Charts: Blank')
    expect(knownIssueLine({ components: 'down' })).toBe('')
  })
})
