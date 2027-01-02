// A trade can be dated the member's own today wherever they live, and never the day after it (2027-01-02: every form refused a member in Sydney
// the day they were in, and the day the chart's menu fills in for a coin in the evening).
/* global process */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./SecuritySymbolInput', () => ({
  default: ({ value, onChange, placeholder }) => <input type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />,
}))
vi.mock('../../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useAuth: () => ({ user: { id: 'u1' }, loading: false }), useIsPaid: () => false, AuthContext: createContext({ user: { id: 'u1' } }) }
})
vi.mock('../hooks/useJ2Settings', () => ({ default: () => ({ settings: { accountSize: 100000, defaultStop: { mode: 'custom' }, setups: [] } }) }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accounts: [{ id: 'a', name: 'ASX' }], accountId: 'a', account: null }) }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../../../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../../../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../hooks/usePreTradeVerdict', () => ({ default: () => ({ run: vi.fn(), verdict: null, isLoading: false, error: null, reset: vi.fn() }) }))

import GlobalAddPositionProvider from '../GlobalAddPositionProvider'
import { closeDayOf } from '../../../components/chart/candleDay'
import { etDateOf } from '../../../components/chart/barTime'
import AddPositionModal from './AddPositionModal'
import AddTradeModal from './AddTradeModal'
import ClosePositionModal from './ClosePositionModal'
import EditPositionModal from './EditPositionModal'
import AddOptionStrategyModal from './options/AddOptionStrategyModal'
import CloseOptionStrategyModal from './options/CloseOptionStrategyModal'

const SETTINGS = { accountSize: 100000, defaultStop: { mode: 'custom' }, setups: [], mistakeTags: [], emotionTags: [], breakevenRange: { enabled: false, unit: '$', value: 0 } }
const HELD = { id: 'p', symbol: 'BHP', side: 'Long', entryDate: '2026-12-14T00:00:00+00:00', shares: 10, originalShares: 10, entryPrice: 40, stopPrice: 0, raiseToBreakeven: false, contextAtEntry: {}, notes: null }
const OPTION = { id: 's', underlying: 'NVDA', strategyType: 'long_call', entryDate: '2026-12-14T15:00:00Z', netEntry: 300, fees: 0, legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 200, expiration: '2027-02-19', qty: 1, entryPrice: 3 }] }
const home = process.env.TZ
const inZone = (zone, at) => { process.env.TZ = zone; vi.setSystemTime(new Date(at)) }
const fill = (what, value) => fireEvent.change(typeof what === 'string' ? screen.getByLabelText(what) : what, { target: { value } })
const sent = []

beforeEach(() => {
  sent.length = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init?.method === 'POST' && url === '/api/j2/positions') sent.push(JSON.parse(init.body))
    return { ok: true, status: 200, json: async () => (url === '/api/j2/positions' ? { id: 'p1' } : { results: [] }), text: async () => '' }
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); if (home === undefined) delete process.env.TZ; else process.env.TZ = home })

// What a press on the form's button came to: 'saved', or what it says instead.
async function press(name, saved) {
  fireEvent.click(screen.getByRole('button', { name }))
  await waitFor(() => expect(saved() + screen.queryAllByRole('alert').length).toBeGreaterThan(0))
  return saved() ? 'saved' : screen.getByRole('alert').textContent
}
const FORMS = {
  'a position is logged': [(save) => <AddPositionModal settings={SETTINGS} onSave={save} onClose={() => {}} />, 'Save position', (on) => {
    fill(screen.getByPlaceholderText('e.g. NVDA'), 'BHP'); fill(screen.getByLabelText(/Shares \*/), '10'); fill(screen.getByLabelText(/Entry price \*/), '40'); fill('Entry date *', on)
  }],
  'a finished trade is logged': [(save) => <AddTradeModal settings={SETTINGS} onSave={save} onClose={() => {}} />, 'Save trade', (on) => {
    fill(screen.getByPlaceholderText('e.g. NVDA'), 'BHP'); fill('Shares *', '10'); fill(screen.getByLabelText(/^Entry price/), '40'); fill(screen.getByLabelText(/^Exit price/), '41')
    fill('Entry date *', '2026-12-14'); fill('Exit date *', on)
  }],
  'a position is closed': [(save) => <ClosePositionModal position={HELD} currentPrice={41} onSave={save} onClose={() => {}} />, 'Close position', (on) => fill('Exit date *', on)],
  'a position is edited': [(save) => <EditPositionModal position={HELD} settings={SETTINGS} onSave={save} onClose={() => {}} />, /^Save/, (on) => fill('Entry date *', on)],
  'an option is logged': [(save) => <AddOptionStrategyModal onSave={save} onClose={() => {}} />, 'Save strategy', (on) => {
    fill(screen.getByPlaceholderText('e.g. NVDA'), 'NVDA'); fill('Expiration *', '2027-02-19'); fill('Leg 1 strike', '200'); fill('Leg 1 price', '3'); fill('Entry date *', on)
  }],
  'an option is closed': [(save) => <CloseOptionStrategyModal strategy={OPTION} onSave={save} onClose={() => {}} />, 'Close strategy', (on) => { fill('Leg 1 exit price', '5'); fill('Exit date *', on) }],
}

describe.each([
  ['Sydney, Tuesday 11:30 AM', 'Australia/Sydney', '2027-01-05T00:30:00Z', '2027-01-05', '2027-01-06'],
  ['London, Tuesday 0:20 AM', 'Europe/London', '2027-01-05T00:20:00Z', '2027-01-05', '2027-01-06'],
  ['New York, Monday 3 PM', 'America/New_York', '2027-01-04T20:00:00Z', '2027-01-04', '2027-01-05'],
])('%s', (_, zone, at, today, tomorrow) => {
  it.each(Object.keys(FORMS))('%s: dated today it is saved, dated tomorrow it is not', async (what) => {
    inZone(zone, at)
    const [form, button, type] = FORMS[what]
    for (const [on, words] of [[today, /^saved$/], [tomorrow, /can’t be after today\./]]) {
      const save = vi.fn().mockResolvedValue({})
      render(form(save))
      type(on)
      expect(await press(button, () => save.mock.calls.length)).toMatch(words)
      const field = screen.queryAllByLabelText(/^(Entry|Exit) date \*$/).at(-1)
      if (field?.max) expect(field.max).toBe(today)
      cleanup()
    }
  })
})

it('a coin on its newest daily candle, Monday 7:30 PM in New York: the day the chart\'s menu fills in is saved', async () => {
  inZone('America/New_York', '2027-01-05T00:30:00Z')
  const t = '2027-01-05', barDay = closeDayOf(t, 'D', etDateOf(Date.now() / 1000))
  render(<GlobalAddPositionProvider />)
  await act(async () => {
    window.dispatchEvent(new CustomEvent('uct:chart-contextmenu', { detail: { sym: 'BTCUSD', tf: 'D', bar: { t, o: 49000, h: 49500, l: 48800, c: 49257 }, barDay, clientX: 100, clientY: 100, sections: [] } }))
  })
  await screen.findByRole('menu', { name: 'Chart actions for BTCUSD' })
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^Log open position/ })) })
  await screen.findByRole('heading', { name: 'Log open position' })
  expect(screen.getByLabelText('Entry date *').value).toBe(t)
  fill(screen.getByLabelText(/Shares \*/), '0.5')
  expect(await press('Save position', () => sent.length)).toBe('saved')
  expect(sent[0].entryDate).toBe(t)
})
