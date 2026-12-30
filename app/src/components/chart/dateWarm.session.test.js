// (2026-12-28, the design-7 cloud A/A rows: every one of the 20 staged intraday date jumps) THE DATE BOX READS AHEAD IN THE
// SESSION THE CHART SHOWS. A read ahead that named no session was a regular-hours read: where the page's own rows answered it
// (network `_windowFromHeld`, which gives regular-hours rows and only to a regular-hours read) an extended-hours chart was
// painted without its extended bars, and the chart's own read then put them in: the view moved.
import { describe, it, expect, vi } from 'vitest'
import { createDateWarm } from './dateWarm'

const NOW = Date.UTC(2026, 11, 10, 17, 0)
const DAY = Date.UTC(2026, 8, 15)
describe('the date box reads ahead in the session the chart shows', () => {
  for (const [ext, session] of [[true, 'eth'], [false, 'rth']]) it(`showExtended ${ext}: '${session}', for the front row and the row beside it`, () => {
    const asks = []
    const store = { primeLake: vi.fn(), ensure: vi.fn((key, o) => { asks.push([key, o]); return Promise.resolve({}) }) }
    const w = createDateWarm({ store: () => store, enabled: true, touch: () => false, now: () => NOW })
    w.draft(DAY, { sym: 'AAA', neighbors: ['BBB'], tfs: ['5', '60'], tf: '5', showExtended: ext })
    expect(asks.map(([k]) => k.slice(0, 5)), 'NON-VACUITY: both read ahead').toEqual(['AAA_5', 'BBB_5'])
    expect(asks.map(([, o]) => o.session)).toEqual([session, session])
  })
})
