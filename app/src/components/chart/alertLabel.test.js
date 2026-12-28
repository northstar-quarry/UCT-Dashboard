import { describe, it, expect } from 'vitest'
import { friendlyIndicatorLabel, isUserAddressLabel, headline } from './alertLabel'
import { plainFaultSentence } from './alertState'

const rows = [
  { def_id: 'u_88083e00787b', definition: { meta: { name: 'Pocket Pivot' }, plots: [{ key: 'value', title: 'Value' }] } },
  { def_id: 'u_aaaaaaaaaaaa', definition: { meta: { shortName: 'MyBands' }, plots: [{ key: 'up', title: 'Upper' }, { key: 'dn', title: 'Lower' }] } },
]

describe('friendlyIndicatorLabel: a member\'s formula by name, never its id', () => {
  it('names a one-plot formula', () => {
    expect(friendlyIndicatorLabel('u_88083e00787b.value', rows)).toBe('Pocket Pivot')
  })
  it('names a several-plot formula with its plot title', () => {
    expect(friendlyIndicatorLabel('u_aaaaaaaaaaaa.dn', rows)).toBe('MyBands · Lower')
  })
  it('a formula not loaded (or deleted) reads "Custom indicator"', () => {
    expect(friendlyIndicatorLabel('u_bbbbbbbbbbbb.value', rows)).toBe('Custom indicator')
    expect(friendlyIndicatorLabel('u_bbbbbbbbbbbb.signal', null)).toBe('Custom indicator · signal')
  })
  it('a builtin label is untouched', () => {
    expect(isUserAddressLabel('RSI(14)')).toBe(false)
    expect(friendlyIndicatorLabel('RSI(14)', rows)).toBe('RSI(14)')
  })
  it('headline keeps the manager\'s shape', () => {
    expect(headline({ instance_label: 'RSI(14)', condition: 'above', threshold: 70, tf: 'D' })).toBe('RSI(14) above @ 70 · D')
  })
})

describe('plainFaultSentence: one plain sentence per fault family', () => {
  const cases = [
    ['runtime:server-engine-mismatch … (a deploy is in progress), so nothing is computed) [gate:server-run]', 'Paused while we update. It starts again on its own.'],
    ['Withheld: request.security — skipped at line 4. This alert resumes when the value is computable.', 'Paused: this indicator can\'t be worked out on the server right now. It starts again on its own.'],
    ['rsi has no value on the bars stored for this timeframe yet — not enough history', 'Waiting for enough price history on this timeframe. It starts on its own.'],
    ['no stored bars for AMD on D', 'No price data for this symbol on this timeframe yet.'],
    ['the alert\'s address resolves to nothing on this chart', 'The indicator this alert watches is no longer on your chart. Add it back, or delete this alert.'],
    ['ta.foo is not supported in an alert [gate:shape]', 'This indicator can\'t run as an alert. Change it on the chart, or delete this alert.'],
    ['ZoneInfoNotFoundError: No time zone found with key America/New_York', 'Paused by a problem on our side. We\'re on it; there is nothing for you to do.'],
  ]
  it.each(cases)('%s', (detail, said) => { expect(plainFaultSentence('needs_attention', detail)).toBe(said) })
  it('no detail still says it is not firing', () => {
    expect(plainFaultSentence('needs_attention', null)).toMatch(/not firing/)
    expect(plainFaultSentence('error', '')).toMatch(/not firing/)
  })
})
