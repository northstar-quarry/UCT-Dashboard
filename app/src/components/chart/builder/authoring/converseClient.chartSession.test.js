// (2026-12-24) The chart's session view on the wire: the door's self-check reads the bars this view draws
// (api/services/door_chart_view.py). Absent = an older client = the chart default on the server.
import { describe, it, expect } from 'vitest'
import { converseBody } from './converseClient'
import { newAuthoringState } from './authoringState'
import { sessionOfSettings } from '../studio/useIndicatorConversation'

const body = (gateCtx) => converseBody({ message: 'RSI 14', state: newAuthoringState(), gateCtx })

describe('chart.session', () => {
  it('rides beside sym and tf for each view', () => {
    expect(body({ symbol: 'AAPL', tf: '60', session: 'extended' }).chart).toEqual({ sym: 'AAPL', tf: '60', session: 'extended' })
    expect(body({ symbol: 'AAPL', tf: '5', session: 'regular' }).chart).toEqual({ sym: 'AAPL', tf: '5', session: 'regular' })
  })

  it('is left out when the window does not know it, or sent something else (control)', () => {
    expect(body({ symbol: 'AAPL', tf: '60' }).chart).toEqual({ sym: 'AAPL', tf: '60' })
    expect(body({ symbol: 'AAPL', tf: '60', session: 'eth' }).chart).toEqual({ sym: 'AAPL', tf: '60' })
    expect(body({ symbol: 'AAPL', tf: '60', session: null }).chart).toEqual({ sym: 'AAPL', tf: '60' })
  })

  it('is the chart view of the settings the studio holds (extended unless turned off)', () => {
    expect(sessionOfSettings({ extendedHoursShading: true })).toBe('extended')
    expect(sessionOfSettings({ extendedHoursShading: false })).toBe('regular')
    expect(sessionOfSettings({})).toBe('extended')            // the chart default
    expect(sessionOfSettings(null)).toBe(null)                 // no settings: nothing said, the server's default
  })
})
