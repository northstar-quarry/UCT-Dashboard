// ⭐⭐ (2026-12-13, canary2 strategy-010) THE FOLD NEVER CUTS A BULLETED LIST: two bullets of five stayed in view and three went
// under "More about this". A list, and the sentence that introduces it, is shown whole or folded whole.
import { describe, expect, it } from 'vitest'
import { foldReply, partsOf } from './foldReply'

const LIST = 'It tracks five conditions, each shown as a row:\n'
  + '- Price above the 50-day average, green when it holds.\n'
  + '- The 50-day above the 200-day, so the trend is up.\n'
  + '- Relative strength at a new high against SPY over a year.\n'
  + '- Volume on breakout days at least 40% above its average.\n'
  + '- A tight weekly close within 1.5% of the week before.\n'
const LEAD = 'This draws a trend template checklist in a table in the top right corner of the chart. '
  + 'Each row turns green when its rule holds on the newest bar and red when it does not, so you can read the setup at a glance. '
  + 'The score in the last row counts how many rules hold, out of five. '
const TAIL = '\nI assumed the 50 and 200 day simple averages and a one year window for relative strength, all changeable in the settings. '
  + 'The table reads daily values, so on an intraday chart it shows the last finished day. '
  + 'Want an alert when all five hold?'

describe('a bulleted list is one part of a reply', () => {
  it('the list and its introducing sentence are one part', () => {
    const parts = partsOf(LEAD + LIST + TAIL)
    const list = parts.filter((p) => p.includes('- Price above'))
    expect(list).toHaveLength(1)
    expect(list[0]).toContain('It tracks five conditions')
    expect(list[0]).toContain('- A tight weekly close')
  })

  it('⭐ a long reply folds around the list, never through it', () => {
    const { text, more } = foldReply(LEAD + LIST + TAIL)
    const bulletsIn = (s) => (s.match(/^- /gm) || []).length
    expect([bulletsIn(text), bulletsIn(more)].sort()).toEqual([0, 5])
    expect((text + more).replace(/\s+/g, '')).toHaveLength((LEAD + LIST + TAIL).replace(/\s+/g, '').length)
  })

  it('CONTROL: a reply with no list is split into sentences as before', () => {
    expect(partsOf('One. Two. Three?')).toEqual(['One. ', 'Two. ', 'Three?'])
  })
})
