// DROP: the member's stocks in a market move and in past drops; empty, failed and unpriced each say so.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
let live
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: live }) }))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { BY_CODE } from '../functions'
import { PANEL_IMPORTERS } from '../panels'
import WhatIfPanel from './WhatIfPanel'

let answers, asked
beforeEach(() => {
  live = { ZZA: { price: 100 }, ZZB: { price: 50 } }; asked = []
  answers = {
    '/api/j2/accounts': [200, { accounts: [{ id: 'a1', name: 'Main' }, { id: 'a2', name: 'Second' }] }],
    '/api/j2/positions': [200, { positions: [{ id: 1, symbol: 'ZZA', shares: 15, side: 'Long' }, { id: 2, symbol: 'ZZB', shares: 20, side: 'Long' }] }],
    '/api/research/what-if': [200, { status: 'ok', session: '2030-01-04', declines: [{ from: '2029-01-02', to: '2029-02-01', pct: -20.4, ongoing: false }],
      symbols: { ZZA: { state: 'ok', beta: 1.5, fit: 0.4, moves: [-40] }, ZZB: { state: 'ok', beta: null, fit: null, moves: [null] } } }],
  }
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    asked.push(String(url))
    const [status, body] = answers[String(url).split('?')[0]] || [404, {}]
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const show = () => render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><WhatIfPanel /></SWRConfig></MemoryRouter>)

it('is a function with its panel', () => {
  expect(BY_CODE.DROP.market.panel).toBe('WhatIf')
  expect(typeof PANEL_IMPORTERS.WhatIf).toBe('function')
})

it('says what a drop would cost, names what it cannot count, and changes with the move', async () => {
  const { container } = show()
  const head = await screen.findByTestId('terminal-whatif-headline')
  expect(head.textContent).toContain('If the S&P 500 fell 10%, your stocks would lose about $225')
  expect(head.textContent).toContain('15.0% of $1,500')
  expect(screen.getByTestId('terminal-whatif-left').textContent).toContain('Not counted: ZZB.')
  expect(screen.getByTestId('terminal-whatif-declines').textContent).toContain('60% of your money')
  fireEvent.click(screen.getByRole('button', { name: '+10%' }))
  expect(screen.getByTestId('terminal-whatif-headline').textContent).toContain('rose 10%, your stocks would gain about $225')
  expect(asked.filter((u) => u.includes('what-if'))).toEqual(['/api/research/what-if?symbols=ZZA,ZZB'])
  expect(asked.join(' ')).not.toMatch(/shares|1500/)
  await expectNoAxeViolations(container)
})

it('no positions, a failed read and no price are three different answers', async () => {
  answers['/api/j2/positions'] = [200, { positions: [] }]
  show(); expect(await screen.findByText('You have no open stock positions here.')).toBeTruthy(); cleanup()
  answers['/api/j2/positions'] = [500, {}]
  show(); expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy(); cleanup()
  answers['/api/j2/positions'] = [200, { positions: [{ id: 1, symbol: 'ZZQ', shares: 1, side: 'Long' }] }]
  show(); expect(await screen.findByText('Waiting for a price for ZZQ.')).toBeTruthy()
})
