// app/src/components/chart/builder/studio/notIncludedOnce.test.js
//
// (2026-12-22) ONE "Not included" LIST, EACH LEFT-OUT PART ONCE. The door can send the line twice in one reply (the
// writer's own short one, then UCT's with its reason). The dock listed the first and left the second in the text
// under it. Fixtures are written for this file.
import { describe, it, expect } from 'vitest'
import { splitDoesNot } from './plainWords'
import { dockPlain, dockText } from './dockText'

const TWICE = 'Two bands sit around the last close. Lookback (20) can be changed in the settings. '
  + 'Not included: a machine-learning forecast. '
  + 'Not included: a machine-learning forecast of next week\'s close: UCT does not forecast prices. '
  + 'Want a wider band as well?'

describe('a left-out part the reply says twice is listed once', () => {
  it('keeps the wording that says more (its reason), and neither sentence stays in the text', () => {
    const out = splitDoesNot(TWICE)
    expect(out.doesNot).toEqual(['A machine-learning forecast of next week\'s close: UCT does not forecast prices'])
    expect(out.lead).toBe('Two bands sit around the last close. Lookback (20) can be changed in the settings. Want a wider band as well?')
  })

  it('is one line in what the dock shows of a JavaScript build', () => {
    const entry = { kind: 'script-js', said: TWICE, lines: [], jsScript: { runs: true } }
    const plain = dockPlain(entry, { current: true })
    expect(plain.match(/Not included/g)).toHaveLength(1)
    expect(plain.match(/machine-learning/g)).toHaveLength(1)
    expect(dockText(entry, { current: true }).notIncluded).toHaveLength(1)
  })

  it('reads a repeat in other words as the same part (whole / entire, singular / plural)', () => {
    const out = splitDoesNot('Arrows mark each breakout. Not included: a scan of the whole stock market. '
      + 'Not included: scans of the entire stock market: an indicator reads one chart plus a few other symbols.')
    expect(out.doesNot).toEqual(['Scans of the entire stock market: an indicator reads one chart plus a few other symbols'])
    expect(out.lead).toBe('Arrows mark each breakout.')
  })

  it('drops a reason given as its own item when the second sentence carries it', () => {
    const out = splitDoesNot('Three bars are drawn. Not included: open interest at each strike; UCT holds only these three levels. '
      + 'The bars sit right of the last candle. '
      + 'Not included: open interest at each strike (UCT holds only the three levels, not a chain by strike).')
    expect(out.doesNot).toEqual(['Open interest at each strike (UCT holds only the three levels, not a chain by strike)'])
    expect(out.lead).toBe('Three bars are drawn. The bars sit right of the last candle.')
  })
})

describe('controls: nothing a member needs is merged away', () => {
  it('two sentences about DIFFERENT parts are one list of two', () => {
    const out = splitDoesNot('The lines are drawn. Not included: alerts on the crossing. Not included: order book depth: UCT holds no order book. Want the alerts added?')
    expect(out.doesNot).toEqual(['Alerts on the crossing', 'Order book depth: UCT holds no order book'])
    expect(out.lead).toBe('The lines are drawn. Want the alerts added?')
  })

  it('parts of ONE sentence are never merged, however alike', () => {
    const out = splitDoesNot('Done. Not included: alerts on the upper band; alerts on the upper band and the lower band.')
    expect(out.doesNot).toEqual(['Alerts on the upper band', 'Alerts on the upper band and the lower band'])
    // ...also when another sentence follows: only a part of ANOTHER sentence can say one again
    const two = splitDoesNot('Done. Not included: alerts on the upper band; alerts on the upper band and the lower band. Not included: order book depth: UCT holds no order book.')
    expect(two.doesNot).toEqual(['Alerts on the upper band', 'Alerts on the upper band and the lower band', 'Order book depth: UCT holds no order book'])
  })

  it('one sentence reads exactly as before', () => {
    expect(splitDoesNot('Built the split. Not included: no tick data; the order book.')).toEqual({ lead: 'Built the split.', doesNot: ['Tick data', 'The order book'] })
    expect(splitDoesNot('Built the split.')).toEqual({ lead: 'Built the split.', doesNot: [] })
  })

  it('a sentence that only uses the words is not a list', () => {
    const plain = 'A total line is not included yet. Want one?'
    expect(splitDoesNot(plain)).toEqual({ lead: plain, doesNot: [] })
  })
})
