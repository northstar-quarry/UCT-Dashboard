// SINCE: what changed on the member's names, or on one stock; the two days are named, and a failure is never "nothing changed".
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
let mine
vi.mock('../../../hooks/useMyTickers', () => ({ default: ({ enabled }) => (enabled ? mine : { syms: null, state: 'off', explainer: '' }) }))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { BY_CODE } from '../functions'
import parseCommand from '../parseCommand'
import { applyArgs } from '../args'
import { PANEL_IMPORTERS } from '../panels'
import SincePanel from './SincePanel'

let answer, asked
const row = (symbol, move, ...changes) => ({ symbol, company: null, move, changes })
beforeEach(() => {
  mine = { syms: new Set(['ZZA', 'ZZB', 'ZZC', 'ZZD']), state: 'ready', explainer: 'Your names are your lists.' }; asked = []
  answer = [200, { status: 'ok', from: '2030-01-03', to: '2030-01-04', absent: ['ZZD'], rows: [
    row('ZZA', -2.4, { group: 'price', tone: 'down', text: 'Now below its 50-day average' }),
    row('ZZB', 8.1, { group: 'reports', tone: 'up', text: 'Reported earnings: EPS +9% against estimates' }),
    row('ZZC', 0.2)] }]
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    asked.push(String(url))
    const [status, body] = answer
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const show = (props) => render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><SincePanel {...props} /></SWRConfig></MemoryRouter>)
const rows = () => [...screen.getByTestId('terminal-since-table').querySelectorAll('tbody tr')].map((r) => r.textContent)

it('is a market function, so a board that follows a stock still opens on the member\'s names', () => {
  expect([BY_CODE.SINCE.market.panel, BY_CODE.SINCE.ticker]).toEqual(['Since', undefined])
  expect(applyArgs(BY_CODE.SINCE.market, parseCommand('SINCE NVDA WEEK').args).props).toEqual({ stock: 'NVDA', span: 'week' })
  expect(typeof PANEL_IMPORTERS.Since).toBe('function')
})

it('names the two days, leads with the report, and says which names had nothing', async () => {
  const { container } = show()
  const head = await screen.findByTestId('terminal-since-headline')
  expect(head.textContent).toContain('Something changed on 2 of your 3 names')
  expect(head.textContent).toMatch(/Jan 3, 2030.*Jan 4, 2030/)
  expect(rows()).toEqual(['ZZB+8.1%Reported earnings: EPS +9% against estimates', 'ZZA-2.4%Now below its 50-day average'])
  expect(screen.getByTestId('terminal-since-quiet').textContent).toContain('ZZC')
  expect(screen.getByTestId('terminal-since-absent').textContent).toContain('ZZD')
  fireEvent.click(screen.getByRole('button', { name: 'Price 1' }))
  expect(rows()).toEqual(['ZZA-2.4%Now below its 50-day average'])
  await expectNoAxeViolations(container)
})

it('a week or a month asks again for that span', async () => {
  show()
  await screen.findByTestId('terminal-since-headline')
  expect(asked[0]).toContain('span=day')
  fireEvent.click(screen.getByRole('button', { name: 'Past month' }))
  await screen.findByTestId('terminal-since-headline')
  expect(asked.at(-1)).toContain('span=month')
})

it('one stock reads only that stock', async () => {
  answer = [200, { status: 'ok', from: '2030-01-03', to: '2030-01-04', absent: [], rows: [row('ZZA', -2.4)] }]
  show({ stock: 'zza', span: 'week' })
  expect((await screen.findByTestId('terminal-since-headline')).textContent).toContain('ZZA')
  expect(asked).toEqual(['/api/research/since?symbols=ZZA&span=week'])
  expect(screen.getByText(/Nothing worth telling/)).toBeTruthy()
})

it('a failed read and an unavailable record are errors with Retry, never "nothing changed"', async () => {
  answer = [500, {}]
  show()
  expect(await screen.findByTestId('terminal-since-error')).toBeTruthy()
  answer = [200, { status: 'unavailable' }]
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('The daily record could not be read just now.')).toBeTruthy()
  expect(screen.queryByTestId('terminal-since-headline')).toBe(null)
})

it('no names yet says how to add one, and asks nothing', async () => {
  mine = { syms: new Set(), state: 'empty', explainer: '' }
  show()
  expect(await screen.findByTestId('terminal-since-empty')).toBeTruthy()
  expect(asked).toEqual([])
})
