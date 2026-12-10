// app/src/pages/formulas/formulaLibrary.gallery.test.jsx
//
// E5: the starter gallery and "Open in Create Indicator" on the library page.
//
// The page reaches the chart's Create Indicator through the PARKED door the command palette
// uses (`indicatorDoors.js`): it parks {door: 'describe', open} and navigates to /charts,
// where `useIndicatorDoors` hands `open` to the chart's own opener (rails in
// `indicatorDoors.test.js`). So the observable contract here is: what was parked, and where
// the member was sent.

import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'

import FormulaLibrary from './FormulaLibrary'
import { FORMULA_LIBRARY_PATH } from './formulaShareLink'
import { CHARTS_PATH, peekPendingIndicatorRequest } from '../../components/indicatorKit/indicatorDoors'

const entry = (token, over = {}) => ({
  token, name: 'Oversold in an uptrend', shortName: 'OSU',
  description: null, repaint: 'non-repainting', placement: 'price',
  inputs: 1, published_at: 1_756_000_000, ast_hash: 'a'.repeat(16), ...over,
})
const houseEntry = (id, over = {}) => ({
  id, title: '21 EMA pullback marker', summary: 'Flags pullbacks.', category: 'trend',
  prompt: 'Plot the 21 day EMA and mark pullbacks to it.', house: true, ...over,
})

let calls
const route = (map) => vi.fn(async (url, opts = {}) => {
  const method = opts.method || 'GET'
  calls.push(`${method} ${url}`)
  for (const [re, reply] of map) {
    if (re.test(`${method} ${url}`)) {
      const r = typeof reply === 'function' ? reply() : reply
      return { ok: (r.status || 200) < 400, status: r.status || 200, json: async () => r.body }
    }
  }
  return { ok: false, status: 404, json: async () => ({ detail: 'no route' }) }
})

const draw = () => render(
  <MemoryRouter initialEntries={[FORMULA_LIBRARY_PATH]}>
    <Routes>
      <Route path={FORMULA_LIBRARY_PATH} element={<FormulaLibrary />} />
      <Route path={CHARTS_PATH} element={<div data-testid="charts-page">charts</div>} />
    </Routes>
  </MemoryRouter>,
)

beforeEach(() => { calls = []; sessionStorage.clear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear() })

describe('E5 starter gallery', () => {
  it('renders approved house entries, marked UCT, each with an accessible open button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(route([
      [/GET .*\/library/, { body: { entries: [], next: null, house: [houseEntry('ema21-pullback')] } }],
    ]))
    draw()
    const card = await screen.findByTestId('library-house-ema21-pullback')
    expect(card.getAttribute('data-house')).toBe('true')
    expect(card.textContent).toContain('UCT')
    expect(screen.getByRole('heading', { name: 'Starter gallery from UCT' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open 21 EMA pullback marker in Create Indicator' })).toBeTruthy()
  })

  it('CONTROL: with no house entries the gallery section is absent and the empty state is unchanged', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(route([
      [/GET .*\/library/, { body: { entries: [], next: null, house: [] } }],
    ]))
    draw()
    await screen.findByTestId('library-empty')
    expect(screen.queryByTestId('library-house')).toBeNull()
  })

  it('a house entry parks its prompt for Create Indicator and goes to the charts page, installing nothing', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(route([
      [/GET .*\/library/, { body: { entries: [], next: null, house: [houseEntry('ema21-pullback')] } }],
    ]))
    draw()
    fireEvent.click(await screen.findByTestId('library-house-open-ema21-pullback'))
    await screen.findByTestId('charts-page')
    expect(peekPendingIndicatorRequest()).toEqual({
      door: 'describe', open: { seed: 'Plot the 21 day EMA and mark pullbacks to it.' },
    })
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false)
  })
})

describe('E5 member entries: Open in Create Indicator', () => {
  it('installs the copy, then parks the COPY\'s id and goes to the charts page', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(route([
      [/GET .*\/library/, { body: { entries: [entry('sh_aaa')], next: null, house: [] } }],
      [/POST .*\/shared\/sh_aaa\/install/, { body: { def_id: 'u_0123456789ab' } }],
    ]))
    draw()
    fireEvent.click(await screen.findByRole('button', { name: 'Open Oversold in an uptrend in Create Indicator' }))
    await screen.findByTestId('charts-page')
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1)
    expect(peekPendingIndicatorRequest()).toEqual({ door: 'describe', open: { defId: 'u_0123456789ab' } })
  })

  it('after Install, Open reuses the installed copy and does not install a second one', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(route([
      [/GET .*\/library/, { body: { entries: [entry('sh_aaa')], next: null, house: [] } }],
      [/POST .*\/shared\/sh_aaa\/install/, { body: { def_id: 'u_0123456789ab' } }],
    ]))
    draw()
    fireEvent.click(await screen.findByTestId('library-install-sh_aaa'))
    await waitFor(() => expect(screen.getByTestId('library-open-sh_aaa').textContent).toContain('your copy'))
    fireEvent.click(screen.getByTestId('library-open-sh_aaa'))
    await screen.findByTestId('charts-page')
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1)
    expect(peekPendingIndicatorRequest().open).toEqual({ defId: 'u_0123456789ab' })
  })

  it('CONTROL: a refused install parks nothing, stays on the page and says why', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(route([
      [/GET .*\/library/, { body: { entries: [entry('sh_aaa')], next: null, house: [] } }],
      [/POST .*\/shared\/sh_aaa\/install/, { status: 410, body: { detail: { reason: 'revoked', message: 'That link was withdrawn.' } } }],
    ]))
    draw()
    fireEvent.click(await screen.findByTestId('library-open-sh_aaa'))
    await screen.findByText(/That link was withdrawn\./)
    expect(screen.queryByTestId('charts-page')).toBeNull()
    expect(peekPendingIndicatorRequest()).toBeNull()
  })
})
