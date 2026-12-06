// FRESH OR ABSENT (REF-SHIFT-1206 side finding): the price / indicator alert books are re-read before a model turn only
// when the request is routed to the alerts group (refreshContext groups). A request routed elsewhere used to publish the
// book as it was last read: an alert made since (from a chart menu, another tab) was missing, and the model was shown
// that old list as if it were current. Now a book is published only when it was read for THIS request; otherwise its
// entries are left out and the library entry says so (alert.list / indicatorAlert.list read it now).
// Real panel (mountCase), scripted model; the alert arrives on the server between turns.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { mountCase } from './qa/capabilityRegression/testing/harness'
import { buildContext, _resetRefreshClock } from './capabilities'
import { NOT_REREAD } from './capabilities/alert'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const AAPL = { id: 'al-aapl', sym: 'AAPL', target_price: 150, direction: 'above' }
const NVDA = { id: 'al-nvda', sym: 'NVDA', target_price: 90, direction: 'below' }
const ALERTS_TURN = 'tell me whether the alerts I have going make sense for this market'     // routed to the alerts group
const OTHER_TURN = 'what does relative strength mean for a stock'                           // routed elsewhere
const bodies = (m) => m.p.st.calls.filter(c => c[1] === '/api/agent/turn').map(c => c[2])
const syms = (body, key = 'alerts') => (body.context[key] || []).map(a => a.symbol)
const library = (body, key = 'alertLibrary') => (body.context[key] || [])[0] || null

async function twoTurns(second, { seed = { alerts: [AAPL] }, arrive, board = 'ONE' } = {}) {
  const m = mountCase(board, { seed })
  m.p.st.envelopes.push(m.p.env('answer', [], 'ok'), m.p.env('answer', [], 'ok'))
  await m.say(ALERTS_TURN)
  arrive(m)                                                         // made elsewhere, between the turns
  await m.say(second)
  const [b1, b2] = bodies(m)
  expect(b1 && b2).toBeTruthy()
  return [b1, b2]
}

describe('alert books in the model context are fresh or absent', () => {
  it('a request routed AWAY from alerts never shows the old price-alert book as current', async () => {
    const [b1, b2] = await twoTurns(OTHER_TURN, { arrive: (m) => { m.st.alerts = [{ ...m.st.alerts[0], ...NVDA }, ...m.st.alerts] } })
    expect(syms(b1)).toEqual(['AAPL'])
    // before: ['AAPL'] (NVDA missing, shown as the member's book). Now: left out, and the library says it was not read
    expect(b2.context.alerts).toBeUndefined()
    expect(library(b2)).toMatchObject({ status: NOT_REREAD })
    expect(library(b2)).not.toHaveProperty('active')
  }, 30000)

  it('control: a request routed TO alerts re-reads the book and shows the new alert', async () => {
    const [, b2] = await twoTurns('explain how my alerts work during earnings season', { arrive: (m) => { m.st.alerts = [{ ...m.st.alerts[0], ...NVDA }, ...m.st.alerts] } })
    expect(syms(b2).sort()).toEqual(['AAPL', 'NVDA'])
    expect(library(b2)).toMatchObject({ active: 2 })
  }, 30000)

  it('the indicator-alert book follows the same rule', async () => {
    const RSI = { id: 101, sym: 'AAPL', indicator: 'rsi', condition: 'crosses_above', threshold: 70, tf: 'D' }
    const [b1, b2] = await twoTurns(OTHER_TURN, {
      board: 'ONE_DEFAULT_IA', seed: { alerts: [AAPL], indicatorAlerts: [RSI] },
      arrive: (m) => { m.st.ialerts = [...m.st.ialerts, { ...m.st.ialerts[0], id: 102, sym: 'NVDA' }] },
    })
    expect(syms(b1, 'indicatorAlerts')).toEqual(['AAPL'])
    expect(b2.context.indicatorAlerts).toBeUndefined()
    expect(library(b2, 'indicatorAlertLibrary')?.status).toMatch(/not read for this request/)
  }, 30000)

  it('with no re-read at all (a path that never refreshes), a cached book is published as before', async () => {
    const m = mountCase('ONE', { seed: { alerts: [AAPL] } })
    m.p.st.envelopes.push(m.p.env('answer', [], 'ok'))
    await m.say(ALERTS_TURN)                                        // fills the cache
    _resetRefreshClock()
    const { context } = buildContext(m.h, { surface: 'charts', message: '' })
    expect((context.alerts || []).map(a => a.symbol)).toEqual(['AAPL'])
  }, 30000)
})
