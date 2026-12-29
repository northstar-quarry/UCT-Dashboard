// @vitest-environment jsdom
/* AN ALERT THAT FOLLOWS A LINE LIVES AS LONG AS THE LINE: it goes when the member took the line off by hand, here, and it is on
 * none of their drawing boards; and only then (2026-12-29). The real store of drawings and the real hook; one chart on 5 minutes. All prices are synthetic.
 *   D1-D3  the only line of a ticker is deleted, "Clear all", one of two lines (D1 to D5: the reviewer's cases, red before)
 *   D4 D5  another board is shown: the alert stays
 *   D6     deleted, and the next ticker at once
 *   D7     a line with an alert on two of its levels: both
 *   D8     a board is deleted: the alerts of its lines, on tickers no chart here showed too; the other board's stay
 *   D9     the boards are not known (still being read; signed out; unreadable): nothing is deleted, until they are
 *   D10    boards read in from another device, the line on another board or on none: the alert stays, on every ticker
 *   D11    deleted while a write for it is in the air, the ticker left at once
 *   D12    a refused delete: again after 5 and 30 seconds, not once the line is back
 *   D13    a refused move, the ticker left: again after 5 and 30 seconds, not once it moved elsewhere
 *   D14    taken back while the list of alerts was being read: the alert stays
 *   D15    "undo" of a line just drawn, "redo" of a deletion: the alert goes
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { mutate } from 'swr'
import useBoundDrawingAlerts, { _resetBoundAlertSync } from './useBoundDrawingAlerts'
import useChartDrawings from './useChartDrawings'
import * as store from './drawingsStore'
import { OWNER_KEY } from '../../lib/persistence/memberOwner'
import { __resetPrefsSessionForTests, publishPrefsUser } from '../../lib/prefsSession'

vi.mock('../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))

let list = [], sent = [], id = 0, answer
beforeEach(async () => {
  localStorage.clear(); store._reset(); _resetBoundAlertSync(); list = []; sent = []; answer = () => ({ ms: 5, ok: true })
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const did = decodeURIComponent(String(url).split('/bound/')[1] || ''), method = init?.method || 'GET'
    if (method !== 'GET') sent.push({ method, did, price: init.body ? JSON.parse(init.body).target_price : undefined, keepalive: init.keepalive })
    const { ms, ok } = method === 'GET' ? { ms: 5, ok: true } : answer(method)
    await new Promise((r) => setTimeout(r, ms))
    if (!ok) return { ok: false, status: 503, json: async () => ({}) }
    if (method === 'DELETE') list = list.filter((a) => a.drawing_id !== did)
    if (method === 'PATCH') list = list.map((a) => (a.drawing_id === did ? { ...a, ...JSON.parse(init.body) } : a))
    return { ok: true, status: 200, json: async () => (method === 'GET' ? list.map((a) => ({ ...a })) : { ok: true }) }
  }))
  await mutate(() => true, undefined, { revalidate: false })
})
afterEach(() => { cleanup(); __resetPrefsSessionForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })

const rest = (ms = 250) => act(() => new Promise((r) => setTimeout(r, ms)))
const getBars = () => []
const chart = (first) => renderHook(({ sym }) => {
  const { drawings } = useChartDrawings(sym)
  return { drawings, alerts: useBoundDrawingAlerts({ sym, drawings, tf: '5', etOffset: 0, getBars }) }
}, { initialProps: { sym: first } })
const flat = (price) => ({ type: 'horizontal', points: [{ price }], color: '#c9a84c', lineWidth: 1 })
const alertOn = (sym, did, price) => { list = [...list, { id: ++id, sym, is_active: true, direction: 'above', alert_type: 'line', target_price: price, drawing_id: did, anchor_t1: null, anchor_p1: null, anchor_t2: null, anchor_p2: null }] }
/** A flat line at `price`, with an alert that follows it. */
const lineWithAlert = (sym, price) => {
  let did
  act(() => { did = store.addDrawing(sym, flat(price)) })
  alertOn(sym, did, price)
  return did
}
const reread = async () => { await act(async () => { await mutate('/api/watchlist-alerts') }); await rest() }
const known = async (h, ...dids) => {
  await rest(); await reread()
  for (const did of dids) {
    expect(h.result.current.drawings.map((d) => d.id), 'NON-VACUITY: the line is on the chart').toContain(did)
    expect(h.result.current.alerts.map((a) => a.drawing_id), 'NON-VACUITY: its alert is known').toContain(did)
  }
}
const still = () => list.map((a) => a.target_price)
const deletes = () => sent.filter((s) => s.method === 'DELETE').map((s) => s.did)

it('D1 the only line is deleted: its alert goes with it, once', async () => {
  const h = chart('AAA'), did = lineWithAlert('AAA', 101)
  await known(h, did)
  act(() => { store.removeDrawing('AAA', did) }); await rest(400)
  expect(still()).toEqual([]); expect(deletes()).toEqual([did])
  expect(sent[0].keepalive, 'the page may be closing').toBe(true)
})
it('D2 "Clear all" with two lines and two alerts: both go', async () => {
  const h = chart('BBB'), a = lineWithAlert('BBB', 102), b = lineWithAlert('BBB', 103)
  await known(h, a, b)
  act(() => { store.clearAll('BBB') }); await rest(400)
  expect(still()).toEqual([])
})
it('D3 one of two lines is deleted: its alert goes, the other stays', async () => {
  const h = chart('CCC'), a = lineWithAlert('CCC', 104), b = lineWithAlert('CCC', 105)
  await known(h, a, b)
  act(() => { store.removeDrawing('CCC', a) }); await rest(400)
  expect(still()).toEqual([105])
})
it.each([['D4', 'DDD', true, 'it has a line on this ticker'], ['D5', 'EEE', false, 'empty here, then a line is drawn on it']])('%s another board is shown (%s, %s: %s): the alert stays', async (_, sym, own) => {
  const first = store.getActiveTracingId()
  let second
  act(() => { second = store.createTracing({ name: 'two' }) })
  if (own) act(() => { store.setActiveTracing(second); store.addDrawing(sym, flat(50)); store.setActiveTracing(first) })
  const h = chart(sym), did = lineWithAlert(sym, 106)
  await known(h, did)
  act(() => { store.setActiveTracing(second) }); await rest(400)
  if (!own) act(() => { store.addDrawing(sym, flat(51)) })
  const other = h.result.current.drawings[0].id
  await reread()
  act(() => { store.removeDrawing(sym, other) }); await rest(400)          // (a deletion on the second board takes nothing of the first)
  act(() => { store.setActiveTracing(first) }); await rest(400); await reread()
  expect(h.result.current.drawings.map((d) => d.id), 'NON-VACUITY: the line was never deleted').toContain(did)
  expect(still()).toEqual([106]); expect(sent).toEqual([])
})
it('D6 deleted, and the next ticker in the same breath', async () => {
  const h = chart('FFF'), did = lineWithAlert('FFF', 107)
  await known(h, did)
  act(() => { store.removeDrawing('FFF', did); h.rerender({ sym: 'NEXT' }) }); await rest(400)
  expect(still()).toEqual([])
})
it('D7 two alerts on two levels of one line: both go', async () => {
  const h = chart('GGG')
  let did
  act(() => { did = store.addDrawing('GGG', { type: 'fib', points: [{ price: 100 }, { price: 110 }] }) })
  alertOn('GGG', `${did}#0.5`, 105); alertOn('GGG', `${did}#0.618`, 106.18)
  await rest(); await reread()
  expect(h.result.current.alerts).toHaveLength(2)
  const other = lineWithAlert('GGG', 120)
  await reread()
  act(() => { store.removeDrawing('GGG', other) }); await rest(400)
  expect(deletes(), 'another line deleted: these two stay').toEqual([other])
  sent = []
  act(() => { store.removeDrawing('GGG', did) }); await rest(400)
  expect(deletes().sort()).toEqual([`${did}#0.5`, `${did}#0.618`])
})
describe.each([['on show', true], ['not on show', false]])('D8 a board %s is deleted', (_, shown) => {
  it.each([['its list of alerts was read', true], ['no chart has read the list yet', false]])('its alerts go, on every ticker; the other board keeps its own (%s)', async (__, read) => {
    const first = store.getActiveTracingId()
    let second
    act(() => { second = store.createTracing({ name: 'two' }) })
    const h = chart(read ? 'HHH' : 'EMPTY')
    const kept = lineWithAlert('HHH', 108)
    act(() => { store.setActiveTracing(second) })
    const here = lineWithAlert('HHH', 109), away = lineWithAlert('FAR', 110)     // (FAR is never on a chart)
    if (read) await known(h, here)
    if (!shown) act(() => { store.setActiveTracing(first) })
    await rest(100)
    expect(sent).toEqual([])
    act(() => { store.deleteTracing(second) }); await rest(400)
    expect(deletes().sort()).toEqual([here, away].sort())
    expect(list.map((a) => a.drawing_id)).toEqual([kept])
  })
})
describe('D9 the boards are not known: nothing is deleted', () => {
  const gone = async (sym, before, after) => {
    const h = chart(sym), did = lineWithAlert(sym, 111), other = lineWithAlert(sym, 112)
    await known(h, did, other)
    before(); act(() => { store.removeDrawing(sym, did) }); after?.(); await rest(400)
    return did
  }
  it('still being read; once they are, the alert goes', async () => {
    const did = await gone('III', () => store.awaitBoards(true))
    expect(sent).toEqual([])
    act(() => { store.awaitBoards(false) }); await rest(400)
    expect(deletes()).toEqual([did])
  })
  it.each([['by the mark in the storage', () => localStorage.setItem(OWNER_KEY, '~out:u1')], ['by the page', () => publishPrefsUser(null)]])('signed out (%s)', async (_, out) => {
    await gone('JJJ', out)
    expect(sent).toEqual([])
  })
  it('the storage was taken away under the page', async () => {
    await gone('KKK', () => {}, () => localStorage.removeItem('uct-chart-drawings'))
    expect(sent).toEqual([])
  })
  it('unreadable', async () => {
    await gone('LLL', () => {}, () => localStorage.setItem('uct-chart-tracings', '{bad'))
    expect(sent).toEqual([])
  })
  it('another window shows another board', async () => {
    const did = await gone('MMM', () => {}, () => localStorage.setItem('uct-chart-tracings', JSON.stringify({ v: 1, tracings: [{ id: 'x' }], activeId: 'x', visibleIds: ['x'], archive: {} })))
    expect(sent).toEqual([])
    act(() => { store.reloadFromStorage() }); await rest(400)
    expect(deletes(), 'this page has read them: the line taken off by hand is on none').toEqual([did])
  })
})
it.each([['on another board', true], ['on none', false]])('D10 read in from another device, the lines %s: their alerts stay, on every ticker', async (_, there) => {
  const h = chart('SEEN'), away = lineWithAlert('SEEN', 115)
  await known(h, away)
  h.rerender({ sym: 'NNN' })
  const did = lineWithAlert('NNN', 113), other = lineWithAlert('NNN', 114)
  await known(h, did, other)
  // (a phone that still held this morning's boards drew one line: the newest document wins, and nobody deleted anything)
  const two = there ? { NNN: store.getSnapshot('NNN').drawings } : {}
  act(() => { store.importTracings({ v: 1, tracings: [{ id: 'default' }, { id: 'two' }], activeId: 'default', visibleIds: ['default'], byTracing: { default: { NNN: [{ id: 'phone', ...flat(99) }] }, two } }) })
  await rest(400); await reread()
  expect(h.result.current.drawings.map((d) => d.id), 'NON-VACUITY: the lines are gone from the chart').toEqual(['phone'])
  h.rerender({ sym: 'SEEN' }); await rest(400); await reread()
  expect(h.result.current.drawings, 'NON-VACUITY: and from the other ticker').toEqual([])
  expect(sent).toEqual([]); expect(still().sort()).toEqual([113, 114, 115])
  act(() => { store.addDrawing('SEEN', flat(98)) }); await rest(); await reread()
  act(() => { store.removeDrawing('SEEN', store.getSnapshot('SEEN').drawings[0].id) }); await rest(400)
  expect(sent, 'nor by a later deletion of another line').toEqual([])
})
it('D11 deleted while a move of it is in the air, the ticker left at once: one delete, after the answer', async () => {
  const h = chart('OOO'), did = lineWithAlert('OOO', 114)
  await known(h, did)
  answer = (m) => ({ ms: m === 'PATCH' ? 300 : 5, ok: true })
  act(() => { store.updateDrawing('OOO', did, { points: [{ price: 120 }] }) }); await rest(50)
  expect(sent.map((s) => s.method), 'NON-VACUITY: the move is in the air').toEqual(['PATCH'])
  act(() => { store.removeDrawing('OOO', did); h.rerender({ sym: 'NEXT' }) }); await rest(100)
  expect(sent).toHaveLength(1)
  await rest(500)
  expect(sent.map((s) => s.method)).toEqual(['PATCH', 'DELETE']); expect(still()).toEqual([])
})
it('D14 taken off here while the list is being read, and taken back before it is there: the alert stays', async () => {
  const did = lineWithAlert('TTT', 119)
  chart('EMPTY'); await rest(100)                                   // (no chart has read the list)
  act(() => { store.removeDrawing('TTT', did) }); await act(async () => { await Promise.resolve() })
  act(() => { store.undo('TTT') }); await rest(400)
  expect(store.getSnapshot('TTT').drawings.map((d) => d.id), 'NON-VACUITY: it is back').toEqual([did])
  expect(sent).toEqual([])
})
it('D15 "undo" of a line just drawn, and "redo" of a deletion', async () => {
  const h = chart('UUU'), a = lineWithAlert('UUU', 120), b = lineWithAlert('UUU', 121)
  await known(h, a, b)
  act(() => { store.undo('UUU') }); await rest(400)
  expect(deletes()).toEqual([b])
  act(() => { store.removeDrawing('UUU', a); store.undo('UUU') }); await rest(400)
  expect(deletes(), 'deleted and taken back at once: the alert stays').toEqual([b])
  act(() => { store.redo('UUU') }); await rest(400)
  expect(deletes()).toEqual([b, a]); expect(still()).toEqual([])
})
/** From here the clock is the test's. */
const later = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
describe('refused', () => {
  it('D12 a delete: again after 5 and 30 seconds, then no more', async () => {
    const h = chart('PPP'), did = lineWithAlert('PPP', 115)
    await known(h, did)
    vi.useFakeTimers(); answer = () => ({ ms: 5, ok: false })
    act(() => { store.removeDrawing('PPP', did) }); await later(100)
    expect(deletes()).toHaveLength(1)
    await later(4000); expect(deletes()).toHaveLength(1)
    await later(1000); expect(deletes()).toHaveLength(2)
    await later(29000); expect(deletes()).toHaveLength(2)
    await later(1100); expect(deletes()).toHaveLength(3)
    await later(300000); expect(deletes()).toHaveLength(3)
  })
  it('D12 the line is back before it is sent again (undo): the alert stays', async () => {
    const h = chart('QQQQ'), did = lineWithAlert('QQQQ', 116)
    await known(h, did)
    vi.useFakeTimers(); answer = () => ({ ms: 5, ok: false })
    act(() => { store.removeDrawing('QQQQ', did) }); await later(100)
    act(() => { store.undo('QQQQ') }); answer = () => ({ ms: 5, ok: true }); await later(60000)
    expect(deletes()).toHaveLength(1); expect(still()).toEqual([116])
  })
  it('D12 the line is back, and on a board that is not on show by then: the alert stays', async () => {
    const h = chart('VVV'), did = lineWithAlert('VVV', 119)
    let second
    act(() => { second = store.createTracing({ name: 'two' }) })
    await known(h, did)
    vi.useFakeTimers(); answer = () => ({ ms: 5, ok: false })
    act(() => { store.removeDrawing('VVV', did) }); await later(100)
    act(() => { store.undo('VVV'); store.setActiveTracing(second) }); answer = () => ({ ms: 5, ok: true }); await later(60000)
    expect(h.result.current.drawings, 'NON-VACUITY: not on show').toEqual([])
    expect(deletes()).toHaveLength(1); expect(still()).toEqual([119])
  })
  it('D13 a move, the ticker left: again after 5 seconds, and after 30 more', async () => {
    const h = chart('RRR'), did = lineWithAlert('RRR', 117)
    await known(h, did)
    vi.useFakeTimers(); answer = () => ({ ms: 5, ok: false })
    act(() => { store.updateDrawing('RRR', did, { points: [{ price: 121 }] }) }); await later(50)
    act(() => { h.rerender({ sym: 'NEXT' }) }); await later(5100)
    expect(sent.map((s) => s.price)).toEqual([121, 121])
    answer = () => ({ ms: 5, ok: true }); await later(30100)
    expect(sent.map((s) => s.price)).toEqual([121, 121, 121]); expect(still()).toEqual([121])
    await later(300000); expect(sent).toHaveLength(3)
  })
  it('D13 moved elsewhere meanwhile: the refused place is not sent again', async () => {
    const h = chart('SSS'), did = lineWithAlert('SSS', 118)
    await known(h, did)
    vi.useFakeTimers(); answer = () => ({ ms: 5, ok: false })
    act(() => { store.updateDrawing('SSS', did, { points: [{ price: 122 }] }) }); await later(50)
    answer = () => ({ ms: 5, ok: true })
    act(() => { store.updateDrawing('SSS', did, { points: [{ price: 118 }] }) }); await later(60000)   // (back where the server has it)
    expect(sent.map((s) => s.price)).toEqual([122]); expect(still()).toEqual([118])
  })
})
