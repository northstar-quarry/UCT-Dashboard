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
import { mountCase, faithful } from './qa/capabilityRegression/testing/harness'
import { buildContext, refreshContext, _resetRefreshClock } from './capabilities'
import { NOT_REREAD } from './capabilities/alert'
import { IA_NOT_REREAD } from './capabilities/indicatorAlerts'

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
    expect(library(b2)).toMatchObject({ unread: NOT_REREAD })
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
    expect(library(b2, 'indicatorAlertLibrary')?.unread).toBe(IA_NOT_REREAD)          // the entry says it was not read (key `unread`)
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

describe('fresh or absent: AUDIT pins (#4069 T3)', () => {
  const RSI = { id: 101, sym: 'AAPL', indicator: 'rsi', condition: 'crosses_above', threshold: 70, tf: 'D' }
  const arriveBoth = (m) => {
    m.st.alerts = [{ ...m.st.alerts[0], ...NVDA }, ...m.st.alerts]
    m.st.ialerts = [{ ...m.st.ialerts[0], id: 102, sym: 'NVDA' }, ...m.st.ialerts]
  }

  it('(3) the omission note is ONE fixed, value-free string, in the library entry only', async () => {
    expect(NOT_REREAD).toBe('alert.list')                          // as the key `unread` (#4069 bytes: never above the counts it replaces)
    expect(IA_NOT_REREAD).toBe('indicatorAlert.list')              // as the key `unread`, the same form as the price alerts'
    for (const note of [NOT_REREAD, IA_NOT_REREAD]) expect(note).not.toMatch(/\d|\$|[A-Z]{2,}/)       // no count, price or symbol
    const [, b2] = await twoTurns(OTHER_TURN, { board: 'ONE_DEFAULT_IA', seed: { alerts: [AAPL], indicatorAlerts: [RSI] }, arrive: arriveBoth })
    expect(library(b2)).toEqual({ ref: library(b2).ref, label: library(b2).label, unread: NOT_REREAD })
    expect(library(b2, 'indicatorAlertLibrary')).toEqual({ ref: library(b2, 'indicatorAlertLibrary').ref, label: library(b2, 'indicatorAlertLibrary').label, unread: IA_NOT_REREAD })
    const all = JSON.stringify(b2.context)
    expect(all.split(NOT_REREAD).length - 1).toBe(1)
    expect(all.split(IA_NOT_REREAD).length - 1).toBe(1)
    expect(b2.context.alerts).toBeUndefined()
    expect(b2.context.indicatorAlerts).toBeUndefined()
  }, 30000)

  it('(4) a model that calls alert.list after an omission sees the REAL book (read now, never the cache)', async () => {
    const m = mountCase('ONE', { seed: { alerts: [AAPL] } })
    m.p.st.envelopes.push(m.p.env('answer', [], 'ok'))
    await m.say(ALERTS_TURN)                                        // the cache holds AAPL only
    m.st.alerts = [{ ...m.st.alerts[0], ...NVDA }, ...m.st.alerts]
    m.p.st.envelopes.push(faithful(m.p, { ops: [{ action: 'alert.list', target: '$alertLibrary[0]', args: { symbol: null, status: null, triggered_today: null } }] }))
    const out = await m.say(OTHER_TURN)
    const turns = bodies(m)
    expect(turns.length).toBeGreaterThanOrEqual(2)
    expect(turns[1].context.alerts).toBeUndefined()               // the request routed away: omitted
    expect(out).toMatch(/NVDA/)                                     // the list was read from the server now
    expect(out).toMatch(/AAPL/)
  }, 30000)

  it('(5) interleaved re-read: a later refresh that skips the alerts group makes the earlier read stale (fail closed)', async () => {
    const m = mountCase('ONE', { seed: { alerts: [AAPL] } })
    await refreshContext(1500, { groups: ['alerts'], host: m.h })
    expect((buildContext(m.h, { surface: 'charts', message: '' }).context.alerts || []).map(a => a.symbol)).toEqual(['AAPL'])
    vi.setSystemTime(Date.now() + 1000)                             // deterministic: never the same instant as the read (see 5b)
    await refreshContext(1500, { groups: ['calendar'], host: m.h })   // another re-read, alerts not in it
    const { context } = buildContext(m.h, { surface: 'charts', message: '' })
    expect(context.alerts).toBeUndefined()
    expect(library({ context })).toMatchObject({ unread: NOT_REREAD })
  }, 30000)

  it('(5b) a re-read that misses its budget leaves the book out (it is never shown as of the last read)', async () => {
    const m = mountCase('ONE', { seed: { alerts: [AAPL] } })
    await refreshContext(1500, { groups: ['alerts'], host: m.h })
    // DETERMINISTIC (CI flake on c554f550d20): the pinned Date only advances in timer ticks, so a 5 ms wait could leave the
    // second re-read starting at the SAME instant the first read landed — the old book then counted as read for it. The
    // clock is moved on explicitly, and the slow read is held by a gate this test releases (no wall-clock race with 40 ms)
    vi.setSystemTime(Date.now() + 1000)
    const base = globalThis.fetch
    let release
    const gate = new Promise(r => { release = r })
    globalThis.fetch = async (u, i) => { if (String(u).startsWith('/api/watchlist-alerts')) await gate; return base(u, i) }
    await refreshContext(40, { groups: ['alerts'], host: m.h })      // the read is still held: the budget is missed
    const { context } = buildContext(m.h, { surface: 'charts', message: '' })
    expect(context.alerts).toBeUndefined()
    release()                                                       // the late read lands: fresh for the next build
    await vi.waitFor(() => expect((buildContext(m.h, { surface: 'charts', message: '' }).context.alerts || []).map(a => a.symbol)).toEqual(['AAPL']), { timeout: 5000 })
    globalThis.fetch = base
  }, 30000)
})
